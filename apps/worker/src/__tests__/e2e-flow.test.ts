import {
  buildExportPayload,
  buildMotionSummary,
  computeWorldBones,
  createZipArchive,
  DEFAULT_TRANSFORM,
  evalBoxesAtFrame,
  evalEventsAtFrame,
  sampleMeshTrack,
  type AnimationSpec,
  type CharacterSpec,
} from "@motion-editor/shared";
import { describe, expect, it } from "vitest";
import worker, { type Env } from "../index";

interface MockProjectRow {
  id: string;
  name: string;
  created_at: string;
  updated_at: string;
}

interface MockCharacterRow {
  id: string;
  project_id: string;
  name: string;
  archetype_hint: string | null;
  rig_json: string;
  updated_at: string;
}

interface MockAnimationRow {
  id: string;
  character_id: string;
  name: string;
  r2_key: string;
  updated_at: string;
}

interface MockRevisionRow {
  id: string;
  character_id: string;
  animation_name: string;
  source: string;
  note: string | null;
  r2_snapshot_key: string;
  created_at: string;
}

function createMockD1(): D1Database {
  const projects = new Map<string, MockProjectRow>();
  const characters = new Map<string, MockCharacterRow>();
  const animations = new Map<string, MockAnimationRow>();
  const revisions = new Map<string, MockRevisionRow>();

  const executeQuery = (sql: string, params: unknown[]) => {
    const norm = sql.replace(/\s+/g, " ").trim();

    if (
      norm.startsWith(
        "SELECT id, name, created_at, updated_at FROM projects WHERE id = ?",
      )
    ) {
      const hit = projects.get(String(params[0]));
      return hit ? [hit] : [];
    }

    if (
      norm.startsWith(
        "INSERT INTO projects (id, name, created_at, updated_at) VALUES",
      )
    ) {
      const [id, name, created_at, updated_at] = params as [
        string,
        string,
        string,
        string,
      ];
      projects.set(id, { id, name, created_at, updated_at });
      return [];
    }

    if (
      norm.startsWith(
        "SELECT id, project_id, name, archetype_hint, updated_at FROM characters ORDER BY updated_at DESC",
      )
    ) {
      return [...characters.values()]
        .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
        .map(({ rig_json: _ignored, ...rest }) => rest);
    }

    if (
      norm.startsWith(
        "SELECT character_id, name FROM animations ORDER BY name ASC",
      )
    ) {
      return [...animations.values()]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((a) => ({ character_id: a.character_id, name: a.name }));
    }

    if (
      norm.startsWith(
        "SELECT id, project_id, name, archetype_hint, rig_json, updated_at FROM characters WHERE id = ?",
      )
    ) {
      const hit = characters.get(String(params[0]));
      return hit ? [hit] : [];
    }

    if (
      norm.startsWith(
        "SELECT name, r2_key FROM animations WHERE character_id = ? ORDER BY name ASC",
      )
    ) {
      const charId = String(params[0]);
      return [...animations.values()]
        .filter((a) => a.character_id === charId)
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((a) => ({ name: a.name, r2_key: a.r2_key }));
    }

    if (norm.startsWith("INSERT INTO characters")) {
      const [id, project_id, name, archetype_hint, rig_json, updated_at] =
        params as [
          string,
          string,
          string,
          string | null,
          string,
          string,
        ];
      characters.set(id, {
        id,
        project_id,
        name,
        archetype_hint,
        rig_json,
        updated_at,
      });
      return [];
    }

    if (norm.startsWith("INSERT INTO animations")) {
      const [id, character_id, name, r2_key, updated_at] = params as [
        string,
        string,
        string,
        string,
        string,
      ];
      animations.set(`${character_id}\0${name}`, {
        id,
        character_id,
        name,
        r2_key,
        updated_at,
      });
      return [];
    }

    if (norm.startsWith("UPDATE characters SET updated_at = ? WHERE id = ?")) {
      const [updated_at, id] = params as [string, string];
      const existing = characters.get(id);
      if (existing) {
        existing.updated_at = updated_at;
      }
      return [];
    }

    if (
      norm.startsWith(
        "SELECT r2_key FROM animations WHERE character_id = ? AND name = ?",
      )
    ) {
      const hit = animations.get(`${String(params[0])}\0${String(params[1])}`);
      return hit ? [{ r2_key: hit.r2_key }] : [];
    }

    if (norm.startsWith("SELECT project_id FROM characters WHERE id = ?")) {
      const hit = characters.get(String(params[0]));
      return hit ? [{ project_id: hit.project_id }] : [];
    }

    if (norm.startsWith("INSERT INTO revisions")) {
      const [
        id,
        character_id,
        animation_name,
        source,
        note,
        r2_snapshot_key,
        created_at,
      ] = params as [
        string,
        string,
        string,
        string,
        string | null,
        string,
        string,
      ];
      revisions.set(id, {
        id,
        character_id,
        animation_name,
        source,
        note,
        r2_snapshot_key,
        created_at,
      });
      return [];
    }

    if (
      norm.startsWith(
        "SELECT id, character_id, animation_name, source, note, r2_snapshot_key, created_at FROM revisions WHERE character_id = ? AND animation_name = ? ORDER BY created_at DESC",
      )
    ) {
      const [character_id, animation_name] = params as [string, string];
      return [...revisions.values()]
        .filter(
          (r) =>
            r.character_id === character_id &&
            r.animation_name === animation_name,
        )
        .sort((a, b) => b.created_at.localeCompare(a.created_at));
    }

    if (
      norm.startsWith(
        "SELECT id, character_id, animation_name, source, note, r2_snapshot_key, created_at FROM revisions WHERE id = ?",
      )
    ) {
      const hit = revisions.get(String(params[0]));
      return hit ? [hit] : [];
    }

    if (
      norm.startsWith(
        "SELECT id, character_id, animation_name, r2_snapshot_key FROM revisions WHERE id = ?",
      )
    ) {
      const hit = revisions.get(String(params[0]));
      return hit
        ? [
            {
              id: hit.id,
              character_id: hit.character_id,
              animation_name: hit.animation_name,
              r2_snapshot_key: hit.r2_snapshot_key,
            },
          ]
        : [];
    }

    if (norm === "SELECT id, rig_json FROM characters WHERE id = ?") {
      const hit = characters.get(String(params[0]));
      return hit ? [{ id: hit.id, rig_json: hit.rig_json }] : [];
    }

    if (norm === "SELECT r2_key FROM animations WHERE character_id = ?") {
      const charId = String(params[0]);
      return [...animations.values()]
        .filter((a) => a.character_id === charId)
        .map((a) => ({ r2_key: a.r2_key }));
    }

    if (
      norm ===
      "SELECT r2_snapshot_key FROM revisions WHERE character_id = ? AND animation_name = ?"
    ) {
      const [character_id, animation_name] = params as [string, string];
      return [...revisions.values()]
        .filter(
          (r) =>
            r.character_id === character_id &&
            r.animation_name === animation_name,
        )
        .map((r) => ({ r2_snapshot_key: r.r2_snapshot_key }));
    }

    if (norm === "SELECT r2_snapshot_key FROM revisions WHERE character_id = ?") {
      const charId = String(params[0]);
      return [...revisions.values()]
        .filter((r) => r.character_id === charId)
        .map((r) => ({ r2_snapshot_key: r.r2_snapshot_key }));
    }

    if (
      norm ===
      "DELETE FROM revisions WHERE character_id = ? AND animation_name = ?"
    ) {
      const [character_id, animation_name] = params as [string, string];
      for (const [key, rev] of revisions.entries()) {
        if (
          rev.character_id === character_id &&
          rev.animation_name === animation_name
        ) {
          revisions.delete(key);
        }
      }
      return [];
    }

    if (norm === "DELETE FROM revisions WHERE character_id = ?") {
      const charId = String(params[0]);
      for (const [key, rev] of revisions.entries()) {
        if (rev.character_id === charId) {
          revisions.delete(key);
        }
      }
      return [];
    }

    if (
      norm === "DELETE FROM animations WHERE character_id = ? AND name = ?"
    ) {
      animations.delete(`${String(params[0])}\0${String(params[1])}`);
      return [];
    }

    if (norm === "DELETE FROM animations WHERE character_id = ?") {
      const charId = String(params[0]);
      for (const [key, anim] of animations.entries()) {
        if (anim.character_id === charId) {
          animations.delete(key);
        }
      }
      return [];
    }

    if (norm === "DELETE FROM characters WHERE id = ?") {
      characters.delete(String(params[0]));
      return [];
    }

    if (norm.startsWith("DELETE FROM revisions WHERE id = ?")) {
      revisions.delete(String(params[0]));
      return [];
    }

    throw new Error(`Mock D1 unsupported query: ${norm}`);
  };

  const makeStatement = (sql: string, bound: unknown[] = []): D1PreparedStatement =>
    ({
      bind: (...params: unknown[]) => makeStatement(sql, params),
      first: async <T = unknown>() => {
        const rows = executeQuery(sql, bound);
        return (rows[0] ?? null) as T | null;
      },
      all: async <T = unknown>() => {
        const rows = executeQuery(sql, bound);
        return {
          results: rows as T[],
          success: true,
          meta: {},
        } as unknown as D1Result<T>;
      },
      run: async () => {
        executeQuery(sql, bound);
        return {
          results: [],
          success: true,
          meta: {},
        } as unknown as D1Result;
      },
    }) as unknown as D1PreparedStatement;

  return {
    prepare: (sql: string) => makeStatement(sql),
  } as unknown as D1Database;
}

