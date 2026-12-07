import {
  guessMimeType,
  normalizeAnimation,
  type AnimationSpec,
  type CharacterRigSnapshot,
  type CharacterSpec,
  type PartSpec,
} from "@motion-editor/shared";

export const MAX_D1_ASSET_BYTES = 900 * 1024;
export const DEFAULT_MAX_MCP_ASSET_BYTES = 64 * 1024;

export interface Env {
  DB: D1Database;
  DEFAULT_PROJECT_ID?: string;
  API_AUTH_TOKEN?: string;
  REQUIRE_AUTH?: string;
  ALLOW_UNAUTHENTICATED?: string;
  MAX_REVISIONS_PER_ANIMATION?: string;
  MAX_MCP_ASSET_BYTES?: string;
  ASSETS?: Fetcher;
  SYNC_HUB?: DurableObjectNamespace;
}

export class StorageError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "StorageError";
  }
}

export interface ProjectRecord {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

export interface CharacterSummary {
  id: string;
  projectId: string;
  name: string;
  archetypeHint?: string;
  updatedAt: string;
  animationNames: string[];
}

export interface RevisionRecord {
  id: string;
  characterId: string;
  animationName: string;
  source: "human" | "ai";
  note?: string;
  r2SnapshotKey: string;
  createdAt: string;
}

export interface SnapshotResult {
  revisionId: string;
  r2SnapshotKey: string;
  createdAt: string;
}

export interface StoredAsset {
  key: string;
  body: ArrayBuffer;
  contentType: string;
  size: number;
  etag?: string;
}

interface ProjectRow {
  id: string;
  name: string;
  created_at: string;
  updated_at: string;
}

interface CharacterRow {
  id: string;
  project_id: string;
  name: string;
  archetype_hint: string | null;
  rig_json: string;
  updated_at: string;
}

interface AnimationRow {
  id: string;
  character_id: string;
  name: string;
  r2_key: string;
  updated_at: string;
}

interface RevisionRow {
  id: string;
  character_id: string;
  animation_name: string;
  source: string;
  note: string | null;
  r2_snapshot_key: string;
  created_at: string;
}

interface AssetRow {
  key: string;
  content_type: string;
  body: unknown;
  size: number;
  updated_at: string;
}

function toUint8Array(body: ArrayBuffer | Uint8Array | string): Uint8Array {
  if (typeof body === "string") {
    return new TextEncoder().encode(body);
  }
  if (body instanceof Uint8Array) {
    return body;
  }
  return new Uint8Array(body);
}

function toArrayBuffer(raw: unknown): ArrayBuffer {
  if (raw instanceof ArrayBuffer) {
    return raw;
  }
  if (ArrayBuffer.isView(raw)) {
    const copy = new Uint8Array(raw.byteLength);
    copy.set(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
    return copy.buffer;
  }
  if (Array.isArray(raw)) {
    return new Uint8Array(raw).buffer;
  }
  throw new StorageError(500, "Unexpected BLOB value returned from D1.");
}

async function putD1Object(
  env: Env,
  key: string,
  body: ArrayBuffer | Uint8Array | string,
  contentType: string,
): Promise<{ key: string; contentType: string; size: number }> {
  const bytes = toUint8Array(body);
  if (bytes.byteLength > MAX_D1_ASSET_BYTES) {
    throw new StorageError(
      413,
      `Asset size (${bytes.byteLength} bytes) exceeds D1 single-row limit (${MAX_D1_ASSET_BYTES} bytes).`,
    );
  }
  const now = new Date().toISOString();
  await env.DB.prepare(
    `INSERT INTO assets (key, content_type, body, size, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       content_type = excluded.content_type,
       body = excluded.body,
       size = excluded.size,
       updated_at = excluded.updated_at`,
  )
    .bind(key, contentType, bytes, bytes.byteLength, now)
    .run();

  return {
    key,
    contentType,
    size: bytes.byteLength,
  };
}

async function getD1Object(
  env: Env,
  key: string,
): Promise<{
  key: string;
  body: ArrayBuffer;
  contentType: string;
  size: number;
  updatedAt: string;
} | null> {
  const row = await env.DB.prepare(
    "SELECT key, content_type, body, size, updated_at FROM assets WHERE key = ?",
  )
    .bind(key)
    .first<AssetRow>();

  if (!row) return null;

  const body = toArrayBuffer(row.body);
  return {
    key: row.key,
    body,
    contentType: row.content_type,
    size: row.size ?? body.byteLength,
    updatedAt: row.updated_at,
  };
}

async function deleteD1Object(env: Env, key: string): Promise<void> {
  await env.DB.prepare("DELETE FROM assets WHERE key = ?").bind(key).run();
}

function sanitizeSegment(segment: string): string {
  return segment.replace(/^\/+|\/+$/g, "");
}

export function resolveDefaultProjectId(env: Env): string {
  return env.DEFAULT_PROJECT_ID?.trim() || "default";
}

export function resolveMaxRevisions(env: Env): number {
  const raw = env.MAX_REVISIONS_PER_ANIMATION;
  if (raw !== undefined && raw.trim() !== "") {
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) {
      return Math.max(1, Math.floor(parsed));
    }
  }
  return 20;
}

export function resolveMaxMcpAssetBytes(env: Env): number {
  const raw = env.MAX_MCP_ASSET_BYTES;
  if (raw !== undefined && raw.trim() !== "") {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.min(MAX_D1_ASSET_BYTES, Math.max(1024, Math.floor(parsed)));
    }
  }
  return DEFAULT_MAX_MCP_ASSET_BYTES;
}

