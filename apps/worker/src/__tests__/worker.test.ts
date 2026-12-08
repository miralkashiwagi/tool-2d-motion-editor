import {
  createEmptyAnimation,
  createZipArchive,
  DEFAULT_TRANSFORM,
  evalBoxesAtFrame,
  evalEventsAtFrame,
  type AnimationSpec,
  type CharacterSpec,
  type RigDiffResult,
  type SyncChangeEvent,
  type SyncServerMessage,
} from "@motion-editor/shared";
import { describe, expect, it } from "vitest";
import worker, { SyncHub, type Env } from "../index";
import {
  getAsset,
  loadRevisionAnimation,
  loadRevisionSnapshot,
  MAX_D1_ASSET_BYTES,
  putAsset,
} from "../storage";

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

interface MockAssetRow {
  key: string;
  content_type: string;
  body: Uint8Array;
  size: number;
  updated_at: string;
}

function createMockD1(options?: {
  returnBlobAsNumberArray?: boolean;
}): D1Database {
  const projects = new Map<string, MockProjectRow>();
  const characters = new Map<string, MockCharacterRow>();
  const animations = new Map<string, MockAnimationRow>();
  const revisions = new Map<string, MockRevisionRow>();
  const assets = new Map<string, MockAssetRow>();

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
      norm === "UPDATE characters SET rig_json = ?, updated_at = ? WHERE id = ?"
    ) {
      const [rig_json, updated_at, id] = params as [string, string, string];
      const existing = characters.get(id);
      if (existing) {
        existing.rig_json = rig_json;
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

    if (norm.startsWith("INSERT INTO assets")) {
      const [key, content_type, rawBody, size, updated_at] = params as [
        string,
        string,
        ArrayBuffer | Uint8Array | number[],
        number,
        string,
      ];
      const bytes =
        rawBody instanceof Uint8Array
          ? new Uint8Array(rawBody)
          : rawBody instanceof ArrayBuffer
            ? new Uint8Array(rawBody)
            : new Uint8Array(rawBody);
      assets.set(key, {
        key,
        content_type,
        body: bytes,
        size,
        updated_at,
      });
      return [];
    }

    if (
      norm ===
      "SELECT key, content_type, body, size, updated_at FROM assets WHERE key = ?"
    ) {
      const hit = assets.get(String(params[0]));
      if (!hit) return [];
      return [
        {
          key: hit.key,
          content_type: hit.content_type,
          body: options?.returnBlobAsNumberArray
            ? Array.from(hit.body)
            : hit.body.slice().buffer,
          size: hit.size,
          updated_at: hit.updated_at,
        },
      ];
    }

    if (norm === "DELETE FROM assets WHERE key = ?") {
      assets.delete(String(params[0]));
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

function createTestEnv(): Env {
  return {
    DB: createMockD1(),
    DEFAULT_PROJECT_ID: "proj_test",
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

function createSampleDragon(): CharacterSpec {
  return {
    id: "enemy_dragon",
    name: "Crimson Wyvern",
    archetypeHint: "dragon_wyvern",
    notes: "Winged boss with tail sweep",
    fps: 60,
    facing: "right",
    parts: {
      body: {
        id: "body",
        name: "Dragon Body",
        file: "parts/dragon_body.svg",
        w: 120,
        h: 90,
        pivotX: 0.5,
        pivotY: 0.5,
        meshCols: 4,
        meshRows: 4,
      },
      wing_front: {
        id: "wing_front",
        name: "Front Wing",
        file: "parts/dragon_wing_front.svg",
        w: 140,
        h: 100,
        pivotX: 0.2,
        pivotY: 0.5,
        meshCols: 4,
        meshRows: 4,
      },
    },
    bones: [
      {
        id: "root",
        role: "root",
        parentId: null,
        length: 0,
        bindPose: { ...DEFAULT_TRANSFORM },
      },
      {
        id: "wing",
        role: "wing",
        parentId: "root",
        length: 70,
        notes: "Main flapping wing",
        bindPose: { x: 10, y: 20, rot: -15, sx: 1, sy: 1 },
      },
    ],
    slots: [
      {
        id: "slot_body",
        boneId: "root",
        partId: "body",
        zOrder: 10,
        visible: true,
      },
      {
        id: "slot_wing",
        boneId: "wing",
        partId: "wing_front",
        zOrder: 20,
        visible: true,
        tags: ["wing", "front"],
      },
    ],
    animations: {
      idle: createEmptyAnimation(40, true),
    },
  };
}

describe("apps/worker REST API, ZIP import, and remote MCP", () => {
  it("responds to GET /health and CORS OPTIONS", async () => {
    const env = createTestEnv();
    const healthRes = await callWorker(env, "/health");
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get("Access-Control-Allow-Origin")).toBe("*");
    const healthJson = (await healthRes.json()) as { ok: boolean };
    expect(healthJson.ok).toBe(true);

    const optRes = await callWorker(env, "/api/characters", {
      method: "OPTIONS",
    });
    expect(optRes.status).toBe(204);
    expect(optRes.headers.get("Access-Control-Allow-Methods")).toContain("PUT");
  });

  it("supports character CRUD, animation PUT/GET, and snapshots/restore", async () => {
    const env = createTestEnv();
    const dragon = createSampleDragon();

    const createRes = await callWorker(env, "/api/characters", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(dragon),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { character: CharacterSpec };
    expect(created.character.id).toBe("enemy_dragon");
    expect(created.character.projectId).toBe("proj_test");

    const listRes = await callWorker(env, "/api/characters");
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      characters: Array<{ id: string; animationNames: string[] }>;
    };
    expect(listBody.characters).toHaveLength(1);
    expect(listBody.characters[0].animationNames).toEqual(["idle"]);

    const getRes = await callWorker(env, "/api/characters/enemy_dragon");
    expect(getRes.status).toBe(200);
    const fetched = (await getRes.json()) as { character: CharacterSpec };
    expect(fetched.character.bones).toHaveLength(2);
    expect(fetched.character.animations.idle.durationFrames).toBe(40);

    const updatedRig: CharacterSpec = {
      ...fetched.character,
      notes: "Updated wyvern notes",
      animations: {},
    };
    const putCharRes = await callWorker(env, "/api/characters/enemy_dragon", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(updatedRig),
    });
    expect(putCharRes.status).toBe(200);
    const putCharJson = (await putCharRes.json()) as {
      character: CharacterSpec;
    };
    expect(putCharJson.character.notes).toBe("Updated wyvern notes");
    expect(putCharJson.character.animations.idle).toBeDefined();

    const attackAnim: AnimationSpec = {
      durationFrames: 30,
      loop: false,
      phases: [
        { name: "anticipation", label: "溜め", startFrame: 0, endFrame: 9 },
        { name: "active", label: "発生", startFrame: 10, endFrame: 16 },
        { name: "recovery", label: "硬直", startFrame: 17, endFrame: 29 },
      ],
      boneTracks: {
        wing: [{ frame: 0, x: 10, y: 20, rot: -45, sx: 1, sy: 1 }],
      },
      meshTracks: {},
      slotOrderTracks: {},
      boxes: [],
      events: [],
    };
    const putAnimRes = await callWorker(
      env,
      "/api/characters/enemy_dragon/animations/attack",
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(attackAnim),
      },
    );
    expect(putAnimRes.status).toBe(200);

    const getAnimRes = await callWorker(
      env,
      "/api/characters/enemy_dragon/animations/attack",
    );
    expect(getAnimRes.status).toBe(200);
    const getAnimJson = (await getAnimRes.json()) as {
      animation: AnimationSpec;
    };
    expect(getAnimJson.animation.boneTracks.wing[0].rot).toBe(-45);

    const snapRes = await callWorker(
      env,
      "/api/characters/enemy_dragon/animations/attack/snapshots",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: "human", note: "Before AI edit" }),
      },
    );
    expect(snapRes.status).toBe(201);
    const snapJson = (await snapRes.json()) as {
      revisionId: string;
      r2SnapshotKey: string;
    };
    expect(snapJson.revisionId).toBeTruthy();

    const editedAnim: AnimationSpec = {
      ...attackAnim,
      boneTracks: {
        wing: [{ frame: 0, x: 10, y: 20, rot: 90, sx: 1, sy: 1 }],
      },
    };
    await callWorker(env, "/api/characters/enemy_dragon/animations/attack", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(editedAnim),
    });

    const revListRes = await callWorker(
      env,
      "/api/characters/enemy_dragon/animations/attack/revisions",
    );
    expect(revListRes.status).toBe(200);
    const revListJson = (await revListRes.json()) as {
      revisions: Array<{ id: string; note?: string; source: string }>;
    };
    expect(revListJson.revisions).toHaveLength(1);
    expect(revListJson.revisions[0].id).toBe(snapJson.revisionId);
    expect(revListJson.revisions[0].note).toBe("Before AI edit");

    const restoreRes = await callWorker(
      env,
      `/api/revisions/${snapJson.revisionId}/restore`,
      { method: "POST" },
    );
    expect(restoreRes.status).toBe(200);
    const restored = (await restoreRes.json()) as { animation: AnimationSpec };
    expect(restored.animation.boneTracks.wing[0].rot).toBe(-45);

    const afterRestoreRes = await callWorker(
      env,
      "/api/characters/enemy_dragon/animations/attack",
    );
    const afterRestoreJson = (await afterRestoreRes.json()) as {
      animation: AnimationSpec;
    };
    expect(afterRestoreJson.animation.boneTracks.wing[0].rot).toBe(-45);
  });

  it("uploads and retrieves assets via /api/assets", async () => {
    const env = createTestEnv();
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"></svg>';
    const key = "projects/proj_test/characters/slime/parts/slime_core.svg";

    const uploadRes = await callWorker(env, "/api/assets", {
      method: "POST",
      headers: {
        "Content-Type": "image/svg+xml",
        "x-asset-key": key,
      },
      body: svg,
    });
    expect(uploadRes.status).toBe(201);
    const uploadJson = (await uploadRes.json()) as {
      key: string;
      contentType: string;
    };
    expect(uploadJson.key).toBe(key);

    const fetchRes = await callWorker(env, `/api/assets/${key}`);
    expect(fetchRes.status).toBe(200);
    expect(fetchRes.headers.get("Content-Type")).toBe("image/svg+xml");
    expect(await fetchRes.text()).toBe(svg);

    const encodedRes = await callWorker(
      env,
      `/api/assets/${encodeURIComponent(key)}`,
    );
    expect(encodedRes.status).toBe(200);
    expect(await encodedRes.text()).toBe(svg);

    const formData = new FormData();
    formData.append(
      "file",
      new Blob([svg], { type: "image/svg+xml" }),
      "tentacle.svg",
    );
    formData.append("characterId", "mimic");
    const mpRes = await callWorker(env, "/api/assets", {
      method: "POST",
      body: formData,
    });
    expect(mpRes.status).toBe(201);
    const mpJson = (await mpRes.json()) as { key: string };
    expect(mpJson.key).toBe(
      "projects/proj_test/characters/mimic/parts/tentacle.svg",
    );
    const mpGet = await callWorker(env, `/api/assets/${mpJson.key}`);
    expect(mpGet.status).toBe(200);
    expect(await mpGet.text()).toBe(svg);
  });

  it("imports a character ZIP archive, uploads part assets to R2, and serves them", async () => {
    const env = createTestEnv();
    const dragon = createSampleDragon();
    const bodySvg = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="120" height="90"/></svg>';
    const wingSvg = '<svg xmlns="http://www.w3.org/2000/svg"><polygon points="0,0 140,40 20,100"/></svg>';

    const zipBytes = createZipArchive([
      { path: "character.json", data: JSON.stringify(dragon) },
      { path: "parts/dragon_body.svg", data: bodySvg },
      { path: "parts/dragon_wing_front.svg", data: wingSvg },
    ]);

    const formData = new FormData();
    formData.append(
      "file",
      new Blob([new Uint8Array(zipBytes)], { type: "application/zip" }),
      "enemy_dragon.zip",
    );

    const importRes = await callWorker(env, "/api/characters/import-zip", {
      method: "POST",
      body: formData,
    });
    expect(importRes.status).toBe(201);

    const importJson = (await importRes.json()) as {
      character: CharacterSpec;
      uploadedAssets: Array<{ partId: string; r2Key: string }>;
      warnings: string[];
    };
    expect(importJson.warnings).toEqual([]);
    expect(importJson.uploadedAssets).toHaveLength(2);

    const wingR2Key = importJson.character.parts.wing_front.r2Key;
    expect(wingR2Key).toBe(
      "projects/proj_test/characters/enemy_dragon/parts/dragon_wing_front.svg",
    );

    const assetRes = await callWorker(env, `/api/assets/${wingR2Key}`);
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers.get("Content-Type")).toBe("image/svg+xml");
    expect(await assetRes.text()).toBe(wingSvg);

    // Also verify raw binary ZIP import with { character, animationName, animation } wrapper and missing part warning
    const slime: CharacterSpec = {
      id: "enemy_slime",
      name: "Acid Slime",
      archetypeHint: "slime",
      fps: 60,
      facing: "right",
      parts: {
        body: {
          id: "body",
          name: "Slime Body",
          w: 64,
          h: 48,
          pivotX: 0.5,
          pivotY: 0.8,
          meshCols: 4,
          meshRows: 4,
        },
        missing_part: {
          id: "missing_part",
          name: "Missing Part",
          file: "parts/missing.png",
          w: 16,
          h: 16,
          pivotX: 0.5,
          pivotY: 0.5,
          meshCols: 4,
          meshRows: 4,
        },
      },
      bones: [
        {
          id: "root",
          role: "core",
          parentId: null,
          length: 0,
          bindPose: { ...DEFAULT_TRANSFORM },
        },
      ],
      slots: [
        {
          id: "slot_body",
          boneId: "root",
          partId: "body",
          zOrder: 1,
          visible: true,
        },
      ],
      animations: {},
    };
    const wrapperZip = createZipArchive([
      {
        path: "slime_pack/character.json",
        data: JSON.stringify({
          character: slime,
          animationName: "bounce",
          animation: createEmptyAnimation(24, true),
        }),
      },
      {
        path: "slime_pack/parts/body.png",
        data: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
      },
    ]);

    const rawImportRes = await callWorker(
      env,
      "/api/characters/import-zip?projectId=proj_custom",
      {
        method: "POST",
        headers: { "Content-Type": "application/zip" },
        body: new Uint8Array(wrapperZip),
      },
    );
    expect(rawImportRes.status).toBe(201);
    const rawImportJson = (await rawImportRes.json()) as {
      character: CharacterSpec;
      uploadedAssets: Array<{ partId: string; r2Key: string; contentType: string }>;
      warnings: string[];
    };
    expect(rawImportJson.character.projectId).toBe("proj_custom");
    expect(rawImportJson.character.animations.bounce.durationFrames).toBe(24);
    expect(rawImportJson.uploadedAssets).toHaveLength(1);
    expect(rawImportJson.uploadedAssets[0].contentType).toBe("image/png");
    expect(rawImportJson.uploadedAssets[0].r2Key).toBe(
      "projects/proj_custom/characters/enemy_slime/parts/body.png",
    );
    expect(rawImportJson.warnings).toHaveLength(1);
    expect(rawImportJson.warnings[0]).toContain("missing_part");
  });

  it("handles MCP JSON-RPC initialize, tools/list, and all 7 MCP tools", async () => {
    const env = createTestEnv();
    const dragon = createSampleDragon();
    await callWorker(env, "/api/characters", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(dragon),
    });

    const mcpCall = async (method: string, params?: unknown, id: number | null = 1) => {
      const res = await callWorker(env, "/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          ...(id !== null ? { id } : {}),
          method,
          ...(params !== undefined ? { params } : {}),
        }),
      });
      return res;
    };

    const initRes = await mcpCall("initialize", {
      protocolVersion: "2024-11-05",
      clientInfo: { name: "test-client", version: "1.0.0" },
    });
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as {
      result: {
        serverInfo: { name: string };
        capabilities: { tools: object; resources?: object; prompts?: object };
        instructions?: string;
      };
    };
    expect(initJson.result.serverInfo.name).toBe("tool-2d-motion-editor-mcp");
    expect(initJson.result.capabilities).toEqual({
      tools: {},
      resources: {},
      prompts: {},
    });
    expect(initJson.result.instructions).toContain("y-up");
    expect(initJson.result.instructions).toContain("deg");
    expect(initJson.result.instructions).toContain("ABSOLUTE");
    expect(initJson.result.instructions).toContain("get_schema_guide");
    expect(initJson.result.instructions).toContain("get_image_creation_guide");
    expect(initJson.result.instructions).toContain("get_motion_craft_guide");
    expect(initJson.result.instructions).toContain("motion-editor://guides/motion-craft");

    const notifRes = await mcpCall("notifications/initialized", {}, null);
    expect(notifRes.status).toBe(202);

    const listToolsRes = await mcpCall("tools/list");
    const listToolsJson = (await listToolsRes.json()) as {
      result: {
        tools: Array<{
          name: string;
          inputSchema: Record<string, unknown>;
        }>;
      };
    };
    const toolNames = listToolsJson.result.tools.map((t) => t.name);
    expect(toolNames).toEqual([
      "list_characters",
      "get_schema_guide",
      "get_image_creation_guide",
      "get_motion_craft_guide",
      "upsert_character",
      "get_character_rig",
      "get_animation",
      "create_snapshot",
      "apply_motion_ops",
      "inspect_motion_frame",
      "analyze_motion",
      "list_revisions",
      "get_motion_diff",
      "get_export_payload",
      "upload_part_asset",
    ]);

    const upsertTool = listToolsJson.result.tools.find(
      (t) => t.name === "upsert_character",
    );
    const animSchema = (
      (upsertTool?.inputSchema.properties as Record<string, unknown>)
        ?.animations as {
        additionalProperties?: {
          properties?: Record<string, unknown>;
        };
      }
    )?.additionalProperties?.properties;
    expect(animSchema).toBeDefined();
    expect(Object.keys(animSchema ?? {})).toEqual(
      expect.arrayContaining([
        "durationFrames",
        "loop",
        "phases",
        "boneTracks",
        "meshTracks",
        "slotOrderTracks",
        "boxes",
        "events",
      ]),
    );

    const callTool = async (name: string, args: Record<string, unknown>) => {
      const res = await mcpCall("tools/call", { name, arguments: args });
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
      expect(json.result.content[0].text.length).toBeGreaterThan(0);
      return json.result;
    };

    const listChars = await callTool("list_characters", {});
    expect(
      (listChars.structuredContent.characters as Array<{ id: string }>)[0].id,
    ).toBe("enemy_dragon");

    const rigRes = await callTool("get_character_rig", {
      characterId: "enemy_dragon",
    });
    expect((rigRes.structuredContent.bones as unknown[]).length).toBe(2);
    expect((rigRes.structuredContent.slots as unknown[]).length).toBe(2);

    const animRes = await callTool("get_animation", {
      characterId: "enemy_dragon",
      animationName: "idle",
    });
    expect(animRes.structuredContent.durationFrames).toBe(40);
    expect(animRes.content).toHaveLength(2);
    const animFromContent = JSON.parse(animRes.content[1].text) as {
      durationFrames: number;
      boneTracks: Record<string, unknown[]>;
    };
    expect(animFromContent.durationFrames).toBe(40);
    expect(animFromContent.boneTracks).toEqual(
      animRes.structuredContent.boneTracks,
    );

    const snapRes = await callTool("create_snapshot", {
      characterId: "enemy_dragon",
      animationName: "idle",
      source: "ai",
      note: "MCP pre-edit backup",
    });
    expect(typeof snapRes.structuredContent.revisionId).toBe("string");

    const idleOps = await callTool("apply_motion_ops", {
      characterId: "enemy_dragon",
      animationName: "idle",
      ops: [
        { op: "upsert_bone_key", boneId: "wing", frame: 10, rot: -55, ease: "cubic-out" },
        {
          op: "upsert_mesh_key",
          slotId: "slot_wing",
          frame: 12,
          ease: "cubic-in-out",
          offsets: [{ c: 3, r: 1, dx: 18, dy: -12 }],
        },
      ],
    });
    expect(idleOps.content).toHaveLength(1);
    expect(idleOps.structuredContent.appliedCount).toBe(2);
    const idleAfterOps = await callTool("get_animation", {
      characterId: "enemy_dragon",
      animationName: "idle",
    });
    const wingKeys = (
      idleAfterOps.structuredContent.boneTracks as Record<
        string,
        Array<{ frame: number; rot: number; _aiEdited?: boolean }>
      >
    ).wing;
    expect(wingKeys[0].rot).toBe(-55);
    expect(wingKeys[0]._aiEdited).toBe(true);
    const wingMesh = (
      idleAfterOps.structuredContent.meshTracks as Record<
        string,
        Array<{
          frame: number;
          _aiEdited?: boolean;
          offsets: Array<{ c: number; r: number; dx: number; dy: number }>;
        }>
      >
    ).slot_wing;
    expect(wingMesh[0]._aiEdited).toBe(true);
    expect(wingMesh[0].offsets[0]).toEqual({ c: 3, r: 1, dx: 18, dy: -12 });

    const attackWin = await callTool("apply_motion_ops", {
      characterId: "enemy_dragon",
      animationName: "wing_gust",
      ops: [
        { op: "set_meta", durationFrames: 36, loop: false },
        {
          op: "set_phases",
          phases: [
            { name: "anticipation", label: "溜め", startFrame: 0, endFrame: 11 },
            { name: "active", label: "発生", startFrame: 12, endFrame: 20 },
            { name: "recovery", label: "硬直", startFrame: 21, endFrame: 35 },
          ],
        },
        {
          op: "upsert_box",
          id: "hitbox_wing",
          type: "hitbox",
          boneId: "wing",
          startFrame: 12,
          endFrame: 20,
          x: 30,
          y: 10,
          w: 90,
          h: 70,
          payload: { damage: 25, knockbackX: 14, hitstopFrames: 4 },
        },
        { op: "upsert_event", frame: 12, name: "play_se", params: { cue: "wing_flap" } },
        { op: "upsert_event", frame: 14, name: "spawn_vfx", params: { id: "wind_wave" } },
      ],
    });
    expect(attackWin.content).toHaveLength(1);
    expect(attackWin.structuredContent.appliedCount).toBe(5);

    const savedAttackRes = await callWorker(
      env,
      "/api/characters/enemy_dragon/animations/wing_gust",
    );
    const savedAttackJson = (await savedAttackRes.json()) as {
      animation: AnimationSpec;
    };
    expect(evalBoxesAtFrame(savedAttackJson.animation, 11)).toHaveLength(0);
    expect(evalBoxesAtFrame(savedAttackJson.animation, 12)).toHaveLength(1);
    expect(evalBoxesAtFrame(savedAttackJson.animation, 20)).toHaveLength(1);
    expect(evalBoxesAtFrame(savedAttackJson.animation, 21)).toHaveLength(0);
    expect(evalEventsAtFrame(savedAttackJson.animation, 12)[0].name).toBe(
      "play_se",
    );

    // Verify new MCP tools: list_revisions, get_motion_diff, get_export_payload
    const aiSnap = await callTool("create_snapshot", {
      characterId: "enemy_dragon",
      animationName: "wing_gust",
      source: "ai",
      note: "AI initial wing_gust",
    });
    const aiRevId = aiSnap.structuredContent.revisionId as string;

    // Simulate human tweak via REST
    const tweakedAttack: AnimationSpec = {
      ...savedAttackJson.animation,
      durationFrames: 42,
      boneTracks: {
        ...savedAttackJson.animation.boneTracks,
        wing: [
          { frame: 0, x: 10, y: 20, rot: -60, sx: 1, sy: 1 },
          { frame: 12, x: 10, y: 20, rot: 75, sx: 1, sy: 1 },
        ],
      },
    };
    await callWorker(env, "/api/characters/enemy_dragon/animations/wing_gust", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(tweakedAttack),
    });
    await callWorker(
      env,
      "/api/characters/enemy_dragon/animations/wing_gust/snapshots",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: "human",
          note: "溜めを深くして振り抜き角度を増やした",
        }),
      },
    );

    const revListTool = await callTool("list_revisions", {
      characterId: "enemy_dragon",
      animationName: "wing_gust",
    });
    const listedRevs = revListTool.structuredContent.revisions as Array<{
      id: string;
      source: string;
      note?: string;
    }>;
    expect(listedRevs).toHaveLength(2);
    expect(listedRevs[0].source).toBe("human");
    expect(listedRevs[1].id).toBe(aiRevId);

    const diffTool = await callTool("get_motion_diff", {
      characterId: "enemy_dragon",
      animationName: "wing_gust",
    });
    const diffObj = diffTool.structuredContent.diff as {
      hasChanges: boolean;
      durationFrames?: { before: number; after: number };
      boneTracks: Array<{
        boneId: string;
        addedFrames: Array<{ frame: number; rot: number }>;
      }>;
    };
    expect(diffObj.hasChanges).toBe(true);
    expect(diffObj.durationFrames).toEqual({ before: 36, after: 42 });
    expect(diffObj.boneTracks[0].boneId).toBe("wing");
    expect(diffObj.boneTracks[0].addedFrames.map((k) => k.frame)).toEqual([
      0, 12,
    ]);
    expect(typeof diffObj.boneTracks[0].addedFrames[0].rot).toBe("number");
    expect(diffTool.content[0].text).toContain("溜めを深くして振り抜き角度を増やした");
    expect(diffTool.content).toHaveLength(2);
    const diffContentJson = JSON.parse(diffTool.content[1].text) as Record<
      string,
      unknown
    >;
    expect(diffContentJson.summary).toBeUndefined();
    expect(diffContentJson.diff).toEqual(diffTool.structuredContent.diff);
    expect(
      (diffTool.structuredContent.base as { id: string }).id,
    ).toBe(aiRevId);

    const exportTool = await callTool("get_export_payload", {
      characterId: "enemy_dragon",
      animationName: "wing_gust",
    });
    expect(
      (exportTool.structuredContent.payload as { format: string }).format,
    ).toBe("keshin-action-2d-v1");
    expect(exportTool.structuredContent.summary as string).toContain(
      "wing_gust",
    );
  });

  it("enforces Bearer auth, REQUIRE_AUTH fail-closed, /mcp GET/DELETE, and ASSETS fallback", async () => {
    const mockAssets = {
      fetch: async (req: Request) =>
        new Response(`asset:${new URL(req.url).pathname}`, { status: 200 }),
    } as unknown as Fetcher;

    const misconfiguredEnv: Env = {
      ...createTestEnv(),
      REQUIRE_AUTH: "true",
    };
    const misconfigRes = await callWorker(misconfiguredEnv, "/api/characters");
    expect(misconfigRes.status).toBe(503);

    const authEnv: Env = {
      ...createTestEnv(),
      API_AUTH_TOKEN: "super-secret-token-123",
      REQUIRE_AUTH: "true",
      ASSETS: mockAssets,
    };

    // /health stays public and reports authRequired: true
    const healthRes = await callWorker(authEnv, "/health");
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toMatchObject({
      ok: true,
      authRequired: true,
    });

    // Unauthenticated /api/* and /mcp are rejected with 401
    const unauthApi = await callWorker(authEnv, "/api/characters");
    expect(unauthApi.status).toBe(401);
    expect(unauthApi.headers.get("WWW-Authenticate")).toBe("Bearer");
    expect(unauthApi.headers.get("Access-Control-Allow-Origin")).toBe("*");

    const wrongTokenMcp = await callWorker(authEnv, "/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer wrong-token",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    expect(wrongTokenMcp.status).toBe(401);

    // Valid Bearer token succeeds
    const authHeaders = {
      Authorization: "Bearer super-secret-token-123",
    };
    const authedApi = await callWorker(authEnv, "/api/characters", {
      headers: authHeaders,
    });
    expect(authedApi.status).toBe(200);

    // /mcp GET -> 405, DELETE -> 204
    const mcpGet = await callWorker(authEnv, "/mcp", {
      method: "GET",
      headers: authHeaders,
    });
    expect(mcpGet.status).toBe(405);
    expect(mcpGet.headers.get("Allow")).toBe("POST, DELETE, OPTIONS");

    const mcpDel = await callWorker(authEnv, "/mcp", {
      method: "DELETE",
      headers: authHeaders,
    });
    expect(mcpDel.status).toBe(204);

    // Non-API/MCP routes fall back to ASSETS
    const staticRes = await callWorker(authEnv, "/index.html");
    expect(staticRes.status).toBe(200);
    expect(await staticRes.text()).toBe("asset:/index.html");
  });

  it("prunes oldest revisions from D1 and R2 when exceeding MAX_REVISIONS_PER_ANIMATION", async () => {
    const env: Env = {
      ...createTestEnv(),
      MAX_REVISIONS_PER_ANIMATION: "2",
    };
    const dragon = createSampleDragon();
    await callWorker(env, "/api/characters", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(dragon),
    });

    const createdRevs: Array<{ revisionId: string; r2SnapshotKey: string }> = [];
    for (let i = 1; i <= 4; i++) {
      const res = await callWorker(
        env,
        "/api/characters/enemy_dragon/animations/idle/snapshots",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ source: "human", note: `rev-${i}` }),
        },
      );
      expect(res.status).toBe(201);
      createdRevs.push(
        (await res.json()) as { revisionId: string; r2SnapshotKey: string },
      );
    }

    const listRes = await callWorker(
      env,
      "/api/characters/enemy_dragon/animations/idle/revisions",
    );
    const listJson = (await listRes.json()) as {
      revisions: Array<{ id: string; note?: string }>;
    };
    expect(listJson.revisions).toHaveLength(2);
    expect(listJson.revisions.map((r) => r.note)).toEqual(["rev-4", "rev-3"]);

    // Pruned D1 assets should be deleted, kept ones remain
    expect(await getAsset(env, createdRevs[0].r2SnapshotKey)).toBeNull();
    expect(await getAsset(env, createdRevs[1].r2SnapshotKey)).toBeNull();
    expect(await getAsset(env, createdRevs[2].r2SnapshotKey)).not.toBeNull();
    expect(await getAsset(env, createdRevs[3].r2SnapshotKey)).not.toBeNull();
  });

  it("supports MCP upsert_character for creating a new rig and updating rig while preserving animations", async () => {
    const env = createTestEnv();

    const mcpCall = async (method: string, params?: Record<string, unknown>) => {
      const res = await callWorker(env, "/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as {
        result: {
          content: Array<{ type: string; text: string }>;
          structuredContent: Record<string, unknown>;
          isError?: boolean;
        };
      };
    };

    // Create brand-new character from game data via MCP upsert_character
    const createRes = await mcpCall("tools/call", {
      name: "upsert_character",
      arguments: {
        id: "hero_knight",
        name: "Hero Knight",
        archetypeHint: "bipedal_warrior",
        notes: "Registered directly from game data",
        bones: [
          {
            id: "root",
            role: "root",
            parentId: null,
            length: 0,
            bindPose: { x: 0, y: 0, rot: 0, sx: 1, sy: 1 },
          },
          {
            id: "sword_arm",
            role: "weapon",
            parentId: "root",
            length: 48,
            bindPose: { x: 8, y: 24, rot: 15, sx: 1, sy: 1 },
          },
        ],
        slots: [
          {
            id: "slot_blade",
            boneId: "sword_arm",
            partId: "blade",
            zOrder: 10,
            visible: true,
          },
        ],
        parts: {
          blade: {
            id: "blade",
            name: "Knight Blade",
            w: 64,
            h: 24,
            pivotX: 0.1,
            pivotY: 0.5,
            meshCols: 4,
            meshRows: 4,
          },
        },
      },
    });
    expect(createRes.result.isError).not.toBe(true);
    expect(createRes.result.structuredContent).toMatchObject({
      characterId: "hero_knight",
      name: "Hero Knight",
      projectId: "proj_test",
      boneCount: 2,
      slotCount: 1,
      partCount: 1,
      animationNames: [],
    });

    // Add an animation via MCP apply_motion_ops
    const keyRes = await mcpCall("tools/call", {
      name: "apply_motion_ops",
      arguments: {
        characterId: "hero_knight",
        animationName: "slash",
        ops: [{ op: "upsert_bone_key", boneId: "sword_arm", frame: 8, rot: -75 }],
      },
    });
    expect(keyRes.result.isError).not.toBe(true);

    // Update rig metadata/bones via upsert_character omitting animations -> preserves "slash"
    const updateRes = await mcpCall("tools/call", {
      name: "upsert_character",
      arguments: {
        id: "hero_knight",
        name: "Hero Knight v2",
        notes: "Added cape bone",
        bones: [
          {
            id: "root",
            role: "root",
            parentId: null,
            length: 0,
            bindPose: { x: 0, y: 0, rot: 0, sx: 1, sy: 1 },
          },
          {
            id: "sword_arm",
            role: "weapon",
            parentId: "root",
            length: 52,
            bindPose: { x: 8, y: 24, rot: 15, sx: 1, sy: 1 },
          },
          {
            id: "cape",
            role: "cloth",
            parentId: "root",
            length: 40,
            bindPose: { x: -10, y: 20, rot: 10, sx: 1, sy: 1 },
          },
        ],
      },
    });
    expect(updateRes.result.isError).not.toBe(true);
    expect(updateRes.result.structuredContent).toMatchObject({
      characterId: "hero_knight",
      name: "Hero Knight v2",
      boneCount: 3,
      animationNames: ["slash"],
    });

    const getRes = await callWorker(env, "/api/characters/hero_knight");
    expect(getRes.status).toBe(200);
    const getJson = (await getRes.json()) as { character: CharacterSpec };
    expect(getJson.character.bones).toHaveLength(3);
    expect(getJson.character.animations.slash.boneTracks.sword_arm[0].rot).toBe(
      -75,
    );
  });

  it("deletes an animation and its revisions from D1 and R2 via DELETE /api/characters/:id/animations/:name", async () => {
    const env = createTestEnv();
    const dragon = createSampleDragon();
    dragon.animations.wing_gust = createEmptyAnimation(30, false);

    await callWorker(env, "/api/characters", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(dragon),
    });

    const snapRes = await callWorker(
      env,
      "/api/characters/enemy_dragon/animations/wing_gust/snapshots",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: "human", note: "before delete" }),
      },
    );
    expect(snapRes.status).toBe(201);
    const snapJson = (await snapRes.json()) as { r2SnapshotKey: string };

    const animKey = "projects/proj_test/characters/enemy_dragon/animations/wing_gust.json";
    expect(await getAsset(env, animKey)).not.toBeNull();
    expect(await getAsset(env, snapJson.r2SnapshotKey)).not.toBeNull();

    const delRes = await callWorker(
      env,
      "/api/characters/enemy_dragon/animations/wing_gust",
      { method: "DELETE" },
    );
    expect(delRes.status).toBe(200);
    const delJson = (await delRes.json()) as {
      deleted: boolean;
      characterId: string;
      animationName: string;
      deletedRevisions: number;
      deletedR2Keys: string[];
    };
    expect(delJson).toMatchObject({
      deleted: true,
      characterId: "enemy_dragon",
      animationName: "wing_gust",
      deletedRevisions: 1,
    });
    expect(delJson.deletedR2Keys).toContain(animKey);
    expect(delJson.deletedR2Keys).toContain(snapJson.r2SnapshotKey);

    // D1 assets and metadata records are gone, while character and idle remain
    expect(await getAsset(env, animKey)).toBeNull();
    expect(await getAsset(env, snapJson.r2SnapshotKey)).toBeNull();

    const getMissingAnim = await callWorker(
      env,
      "/api/characters/enemy_dragon/animations/wing_gust",
    );
    expect(getMissingAnim.status).toBe(404);

    const revsRes = await callWorker(
      env,
      "/api/characters/enemy_dragon/animations/wing_gust/revisions",
    );
    expect(((await revsRes.json()) as { revisions: unknown[] }).revisions).toHaveLength(0);

    const charRes = await callWorker(env, "/api/characters/enemy_dragon");
    expect(charRes.status).toBe(200);
    const charJson = (await charRes.json()) as { character: CharacterSpec };
    expect(Object.keys(charJson.character.animations)).toEqual(["idle"]);

    // Deleting again returns 404
    const delAgain = await callWorker(
      env,
      "/api/characters/enemy_dragon/animations/wing_gust",
      { method: "DELETE" },
    );
    expect(delAgain.status).toBe(404);
  });

  it("deletes a character, its animations, revisions, and part assets via DELETE /api/characters/:id", async () => {
    const env = createTestEnv();

    // Upload a part asset into D1 assets and reference its r2Key on the character
    const partAssetKey = "projects/proj_test/characters/enemy_dragon/parts/dragon_body.svg";
    await putAsset(env, partAssetKey, "<svg />", "image/svg+xml");

    const dragon = createSampleDragon();
    dragon.parts.body.r2Key = partAssetKey;
    dragon.animations.wing_gust = createEmptyAnimation(30, false);

    await callWorker(env, "/api/characters", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(dragon),
    });

    const snapRes = await callWorker(
      env,
      "/api/characters/enemy_dragon/animations/idle/snapshots",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: "ai" }),
      },
    );
    const snapJson = (await snapRes.json()) as { r2SnapshotKey: string };
    const idleKey = "projects/proj_test/characters/enemy_dragon/animations/idle.json";
    const gustKey = "projects/proj_test/characters/enemy_dragon/animations/wing_gust.json";

    const delRes = await callWorker(env, "/api/characters/enemy_dragon", {
      method: "DELETE",
    });
    expect(delRes.status).toBe(200);
    const delJson = (await delRes.json()) as {
      deleted: boolean;
      characterId: string;
      deletedAnimations: number;
      deletedRevisions: number;
      deletedR2Keys: string[];
    };
    expect(delJson).toMatchObject({
      deleted: true,
      characterId: "enemy_dragon",
      deletedAnimations: 2,
      deletedRevisions: 1,
    });
    expect(delJson.deletedR2Keys).toEqual(
      expect.arrayContaining([
        partAssetKey,
        idleKey,
        gustKey,
        snapJson.r2SnapshotKey,
      ]),
    );

    expect(await getAsset(env, partAssetKey)).toBeNull();
    expect(await getAsset(env, idleKey)).toBeNull();
    expect(await getAsset(env, gustKey)).toBeNull();
    expect(await getAsset(env, snapJson.r2SnapshotKey)).toBeNull();

    const getMissingChar = await callWorker(env, "/api/characters/enemy_dragon");
    expect(getMissingChar.status).toBe(404);

    // Deleting missing character returns 404
    const delMissing = await callWorker(env, "/api/characters/enemy_dragon", {
      method: "DELETE",
    });
    expect(delMissing.status).toBe(404);
  });

  it("rejects assets larger than MAX_D1_ASSET_BYTES (900KB) with 413", async () => {
    const env = createTestEnv();
    const oversized = new Uint8Array(MAX_D1_ASSET_BYTES + 1);
    const key = "projects/proj_test/characters/slime/parts/too_large.png";

    const res = await callWorker(env, "/api/assets", {
      method: "POST",
      headers: {
        "Content-Type": "image/png",
        "x-asset-key": key,
      },
      body: oversized,
    });
    expect(res.status).toBe(413);
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain(String(MAX_D1_ASSET_BYTES));
    expect(await getAsset(env, key)).toBeNull();
  });

  it("returns valid binary when D1 returns BLOB as number[]", async () => {
    const env: Env = {
      DB: createMockD1({ returnBlobAsNumberArray: true }),
      DEFAULT_PROJECT_ID: "proj_test",
    };
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 1, 2, 255]);
    const key = "projects/proj_test/characters/slime/parts/blob_array.png";

    await putAsset(env, key, pngBytes, "image/png");

    const stored = await getAsset(env, key);
    expect(stored).not.toBeNull();
    expect(new Uint8Array(stored!.body)).toEqual(pngBytes);

    const res = await callWorker(env, `/api/assets/${key}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/png");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(pngBytes);
  });

  it("normalizes animations omitting boxes, events, and phases on save/load and in MCP tools", async () => {
    const env = createTestEnv();
    const dragon = createSampleDragon();

    await callWorker(env, "/api/characters", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(dragon),
    });

    // Save an animation missing boxes, events, phases, meshTracks, slotOrderTracks
    const partialAnim = {
      durationFrames: 24,
      loop: false,
      boneTracks: {
        wing: [{ frame: 0, x: 0, y: 0, rot: -20, sx: 1, sy: 1 }],
      },
    };
    const putRes = await callWorker(
      env,
      "/api/characters/enemy_dragon/animations/partial_flap",
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(partialAnim),
      },
    );
    expect(putRes.status).toBe(200);
    const putJson = (await putRes.json()) as { animation: AnimationSpec };
    expect(putJson.animation.phases).toEqual([]);
    expect(putJson.animation.boxes).toEqual([]);
    expect(putJson.animation.events).toEqual([]);
    expect(putJson.animation.meshTracks).toEqual({});
    expect(putJson.animation.slotOrderTracks).toEqual({});

    const getAnimRes = await callWorker(
      env,
      "/api/characters/enemy_dragon/animations/partial_flap",
    );
    expect(getAnimRes.status).toBe(200);
    const getAnimJson = (await getAnimRes.json()) as { animation: AnimationSpec };
    expect(getAnimJson.animation.phases).toEqual([]);
    expect(getAnimJson.animation.boxes).toEqual([]);
    expect(getAnimJson.animation.events).toEqual([]);

    // Also overwrite the stored JSON directly to simulate unnormalized legacy storage
    const animKey =
      "projects/proj_test/characters/enemy_dragon/animations/partial_flap.json";
    await putAsset(env, animKey, JSON.stringify(partialAnim), "application/json");

    const callMcpTool = async (name: string, args: Record<string, unknown>) => {
      const res = await callWorker(env, "/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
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
      return json.result;
    };

    const mcpGet = await callMcpTool("get_animation", {
      characterId: "enemy_dragon",
      animationName: "partial_flap",
    });
    expect(mcpGet.structuredContent.durationFrames).toBe(24);
    expect(mcpGet.structuredContent.phases).toEqual([]);
    expect(mcpGet.structuredContent.boxes).toEqual([]);
    expect(mcpGet.structuredContent.events).toEqual([]);

    const mcpAttack = await callMcpTool("apply_motion_ops", {
      characterId: "enemy_dragon",
      animationName: "partial_flap",
      ops: [
        {
          op: "set_phases",
          phases: [{ name: "active", startFrame: 6, endFrame: 12 }],
        },
      ],
    });
    expect(mcpAttack.structuredContent.appliedCount).toBe(1);
    const mcpAfter = await callMcpTool("get_animation", {
      characterId: "enemy_dragon",
      animationName: "partial_flap",
    });
    expect(mcpAfter.structuredContent.phases).toEqual([
      { name: "active", startFrame: 6, endFrame: 12 },
    ]);
    expect(mcpAfter.structuredContent.boxes).toEqual([]);
    expect(mcpAfter.structuredContent.events).toEqual([]);
  });

  it("authenticates /api/ws with query token fallback and checks Upgrade header", async () => {
    const env: Env = {
      ...createTestEnv(),
      API_AUTH_TOKEN: "ws-secret-token",
    };

    // Without token -> 401
    const unauthRes = await callWorker(env, "/api/ws");
    expect(unauthRes.status).toBe(401);

    // Other /api/* routes must NOT accept ?token= query parameter
    const otherApiQueryRes = await callWorker(
      env,
      "/api/characters?token=ws-secret-token",
    );
    expect(otherApiQueryRes.status).toBe(401);

    // With wrong query token -> 401
    const badQueryRes = await callWorker(env, "/api/ws?token=wrong-token");
    expect(badQueryRes.status).toBe(401);

    // With valid query token but without Upgrade: websocket -> 426
    const noUpgradeRes = await callWorker(
      env,
      "/api/ws?token=ws-secret-token",
    );
    expect(noUpgradeRes.status).toBe(426);

    // With valid query token and Upgrade: websocket, but no SYNC_HUB binding -> 503
    const noBindingRes = await callWorker(
      env,
      "/api/ws?token=ws-secret-token",
      { headers: { Upgrade: "websocket" } },
    );
    expect(noBindingRes.status).toBe(503);

    // With SYNC_HUB binding, /api/ws?token=... forwards to SyncHub /connect
    const connectCalls: Array<{ url: string; upgrade: string | null }> = [];
    const mockStub = {
      fetch: async (req: Request) => {
        connectCalls.push({
          url: req.url,
          upgrade: req.headers.get("Upgrade"),
        });
        return new Response("connected-stub", { status: 200 });
      },
    } as unknown as DurableObjectStub;
    const envWithHub: Env = {
      ...env,
      SYNC_HUB: {
        idFromName: (name: string) => name as unknown as DurableObjectId,
        get: () => mockStub,
      } as unknown as DurableObjectNamespace,
    };

    const wsRes = await callWorker(
      envWithHub,
      "/api/ws?token=ws-secret-token",
      { headers: { Upgrade: "websocket" } },
    );
    expect(wsRes.status).toBe(200);
    expect(connectCalls).toEqual([
      { url: "https://sync-hub/connect", upgrade: "websocket" },
    ]);
  });

  it("broadcasts SyncChangeEvent to SyncHub on REST and MCP write operations", async () => {
    const events: SyncChangeEvent[] = [];
    const mockStub = {
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        const req = input instanceof Request ? input : new Request(input, init);
        const url = new URL(req.url);
        if (url.pathname === "/broadcast" && req.method === "POST") {
          events.push((await req.json()) as SyncChangeEvent);
          return new Response(JSON.stringify({ ok: true, delivered: 1 }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("Not Found", { status: 404 });
      },
    } as unknown as DurableObjectStub;

    const env: Env = {
      ...createTestEnv(),
      SYNC_HUB: {
        idFromName: (name: string) => name as unknown as DurableObjectId,
        get: () => mockStub,
      } as unknown as DurableObjectNamespace,
    };

    const dragon = createSampleDragon();
    const putCharRes = await callWorker(env, "/api/characters/enemy_dragon", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        "x-client-id": "tab-human-1",
      },
      body: JSON.stringify(dragon),
    });
    expect(putCharRes.status).toBe(200);

    const putAnimRes = await callWorker(
      env,
      "/api/characters/enemy_dragon/animations/flap",
      {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          "x-client-id": "tab-human-1",
        },
        body: JSON.stringify(createEmptyAnimation(30, true)),
      },
    );
    expect(putAnimRes.status).toBe(200);

    const assetRes = await callWorker(env, "/api/assets", {
      method: "POST",
      headers: {
        "Content-Type": "image/png",
        "x-asset-key": "assets/test-icon.png",
        "x-client-id": "tab-human-2",
      },
      body: new Uint8Array([1, 2, 3, 4]),
    });
    expect(assetRes.status).toBe(201);

    const mcpPoseRes = await callWorker(env, "/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: {
          name: "apply_motion_ops",
          arguments: {
            characterId: "enemy_dragon",
            animationName: "flap",
            ops: [{ op: "upsert_bone_key", boneId: "wing", frame: 5, rot: 25 }],
          },
        },
      }),
    });
    expect(mcpPoseRes.status).toBe(200);
    const mcpPoseJson = (await mcpPoseRes.json()) as {
      result: { isError?: boolean };
    };
    expect(mcpPoseJson.result.isError).not.toBe(true);

    const delAnimRes = await callWorker(
      env,
      "/api/characters/enemy_dragon/animations/flap",
      {
        method: "DELETE",
        headers: { "x-client-id": "tab-human-1" },
      },
    );
    expect(delAnimRes.status).toBe(200);

    const delCharRes = await callWorker(env, "/api/characters/enemy_dragon", {
      method: "DELETE",
      headers: { "x-client-id": "tab-human-1" },
    });
    expect(delCharRes.status).toBe(200);

    expect(events).toHaveLength(6);
    expect(events[0]).toMatchObject({
      type: "character.updated",
      characterId: "enemy_dragon",
      source: "human",
      clientId: "tab-human-1",
    });
    expect(events[1]).toMatchObject({
      type: "animation.updated",
      characterId: "enemy_dragon",
      animationName: "flap",
      source: "human",
      clientId: "tab-human-1",
    });
    expect(events[2]).toMatchObject({
      type: "asset.updated",
      assetKey: "assets/test-icon.png",
      source: "human",
      clientId: "tab-human-2",
    });
    expect(events[3]).toMatchObject({
      type: "animation.updated",
      characterId: "enemy_dragon",
      animationName: "flap",
      source: "ai",
    });
    expect(events[3]?.clientId).toBeUndefined();
    expect(events[4]).toMatchObject({
      type: "animation.deleted",
      characterId: "enemy_dragon",
      animationName: "flap",
      source: "human",
      clientId: "tab-human-1",
    });
    expect(events[5]).toMatchObject({
      type: "character.deleted",
      characterId: "enemy_dragon",
      source: "human",
      clientId: "tab-human-1",
    });
  });

  it("SyncHub broadcasts change events to connected sockets and replies pong to ping", async () => {
    const sentMessages1: string[] = [];
    const sentMessages2: string[] = [];
    const mockWs1 = {
      send: (msg: string) => {
        sentMessages1.push(msg);
      },
      close: () => {},
    } as unknown as WebSocket;
    const mockWs2 = {
      send: (msg: string) => {
        sentMessages2.push(msg);
      },
      close: () => {},
    } as unknown as WebSocket;
    const brokenWs = {
      send: () => {
        throw new Error("socket closed");
      },
      close: () => {},
    } as unknown as WebSocket;

    const mockState = {
      acceptWebSocket: () => {},
      getWebSockets: () => [mockWs1, brokenWs, mockWs2],
    } as unknown as DurableObjectState;

    const hub = new SyncHub(mockState, createTestEnv());

    const changeEvent: SyncChangeEvent = {
      type: "animation.updated",
      characterId: "enemy_dragon",
      animationName: "idle",
      updatedAt: "2026-01-01T00:00:00.000Z",
      source: "ai",
    };

    const broadcastRes = await hub.fetch(
      new Request("https://sync-hub/broadcast", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(changeEvent),
      }),
    );
    expect(broadcastRes.status).toBe(200);
    expect(await broadcastRes.json()).toEqual({ ok: true, delivered: 2 });

    expect(sentMessages1).toHaveLength(1);
    expect(sentMessages2).toHaveLength(1);
    const parsed1 = JSON.parse(sentMessages1[0]!) as SyncServerMessage;
    expect(parsed1).toEqual({ kind: "change", event: changeEvent });

    hub.webSocketMessage(mockWs1, "ping");
    hub.webSocketMessage(mockWs2, JSON.stringify({ kind: "ping" }));

    expect(sentMessages1).toHaveLength(2);
    const pong1 = JSON.parse(sentMessages1[1]!) as SyncServerMessage;
    expect(pong1.kind).toBe("pong");
    if (pong1.kind === "pong") {
      expect(typeof pong1.timestamp).toBe("string");
    }

    expect(sentMessages2).toHaveLength(2);
    const pong2 = JSON.parse(sentMessages2[1]!) as SyncServerMessage;
    expect(pong2.kind).toBe("pong");
  });

  it("snapshots character rig alongside animation, reports rigDiff via get_motion_diff, and stays backward-compatible with legacy snapshots", async () => {
    const env = createTestEnv();
    const dragon = createSampleDragon();

    const createRes = await callWorker(env, "/api/characters", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(dragon),
    });
    expect(createRes.status).toBe(201);

    const callMcp = async (name: string, args: Record<string, unknown>) => {
      const res = await callWorker(env, "/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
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
      return json.result;
    };

    // 1. Create baseline AI snapshot (captures animation + rig envelope)
    const snapRes = await callMcp("create_snapshot", {
      characterId: "enemy_dragon",
      animationName: "idle",
      source: "ai",
      note: "Baseline rig & idle",
    });
    const baseRevId = snapRes.structuredContent.revisionId as string;
    const snapKey = snapRes.structuredContent.r2SnapshotKey as string;

    const loadedSnap = await loadRevisionSnapshot(env, baseRevId);
    expect(loadedSnap).not.toBeNull();
    expect(loadedSnap?.rig?.bones).toHaveLength(2);
    expect(loadedSnap?.rig?.parts.wing_front.pivotX).toBe(0.2);

    // 2. Edit rig fields (bindPose, length, pivotX/pivotY, slot zOrder) without changing idle animation
    const editedRig: CharacterSpec = {
      ...dragon,
      bones: [
        dragon.bones[0]!,
        {
          ...dragon.bones[1]!,
          length: 90,
          bindPose: { x: 14, y: 20, rot: -25, sx: 1, sy: 1 },
        },
      ],
      parts: {
        ...dragon.parts,
        wing_front: {
          ...dragon.parts.wing_front,
          pivotX: 0.35,
          pivotY: 0.6,
        },
      },
      slots: [
        dragon.slots[0]!,
        {
          ...dragon.slots[1]!,
          zOrder: 35,
        },
      ],
      animations: {},
    };
    const putCharRes = await callWorker(env, "/api/characters/enemy_dragon", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(editedRig),
    });
    expect(putCharRes.status).toBe(200);

    const diffRes = await callMcp("get_motion_diff", {
      characterId: "enemy_dragon",
      animationName: "idle",
      baseRevisionId: baseRevId,
    });
    expect(diffRes.structuredContent.hasChanges).toBe(true);
    const rigDiff = diffRes.structuredContent.rigDiff as RigDiffResult;
    expect(rigDiff.hasChanges).toBe(true);
    expect(rigDiff.bones.changed).toEqual([
      {
        id: "wing",
        length: { before: 70, after: 90 },
        bindPose: {
          before: { x: 10, rot: -15 },
          after: { x: 14, rot: -25 },
        },
      },
    ]);
    expect(rigDiff.parts.changed).toEqual([
      {
        id: "wing_front",
        before: { pivotX: 0.2, pivotY: 0.5 },
        after: { pivotX: 0.35, pivotY: 0.6 },
      },
    ]);
    expect(rigDiff.slots.changed).toEqual([
      {
        id: "slot_wing",
        before: { zOrder: 20 },
        after: { zOrder: 35 },
      },
    ]);
    expect(diffRes.content[0].text).toContain("## Character Rig Changes");
    expect(diffRes.content[0].text).toContain("Changed bone `wing`");
    expect(diffRes.content[0].text).toContain("Changed part `wing_front`");
    expect(diffRes.content[0].text).not.toContain("No changes detected.");

    // Verify restoring an envelope snapshot still restores animation properly
    const modifiedIdle: AnimationSpec = {
      ...createEmptyAnimation(55, false),
      boneTracks: { wing: [{ frame: 0, x: 0, y: 0, rot: 45, sx: 1, sy: 1 }] },
    };
    await callWorker(env, "/api/characters/enemy_dragon/animations/idle", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(modifiedIdle),
    });
    const restoreEnvelopeRes = await callWorker(
      env,
      `/api/revisions/${baseRevId}/restore`,
      { method: "POST" },
    );
    expect(restoreEnvelopeRes.status).toBe(200);
    const restoredEnvelopeJson = (await restoreEnvelopeRes.json()) as {
      animation: AnimationSpec;
    };
    expect(restoredEnvelopeJson.animation.durationFrames).toBe(40);
    expect(restoredEnvelopeJson.animation.loop).toBe(true);

    // 3. Overwrite snapshot JSON with legacy raw AnimationSpec (no envelope) and verify backward compatibility
    const legacyAnim: AnimationSpec = {
      ...createEmptyAnimation(40, true),
      slotOrderTracks: {
        slot_wing: [{ frame: 0, zOrder: 10 }],
      },
    };
    await putAsset(env, snapKey, JSON.stringify(legacyAnim), "application/json");

    const legacyLoadedAnim = await loadRevisionAnimation(env, baseRevId);
    expect(legacyLoadedAnim?.durationFrames).toBe(40);
    const legacySnap = await loadRevisionSnapshot(env, baseRevId);
    expect(legacySnap?.rig).toBeUndefined();

    // Update current animation's slotOrderTracks so diff detects animation change against legacy snapshot
    await callWorker(env, "/api/characters/enemy_dragon/animations/idle", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...legacyAnim,
        slotOrderTracks: {
          slot_wing: [
            { frame: 0, zOrder: 10 },
            { frame: 10, zOrder: 30 },
          ],
        },
      }),
    });

    const legacyDiffRes = await callMcp("get_motion_diff", {
      characterId: "enemy_dragon",
      animationName: "idle",
      baseRevisionId: baseRevId,
    });
    expect(legacyDiffRes.structuredContent.hasChanges).toBe(true);
    expect(legacyDiffRes.structuredContent.rigDiff).toBeUndefined();
    expect(legacyDiffRes.content[0].text).toContain("## Slot Order Tracks");
    expect(legacyDiffRes.content[0].text).toContain("`slot_wing`: added [10F (zOrder:");
  });

  it("attaches part image assets via HTTP POST (raw binary and multipart) and preserves animations", async () => {
    const events: SyncChangeEvent[] = [];
    const mockStub = {
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        const req = input instanceof Request ? input : new Request(input, init);
        const url = new URL(req.url);
        if (url.pathname === "/broadcast" && req.method === "POST") {
          events.push((await req.json()) as SyncChangeEvent);
          return new Response(JSON.stringify({ ok: true, delivered: 1 }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("Not Found", { status: 404 });
      },
    } as unknown as DurableObjectStub;

    const env: Env = {
      ...createTestEnv(),
      SYNC_HUB: {
        idFromName: (name: string) => name as unknown as DurableObjectId,
        get: () => mockStub,
      } as unknown as DurableObjectNamespace,
    };

    const dragon = createSampleDragon();
    const createRes = await callWorker(env, "/api/characters", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(dragon),
    });
    expect(createRes.status).toBe(201);
    events.length = 0;

    // 1. Raw binary PNG upload with query params
    const pngBytes1 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x01, 0x02, 0x03]);
    const rawRes = await callWorker(
      env,
      "/api/characters/enemy_dragon/parts/wing_front/asset?filename=wing_v1.png&w=180&h=110",
      {
        method: "POST",
        headers: {
          "Content-Type": "image/png",
          "x-client-id": "tab-asset-1",
        },
        body: pngBytes1,
      },
    );
    expect(rawRes.status).toBe(201);
    const rawJson = (await rawRes.json()) as {
      characterId: string;
      partId: string;
      r2Key: string;
      contentType: string;
      size: number;
      part: { r2Key?: string; file?: string; w: number; h: number };
    };
    expect(rawJson.characterId).toBe("enemy_dragon");
    expect(rawJson.partId).toBe("wing_front");
    expect(rawJson.contentType).toBe("image/png");
    expect(rawJson.size).toBe(pngBytes1.byteLength);
    expect(rawJson.r2Key).toBe(
      "projects/proj_test/characters/enemy_dragon/parts/wing_v1.png",
    );
    expect(rawJson.part.r2Key).toBe(rawJson.r2Key);
    expect(rawJson.part.file).toBe("wing_v1.png");
    expect(rawJson.part.w).toBe(180);
    expect(rawJson.part.h).toBe(110);

    // Verify GET /api/assets/{r2Key} returns the uploaded PNG
    const getAssetRes1 = await callWorker(env, `/api/assets/${rawJson.r2Key}`);
    expect(getAssetRes1.status).toBe(200);
    expect(getAssetRes1.headers.get("Content-Type")).toBe("image/png");
    expect(new Uint8Array(await getAssetRes1.arrayBuffer())).toEqual(pngBytes1);

    // 2. Multipart form-data upload replacing the part asset and cleaning up old key
    const pngBytes2 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0a, 0x0b]);
    const form = new FormData();
    form.append(
      "file",
      new File([pngBytes2], "wing_v2.png", { type: "image/png" }),
    );
    form.append("w", "200");
    form.append("h", "120");
    const multiRes = await callWorker(
      env,
      "/api/characters/enemy_dragon/parts/wing_front/asset",
      {
        method: "POST",
        headers: { "x-client-id": "tab-asset-2" },
        body: form,
      },
    );
    expect(multiRes.status).toBe(201);
    const multiJson = (await multiRes.json()) as {
      r2Key: string;
      contentType: string;
      size: number;
      part: { r2Key?: string; file?: string; w: number; h: number };
    };
    expect(multiJson.r2Key).toBe(
      "projects/proj_test/characters/enemy_dragon/parts/wing_v2.png",
    );
    expect(multiJson.part.r2Key).toBe(multiJson.r2Key);
    expect(multiJson.part.w).toBe(200);
    expect(multiJson.part.h).toBe(120);

    // Old unreferenced key should be deleted; new key is readable
    const oldAssetRes = await callWorker(env, `/api/assets/${rawJson.r2Key}`);
    expect(oldAssetRes.status).toBe(404);
    const newAssetRes = await callWorker(env, `/api/assets/${multiJson.r2Key}`);
    expect(newAssetRes.status).toBe(200);
    expect(new Uint8Array(await newAssetRes.arrayBuffer())).toEqual(pngBytes2);

    // Character GET reflects updated part r2Key and preserves animations
    const charRes = await callWorker(env, "/api/characters/enemy_dragon");
    expect(charRes.status).toBe(200);
    const charJson = (await charRes.json()) as { character: CharacterSpec };
    expect(charJson.character.parts.wing_front.r2Key).toBe(multiJson.r2Key);
    expect(charJson.character.animations.idle).toBeDefined();
    expect(charJson.character.animations.idle.durationFrames).toBe(40);

    // SyncHub events include asset.updated + character.updated for both uploads
    expect(events).toHaveLength(4);
    expect(events[0]).toMatchObject({
      type: "asset.updated",
      assetKey: rawJson.r2Key,
      source: "human",
      clientId: "tab-asset-1",
    });
    expect(events[1]).toMatchObject({
      type: "character.updated",
      characterId: "enemy_dragon",
      source: "human",
      clientId: "tab-asset-1",
    });
    expect(events[2]).toMatchObject({
      type: "asset.updated",
      assetKey: multiJson.r2Key,
      source: "human",
      clientId: "tab-asset-2",
    });
    expect(events[3]).toMatchObject({
      type: "character.updated",
      characterId: "enemy_dragon",
      source: "human",
      clientId: "tab-asset-2",
    });

    // 3. 404 for unknown character or unknown part, 400 for non-image MIME type
    const missingCharRes = await callWorker(
      env,
      "/api/characters/no_such_char/parts/wing_front/asset",
      {
        method: "POST",
        headers: { "Content-Type": "image/png" },
        body: pngBytes1,
      },
    );
    expect(missingCharRes.status).toBe(404);

    const missingPartRes = await callWorker(
      env,
      "/api/characters/enemy_dragon/parts/no_such_part/asset",
      {
        method: "POST",
        headers: { "Content-Type": "image/png" },
        body: pngBytes1,
      },
    );
    expect(missingPartRes.status).toBe(404);

    const badMimeRes = await callWorker(
      env,
      "/api/characters/enemy_dragon/parts/wing_front/asset",
      {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: pngBytes1,
      },
    );
    expect(badMimeRes.status).toBe(400);
  });

  it("uploads lightweight SVG and base64 PNG via MCP upload_part_asset and enforces size and MIME limits", async () => {
    const events: SyncChangeEvent[] = [];
    const mockStub = {
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        const req = input instanceof Request ? input : new Request(input, init);
        const url = new URL(req.url);
        if (url.pathname === "/broadcast" && req.method === "POST") {
          events.push((await req.json()) as SyncChangeEvent);
          return new Response(JSON.stringify({ ok: true, delivered: 1 }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("Not Found", { status: 404 });
      },
    } as unknown as DurableObjectStub;

    const env: Env = {
      ...createTestEnv(),
      SYNC_HUB: {
        idFromName: (name: string) => name as unknown as DurableObjectId,
        get: () => mockStub,
      } as unknown as DurableObjectNamespace,
    };

    await callWorker(env, "/api/characters", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(createSampleDragon()),
    });
    events.length = 0;

    const callMcpRaw = async (
      targetEnv: Env,
      name: string,
      args: Record<string, unknown>,
    ) => {
      const res = await callWorker(targetEnv, "/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as {
        result: {
          content: Array<{ type: string; text: string }>;
          structuredContent?: Record<string, unknown>;
          isError?: boolean;
        };
      };
    };

    // 1. SVG text upload
    const svgMarkup = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="24"/></svg>';
    const svgRes = await callMcpRaw(env, "upload_part_asset", {
      characterId: "enemy_dragon",
      partId: "body",
      svg: svgMarkup,
      w: 64,
      h: 64,
    });
    expect(svgRes.result.isError).not.toBe(true);
    const svgKey = svgRes.result.structuredContent?.r2Key as string;
    expect(svgKey).toBe(
      "projects/proj_test/characters/enemy_dragon/parts/body.svg",
    );
    expect(svgRes.result.structuredContent?.contentType).toBe("image/svg+xml");

    // 2. Data URI Base64 PNG upload
    const tinyPngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const tinyPngBase64 = Buffer.from(tinyPngBytes).toString("base64");
    const pngRes = await callMcpRaw(env, "upload_part_asset", {
      characterId: "enemy_dragon",
      partId: "wing_front",
      dataBase64: `data:image/png;base64,${tinyPngBase64}`,
      filename: "wing_mcp.png",
    });
    expect(pngRes.result.isError).not.toBe(true);
    const pngKey = pngRes.result.structuredContent?.r2Key as string;
    expect(pngKey).toBe(
      "projects/proj_test/characters/enemy_dragon/parts/wing_mcp.png",
    );
    expect(pngRes.result.structuredContent?.contentType).toBe("image/png");

    // Verify get_character_rig and GET /api/assets/{r2Key}
    const rigRes = await callMcpRaw(env, "get_character_rig", {
      characterId: "enemy_dragon",
    });
    expect(rigRes.result.isError).not.toBe(true);
    const rigParts = rigRes.result.structuredContent?.parts as Record<
      string,
      { r2Key?: string; w: number; h: number }
    >;
    expect(rigParts.body.r2Key).toBe(svgKey);
    expect(rigParts.body.w).toBe(64);
    expect(rigParts.wing_front.r2Key).toBe(pngKey);

    const getSvgAsset = await callWorker(env, `/api/assets/${svgKey}`);
    expect(getSvgAsset.status).toBe(200);
    expect(getSvgAsset.headers.get("Content-Type")).toBe("image/svg+xml");
    expect(await getSvgAsset.text()).toBe(svgMarkup);

    const getPngAsset = await callWorker(env, `/api/assets/${pngKey}`);
    expect(getPngAsset.status).toBe(200);
    expect(getPngAsset.headers.get("Content-Type")).toBe("image/png");
    expect(new Uint8Array(await getPngAsset.arrayBuffer())).toEqual(tinyPngBytes);

    // Verify SyncHub AI events
    expect(events).toHaveLength(4);
    expect(events[0]).toMatchObject({
      type: "asset.updated",
      assetKey: svgKey,
      source: "ai",
    });
    expect(events[1]).toMatchObject({
      type: "character.updated",
      characterId: "enemy_dragon",
      source: "ai",
    });
    expect(events[2]).toMatchObject({
      type: "asset.updated",
      assetKey: pngKey,
      source: "ai",
    });
    expect(events[3]).toMatchObject({
      type: "character.updated",
      characterId: "enemy_dragon",
      source: "ai",
    });

    // 3. Rejects payloads over 64KB default limit with HTTP API / Web UI guidance
    const oversizedBytes = new Uint8Array(64 * 1024 + 1);
    const oversizedRes = await callMcpRaw(env, "upload_part_asset", {
      characterId: "enemy_dragon",
      partId: "wing_front",
      dataBase64: Buffer.from(oversizedBytes).toString("base64"),
      contentType: "image/png",
    });
    expect(oversizedRes.result.isError).toBe(true);
    expect(oversizedRes.result.content[0]?.text).toContain(
      "exceeds MCP lightweight upload limit (65536 bytes)",
    );
    expect(oversizedRes.result.content[0]?.text).toContain(
      "POST /api/characters/enemy_dragon/parts/wing_front/asset",
    );
    expect(oversizedRes.result.content[0]?.text).toContain("Web UI");

    // 4. Respects custom MAX_MCP_ASSET_BYTES
    const customLimitEnv: Env = { ...env, MAX_MCP_ASSET_BYTES: "2048" };
    const overCustomBytes = new Uint8Array(2049);
    const overCustomRes = await callMcpRaw(customLimitEnv, "upload_part_asset", {
      characterId: "enemy_dragon",
      partId: "wing_front",
      dataBase64: Buffer.from(overCustomBytes).toString("base64"),
      contentType: "image/png",
    });
    expect(overCustomRes.result.isError).toBe(true);
    expect(overCustomRes.result.content[0]?.text).toContain("(2048 bytes)");

    // 5. Rejects non-image MIME types and invalid inputs
    const badMimeMcp = await callMcpRaw(env, "upload_part_asset", {
      characterId: "enemy_dragon",
      partId: "wing_front",
      dataBase64: tinyPngBase64,
      contentType: "application/octet-stream",
    });
    expect(badMimeMcp.result.isError).toBe(true);
    expect(badMimeMcp.result.content[0]?.text).toContain(
      "Unsupported image contentType: application/octet-stream",
    );

    const bothProvidedMcp = await callMcpRaw(env, "upload_part_asset", {
      characterId: "enemy_dragon",
      partId: "wing_front",
      svg: "<svg/>",
      dataBase64: tinyPngBase64,
    });
    expect(bothProvidedMcp.result.isError).toBe(true);

    const neitherProvidedMcp = await callMcpRaw(env, "upload_part_asset", {
      characterId: "enemy_dragon",
      partId: "wing_front",
    });
    expect(neitherProvidedMcp.result.isError).toBe(true);
  });

  it("returns schema guide via get_schema_guide and strictly validates upsert_character animations & warnings", async () => {
    const env = createTestEnv();

    const callMcp = async (name: string, args: Record<string, unknown>) => {
      const res = await callWorker(env, "/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as {
        result: {
          content: Array<{ type: string; text: string }>;
          structuredContent?: Record<string, unknown>;
          isError?: boolean;
        };
      };
    };

    // 1. get_schema_guide returns conventions, conversion checklist, and runnable examples
    const guideRes = await callMcp("get_schema_guide", {});
    expect(guideRes.result.isError).not.toBe(true);
    expect(guideRes.result.content).toHaveLength(1);
    expect(guideRes.result.content[0]?.text).toContain("y-up");
    expect(guideRes.result.content[0]?.text).toContain("upsert_character");
    expect(guideRes.result.content[0]?.text).toContain("apply_motion_ops");
    expect(guideRes.result.content[0]?.text).not.toContain("upsert_bone_keyframes");
    expect(guideRes.result.content[0]?.text).not.toContain("upsert_mesh_keyframes");
    expect(guideRes.result.content[0]?.text).not.toContain("set_attack_window");
    const guideStructured = guideRes.result.structuredContent as {
      conventions: { coordinateSystem: { space: string }; angleUnit: string };
      conversionChecklist: string[];
      examples: {
        upsert_character: Record<string, unknown>;
        apply_motion_ops: Record<string, unknown>;
      };
    };
    expect(guideStructured.conventions.coordinateSystem.space).toBe("y-up");
    expect(guideStructured.conventions.angleUnit).toContain("deg");
    expect(guideStructured.conversionChecklist.length).toBeGreaterThanOrEqual(5);
    expect(guideStructured.examples.upsert_character).toBeDefined();
    expect(guideStructured.examples.apply_motion_ops).toBeDefined();

    // 2. Rejects malformed animations in upsert_character and does NOT persist the character
    const nonArrayTrackRes = await callMcp("upsert_character", {
      id: "bad_char_1",
      name: "Bad Char 1",
      bones: [{ id: "root", parentId: null, length: 0 }],
      animations: {
        tail_slam: {
          boneTracks: {
            tail: { frame: 0, rot: 45 }, // object instead of array
          },
        },
      },
    });
    expect(nonArrayTrackRes.result.isError).toBe(true);
    expect(nonArrayTrackRes.result.content[0]?.text).toContain(
      "animations.tail_slam.boneTracks.tail must be an array",
    );
    expect(nonArrayTrackRes.result.content[0]?.text).toContain("get_schema_guide");
    const getBad1 = await callWorker(env, "/api/characters/bad_char_1");
    expect(getBad1.status).toBe(404);

    const missingFrameRes = await callMcp("upsert_character", {
      id: "bad_char_2",
      name: "Bad Char 2",
      bones: [{ id: "root", parentId: null, length: 0 }],
      animations: {
        tail_slam: {
          boneTracks: {
            tail: [{ rot: 30 }], // missing frame
          },
        },
      },
    });
    expect(missingFrameRes.result.isError).toBe(true);
    expect(missingFrameRes.result.content[0]?.text).toContain(
      "animations.tail_slam.boneTracks.tail[0].frame must be a finite number",
    );
    const getBad2 = await callWorker(env, "/api/characters/bad_char_2");
    expect(getBad2.status).toBe(404);

    // Rejects duplicate bone IDs
    const dupBoneRes = await callMcp("upsert_character", {
      id: "bad_char_dup",
      name: "Dup Bone Char",
      bones: [
        { id: "root", parentId: null, length: 0 },
        { id: "root", parentId: null, length: 10 },
      ],
    });
    expect(dupBoneRes.result.isError).toBe(true);
    expect(dupBoneRes.result.content[0]?.text).toContain('Duplicate bone id "root"');

    // 3. Valid upsert_character with full animations (boneTracks, meshTracks, boxes, phases, events)
    const validRes = await callMcp("upsert_character", {
      id: "slime_knight",
      name: "Slime Knight",
      bones: [
        {
          id: "root",
          role: "root",
          parentId: null,
          length: 0,
          bindPose: { x: 0, y: 0, rot: 0, sx: 1, sy: 1 },
        },
        {
          id: "tail",
          role: "tail",
          parentId: "root",
          length: 40,
          bindPose: { x: -12, y: 18, rot: -20, sx: 1, sy: 1 },
        },
      ],
      slots: [
        { id: "slot_tail", boneId: "tail", partId: "tail_part", zOrder: 1, visible: true },
      ],
      parts: {
        tail_part: {
          id: "tail_part",
          name: "Tail",
          w: 64,
          h: 64,
          pivotX: 0.5,
          pivotY: 0.9,
          meshCols: 4,
          meshRows: 4,
        },
      },
      animations: {
        tail_slam: {
          durationFrames: 30,
          loop: false,
          phases: [
            { name: "anticipation", startFrame: 0, endFrame: 9 },
            { name: "active", startFrame: 10, endFrame: 16 },
          ],
          boneTracks: {
            tail: [
              { frame: 10, rot: 75, ease: "cubic-out" },
              { frame: 0, x: -12, y: 18, rot: -20, sx: 1, sy: 1 },
            ],
          },
          meshTracks: {
            slot_tail: [
              { frame: 10, offsets: [{ c: 2, r: 0, dx: 6, dy: -4 }] },
            ],
          },
          boxes: [
            {
              id: "hitbox_tail",
              type: "hitbox",
              boneId: "tail",
              keys: [
                { frame: 0, active: false, x: 24, y: 12, w: 50, h: 40 },
                { frame: 10, active: true, x: 24, y: 12, w: 50, h: 40 },
                { frame: 17, active: false, x: 24, y: 12, w: 50, h: 40 },
              ],
            },
          ],
          events: [{ frame: 10, name: "play_se", params: { cue: "tail_hit" } }],
        },
      },
    });
    expect(validRes.result.isError).not.toBe(true);
    expect(validRes.result.structuredContent).toMatchObject({
      characterId: "slime_knight",
      animationNames: ["tail_slam"],
      warnings: [],
    });

    const getAnimRes = await callMcp("get_animation", {
      characterId: "slime_knight",
      animationName: "tail_slam",
    });
    expect(getAnimRes.result.isError).not.toBe(true);
    const animData = getAnimRes.result.structuredContent as {
      durationFrames: number;
      phases: Array<{ name: string }>;
      boneTracks: Record<
        string,
        Array<{ frame: number; x: number; y: number; rot: number; sx: number; sy: number }>
      >;
      meshTracks: Record<
        string,
        Array<{ frame: number; offsets: Array<{ c: number; r: number; dx: number; dy: number }> }>
      >;
      boxes: Array<{ id: string; boneId: string }>;
      events: Array<{ frame: number; name: string }>;
    };
    expect(animData.durationFrames).toBe(30);
    expect(animData.phases).toHaveLength(2);
    // Sorted by frame and omitted x/y/sx/sy filled from tail.bindPose
    expect(animData.boneTracks.tail).toEqual([
      { frame: 0, x: -12, y: 18, rot: -20, sx: 1, sy: 1 },
      { frame: 10, x: -12, y: 18, rot: 75, sx: 1, sy: 1, ease: "cubic-out" },
    ]);
    expect(animData.meshTracks.slot_tail[0]?.offsets[0]).toEqual({
      c: 2,
      r: 0,
      dx: 6,
      dy: -4,
    });
    expect(animData.boxes[0]?.id).toBe("hitbox_tail");
    expect(animData.events[0]?.name).toBe("play_se");

    // 4. Reference mismatches and out-of-range pivots emit warnings while still saving
    const warnRes = await callMcp("upsert_character", {
      id: "warn_char",
      name: "Warn Char",
      bones: [
        { id: "root", parentId: null, length: 0 },
        { id: "arm", parentId: "missing_parent", length: 20 },
      ],
      slots: [
        { id: "slot_bad_bone", boneId: "missing_bone", partId: "p1" },
        { id: "slot_bad_part", boneId: "arm", partId: "missing_part" },
      ],
      parts: {
        p1: { id: "p1", name: "P1", w: 64, h: 64, pivotX: 32, pivotY: 0.5 },
      },
      animations: {
        swing: {
          boneTracks: {
            ghost_bone: [{ frame: 0, rot: 10 }],
          },
          meshTracks: {
            ghost_slot: [{ frame: 0, offsets: [{ c: 0, r: 0, dx: 1, dy: 1 }] }],
          },
          boxes: [
            {
              id: "hb",
              type: "hitbox",
              boneId: "ghost_bone",
              keys: [{ frame: 0, active: true, x: 0, y: 0, w: 10, h: 10 }],
            },
          ],
        },
      },
    });
    expect(warnRes.result.isError).not.toBe(true);
    const warnings = warnRes.result.structuredContent?.warnings as string[];
    expect(warnings.some((w) => w.includes("missing_parent"))).toBe(true);
    expect(warnings.some((w) => w.includes("missing_bone"))).toBe(true);
    expect(warnings.some((w) => w.includes("missing_part"))).toBe(true);
    expect(warnings.some((w) => w.includes("pivotX=32") && w.includes("normalized 0.0-1.0"))).toBe(
      true,
    );
    expect(warnings.some((w) => w.includes("ghost_bone"))).toBe(true);
    expect(warnings.some((w) => w.includes("ghost_slot"))).toBe(true);
    expect(warnRes.result.content[0]?.text).toContain("Warnings (");
  });

  it("allows omitting animations in upsert_character and creates target animation via apply_motion_ops", async () => {
    const env = createTestEnv();
    const callMcp = async (name: string, args: Record<string, unknown>) => {
      const res = await callWorker(env, "/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as {
        result: {
          content: Array<{ type: string; text: string }>;
          structuredContent?: Record<string, unknown>;
          isError?: boolean;
        };
      };
    };

    const createRes = await callMcp("upsert_character", {
      id: "no_dummy_anim_char",
      name: "No Dummy Anim",
      bones: [{ id: "root", role: "root", parentId: null, length: 0 }],
    });
    expect(createRes.result.isError).not.toBe(true);
    expect(createRes.result.structuredContent?.animationNames).toEqual([]);

    const attackRes = await callMcp("apply_motion_ops", {
      characterId: "no_dummy_anim_char",
      animationName: "slash_main",
      ops: [
        { op: "set_meta", durationFrames: 24 },
        {
          op: "upsert_box",
          id: "hitbox_main",
          type: "hitbox",
          boneId: "root",
          startFrame: 4,
          endFrame: 10,
          x: 30,
          y: 20,
          w: 40,
          h: 30,
        },
      ],
    });
    expect(attackRes.result.isError).not.toBe(true);

    const getCharRes = await callWorker(env, "/api/characters/no_dummy_anim_char");
    expect(getCharRes.status).toBe(200);
    const charJson = (await getCharRes.json()) as { character: CharacterSpec };
    expect(Object.keys(charJson.character.animations ?? {})).toEqual([
      "slash_main",
    ]);
  });

  it("auto-attaches inline SVG/Data URI part.src in upsert_character and strips part.src", async () => {
    const events: SyncChangeEvent[] = [];
    const mockStub = {
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        const req = input instanceof Request ? input : new Request(input, init);
        const url = new URL(req.url);
        if (url.pathname === "/broadcast" && req.method === "POST") {
          events.push((await req.json()) as SyncChangeEvent);
          return new Response(JSON.stringify({ ok: true, delivered: 1 }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("Not Found", { status: 404 });
      },
    } as unknown as DurableObjectStub;

    const env: Env = {
      ...createTestEnv(),
      SYNC_HUB: {
        idFromName: (name: string) => name as unknown as DurableObjectId,
        get: () => mockStub,
      } as unknown as DurableObjectNamespace,
    };

    const callMcp = async (name: string, args: Record<string, unknown>) => {
      const res = await callWorker(env, "/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as {
        result: {
          content: Array<{ type: string; text: string }>;
          structuredContent?: Record<string, unknown>;
          isError?: boolean;
        };
      };
    };

    const svgBase64Src = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>';
    const svgUtf8Src = '<svg xmlns="http://www.w3.org/2000/svg"><circle cx="8" cy="8" r="6"/></svg>';
    const svgRawSrc = '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0 L12 12"/></svg>';

    const res = await callMcp("upsert_character", {
      id: "inline_svg_char",
      name: "Inline SVG Char",
      bones: [{ id: "root", role: "root", parentId: null, length: 0 }],
      parts: {
        part_b64: {
          w: 32,
          h: 32,
          src: `data:image/svg+xml;base64,${Buffer.from(svgBase64Src, "utf8").toString("base64")}`,
        },
        part_utf8: {
          w: 32,
          h: 32,
          src: `data:image/svg+xml;utf8,${encodeURIComponent(svgUtf8Src)}`,
        },
        part_raw: {
          w: 32,
          h: 32,
          src: svgRawSrc,
        },
      },
    });

    expect(res.result.isError).not.toBe(true);
    expect(res.result.structuredContent?.warnings).toEqual([]);

    const rigRes = await callMcp("get_character_rig", {
      characterId: "inline_svg_char",
    });
    const rigParts = rigRes.result.structuredContent?.parts as Record<
      string,
      { r2Key?: string; src?: string }
    >;

    for (const [partId, expectedSvg] of [
      ["part_b64", svgBase64Src],
      ["part_utf8", svgUtf8Src],
      ["part_raw", svgRawSrc],
    ] as const) {
      const part = rigParts[partId];
      expect(part.r2Key).toBeTruthy();
      expect(part.src).toBeUndefined();

      const assetRes = await callWorker(env, `/api/assets/${part.r2Key}`);
      expect(assetRes.status).toBe(200);
      expect(assetRes.headers.get("Content-Type")).toBe("image/svg+xml");
      expect(await assetRes.text()).toBe(expectedSvg);
    }

    expect(events.filter((e) => e.type === "asset.updated")).toHaveLength(3);
    expect(events[events.length - 1]).toMatchObject({
      type: "character.updated",
      characterId: "inline_svg_char",
      source: "ai",
    });
  });

  it("includes no-dummy-animation and upload_part_asset guidance in get_schema_guide", async () => {
    const env = createTestEnv();
    const res = await callWorker(env, "/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "get_schema_guide", arguments: {} },
      }),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      result: {
        content: Array<{ type: string; text: string }>;
        structuredContent?: {
          conventions?: {
            animationCreation?: string;
            partAssets?: string;
            editingWorkflow?: string[];
          };
          examples?: {
            upsert_character?: Record<string, unknown>;
          };
        };
      };
    };

    const text = json.result.content[0]?.text ?? "";
    expect(text).not.toContain("placeholder_idle");
    expect(text).toContain("upload_part_asset");
    const animationCreation =
      json.result.structuredContent?.conventions?.animationCreation ?? "";
    expect(animationCreation).not.toContain("placeholder_idle");
    expect(animationCreation.toLowerCase()).toContain("omit");
    expect(animationCreation).toContain("apply_motion_ops");
    expect(
      json.result.structuredContent?.examples?.upsert_character,
    ).not.toHaveProperty("animations");
    expect(json.result.structuredContent?.conventions?.partAssets).toContain(
      "upload_part_asset",
    );
    expect(json.result.structuredContent?.conventions?.partAssets).toContain(
      "get_image_creation_guide",
    );
    expect(json.result.structuredContent?.conventions?.editingWorkflow).toEqual(
      expect.arrayContaining([
        expect.stringContaining("upload_part_asset"),
      ]),
    );
  });

  it("skips empty placeholder animations in upsert_character with warnings while preserving real animations", async () => {
    const env = createTestEnv();
    const res = await callWorker(env, "/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "upsert_character",
          arguments: {
            id: "placeholder_guard_char",
            name: "Placeholder Guard Char",
            bones: [{ id: "root", role: "root", parentId: null, length: 0 }],
            animations: {
              placeholder_idle: {
                durationFrames: 36,
                loop: true,
              },
              dummy_anim: {
                durationFrames: 24,
                boneTracks: { root: [] },
                boxes: [
                  { id: "box_empty", type: "hitbox", boneId: "root", keys: [] },
                ],
              },
              temp_idle: {
                durationFrames: 30,
                loop: true,
                phases: [{ name: "idle", startFrame: 0, endFrame: 29 }],
              },
              slash: {
                durationFrames: 20,
                boneTracks: {
                  root: [
                    { frame: 0, rot: 0 },
                    { frame: 10, rot: 45 },
                  ],
                },
              },
            },
          },
        },
      }),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      result: {
        isError?: boolean;
        structuredContent?: {
          animationNames?: string[];
          warnings?: string[];
        };
      };
    };

    expect(json.result.isError).not.toBe(true);
    expect(json.result.structuredContent?.animationNames).toEqual(["slash"]);
    expect(json.result.structuredContent?.warnings).toEqual([
      'Skipped empty placeholder animation "placeholder_idle". Omit animations when registering a character rig; animation tools create target animations automatically.',
      'Skipped empty placeholder animation "dummy_anim". Omit animations when registering a character rig; animation tools create target animations automatically.',
      'Skipped empty placeholder animation "temp_idle". Omit animations when registering a character rig; animation tools create target animations automatically.',
    ]);

    const getCharRes = await callWorker(
      env,
      "/api/characters/placeholder_guard_char",
    );
    expect(getCharRes.status).toBe(200);
    const charJson = (await getCharRes.json()) as { character: CharacterSpec };
    expect(Object.keys(charJson.character.animations ?? {})).toEqual(["slash"]);
  });

  it("keeps non-empty placeholder-named animations and empty non-placeholder animations in upsert_character", async () => {
    const env = createTestEnv();
    const res = await callWorker(env, "/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "upsert_character",
          arguments: {
            id: "keep_valid_anims_char",
            name: "Keep Valid Anims Char",
            bones: [{ id: "root", role: "root", parentId: null, length: 0 }],
            animations: {
              temp_attack: {
                durationFrames: 20,
                boneTracks: {
                  root: [{ frame: 0, rot: 15 }],
                },
              },
              idle: {
                durationFrames: 30,
                loop: true,
              },
              template_walk: {
                durationFrames: 24,
                loop: true,
              },
            },
          },
        },
      }),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      result: {
        isError?: boolean;
        structuredContent?: {
          animationNames?: string[];
          warnings?: string[];
        };
      };
    };

    expect(json.result.isError).not.toBe(true);
    expect(json.result.structuredContent?.animationNames).toEqual([
      "idle",
      "temp_attack",
      "template_walk",
    ]);
    expect(json.result.structuredContent?.warnings).toEqual([]);

    const getCharRes = await callWorker(
      env,
      "/api/characters/keep_valid_anims_char",
    );
    expect(getCharRes.status).toBe(200);
    const charJson = (await getCharRes.json()) as { character: CharacterSpec };
    expect(Object.keys(charJson.character.animations ?? {})).toEqual([
      "idle",
      "temp_attack",
      "template_walk",
    ]);
  });

  it("returns style-agnostic part image guide via get_image_creation_guide (generic & custom MAX_MCP_ASSET_BYTES)", async () => {
    const env: Env = { ...createTestEnv(), MAX_MCP_ASSET_BYTES: "131072" };
    const res = await callWorker(env, "/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "get_image_creation_guide", arguments: {} },
      }),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      result: {
        isError?: boolean;
        content: Array<{ type: string; text: string }>;
        structuredContent: {
          guideUri: string;
          stylePolicy: {
            artStyleConstrained: boolean;
            artStyle: string | null;
            summary: string;
          };
          technicalGuidelines: Record<string, string>;
          assetLimits: {
            supportedMimeTypes: string[];
            maxMcpAssetBytes: number;
            maxD1AssetBytes: number;
          };
          promptTemplates: {
            artStylePlaceholder: string;
            english: { template: string; negativeOrAvoid: string[] };
            japanese: { template: string; negativeOrAvoid: string[] };
          };
          characterBrief?: unknown;
        };
      };
    };

    expect(json.result.isError).not.toBe(true);
    const text = json.result.content[0].text;
    expect(text).toContain("Art Style Policy (Unconstrained)");
    expect(text).toContain("のりしろ");
    expect(text).toContain("chroma-key");

    const sc = json.result.structuredContent;
    expect(sc.guideUri).toBe("motion-editor://guides/part-image-creation");
    expect(sc.stylePolicy.artStyleConstrained).toBe(false);
    expect(sc.stylePolicy.artStyle).toBeNull();
    expect(sc.stylePolicy.summary.toLowerCase()).toContain("unconstrained");
    expect(sc.assetLimits.maxMcpAssetBytes).toBe(131072);
    expect(sc.assetLimits.maxD1AssetBytes).toBe(MAX_D1_ASSET_BYTES);
    expect(sc.assetLimits.supportedMimeTypes).toEqual([
      "image/png",
      "image/webp",
      "image/jpeg",
      "image/gif",
      "image/svg+xml",
    ]);
    expect(sc.promptTemplates.artStylePlaceholder).toBe("{artStyle}");
    expect(sc.promptTemplates.english.template).toContain("{artStyle}");
    expect(sc.promptTemplates.japanese.template).toContain("{artStyle}");
    expect(sc.promptTemplates.english.negativeOrAvoid.length).toBeGreaterThan(0);
    expect(sc.promptTemplates.japanese.negativeOrAvoid.length).toBeGreaterThan(0);
    expect(sc.characterBrief).toBeUndefined();
  });

  it("supports characterId, partId, artStyle, and error validation in get_image_creation_guide", async () => {
    const env = createTestEnv();
    const dragon = createSampleDragon();
    dragon.parts.body.r2Key = "projects/default/characters/enemy_dragon/parts/body.png";
    await callWorker(env, "/api/characters", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(dragon),
    });

    const callGuide = async (args: Record<string, unknown>) => {
      const res = await callWorker(env, "/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "get_image_creation_guide", arguments: args },
        }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as {
        result: {
          isError?: boolean;
          content: Array<{ type: string; text: string }>;
          structuredContent?: {
            stylePolicy?: { artStyleConstrained: boolean; artStyle: string | null };
            characterBrief?: {
              characterId: string;
              name: string;
              facing: string;
              artStyle?: string;
              targetPartId?: string;
              parts: Array<{
                id: string;
                hasAsset: boolean;
                slots: Array<{ slotId: string; boneId: string; zOrder: number }>;
                bones: Array<{ id: string; role: string }>;
                rigHints: string[];
                suggestedPrompt: { english: string; japanese: string };
              }>;
            };
          };
        };
      };
    };

    const fullChar = await callGuide({
      characterId: "enemy_dragon",
      artStyle: "16-bit pixel art",
    });
    expect(fullChar.result.isError).not.toBe(true);
    expect(fullChar.result.structuredContent?.stylePolicy?.artStyleConstrained).toBe(false);
    expect(fullChar.result.structuredContent?.stylePolicy?.artStyle).toBe(
      "16-bit pixel art",
    );
    const brief = fullChar.result.structuredContent?.characterBrief;
    expect(brief?.characterId).toBe("enemy_dragon");
    expect(brief?.facing).toBe("right");
    expect(brief?.artStyle).toBe("16-bit pixel art");
    expect(brief?.parts).toHaveLength(2);
    const bodyPart = brief?.parts.find((p) => p.id === "body");
    const wingPart = brief?.parts.find((p) => p.id === "wing_front");
    expect(bodyPart?.hasAsset).toBe(true);
    expect(wingPart?.hasAsset).toBe(false);
    expect(wingPart?.slots[0]).toMatchObject({
      slotId: "slot_wing",
      boneId: "wing",
    });
    expect(wingPart?.bones[0]).toMatchObject({ id: "wing", role: "wing" });
    expect(wingPart?.suggestedPrompt.english).toContain("16-bit pixel art");
    expect(wingPart?.suggestedPrompt.japanese).toContain("16-bit pixel art");

    const singlePart = await callGuide({
      characterId: "enemy_dragon",
      partId: "wing_front",
    });
    expect(singlePart.result.isError).not.toBe(true);
    expect(singlePart.result.structuredContent?.characterBrief?.targetPartId).toBe(
      "wing_front",
    );
    expect(singlePart.result.structuredContent?.characterBrief?.parts).toHaveLength(1);
    expect(singlePart.result.structuredContent?.characterBrief?.parts[0].id).toBe(
      "wing_front",
    );

    const missingChar = await callGuide({ characterId: "no_such_char" });
    expect(missingChar.result.isError).toBe(true);
    expect(missingChar.result.content[0].text).toContain("Character not found");

    const missingPart = await callGuide({
      characterId: "enemy_dragon",
      partId: "no_such_part",
    });
    expect(missingPart.result.isError).toBe(true);
    expect(missingPart.result.content[0].text).toContain("Part not found");

    const partWithoutChar = await callGuide({ partId: "wing_front" });
    expect(partWithoutChar.result.isError).toBe(true);
    expect(partWithoutChar.result.content[0].text).toContain(
      "partId requires characterId",
    );
  });

  it("handles MCP resources/list, resources/templates/list, and resources/read", async () => {
    const env = createTestEnv();
    const dragon = createSampleDragon();
    await callWorker(env, "/api/characters", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(dragon),
    });

    const mcpCall = async (method: string, params?: unknown) => {
      const res = await callWorker(env, "/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method,
          ...(params !== undefined ? { params } : {}),
        }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as {
        result?: Record<string, unknown>;
        error?: { code: number; message: string };
      };
    };

    const listRes = await mcpCall("resources/list");
    expect(listRes.result?.resources).toEqual([
      expect.objectContaining({
        uri: "motion-editor://guides/part-image-creation",
        mimeType: "text/markdown",
      }),
      expect.objectContaining({
        uri: "motion-editor://guides/motion-craft",
        mimeType: "text/markdown",
      }),
    ]);

    const templatesRes = await mcpCall("resources/templates/list");
    expect(templatesRes.result?.resourceTemplates).toEqual([
      expect.objectContaining({
        uriTemplate: "motion-editor://characters/{characterId}/image-guide",
        mimeType: "text/markdown",
      }),
    ]);

    const staticRead = await mcpCall("resources/read", {
      uri: "motion-editor://guides/part-image-creation",
    });
    const staticContents = staticRead.result?.contents as Array<{
      uri: string;
      mimeType: string;
      text: string;
    }>;
    expect(staticContents).toHaveLength(1);
    expect(staticContents[0].mimeType).toBe("text/markdown");
    expect(staticContents[0].text).toContain("Art Style Policy (Unconstrained)");

    const motionGuideRead = await mcpCall("resources/read", {
      uri: "motion-editor://guides/motion-craft",
    });
    const motionGuideContents = motionGuideRead.result?.contents as Array<{
      uri: string;
      mimeType: string;
      text: string;
    }>;
    expect(motionGuideContents).toHaveLength(1);
    expect(motionGuideContents[0].uri).toBe("motion-editor://guides/motion-craft");
    expect(motionGuideContents[0].mimeType).toBe("text/markdown");
    expect(motionGuideContents[0].text).toContain("Two-Stage Workflow");
    expect(motionGuideContents[0].text).toContain("Feedback Translation Recipes");

    const charRead = await mcpCall("resources/read", {
      uri: "motion-editor://characters/enemy_dragon/image-guide",
    });
    const charContents = charRead.result?.contents as Array<{
      uri: string;
      mimeType: string;
      text: string;
    }>;
    expect(charContents).toHaveLength(1);
    expect(charContents[0].text).toContain("Crimson Wyvern");
    expect(charContents[0].text).toContain("wing_front");

    const unknownCharRead = await mcpCall("resources/read", {
      uri: "motion-editor://characters/unknown_id/image-guide",
    });
    expect(unknownCharRead.error?.code).toBe(-32002);

    const unknownUriRead = await mcpCall("resources/read", {
      uri: "motion-editor://guides/does-not-exist",
    });
    expect(unknownUriRead.error?.code).toBe(-32002);
  });

  it("handles MCP prompts/list and prompts/get with validation", async () => {
    const env = createTestEnv();
    const dragon = createSampleDragon();
    await callWorker(env, "/api/characters", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(dragon),
    });

    const mcpCall = async (method: string, params?: unknown) => {
      const res = await callWorker(env, "/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method,
          ...(params !== undefined ? { params } : {}),
        }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as {
        result?: Record<string, unknown>;
        error?: { code: number; message: string };
      };
    };

    const listPrompts = await mcpCall("prompts/list");
    const prompts = listPrompts.result?.prompts as Array<{ name: string }>;
    expect(prompts.map((p) => p.name)).toEqual([
      "create_part_image_prompt",
      "plan_character_part_assets",
      "design_natural_motion",
      "refine_motion_from_feedback",
    ]);

    const genericPrompt = await mcpCall("prompts/get", {
      name: "create_part_image_prompt",
      arguments: {},
    });
    const genericMsgs = genericPrompt.result?.messages as Array<{
      role: string;
      content: { type: string; text: string };
    }>;
    expect(genericMsgs[0].role).toBe("user");
    expect(genericMsgs[0].content.text).toContain("{artStyle}");
    expect(genericMsgs[0].content.text).toContain("Do NOT force a fixed art style");

    const specificPrompt = await mcpCall("prompts/get", {
      name: "create_part_image_prompt",
      arguments: {
        characterId: "enemy_dragon",
        partId: "wing_front",
        artStyle: "watercolor painterly",
      },
    });
    const specificMsgs = specificPrompt.result?.messages as Array<{
      role: string;
      content: { type: string; text: string };
    }>;
    expect(specificMsgs[0].content.text).toContain("wing_front");
    expect(specificMsgs[0].content.text).toContain("watercolor painterly");
    expect(specificMsgs[0].content.text).not.toContain("Dragon Body");

    const planPrompt = await mcpCall("prompts/get", {
      name: "plan_character_part_assets",
      arguments: {
        characterId: "enemy_dragon",
      },
    });
    const planMsgs = planPrompt.result?.messages as Array<{
      role: string;
      content: { type: string; text: string };
    }>;
    expect(planMsgs[0].content.text).toContain("Crimson Wyvern");
    expect(planMsgs[0].content.text).toContain("body");
    expect(planMsgs[0].content.text).toContain("wing_front");
    expect(planMsgs[0].content.text).toContain("UNCONSTRAINED");

    const missingRequired = await mcpCall("prompts/get", {
      name: "plan_character_part_assets",
      arguments: {},
    });
    expect(missingRequired.error?.code).toBe(-32602);

    const designMotionPrompt = await mcpCall("prompts/get", {
      name: "design_natural_motion",
      arguments: {
        characterId: "enemy_dragon",
        animationName: "wing_slam",
        motionGoal: "Heavy aerial wing slam with anticipation and follow-through",
        styleNotes: "Weighty boss feel at 60fps",
      },
    });
    const designMotionMsgs = designMotionPrompt.result?.messages as Array<{
      role: string;
      content: { type: string; text: string };
    }>;
    expect(designMotionMsgs[0].role).toBe("user");
    expect(designMotionMsgs[0].content.text).toContain("Crimson Wyvern");
    expect(designMotionMsgs[0].content.text).toContain("wing_slam");
    expect(designMotionMsgs[0].content.text).toContain("Heavy aerial wing slam");
    expect(designMotionMsgs[0].content.text).toContain("Weighty boss feel at 60fps");

    const refineMotionPrompt = await mcpCall("prompts/get", {
      name: "refine_motion_from_feedback",
      arguments: {
        characterId: "enemy_dragon",
        animationName: "idle",
        feedback: "動きがロボットっぽくて硬い",
      },
    });
    const refineMotionMsgs = refineMotionPrompt.result?.messages as Array<{
      role: string;
      content: { type: string; text: string };
    }>;
    expect(refineMotionMsgs[0].role).toBe("user");
    expect(refineMotionMsgs[0].content.text).toContain("Crimson Wyvern");
    expect(refineMotionMsgs[0].content.text).toContain("idle");
    expect(refineMotionMsgs[0].content.text).toContain("stiff_robotic_linear");

    const missingMotionGoal = await mcpCall("prompts/get", {
      name: "design_natural_motion",
      arguments: { characterId: "enemy_dragon" },
    });
    expect(missingMotionGoal.error?.code).toBe(-32602);

    const missingRefineFeedback = await mcpCall("prompts/get", {
      name: "refine_motion_from_feedback",
      arguments: { characterId: "enemy_dragon", animationName: "idle" },
    });
    expect(missingRefineFeedback.error?.code).toBe(-32602);

    const unknownCharPrompt = await mcpCall("prompts/get", {
      name: "design_natural_motion",
      arguments: { characterId: "missing_char", motionGoal: "slash" },
    });
    expect(unknownCharPrompt.error?.code).toBe(-32602);

    const unknownPrompt = await mcpCall("prompts/get", {
      name: "nonexistent_prompt",
      arguments: {},
    });
    expect(unknownPrompt.error?.code).toBe(-32602);
  });

  it("returns motion craft guide, feedback recipes, and character/animation context via get_motion_craft_guide", async () => {
    const env = createTestEnv();
    const dragon = createSampleDragon();
    dragon.animations.idle.boneTracks = {
      root: [{ frame: 0, x: 0, y: 0, rot: 0, sx: 1, sy: 1 }],
      wing: [{ frame: 0, x: 10, y: 20, rot: -15, sx: 1, sy: 1, ease: "cubic-in-out" }],
    };
    await callWorker(env, "/api/characters", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(dragon),
    });

    const callGuide = async (args: Record<string, unknown>) => {
      const res = await callWorker(env, "/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "get_motion_craft_guide", arguments: args },
        }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as {
        result: {
          isError?: boolean;
          content: Array<{ type: string; text: string }>;
          structuredContent?: {
            guideUri: string;
            conventionsSummary: {
              coordinateSpace: string;
              easingValues: string[];
              defaultFps: number;
            };
            feedbackRecipes: Array<{ id: string }>;
            matchedFeedbackRecipes?: Array<{ id: string }>;
            visualCritiqueRubric: { criteria: Array<{ id: string }> };
            characterBrief?: {
              characterId: string;
              bones: Array<{ id: string }>;
              existingAnimations: string[];
            };
            animationBrief?: {
              animationName: string;
              durationFrames: number;
              loop: boolean;
              usedBoneIds: string[];
            };
          };
        };
      };
    };

    const generic = await callGuide({});
    expect(generic.result.isError).not.toBe(true);
    const genericText = generic.result.content[0].text;
    expect(genericText).toContain("Two-Stage Workflow");
    expect(genericText).toContain("cubic-in");
    expect(genericText).toContain("cubic-out");
    expect(genericText).toContain("cubic-in-out");
    expect(genericText).toContain("stepped");
    expect(genericText).toContain("Visual Critique Rubric");
    expect(generic.result.structuredContent?.guideUri).toBe(
      "motion-editor://guides/motion-craft",
    );
    expect(generic.result.structuredContent?.conventionsSummary.defaultFps).toBe(60);
    expect(generic.result.structuredContent?.conventionsSummary.easingValues).toEqual([
      "linear",
      "stepped",
      "cubic-in",
      "cubic-out",
      "cubic-in-out",
    ]);
    expect(generic.result.structuredContent?.feedbackRecipes.length).toBeGreaterThanOrEqual(18);
    expect(generic.result.structuredContent?.visualCritiqueRubric.criteria).toHaveLength(4);
    expect(generic.result.structuredContent?.characterBrief).toBeUndefined();
    expect(genericText).toContain("ファンタジー");

    const contextual = await callGuide({
      characterId: "enemy_dragon",
      animationName: "idle",
      feedback: "ロボットっぽくて硬いし、腕先の遅れがなくて迫力がない",
    });
    expect(contextual.result.isError).not.toBe(true);
    const sc = contextual.result.structuredContent;
    expect(sc?.characterBrief?.characterId).toBe("enemy_dragon");
    expect(sc?.characterBrief?.bones.map((b) => b.id)).toEqual(["root", "wing"]);
    expect(sc?.characterBrief?.existingAnimations).toContain("idle");
    expect(sc?.animationBrief).toMatchObject({
      animationName: "idle",
      durationFrames: 40,
      loop: true,
      usedBoneIds: ["root", "wing"],
    });
    const matchedIds = sc?.matchedFeedbackRecipes?.map((r) => r.id) ?? [];
    expect(matchedIds).toContain("stiff_robotic_linear");
    expect(matchedIds).toContain("secondary_motion_lag_missing");
    expect(matchedIds).toContain("weak_lacks_punch");
    expect(contextual.result.content[0].text).toContain("Highlighted Feedback Recipes");

    const fantasyCases: Array<{ feedback: string; expectedTopId: string }> = [
      {
        feedback: "ボスの攻撃予兆が分かりにくい",
        expectedTopId: "enemy_telegraph_unreadable",
      },
      {
        feedback: "剣の斬撃が手打ちに見える",
        expectedTopId: "melee_slash_no_step_or_arc",
      },
      {
        feedback: "魔法の反動がない",
        expectedTopId: "magic_cast_flat_no_recoil",
      },
      {
        feedback: "ジャンプの着地がフワフワ",
        expectedTopId: "jump_landing_no_weight",
      },
      {
        feedback: "斬った手応えがなく空気を切っている",
        expectedTopId: "missing_hitstop_or_impact",
      },
      {
        feedback: "プレイヤーの操作がもっさりして発生が遅い",
        expectedTopId: "player_startup_sluggish",
      },
      {
        feedback: "回避ダッシュにスピード感がない",
        expectedTopId: "dodge_dash_no_speed",
      },
      {
        feedback: "シルエットが潰れて何をしているか見づらい",
        expectedTopId: "silhouette_muddled_twinning",
      },
      {
        feedback: "被弾のノックバックが弱々しい",
        expectedTopId: "hit_flinch_knockback_weak",
      },
      {
        feedback: "Boss attack telegraph windup is unreadable",
        expectedTopId: "enemy_telegraph_unreadable",
      },
    ];

    for (const tc of fantasyCases) {
      const res = await callGuide({ feedback: tc.feedback });
      expect(res.result.isError).not.toBe(true);
      const ids = res.result.structuredContent?.matchedFeedbackRecipes?.map((r) => r.id) ?? [];
      expect(ids).toContain(tc.expectedTopId);
      expect(ids[0]).toBe(tc.expectedTopId);
    }

    const enMultiRes = await callGuide({
      feedback: "Boss telegraph windup is unreadable and greatsword slash feels arm-only with missing hitstop",
    });
    const enMultiIds =
      enMultiRes.result.structuredContent?.matchedFeedbackRecipes?.map((r) => r.id) ?? [];
    expect(enMultiIds).toContain("enemy_telegraph_unreadable");
    expect(enMultiIds).toContain("melee_slash_no_step_or_arc");
    expect(enMultiIds).toContain("missing_hitstop_or_impact");

    const missingChar = await callGuide({ characterId: "does_not_exist" });
    expect(missingChar.result.isError).toBe(true);
    expect(missingChar.result.content[0].text).toContain("Character not found");
  });

  it("supports apply_motion_ops (dryRun, rollback, deletions), inspect_motion_frame, analyze_motion, and rejects removed legacy tools", async () => {
    const env = createTestEnv();
    const dragon = createSampleDragon();
    await callWorker(env, "/api/characters", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(dragon),
    });

    const callMcp = async (name: string, args: Record<string, unknown>) => {
      const res = await callWorker(env, "/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as {
        result: {
          content: Array<{ type: string; text: string }>;
          structuredContent?: Record<string, unknown>;
          isError?: boolean;
        };
      };
    };

    // 1. Removed legacy tools must return Unknown MCP tool error
    for (const legacyTool of [
      "upsert_bone_keyframes",
      "upsert_mesh_keyframes",
      "set_attack_window",
    ]) {
      const res = await callMcp(legacyTool, {
        characterId: "enemy_dragon",
        animationName: "idle",
      });
      expect(res.result.isError).toBe(true);
      expect(res.result.content[0]?.text).toContain("Unknown MCP tool");
    }

    // 2. dryRun validates and previews diff/analysis without persisting
    const dryRes = await callMcp("apply_motion_ops", {
      characterId: "enemy_dragon",
      animationName: "slash_test",
      dryRun: true,
      ops: [
        { op: "set_meta", durationFrames: 20, loop: false },
        { op: "upsert_bone_key", boneId: "wing", frame: 0, rot: 0 },
        { op: "upsert_bone_key", boneId: "wing", frame: 5, rot: 90, ease: "cubic-out" },
      ],
    });
    expect(dryRes.result.isError).not.toBe(true);
    expect(dryRes.result.content).toHaveLength(1);
    expect(dryRes.result.content[0].text).toContain("[DRY-RUN]");
    expect(dryRes.result.structuredContent?.dryRun).toBe(true);
    expect(dryRes.result.structuredContent?.appliedCount).toBe(3);
    const afterDryGet = await callWorker(
      env,
      "/api/characters/enemy_dragon/animations/slash_test",
    );
    expect(afterDryGet.status).toBe(404);

    // 3. Normal execution across bone/mesh/slotOrder/phases/box/events
    const applyRes = await callMcp("apply_motion_ops", {
      characterId: "enemy_dragon",
      animationName: "slash_test",
      ops: [
        { op: "set_meta", durationFrames: 24, loop: false },
        {
          op: "set_phases",
          phases: [
            { name: "anticipation", startFrame: 0, endFrame: 5 },
            { name: "active", startFrame: 6, endFrame: 12 },
            { name: "recovery", startFrame: 13, endFrame: 23 },
          ],
        },
        { op: "upsert_bone_key", boneId: "root", frame: 0, x: 0, y: 0, rot: 0 },
        { op: "upsert_bone_key", boneId: "wing", frame: 0, rot: -20, ease: "cubic-in" },
        { op: "upsert_bone_key", boneId: "wing", frame: 6, rot: 65, ease: "cubic-out" },
        {
          op: "upsert_mesh_key",
          slotId: "slot_wing",
          frame: 6,
          offsets: [{ c: 2, r: 1, dx: 8, dy: -4 }],
        },
        {
          op: "upsert_slot_order_key",
          slotId: "slot_wing",
          frame: 6,
          zOrder: 5,
        },
        {
          op: "upsert_box",
          id: "hb_wing",
          type: "hitbox",
          boneId: "wing",
          startFrame: 6,
          endFrame: 12,
          x: 20,
          y: 10,
          w: 50,
          h: 40,
          payload: { damage: 15 },
        },
        { op: "upsert_event", frame: 6, name: "play_se", params: { cue: "slash" } },
      ],
    });
    expect(applyRes.result.isError).not.toBe(true);
    expect(applyRes.result.content).toHaveLength(1);
    expect(applyRes.result.structuredContent?.appliedCount).toBe(9);

    // 4. Invalid op alongside valid ops rolls back atomically without partial persistence
    const badRes = await callMcp("apply_motion_ops", {
      characterId: "enemy_dragon",
      animationName: "slash_test",
      ops: [
        { op: "upsert_bone_key", boneId: "wing", frame: 10, rot: 12 },
        { op: "upsert_bone_key", boneId: "unknown_bone", frame: 12, rot: 30 },
      ],
    });
    expect(badRes.result.isError).toBe(true);
    expect(badRes.result.content[0].text).toContain("unknown_bone");
    const afterBadAnim = await callWorker(
      env,
      "/api/characters/enemy_dragon/animations/slash_test",
    );
    const afterBadJson = (await afterBadAnim.json()) as { animation: AnimationSpec };
    expect(afterBadJson.animation.boneTracks.wing.map((k) => k.frame)).toEqual([0, 6]);
    expect(afterBadJson.animation.boneTracks.wing.every((k) => k._aiEdited === true)).toBe(true);
    expect(afterBadJson.animation.meshTracks.slot_wing[0]._aiEdited).toBe(true);
    expect(afterBadJson.animation.slotOrderTracks.slot_wing[0]._aiEdited).toBe(true);

    // 5. inspect_motion_frame returns compact text and accurate structured inspection
    const inspectRes = await callMcp("inspect_motion_frame", {
      characterId: "enemy_dragon",
      animationName: "slash_test",
      frame: 6,
      boneIds: ["wing"],
      includeSlots: true,
    });
    expect(inspectRes.result.isError).not.toBe(true);
    expect(inspectRes.result.content).toHaveLength(1);
    const inspection = inspectRes.result.structuredContent?.inspection as {
      frame: number;
      phases: string[];
      bones: Array<{ boneId: string; local: { rot: number }; world: { rot: number } }>;
      activeBoxes: Array<{ id: string }>;
      events: Array<{ name: string }>;
      slotOrder?: Array<{ slotId: string; zOrder: number }>;
    };
    expect(inspection.frame).toBe(6);
    expect(inspection.phases).toEqual(["active"]);
    expect(inspection.bones).toHaveLength(1);
    expect(inspection.bones[0].boneId).toBe("wing");
    expect(inspection.bones[0].local.rot).toBeCloseTo(65, 4);
    expect(inspection.activeBoxes.map((b) => b.id)).toEqual(["hb_wing"]);
    expect(inspection.events.map((e) => e.name)).toEqual(["play_se"]);
    expect(inspection.slotOrder?.find((s) => s.slotId === "slot_wing")?.zOrder).toBe(5);

    // 6. analyze_motion returns compact text and accurate structured analysis
    const analyzeRes = await callMcp("analyze_motion", {
      characterId: "enemy_dragon",
      animationName: "slash_test",
    });
    expect(analyzeRes.result.isError).not.toBe(true);
    expect(analyzeRes.result.content).toHaveLength(1);
    const analysis = analyzeRes.result.structuredContent?.analysis as {
      durationFrames: number;
      hitboxRanges: Array<{ boxId: string; ranges: Array<[number, number]> }>;
      movingBones: Array<{ boneId: string }>;
    };
    expect(analysis.durationFrames).toBe(24);
    expect(analysis.hitboxRanges).toEqual([
      { boxId: "hb_wing", boneId: "wing", ranges: [[6, 12]] },
    ]);
    expect(analysis.movingBones.map((b) => b.boneId)).toContain("wing");

    // 7. Deletion ops remove keyframes
    const delRes = await callMcp("apply_motion_ops", {
      characterId: "enemy_dragon",
      animationName: "slash_test",
      ops: [
        { op: "delete_bone_key", boneId: "wing", frame: 6 },
        { op: "delete_mesh_key", slotId: "slot_wing", frame: 6 },
        { op: "delete_slot_order_key", slotId: "slot_wing", frame: 6 },
      ],
    });
    expect(delRes.result.isError).not.toBe(true);
    expect(delRes.result.structuredContent?.appliedCount).toBe(3);
    const afterDelAnim = await callWorker(
      env,
      "/api/characters/enemy_dragon/animations/slash_test",
    );
    const afterDelJson = (await afterDelAnim.json()) as { animation: AnimationSpec };
    expect(afterDelJson.animation.boneTracks.wing.map((k) => k.frame)).toEqual([0]);
    expect(afterDelJson.animation.meshTracks.slot_wing).toBeUndefined();
    expect(afterDelJson.animation.slotOrderTracks.slot_wing).toBeUndefined();
  });
});
