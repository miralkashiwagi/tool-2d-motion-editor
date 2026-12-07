import type {
  AnimationSpec,
  CharacterSpec,
  SyncChangeEvent,
} from "@motion-editor/shared";
import { authorizeRequest } from "./auth";
import { handleMcpRequest } from "./mcp";
import { notifySyncHub } from "./syncHub";
import {
  attachPartAsset,
  createSnapshot,
  deleteAnimation,
  deleteCharacter,
  getAnimation,
  getAsset,
  getCharacter,
  listCharacters,
  listRevisions,
  partAssetKey,
  putAnimation,
  putAsset,
  resolveDefaultProjectId,
  restoreRevision,
  StorageError,
  upsertCharacter,
  type Env,
} from "./storage";
import { importCharacterZipBuffer } from "./zip";

export type { Env } from "./storage";
export { SyncHub } from "./syncHub";

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Authorization, x-asset-key, x-client-id, Mcp-Session-Id, Mcp-Protocol-Version",
};

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "application/json",
    },
  });
}

async function parseJsonBody<T>(request: Request): Promise<T> {
  try {
    return (await request.json()) as T;
  } catch {
    throw new StorageError(400, "Invalid JSON request body.");
  }
}

async function parseOptionalJsonBody<T>(request: Request): Promise<T | null> {
  const text = await request.text();
  if (!text.trim()) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new StorageError(400, "Invalid JSON request body.");
  }
}

function isFileLike(value: unknown): value is Blob & { name?: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "arrayBuffer" in value &&
    typeof (value as Blob).arrayBuffer === "function"
  );
}

function parseOptionalDimension(raw: unknown): number | undefined {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw > 0 ? raw : undefined;
  }
  if (typeof raw === "string" && raw.trim() !== "") {
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
  }
  return undefined;
}