let lastSnapshotMs = 0;

function nextSnapshotTimestamp(): string {
  const now = Date.now();
  lastSnapshotMs = now > lastSnapshotMs ? now : lastSnapshotMs + 1;
  return new Date(lastSnapshotMs).toISOString();
}

export function partAssetKey(
  projectId: string,
  characterId: string,
  filename: string,
): string {
  const cleanFilename = filename.replace(/\\/g, "/").replace(/^(\.\/|\/)+/, "");
  return `projects/${sanitizeSegment(projectId)}/characters/${sanitizeSegment(characterId)}/parts/${cleanFilename}`;
}

export function animationJsonKey(
  projectId: string,
  characterId: string,
  animName: string,
): string {
  return `projects/${sanitizeSegment(projectId)}/characters/${sanitizeSegment(characterId)}/animations/${sanitizeSegment(animName)}.json`;
}

export function revisionSnapshotKey(
  projectId: string,
  characterId: string,
  animName: string,
  revisionId: string,
): string {
  return `projects/${sanitizeSegment(projectId)}/characters/${sanitizeSegment(characterId)}/revisions/${sanitizeSegment(animName)}/${sanitizeSegment(revisionId)}.json`;
}

export async function ensureProject(
  env: Env,
  projectId: string,
  name?: string,
): Promise<ProjectRecord> {
  const existing = await env.DB.prepare(
    "SELECT id, name, created_at, updated_at FROM projects WHERE id = ?",
  )
    .bind(projectId)
    .first<ProjectRow>();

  if (existing) {
    return {
      id: existing.id,
      name: existing.name,
      createdAt: existing.created_at,
      updatedAt: existing.updated_at,
    };
  }

  const now = new Date().toISOString();
  const projectName = name ?? projectId;
  await env.DB.prepare(
    "INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
  )
    .bind(projectId, projectName, now, now)
    .run();

  return {
    id: projectId,
    name: projectName,
    createdAt: now,
    updatedAt: now,
  };
}