interface StoredR2Entry {
  bytes: Uint8Array;
  httpMetadata?: R2HTTPMetadata;
  etag: string;
}

function createMockR2(): R2Bucket {
  const store = new Map<string, StoredR2Entry>();

  const toBytes = async (
    value: ArrayBuffer | ArrayBufferView | string | ReadableStream | Blob | null,
  ): Promise<Uint8Array> => {
    if (value === null) return new Uint8Array(0);
    if (typeof value === "string") return new TextEncoder().encode(value);
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    if (ArrayBuffer.isView(value)) {
      return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    }
    if (value instanceof Blob) {
      return new Uint8Array(await value.arrayBuffer());
    }
    return new Uint8Array(await new Response(value).arrayBuffer());
  };

  return {
    put: async (
      key: string,
      value: ArrayBuffer | ArrayBufferView | string | ReadableStream | Blob | null,
      options?: R2PutOptions,
    ) => {
      const bytes = await toBytes(value);
      const etag = `etag-${bytes.byteLength}`;
      const httpMetadata =
        options?.httpMetadata && !(options.httpMetadata instanceof Headers)
          ? options.httpMetadata
          : undefined;
      store.set(key, { bytes, httpMetadata, etag });
      return {
        key,
        size: bytes.byteLength,
        etag,
        httpEtag: etag,
        httpMetadata,
      } as unknown as R2Object;
    },
    get: async (key: string) => {
      const entry = store.get(key);
      if (!entry) return null;
      const copy = new Uint8Array(entry.bytes);
      return {
        key,
        size: entry.bytes.byteLength,
        etag: entry.etag,
        httpEtag: entry.etag,
        httpMetadata: entry.httpMetadata ?? {},
        arrayBuffer: async () => copy.buffer.slice(0),
        text: async () => new TextDecoder("utf-8").decode(copy),
        json: async <T = unknown>() =>
          JSON.parse(new TextDecoder("utf-8").decode(copy)) as T,
      } as unknown as R2ObjectBody;
    },
    delete: async (keys: string | string[]) => {
      const keyList = Array.isArray(keys) ? keys : [keys];
      for (const k of keyList) {
        store.delete(k);
      }
    },
  } as unknown as R2Bucket;
}