async function handleRoute(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const { pathname } = url;
  const method = request.method.toUpperCase();

  if (method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  if (method === "GET" && pathname === "/health") {
    return jsonResponse({
      ok: true,
      service: "tool-2d-motion-editor-worker",
      authRequired: Boolean(env.API_AUTH_TOKEN?.trim()),
    });
  }

  if (pathname === "/mcp" || pathname.startsWith("/api/")) {
    const authError = await authorizeRequest(request, env, CORS_HEADERS, {
      allowQueryToken: pathname === "/api/ws",
    });
    if (authError) return authError;
  }

  if (method === "GET" && pathname === "/api/ws") {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return jsonResponse({ error: "Expected Upgrade: websocket" }, 426);
    }
    if (!env.SYNC_HUB) {
      return jsonResponse(
        { error: "SyncHub Durable Object is not configured." },
        503,
      );
    }
    const stub = env.SYNC_HUB.get(env.SYNC_HUB.idFromName("global"));
    return stub.fetch(
      new Request("https://sync-hub/connect", {
        method: "GET",
        headers: request.headers,
      }),
    );
  }

  const clientId = request.headers.get("x-client-id")?.trim() || undefined;
  const notifyHuman = (
    event: Omit<SyncChangeEvent, "updatedAt" | "source" | "clientId">,
  ) =>
    notifySyncHub(env, {
      ...event,
      updatedAt: new Date().toISOString(),
      source: "human",
      clientId,
    });

  if (pathname === "/mcp") {
    if (method === "POST") {
      return handleMcpRequest(request, env, CORS_HEADERS);
    }
    if (method === "GET") {
      return new Response(JSON.stringify({ error: "Method Not Allowed" }), {
        status: 405,
        headers: {
          ...CORS_HEADERS,
          Allow: "POST, DELETE, OPTIONS",
          "Content-Type": "application/json",
        },
      });
    }
    if (method === "DELETE") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
  }

  if (method === "POST" && pathname === "/api/characters/import-zip") {
    const contentType = (request.headers.get("content-type") || "").toLowerCase();
    let projectId = url.searchParams.get("projectId") || undefined;
    let buffer: ArrayBuffer;

    if (contentType.includes("multipart/form-data")) {
      const form = await request.formData();
      const file = form.get("file");
      if (!isFileLike(file)) {
        throw new StorageError(
          400,
          "Multipart form-data must include a 'file' field.",
        );
      }
      const formProjectId = form.get("projectId");
      if (typeof formProjectId === "string" && formProjectId.trim()) {
        projectId = formProjectId.trim();
      }
      buffer = await file.arrayBuffer();
    } else {
      buffer = await request.arrayBuffer();
    }

    if (buffer.byteLength === 0) {
      throw new StorageError(400, "ZIP payload is empty.");
    }

    const result = await importCharacterZipBuffer(env, buffer, { projectId });
    await notifyHuman({
      type: "character.updated",
      characterId: result.character.id,
    });
    return jsonResponse(result, 201);
  }

  if (pathname === "/api/characters") {
    if (method === "GET") {
      const characters = await listCharacters(env);
      return jsonResponse({ characters });
    }
    if (method === "POST") {
      const body = await parseJsonBody<CharacterSpec>(request);
      const character = await upsertCharacter(env, body);
      await notifyHuman({
        type: "character.updated",
        characterId: character.id,
      });
      return jsonResponse({ character }, 201);
    }
  }

  if (pathname === "/api/assets" && method === "POST") {
    const contentType = (request.headers.get("content-type") || "").toLowerCase();
    let key =
      request.headers.get("x-asset-key") ||
      url.searchParams.get("key") ||
      undefined;
    let assetContentType: string | undefined;
    let body: ArrayBuffer;

    if (contentType.includes("multipart/form-data")) {
      const form = await request.formData();
      const file = form.get("file");
      if (!isFileLike(file)) {
        throw new StorageError(
          400,
          "Multipart form-data must include a 'file' field.",
        );
      }
      const formKey = form.get("key");
      if (typeof formKey === "string" && formKey.trim()) {
        key = formKey.trim();
      }
      if (!key) {
        const charId = form.get("characterId");
        const projectId =
          (typeof form.get("projectId") === "string" &&
            (form.get("projectId") as string).trim()) ||
          resolveDefaultProjectId(env);
        const filename =
          (typeof form.get("filename") === "string" &&
            (form.get("filename") as string).trim()) ||
          file.name ||
          `asset-${crypto.randomUUID()}`;
        key =
          typeof charId === "string" && charId.trim()
            ? partAssetKey(projectId, charId.trim(), filename)
            : `assets/${filename}`;
      }
      const formType = form.get("contentType");
      assetContentType =
        (typeof formType === "string" && formType.trim()) ||
        (file.type ? file.type : undefined);
      body = await file.arrayBuffer();
    } else {
      if (!key) {
        throw new StorageError(
          400,
          "Asset key is required via 'x-asset-key' header or '?key=' query parameter.",
        );
      }
      assetContentType = request.headers.get("content-type") || undefined;
      body = await request.arrayBuffer();
    }

    const stored = await putAsset(env, key, body, assetContentType);
    await notifyHuman({
      type: "asset.updated",
      assetKey: stored.key,
    });
    return jsonResponse(stored, 201);
  }

  if (method === "GET" && pathname.startsWith("/api/assets/")) {
    const rawKey = pathname.slice("/api/assets/".length);
    if (!rawKey) {
      throw new StorageError(400, "Asset key is required.");
    }
    const key = decodeURIComponent(rawKey);
    const asset = await getAsset(env, key);
    if (!asset) {
      return jsonResponse({ error: `Asset not found: ${key}` }, 404);
    }
    return new Response(asset.body, {
      status: 200,
      headers: {
        ...CORS_HEADERS,
        "Content-Type": asset.contentType,
        "Cache-Control": "public, max-age=3600",
      },
    });
  }

  const restoreMatch = pathname.match(/^\/api\/revisions\/([^/]+)\/restore$/);
  if (restoreMatch && method === "POST") {
    const revId = decodeURIComponent(restoreMatch[1]);
    const restored = await restoreRevision(env, revId);
    if (!restored) {
      return jsonResponse({ error: `Revision not found: ${revId}` }, 404);
    }
    await notifyHuman({
      type: "animation.updated",
      characterId: restored.characterId,
      animationName: restored.animationName,
    });
    return jsonResponse(restored);
  }

  const snapshotsMatch = pathname.match(
    /^\/api\/characters\/([^/]+)\/animations\/([^/]+)\/snapshots$/,
  );
  if (snapshotsMatch && method === "POST") {
    const charId = decodeURIComponent(snapshotsMatch[1]);
    const animName = decodeURIComponent(snapshotsMatch[2]);
    const body = await parseOptionalJsonBody<{
      source?: "human" | "ai";
      note?: string;
    }>(request);
    const source = body?.source === "ai" ? "ai" : "human";
    const snapshot = await createSnapshot(
      env,
      charId,
      animName,
      source,
      body?.note,
    );
    return jsonResponse(snapshot, 201);
  }

  const revisionsMatch = pathname.match(
    /^\/api\/characters\/([^/]+)\/animations\/([^/]+)\/revisions$/,
  );
  if (revisionsMatch && method === "GET") {
    const charId = decodeURIComponent(revisionsMatch[1]);
    const animName = decodeURIComponent(revisionsMatch[2]);
    const revisions = await listRevisions(env, charId, animName);
    return jsonResponse({ revisions });
  }

  const animMatch = pathname.match(
    /^\/api\/characters\/([^/]+)\/animations\/([^/]+)$/,
  );
  if (animMatch) {
    const charId = decodeURIComponent(animMatch[1]);
    const animName = decodeURIComponent(animMatch[2]);
    if (method === "GET") {
      const animation = await getAnimation(env, charId, animName);
      if (!animation) {
        return jsonResponse(
          { error: `Animation not found: ${charId}/${animName}` },
          404,
        );
      }
      return jsonResponse({
        characterId: charId,
        animationName: animName,
        animation,
      });
    }
    if (method === "PUT") {
      const body = await parseJsonBody<
        AnimationSpec | { animation: AnimationSpec }
      >(request);
      const animation =
        "animation" in body && body.animation ? body.animation : (body as AnimationSpec);
      const saved = await putAnimation(env, charId, animName, animation);
      await notifyHuman({
        type: "animation.updated",
        characterId: charId,
        animationName: animName,
      });
      return jsonResponse(saved);
    }
    if (method === "DELETE") {
      const result = await deleteAnimation(env, charId, animName);
      if (!result.deleted) {
        return jsonResponse(
          { error: `Animation not found: ${charId}/${animName}` },
          404,
        );
      }
      await notifyHuman({
        type: "animation.deleted",
        characterId: charId,
        animationName: animName,
      });
      return jsonResponse({
        characterId: charId,
        animationName: animName,
        ...result,
      });
    }
  }

  const partAssetMatch = pathname.match(
    /^\/api\/characters\/([^/]+)\/parts\/([^/]+)\/asset$/,
  );
  if (partAssetMatch && method === "POST") {
    const charId = decodeURIComponent(partAssetMatch[1]);
    const partId = decodeURIComponent(partAssetMatch[2]);
    const reqContentType = (
      request.headers.get("content-type") || ""
    ).toLowerCase();

    let body: ArrayBuffer;
    let assetContentType: string | undefined;
    let filename = url.searchParams.get("filename")?.trim() || undefined;
    let w = parseOptionalDimension(url.searchParams.get("w"));
    let h = parseOptionalDimension(url.searchParams.get("h"));

    if (reqContentType.includes("multipart/form-data")) {
      const form = await request.formData();
      const file = form.get("file");
      if (!isFileLike(file)) {
        throw new StorageError(
          400,
          "Multipart form-data must include a 'file' field.",
        );
      }
      const formFilename = form.get("filename");
      if (typeof formFilename === "string" && formFilename.trim()) {
        filename = formFilename.trim();
      } else if (!filename && file.name) {
        filename = file.name;
      }
      const formType = form.get("contentType");
      assetContentType =
        (typeof formType === "string" && formType.trim()) ||
        (file.type ? file.type : undefined);
      const formW = parseOptionalDimension(form.get("w"));
      if (formW !== undefined) w = formW;
      const formH = parseOptionalDimension(form.get("h"));
      if (formH !== undefined) h = formH;
      body = await file.arrayBuffer();
    } else {
      assetContentType = request.headers.get("content-type") || undefined;
      body = await request.arrayBuffer();
    }

    const result = await attachPartAsset(env, {
      characterId: charId,
      partId,
      body,
      contentType: assetContentType,
      filename,
      w,
      h,
    });
    await notifyHuman({
      type: "asset.updated",
      assetKey: result.r2Key,
    });
    await notifyHuman({
      type: "character.updated",
      characterId: result.characterId,
    });
    return jsonResponse(result, 201);
  }

  const charMatch = pathname.match(/^\/api\/characters\/([^/]+)$/);
  if (charMatch) {
    const charId = decodeURIComponent(charMatch[1]);
    if (method === "GET") {
      const character = await getCharacter(env, charId);
      if (!character) {
        return jsonResponse({ error: `Character not found: ${charId}` }, 404);
      }
      return jsonResponse({ character });
    }
    if (method === "PUT") {
      const body = await parseJsonBody<CharacterSpec>(request);
      const character = await upsertCharacter(env, { ...body, id: charId });
      await notifyHuman({
        type: "character.updated",
        characterId: charId,
      });
      return jsonResponse({ character });
    }
    if (method === "DELETE") {
      const result = await deleteCharacter(env, charId);
      if (!result.deleted) {
        return jsonResponse({ error: `Character not found: ${charId}` }, 404);
      }
      await notifyHuman({
        type: "character.deleted",
        characterId: charId,
      });
      return jsonResponse({
        characterId: charId,
        ...result,
      });
    }
  }

  if (env.ASSETS && typeof env.ASSETS.fetch === "function") {
    return env.ASSETS.fetch(request);
  }

  return jsonResponse({ error: `Not Found: ${method} ${pathname}` }, 404);
}

export default {
  async fetch(
    request: Request,
    env: Env,
    _ctx: ExecutionContext,
  ): Promise<Response> {
    try {
      return await handleRoute(request, env);
    } catch (err) {
      if (err instanceof StorageError) {
        return jsonResponse({ error: err.message }, err.status);
      }
      const message = err instanceof Error ? err.message : String(err);
      return jsonResponse({ error: message }, 500);
    }
  },
};