export async function listCharacters(env: Env): Promise<CharacterSummary[]> {
  const charRes = await env.DB.prepare(
    "SELECT id, project_id, name, archetype_hint, updated_at FROM characters ORDER BY updated_at DESC",
  ).all<Omit<CharacterRow, "rig_json">>();

  const animRes = await env.DB.prepare(
    "SELECT character_id, name FROM animations ORDER BY name ASC",
  ).all<Pick<AnimationRow, "character_id" | "name">>();

  const animMap = new Map<string, string[]>();
  for (const row of animRes.results ?? []) {
    const list = animMap.get(row.character_id) ?? [];
    list.push(row.name);
    animMap.set(row.character_id, list);
  }

  return (charRes.results ?? []).map((row) => ({
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    ...(row.archetype_hint ? { archetypeHint: row.archetype_hint } : {}),
    updatedAt: row.updated_at,
    animationNames: animMap.get(row.id) ?? [],
  }));
}

export async function getCharacter(
  env: Env,
  characterId: string,
): Promise<CharacterSpec | null> {
  const row = await env.DB.prepare(
    "SELECT id, project_id, name, archetype_hint, rig_json, updated_at FROM characters WHERE id = ?",
  )
    .bind(characterId)
    .first<CharacterRow>();

  if (!row) return null;

  const parsedRig = JSON.parse(row.rig_json) as Omit<CharacterSpec, "animations"> & {
    animations?: Record<string, AnimationSpec>;
  };

  const animRes = await env.DB.prepare(
    "SELECT name, r2_key FROM animations WHERE character_id = ? ORDER BY name ASC",
  )
    .bind(characterId)
    .all<Pick<AnimationRow, "name" | "r2_key">>();

  const animations: Record<string, AnimationSpec> = {};
  const decoder = new TextDecoder("utf-8");
  for (const animRow of animRes.results ?? []) {
    const obj = await getD1Object(env, animRow.r2_key);
    if (obj) {
      animations[animRow.name] = normalizeAnimation(
        JSON.parse(decoder.decode(obj.body)) as Partial<AnimationSpec>,
      );
    }
  }

  return {
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    ...(row.archetype_hint ? { archetypeHint: row.archetype_hint } : {}),
    ...(parsedRig.notes ? { notes: parsedRig.notes } : {}),
    fps: parsedRig.fps || 60,
    facing: parsedRig.facing || "right",
    parts: parsedRig.parts ?? {},
    bones: parsedRig.bones ?? [],
    slots: parsedRig.slots ?? [],
    animations,
  };
}

async function saveAnimationForProject(
  env: Env,
  projectId: string,
  characterId: string,
  animName: string,
  animation: AnimationSpec,
): Promise<{
  characterId: string;
  animationName: string;
  r2Key: string;
  updatedAt: string;
  animation: AnimationSpec;
}> {
  const normalized = normalizeAnimation(animation);
  const r2Key = animationJsonKey(projectId, characterId, animName);
  const now = new Date().toISOString();

  await putD1Object(env, r2Key, JSON.stringify(normalized), "application/json");

  await env.DB.prepare(
    `INSERT INTO animations (id, character_id, name, r2_key, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(character_id, name) DO UPDATE SET
       r2_key = excluded.r2_key,
       updated_at = excluded.updated_at`,
  )
    .bind(`${characterId}:${animName}`, characterId, animName, r2Key, now)
    .run();

  await env.DB.prepare("UPDATE characters SET updated_at = ? WHERE id = ?")
    .bind(now, characterId)
    .run();

  return {
    characterId,
    animationName: animName,
    r2Key,
    updatedAt: now,
    animation: normalized,
  };
}