function createTestEnv(): Env {
  return {
    DB: createMockD1(),
    BUCKET: createMockR2(),
    DEFAULT_PROJECT_ID: "proj_m4_e2e",
  };
}

const mockCtx = {
  waitUntil: () => {},
  passThroughOnException: () => {},
} as unknown as ExecutionContext;

async function callWorker(
  env: Env,
  path: string,
  init?: RequestInit,
): Promise<Response> {
  const req = new Request(`https://worker.test${path}`, init);
  return worker.fetch(req, env, mockCtx);
}

async function callMcpTool(
  env: Env,
  name: string,
  args: Record<string, unknown>,
): Promise<{
  content: Array<{ type: string; text: string }>;
  structuredContent: Record<string, unknown>;
  isError?: boolean;
}> {
  const res = await callWorker(env, "/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: name,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  expect(res.status).toBe(200);
  const json = (await res.json()) as {
    result: {
      content: Array<{ type: string; text: string }>;
      structuredContent: Record<string, unknown>;
      isError?: boolean;
    };
  };
  expect(json.result.isError).not.toBe(true);
  expect(json.result.content[0].type).toBe("text");
  return json.result;
}

function createSkyWyvernFixture(): {
  character: CharacterSpec;
  coreSvg: string;
  wingSvg: string;
  tailSvg: string;
} {
  const initialDiveAttack: AnimationSpec = {
    durationFrames: 40,
    loop: false,
    phases: [],
    boneTracks: {
      wing_r: [{ frame: 0, x: 12, y: 18, rot: -10, sx: 1, sy: 1, ease: "linear" }],
    },
    meshTracks: {},
    slotOrderTracks: {},
    boxes: [],
    events: [],
  };

  const character: CharacterSpec = {
    id: "sky_wyvern",
    name: "Sky Wyvern",
    archetypeHint: "wyvern_boss",
    notes: "Aerial dragon boss with unknown custom bone roles",
    fps: 60,
    facing: "right",
    parts: {
      core_body: {
        id: "core_body",
        name: "Wyvern Core",
        file: "parts/core_body.svg",
        w: 128,
        h: 96,
        pivotX: 0.5,
        pivotY: 0.5,
        meshCols: 4,
        meshRows: 4,
      },
      wing_membrane: {
        id: "wing_membrane",
        name: "Wing Membrane",
        file: "parts/wing_membrane.svg",
        w: 160,
        h: 112,
        pivotX: 0.15,
        pivotY: 0.5,
        meshCols: 4,
        meshRows: 4,
      },
      tail_blade: {
        id: "tail_blade",
        name: "Tail Blade",
        file: "parts/tail_blade.svg",
        w: 96,
        h: 48,
        pivotX: 0.1,
        pivotY: 0.5,
        meshCols: 4,
        meshRows: 4,
      },
    },
    bones: [
      {
        id: "core_root",
        role: "core",
        parentId: null,
        length: 0,
        notes: "Aerial torso anchor",
        bindPose: { ...DEFAULT_TRANSFORM },
      },
      {
        id: "wing_r",
        role: "wing",
        parentId: "core_root",
        length: 80,
        notes: "Right dive wing",
        bindPose: { x: 12, y: 18, rot: -10, sx: 1, sy: 1 },
      },
      {
        id: "tail_tip",
        role: "tail",
        parentId: "core_root",
        length: 64,
        notes: "Whip tail",
        bindPose: { x: -42, y: -6, rot: 15, sx: 1, sy: 1 },
      },
    ],
    slots: [
      {
        id: "slot_tail",
        boneId: "tail_tip",
        partId: "tail_blade",
        zOrder: 5,
        visible: true,
        tags: ["tail"],
      },
      {
        id: "slot_core",
        boneId: "core_root",
        partId: "core_body",
        zOrder: 10,
        visible: true,
        tags: ["core"],
      },
      {
        id: "slot_wing",
        boneId: "wing_r",
        partId: "wing_membrane",
        zOrder: 20,
        visible: true,
        tags: ["wing", "attack"],
      },
    ],
    animations: {
      dive_attack: initialDiveAttack,
    },
  };

  return {
    character,
    coreSvg: '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="96"><ellipse cx="64" cy="48" rx="56" ry="38"/></svg>',
    wingSvg: '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="112"><polygon points="0,56 150,12 120,104"/></svg>',
    tailSvg: '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="48"><polygon points="0,24 90,8 80,40"/></svg>',
  };
}

describe("M4 end-to-end integration flow", () => {
  it("runs ZIP import -> MCP AI edits -> editor adjustment -> shared evaluation -> export/summary -> snapshot restore", async () => {
    const env = createTestEnv();
    const { character, coreSvg, wingSvg, tailSvg } = createSkyWyvernFixture();

    // 1. Create ZIP archive for unknown/dragon character (sky_wyvern with roles core/wing/tail)
    const zipBytes = createZipArchive([
      { path: "character.json", data: JSON.stringify(character) },
      { path: "parts/core_body.svg", data: coreSvg },
      { path: "parts/wing_membrane.svg", data: wingSvg },
      { path: "parts/tail_blade.svg", data: tailSvg },
    ]);

    // 2. Import ZIP via POST /api/characters/import-zip and verify SVG assets via GET /api/assets/...
    const formData = new FormData();
    formData.append(
      "file",
      new Blob([new Uint8Array(zipBytes)], { type: "application/zip" }),
      "sky_wyvern.zip",
    );
    const importRes = await callWorker(env, "/api/characters/import-zip", {
      method: "POST",
      body: formData,
    });
    expect(importRes.status).toBe(201);
    const importJson = (await importRes.json()) as {
      character: CharacterSpec;
      uploadedAssets: Array<{ partId: string; r2Key: string; contentType: string }>;
      warnings: string[];
    };
    expect(importJson.warnings).toEqual([]);
    expect(importJson.character.id).toBe("sky_wyvern");
    expect(importJson.uploadedAssets).toHaveLength(3);

    const wingR2Key = importJson.character.parts.wing_membrane.r2Key;
    expect(wingR2Key).toBe(
      "projects/proj_m4_e2e/characters/sky_wyvern/parts/wing_membrane.svg",
    );
    const wingAssetRes = await callWorker(env, `/api/assets/${wingR2Key}`);
    expect(wingAssetRes.status).toBe(200);
    expect(wingAssetRes.headers.get("Content-Type")).toBe("image/svg+xml");
    expect(await wingAssetRes.text()).toBe(wingSvg);

    const tailAssetRes = await callWorker(
      env,
      `/api/assets/${importJson.character.parts.tail_blade.r2Key}`,
    );
    expect(tailAssetRes.status).toBe(200);
    expect(tailAssetRes.headers.get("Content-Type")).toBe("image/svg+xml");
    expect(await tailAssetRes.text()).toBe(tailSvg);

    // 3. External AI (/mcp) workflow
    const listChars = await callMcpTool(env, "list_characters", {});
    const listed = listChars.structuredContent.characters as Array<{
      id: string;
      archetypeHint?: string;
      animationNames: string[];
    }>;
    const wyvernEntry = listed.find((c) => c.id === "sky_wyvern");
    expect(wyvernEntry).toBeDefined();
    expect(wyvernEntry?.archetypeHint).toBe("wyvern_boss");
    expect(wyvernEntry?.animationNames).toContain("dive_attack");

    const rigResult = await callMcpTool(env, "get_character_rig", {
      characterId: "sky_wyvern",
    });
    const rigBones = rigResult.structuredContent.bones as Array<{
      id: string;
      role: string;
    }>;
    const rigSlots = rigResult.structuredContent.slots as Array<{ id: string }>;
    const rigParts = rigResult.structuredContent.parts as Record<string, unknown>;
    expect(rigBones.map((b) => b.role)).toEqual(["core", "wing", "tail"]);
    expect(rigSlots.map((s) => s.id)).toEqual([
      "slot_tail",
      "slot_core",
      "slot_wing",
    ]);
    expect(Object.keys(rigParts)).toEqual([
      "core_body",
      "wing_membrane",
      "tail_blade",
    ]);

    const snapshotResult = await callMcpTool(env, "create_snapshot", {
      characterId: "sky_wyvern",
      animationName: "dive_attack",
      source: "ai",
      note: "AI翼攻撃モーション生成前",
    });
    const revisionId = snapshotResult.structuredContent.revisionId as string;
    expect(typeof revisionId).toBe("string");
    expect(revisionId.length).toBeGreaterThan(0);

    const boneUpsert = await callMcpTool(env, "upsert_bone_keyframes", {
      characterId: "sky_wyvern",
      animationName: "dive_attack",
      keyframes: [
        { boneId: "core_root", frame: 0, x: 0, y: 0, rot: 0 },
        { boneId: "core_root", frame: 12, x: 20, y: -12, rot: 10, ease: "cubic-out" },
        { boneId: "wing_r", frame: 0, rot: -65, ease: "cubic-in" },
        { boneId: "wing_r", frame: 12, rot: 55, ease: "cubic-out" },
        { boneId: "tail_tip", frame: 12, rot: -30, ease: "linear" },
        { boneId: "nonexistent_arm", frame: 12, rot: 90 },
      ],
    });
    expect(boneUpsert.structuredContent.updatedCount).toBe(5);
    expect(boneUpsert.structuredContent.skippedCount).toBe(1);
    const boneWarnings = boneUpsert.structuredContent.warnings as string[];
    expect(boneWarnings).toHaveLength(1);
    expect(boneWarnings[0]).toContain("nonexistent_arm");
    const updatedBoneTracks = boneUpsert.structuredContent.boneTracks as Record<
      string,
      Array<{ frame: number; rot: number; _aiEdited?: boolean }>
    >;
    expect(updatedBoneTracks.wing_r.every((k) => k._aiEdited === true)).toBe(true);

    const meshUpsert = await callMcpTool(env, "upsert_mesh_keyframes", {
      characterId: "sky_wyvern",
      animationName: "dive_attack",
      keyframes: [
        {
          slotId: "slot_wing",
          frame: 0,
          ease: "linear",
          offsets: [{ c: 3, r: 0, dx: 0, dy: 0 }],
        },
        {
          slotId: "slot_wing",
          frame: 12,
          ease: "linear",
          offsets: [
            { c: 3, r: 0, dx: 24, dy: -18 },
            { c: 3, r: 3, dx: 16, dy: 20 },
          ],
        },
      ],
    });
    expect(meshUpsert.structuredContent.updatedCount).toBe(2);
    const updatedMeshTracks = meshUpsert.structuredContent.meshTracks as Record<
      string,
      Array<{ frame: number; _aiEdited?: boolean }>
    >;
    expect(updatedMeshTracks.slot_wing.every((k) => k._aiEdited === true)).toBe(
      true,
    );

    await callMcpTool(env, "set_attack_window", {
      characterId: "sky_wyvern",
      animationName: "dive_attack",
      durationFrames: 40,
      loop: false,
      phases: [
        { name: "anticipation", label: "溜め", startFrame: 0, endFrame: 11 },
        { name: "active", label: "発生", startFrame: 12, endFrame: 21 },
        { name: "recovery", label: "硬直", startFrame: 22, endFrame: 39 },
      ],
      hitbox: {
        id: "hitbox_dive_wing",
        boneId: "wing_r",
        startFrame: 12,
        endFrame: 21,
        x: 24,
        y: -16,
        w: 110,
        h: 72,
        payload: { damage: 35, knockbackX: 16, hitstopFrames: 5 },
      },
      events: [
        { frame: 12, name: "play_se", params: { cue: "wyvern_wing_dive" } },
        { frame: 14, name: "spawn_vfx", params: { id: "wind_slash" } },
      ],
    });

    // 4. Simulate human editor adjustments via REST GET -> edit -> PUT
    const getAnimRes = await callWorker(
      env,
      "/api/characters/sky_wyvern/animations/dive_attack",
    );
    expect(getAnimRes.status).toBe(200);
    const { animation: aiEditedAnim } = (await getAnimRes.json()) as {
      animation: AnimationSpec;
    };

    const humanTweakedAnim: AnimationSpec = {
      ...aiEditedAnim,
      boneTracks: {
        ...aiEditedAnim.boneTracks,
        wing_r: [
          ...aiEditedAnim.boneTracks.wing_r.map((k) =>
            k.frame === 12 ? { ...k, frame: 14, rot: 60, _aiEdited: false } : k,
          ),
        ],
      },
      events: [
        ...aiEditedAnim.events,
        {
          frame: 18,
          name: "spawn_vfx",
          params: { id: "dive_shockwave", cameraShake: true },
        },
      ],
    };

    const putAnimRes = await callWorker(
      env,
      "/api/characters/sky_wyvern/animations/dive_attack",
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(humanTweakedAnim),
      },
    );
    expect(putAnimRes.status).toBe(200);

    const getSavedCharRes = await callWorker(env, "/api/characters/sky_wyvern");
    expect(getSavedCharRes.status).toBe(200);
    const { character: savedChar } = (await getSavedCharRes.json()) as {
      character: CharacterSpec;
    };
    const savedAnim = savedChar.animations.dive_attack;
    expect(savedAnim).toBeDefined();

    // Evaluate with @motion-editor/shared
    const worldAt14 = computeWorldBones(savedChar, savedAnim, 14);
    const rootWorld = worldAt14.world.get("core_root");
    const wingWorld = worldAt14.world.get("wing_r");
    expect(rootWorld).toBeDefined();
    expect(wingWorld).toBeDefined();
    expect(rootWorld?.x).toBeCloseTo(20, 5);
    expect(rootWorld?.y).toBeCloseTo(-12, 5);
    expect(rootWorld?.rot).toBeCloseTo(10, 5);
    expect(wingWorld?.rot).toBeCloseTo(70, 5); // parent 10 + local 60

    const meshAt6 = sampleMeshTrack(savedAnim.meshTracks.slot_wing, 6, 4, 4);
    expect(meshAt6).toHaveLength(16);
    const topRightAt6 = meshAt6.find((v) => v.c === 3 && v.r === 0);
    expect(topRightAt6?.dx).toBeCloseTo(12, 5);
    expect(topRightAt6?.dy).toBeCloseTo(-9, 5);

    expect(evalBoxesAtFrame(savedAnim, 11)).toHaveLength(0);
    const boxesAt14 = evalBoxesAtFrame(savedAnim, 14);
    expect(boxesAt14).toHaveLength(1);
    expect(boxesAt14[0].id).toBe("hitbox_dive_wing");
    expect(boxesAt14[0].payload).toEqual({
      damage: 35,
      knockbackX: 16,
      hitstopFrames: 5,
    });
    expect(evalBoxesAtFrame(savedAnim, 22)).toHaveLength(0);

    expect(evalEventsAtFrame(savedAnim, 12).map((e) => e.name)).toEqual([
      "play_se",
    ]);
    expect(evalEventsAtFrame(savedAnim, 14)[0].params).toEqual({
      id: "wind_slash",
    });
    expect(evalEventsAtFrame(savedAnim, 18)[0].params).toEqual({
      id: "dive_shockwave",
      cameraShake: true,
    });

    // 5. Verify built-in AI export payload & Markdown summary
    const exportPayload = buildExportPayload(savedChar, "dive_attack", savedAnim);
    expect(exportPayload.format).toBe("keshin-action-2d-v1");
    expect(exportPayload.character.id).toBe("sky_wyvern");
    expect(exportPayload.animationName).toBe("dive_attack");
    expect(exportPayload.animation.phases).toHaveLength(3);
    expect(exportPayload.animation.boxes).toHaveLength(1);
    expect(exportPayload.animation.events).toHaveLength(3);

    const summary = buildMotionSummary(savedChar, "dive_attack", savedAnim);
    expect(summary).toContain("sky_wyvern");
    expect(summary).toContain("wyvern_boss");
    expect(summary).toContain("anticipation");
    expect(summary).toContain("active");
    expect(summary).toContain("recovery");
    expect(summary).toContain("12F - 21F");
    expect(summary).toContain("hitbox_dive_wing");
    expect(summary).toContain("active keys @ [12F]");
    expect(summary).toContain('"damage":35');
    expect(summary).toContain('"hitstopFrames":5');
    expect(summary).toContain("12F: play_se");
    expect(summary).toContain("14F: spawn_vfx");
    expect(summary).toContain("18F: spawn_vfx");

    // 6. Verify snapshot restore reverts back to pre-AI-edit state
    const restoreRes = await callWorker(
      env,
      `/api/revisions/${revisionId}/restore`,
      { method: "POST" },
    );
    expect(restoreRes.status).toBe(200);
    const restoredJson = (await restoreRes.json()) as {
      animation: AnimationSpec;
    };
    expect(restoredJson.animation.phases).toEqual([]);
    expect(restoredJson.animation.boxes).toEqual([]);
    expect(restoredJson.animation.events).toEqual([]);
    expect(restoredJson.animation.meshTracks).toEqual({});
    expect(restoredJson.animation.boneTracks.core_root).toBeUndefined();
    expect(restoredJson.animation.boneTracks.wing_r).toHaveLength(1);
    expect(restoredJson.animation.boneTracks.wing_r[0].rot).toBe(-10);
    expect(restoredJson.animation.boneTracks.wing_r[0]._aiEdited).toBeUndefined();

    const afterRestoreGet = await callWorker(
      env,
      "/api/characters/sky_wyvern/animations/dive_attack",
    );
    expect(afterRestoreGet.status).toBe(200);
    const afterRestoreJson = (await afterRestoreGet.json()) as {
      animation: AnimationSpec;
    };
    expect(afterRestoreJson.animation.boneTracks.wing_r[0].rot).toBe(-10);
    expect(afterRestoreJson.animation.events).toEqual([]);
  });
});