export async function upsertCharacter(
  env: Env,
  char: CharacterSpec,
): Promise<CharacterSpec> {
  if (!char.id || !char.name) {
    throw new StorageError(400, "Character must include 'id' and 'name'.");
  }

  const projectId = char.projectId || resolveDefaultProjectId(env);
  await ensureProject(env, projectId);

  const rigOnly = {
    id: char.id,
    projectId,
    name: char.name,
    ...(char.archetypeHint !== undefined
      ? { archetypeHint: char.archetypeHint }
      : {}),
    ...(char.notes !== undefined ? { notes: char.notes } : {}),
    fps: char.fps || 60,
    facing: char.facing || "right",
    parts: char.parts ?? {},
    bones: char.bones ?? [],
    slots: char.slots ?? [],
  };

  const now = new Date().toISOString();
  await env.DB.prepare(
    `INSERT INTO characters (id, project_id, name, archetype_hint, rig_json, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       project_id = excluded.project_id,
       name = excluded.name,
       archetype_hint = excluded.archetype_hint,
       rig_json = excluded.rig_json,
       updated_at = excluded.updated_at`,
  )
    .bind(
      char.id,
      projectId,
      char.name,
      char.archetypeHint ?? null,
      JSON.stringify(rigOnly),
      now,
    )
    .run();

  for (const [animName, animation] of Object.entries(char.animations ?? {})) {
    await saveAnimationForProject(env, projectId, char.id, animName, animation);
  }

  const saved = await getCharacter(env, char.id);
  if (!saved) {
    throw new StorageError(500, `Failed to load saved character: ${char.id}`);
  }
  return saved;
}

export async function getAnimation(
  env: Env,
  characterId: string,
  animName: string,
): Promise<AnimationSpec | null> {
  const row = await env.DB.prepare(
    "SELECT r2_key FROM animations WHERE character_id = ? AND name = ?",
  )
    .bind(characterId, animName)
    .first<Pick<AnimationRow, "r2_key">>();

  if (!row) return null;

  const obj = await getD1Object(env, row.r2_key);
  if (!obj) return null;

  return normalizeAnimation(
    JSON.parse(
      new TextDecoder("utf-8").decode(obj.body),
    ) as Partial<AnimationSpec>,
  );
}

export async function putAnimation(
  env: Env,
  characterId: string,
  animName: string,
  animation: AnimationSpec,
): Promise<{
  characterId: string;
  animationName: string;
  r2Key: string;
  updatedAt: string;
  animation: AnimationSpec;
}> {
  const charRow = await env.DB.prepare(
    "SELECT project_id FROM characters WHERE id = ?",
  )
    .bind(characterId)
    .first<Pick<CharacterRow, "project_id">>();

  if (!charRow) {
    throw new StorageError(404, `Character not found: ${characterId}`);
  }

  return saveAnimationForProject(
    env,
    charRow.project_id,
    characterId,
    animName,
    animation,
  );
}

function buildRigSnapshot(raw: {
  bones?: CharacterSpec["bones"];
  slots?: CharacterSpec["slots"];
  parts?: CharacterSpec["parts"];
  facing?: CharacterSpec["facing"];
  fps?: CharacterSpec["fps"];
}): CharacterRigSnapshot {
  return {
    bones: Array.isArray(raw.bones) ? raw.bones : [],
    slots: Array.isArray(raw.slots) ? raw.slots : [],
    parts: raw.parts && typeof raw.parts === "object" ? raw.parts : {},
    facing: raw.facing || "right",
    fps: raw.fps || 60,
  };
}

function parseRevisionSnapshot(raw: unknown): {
  animation: AnimationSpec;
  rig?: CharacterRigSnapshot;
} {
  if (raw && typeof raw === "object" && !Array.isArray(raw) && "animation" in raw) {
    const envelope = raw as {
      animation?: Partial<AnimationSpec>;
      rig?: Partial<CharacterRigSnapshot>;
    };
    const animation = normalizeAnimation(envelope.animation);
    const rig =
      envelope.rig && typeof envelope.rig === "object"
        ? {
            bones: Array.isArray(envelope.rig.bones) ? envelope.rig.bones : [],
            slots: Array.isArray(envelope.rig.slots) ? envelope.rig.slots : [],
            parts:
              envelope.rig.parts && typeof envelope.rig.parts === "object"
                ? envelope.rig.parts
                : {},
            ...(envelope.rig.facing ? { facing: envelope.rig.facing } : {}),
            ...(typeof envelope.rig.fps === "number"
              ? { fps: envelope.rig.fps }
              : {}),
          }
        : undefined;
    return { animation, ...(rig ? { rig } : {}) };
  }

  return {
    animation: normalizeAnimation(raw as Partial<AnimationSpec>),
  };
}

export async function createSnapshot(
  env: Env,
  characterId: string,
  animName: string,
  source: "human" | "ai",
  note?: string,
): Promise<SnapshotResult> {
  const charRow = await env.DB.prepare(
    "SELECT id, project_id, name, archetype_hint, rig_json, updated_at FROM characters WHERE id = ?",
  )
    .bind(characterId)
    .first<CharacterRow>();

  if (!charRow) {
    throw new StorageError(404, `Character not found: ${characterId}`);
  }

  const animation = await getAnimation(env, characterId, animName);
  if (!animation) {
    throw new StorageError(
      404,
      `Animation not found: ${characterId}/${animName}`,
    );
  }

  const parsedRig = JSON.parse(charRow.rig_json) as Partial<CharacterSpec>;
  const rig = buildRigSnapshot(parsedRig);

  const revisionId = crypto.randomUUID();
  const createdAt = nextSnapshotTimestamp();
  const r2SnapshotKey = revisionSnapshotKey(
    charRow.project_id,
    characterId,
    animName,
    revisionId,
  );

  await putD1Object(
    env,
    r2SnapshotKey,
    JSON.stringify({ animation, rig }),
    "application/json",
  );

  await env.DB.prepare(
    `INSERT INTO revisions (id, character_id, animation_name, source, note, r2_snapshot_key, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      revisionId,
      characterId,
      animName,
      source,
      note ?? null,
      r2SnapshotKey,
      createdAt,
    )
    .run();

  const maxRevisions = resolveMaxRevisions(env);
  const existing = await listRevisions(env, characterId, animName);
  const others = existing.filter((rev) => rev.id !== revisionId);
  const toPrune = others.slice(Math.max(0, maxRevisions - 1));
  for (const oldRev of toPrune) {
    if (oldRev.r2SnapshotKey) {
      await deleteD1Object(env, oldRev.r2SnapshotKey);
    }
    await env.DB.prepare("DELETE FROM revisions WHERE id = ?")
      .bind(oldRev.id)
      .run();
  }

  return {
    revisionId,
    r2SnapshotKey,
    createdAt,
  };
}

export async function getRevision(
  env: Env,
  revisionId: string,
): Promise<{
  record: RevisionRecord;
  animation: AnimationSpec;
  rig?: CharacterRigSnapshot;
} | null> {
  const row = await env.DB.prepare(
    `SELECT id, character_id, animation_name, source, note, r2_snapshot_key, created_at
     FROM revisions
     WHERE id = ?`,
  )
    .bind(revisionId)
    .first<RevisionRow>();

  if (!row) return null;

  const obj = await getD1Object(env, row.r2_snapshot_key);
  if (!obj) {
    throw new StorageError(
      404,
      `Snapshot object missing in D1 assets: ${row.r2_snapshot_key}`,
    );
  }

  const { animation, rig } = parseRevisionSnapshot(
    JSON.parse(new TextDecoder("utf-8").decode(obj.body)),
  );
  const record: RevisionRecord = {
    id: row.id,
    characterId: row.character_id,
    animationName: row.animation_name,
    source: row.source === "ai" ? "ai" : "human",
    ...(row.note ? { note: row.note } : {}),
    r2SnapshotKey: row.r2_snapshot_key,
    createdAt: row.created_at,
  };

  return { record, animation, ...(rig ? { rig } : {}) };
}

export async function loadRevisionSnapshot(
  env: Env,
  revisionId: string,
): Promise<{
  record: RevisionRecord;
  animation: AnimationSpec;
  rig?: CharacterRigSnapshot;
} | null> {
  return getRevision(env, revisionId);
}

export async function loadRevisionAnimation(
  env: Env,
  revisionId: string,
): Promise<AnimationSpec | null> {
  const rev = await getRevision(env, revisionId);
  return rev ? rev.animation : null;
}

export async function listRevisions(
  env: Env,
  characterId: string,
  animName: string,
): Promise<RevisionRecord[]> {
  const res = await env.DB.prepare(
    `SELECT id, character_id, animation_name, source, note, r2_snapshot_key, created_at
     FROM revisions
     WHERE character_id = ? AND animation_name = ?
     ORDER BY created_at DESC`,
  )
    .bind(characterId, animName)
    .all<RevisionRow>();

  return (res.results ?? []).map((row) => ({
    id: row.id,
    characterId: row.character_id,
    animationName: row.animation_name,
    source: row.source === "ai" ? "ai" : "human",
    ...(row.note ? { note: row.note } : {}),
    r2SnapshotKey: row.r2_snapshot_key,
    createdAt: row.created_at,
  }));
}

export async function restoreRevision(
  env: Env,
  revisionId: string,
): Promise<{
  characterId: string;
  animationName: string;
  animation: AnimationSpec;
} | null> {
  const row = await env.DB.prepare(
    `SELECT id, character_id, animation_name, r2_snapshot_key
     FROM revisions
     WHERE id = ?`,
  )
    .bind(revisionId)
    .first<Pick<RevisionRow, "id" | "character_id" | "animation_name" | "r2_snapshot_key">>();

  if (!row) return null;

  const obj = await getD1Object(env, row.r2_snapshot_key);
  if (!obj) {
    throw new StorageError(
      404,
      `Snapshot object missing in D1 assets: ${row.r2_snapshot_key}`,
    );
  }

  const { animation } = parseRevisionSnapshot(
    JSON.parse(new TextDecoder("utf-8").decode(obj.body)),
  );
  await putAnimation(env, row.character_id, row.animation_name, animation);

  return {
    characterId: row.character_id,
    animationName: row.animation_name,
    animation,
  };
}

async function deleteR2Keys(env: Env, keys: Iterable<string>): Promise<string[]> {
  const unique = Array.from(new Set(keys)).filter((k) => Boolean(k));
  if (unique.length === 0) {
    return [];
  }
  for (const key of unique) {
    await deleteD1Object(env, key);
  }
  return unique;
}

export async function deleteAnimation(
  env: Env,
  characterId: string,
  animName: string,
): Promise<{
  deleted: boolean;
  deletedR2Keys: string[];
  deletedRevisions: number;
}> {
  const animRow = await env.DB.prepare(
    "SELECT r2_key FROM animations WHERE character_id = ? AND name = ?",
  )
    .bind(characterId, animName)
    .first<Pick<AnimationRow, "r2_key">>();

  const revRes = await env.DB.prepare(
    "SELECT r2_snapshot_key FROM revisions WHERE character_id = ? AND animation_name = ?",
  )
    .bind(characterId, animName)
    .all<Pick<RevisionRow, "r2_snapshot_key">>();

  const revRows = revRes.results ?? [];
  if (!animRow && revRows.length === 0) {
    return {
      deleted: false,
      deletedR2Keys: [],
      deletedRevisions: 0,
    };
  }

  const keysToDelete: string[] = [];
  if (animRow?.r2_key) {
    keysToDelete.push(animRow.r2_key);
  }
  for (const rev of revRows) {
    if (rev.r2_snapshot_key) {
      keysToDelete.push(rev.r2_snapshot_key);
    }
  }

  const deletedR2Keys = await deleteR2Keys(env, keysToDelete);

  await env.DB.prepare(
    "DELETE FROM revisions WHERE character_id = ? AND animation_name = ?",
  )
    .bind(characterId, animName)
    .run();

  await env.DB.prepare(
    "DELETE FROM animations WHERE character_id = ? AND name = ?",
  )
    .bind(characterId, animName)
    .run();

  await env.DB.prepare("UPDATE characters SET updated_at = ? WHERE id = ?")
    .bind(new Date().toISOString(), characterId)
    .run();

  return {
    deleted: true,
    deletedR2Keys,
    deletedRevisions: revRows.length,
  };
}

export async function deleteCharacter(
  env: Env,
  characterId: string,
): Promise<{
  deleted: boolean;
  deletedR2Keys: string[];
  deletedAnimations: number;
  deletedRevisions: number;
}> {
  const charRow = await env.DB.prepare(
    "SELECT id, rig_json FROM characters WHERE id = ?",
  )
    .bind(characterId)
    .first<Pick<CharacterRow, "id" | "rig_json">>();

  if (!charRow) {
    return {
      deleted: false,
      deletedR2Keys: [],
      deletedAnimations: 0,
      deletedRevisions: 0,
    };
  }

  const keysToDelete: string[] = [];
  try {
    const parsedRig = JSON.parse(charRow.rig_json) as {
      parts?: Record<string, { r2Key?: string }>;
    };
    for (const part of Object.values(parsedRig.parts ?? {})) {
      if (part?.r2Key) {
        keysToDelete.push(part.r2Key);
      }
    }
  } catch {
    // Ignore malformed rig_json during cleanup.
  }

  const animRes = await env.DB.prepare(
    "SELECT r2_key FROM animations WHERE character_id = ?",
  )
    .bind(characterId)
    .all<Pick<AnimationRow, "r2_key">>();
  const animRows = animRes.results ?? [];
  for (const anim of animRows) {
    if (anim.r2_key) {
      keysToDelete.push(anim.r2_key);
    }
  }

  const revRes = await env.DB.prepare(
    "SELECT r2_snapshot_key FROM revisions WHERE character_id = ?",
  )
    .bind(characterId)
    .all<Pick<RevisionRow, "r2_snapshot_key">>();
  const revRows = revRes.results ?? [];
  for (const rev of revRows) {
    if (rev.r2_snapshot_key) {
      keysToDelete.push(rev.r2_snapshot_key);
    }
  }

  const deletedR2Keys = await deleteR2Keys(env, keysToDelete);

  await env.DB.prepare("DELETE FROM revisions WHERE character_id = ?")
    .bind(characterId)
    .run();

  await env.DB.prepare("DELETE FROM animations WHERE character_id = ?")
    .bind(characterId)
    .run();

  await env.DB.prepare("DELETE FROM characters WHERE id = ?")
    .bind(characterId)
    .run();

  return {
    deleted: true,
    deletedR2Keys,
    deletedAnimations: animRows.length,
    deletedRevisions: revRows.length,
  };
}

export async function putAsset(
  env: Env,
  key: string,
  body: ArrayBuffer | Uint8Array | string,
  contentType?: string,
): Promise<{ key: string; contentType: string; size: number }> {
  const cleanKey = sanitizeSegment(key);
  const resolvedType = contentType || guessMimeType(cleanKey);
  return putD1Object(env, cleanKey, body, resolvedType);
}

const ALLOWED_IMAGE_MIME_EXTENSIONS = new Map<string, string>([
  ["image/png", "png"],
  ["image/webp", "webp"],
  ["image/jpeg", "jpg"],
  ["image/gif", "gif"],
  ["image/svg+xml", "svg"],
]);

export async function attachPartAsset(
  env: Env,
  options: {
    characterId: string;
    partId: string;
    body: ArrayBuffer | Uint8Array;
    contentType?: string;
    filename?: string;
    w?: number;
    h?: number;
    maxBytes?: number;
  },
): Promise<{
  characterId: string;
  partId: string;
  r2Key: string;
  contentType: string;
  size: number;
  part: PartSpec;
}> {
  const { characterId, partId } = options;
  const character = await getCharacter(env, characterId);
  if (!character) {
    throw new StorageError(404, `Character not found: ${characterId}`);
  }

  const existingPart = character.parts?.[partId];
  if (!existingPart) {
    throw new StorageError(404, `Part not found: ${characterId}/${partId}`);
  }

  const bytes = toUint8Array(options.body);
  if (bytes.byteLength === 0) {
    throw new StorageError(400, "Asset payload is empty.");
  }

  if (options.maxBytes !== undefined && bytes.byteLength > options.maxBytes) {
    throw new StorageError(
      413,
      `Asset size (${bytes.byteLength} bytes) exceeds limit (${options.maxBytes} bytes).`,
    );
  }

  const rawContentType = options.contentType?.trim();
  const resolvedContentType = rawContentType
    ? rawContentType.split(";")[0].trim().toLowerCase()
    : guessMimeType(options.filename?.trim() ?? "").toLowerCase();

  const ext = ALLOWED_IMAGE_MIME_EXTENSIONS.get(resolvedContentType);
  if (!ext) {
    throw new StorageError(
      400,
      `Unsupported image contentType: ${resolvedContentType}. Allowed: image/png, image/webp, image/jpeg, image/gif, image/svg+xml.`,
    );
  }

  const filename =
    options.filename?.trim() || `${sanitizeSegment(partId)}.${ext}`;
  const projectId = character.projectId || resolveDefaultProjectId(env);
  const r2Key = partAssetKey(projectId, character.id, filename);

  const stored = await putAsset(env, r2Key, bytes, resolvedContentType);

  const updatedPart: PartSpec = {
    ...existingPart,
    r2Key: stored.key,
    file: filename,
    ...(typeof options.w === "number" &&
    Number.isFinite(options.w) &&
    options.w > 0
      ? { w: options.w }
      : {}),
    ...(typeof options.h === "number" &&
    Number.isFinite(options.h) &&
    options.h > 0
      ? { h: options.h }
      : {}),
  };

  const updatedParts: Record<string, PartSpec> = {
    ...character.parts,
    [partId]: updatedPart,
  };

  const rigOnly = {
    id: character.id,
    projectId,
    name: character.name,
    ...(character.archetypeHint !== undefined
      ? { archetypeHint: character.archetypeHint }
      : {}),
    ...(character.notes !== undefined ? { notes: character.notes } : {}),
    fps: character.fps || 60,
    facing: character.facing || "right",
    parts: updatedParts,
    bones: character.bones ?? [],
    slots: character.slots ?? [],
  };

  const now = new Date().toISOString();
  await env.DB.prepare(
    "UPDATE characters SET rig_json = ?, updated_at = ? WHERE id = ?",
  )
    .bind(JSON.stringify(rigOnly), now, character.id)
    .run();

  const oldR2Key = existingPart.r2Key;
  if (oldR2Key && oldR2Key !== stored.key) {
    const stillReferenced = Object.entries(updatedParts).some(
      ([otherPartId, part]) =>
        otherPartId !== partId && part?.r2Key === oldR2Key,
    );
    if (!stillReferenced) {
      await deleteR2Keys(env, [oldR2Key]);
    }
  }

  return {
    characterId: character.id,
    partId,
    r2Key: stored.key,
    contentType: stored.contentType,
    size: stored.size,
    part: updatedPart,
  };
}

export async function getAsset(
  env: Env,
  key: string,
): Promise<StoredAsset | null> {
  const cleanKey = sanitizeSegment(key);
  const obj = await getD1Object(env, cleanKey);
  if (!obj) return null;

  return {
    key: cleanKey,
    body: obj.body,
    contentType: obj.contentType || guessMimeType(cleanKey),
    size: obj.size,
  };
}
