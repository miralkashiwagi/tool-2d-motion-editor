import type { AnimationSpec, CharacterSpec } from "@motion-editor/shared";

const STORAGE_API_BASE_KEY = "motion_editor_api_base";
const STORAGE_AUTH_TOKEN_KEY = "motion_editor_auth_token";

const CLIENT_ID =
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `client-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

export function getClientId(): string {
  return CLIENT_ID;
}

export interface ConnectionConfig {
  apiBaseUrl: string;
  authToken: string;
}

export interface HealthResponse {
  ok: boolean;
  service?: string;
  authRequired?: boolean;
}

export interface CharacterSummary {
  id: string;
  projectId?: string;
  name: string;
  archetypeHint?: string;
  animations?: string[];
  updatedAt?: string;
}

export interface ApiResult<T> {
  ok: boolean;
  data?: T;
  error?: string;
  status?: number;
}

export interface ImportZipServerResponse {
  character: CharacterSpec;
  uploadedAssets: Array<{
    partId: string;
    r2Key: string;
    contentType: string;
    size: number;
  }>;
  warnings: string[];
}

export interface UploadedAssetResponse {
  key: string;
  contentType: string;
  size: number;
}

export interface SnapshotResponse {
  revisionId: string;
  r2SnapshotKey: string;
  createdAt: string;
}

const assetUrlCache = new Map<string, string>();
const assetInFlight = new Map<string, Promise<string | null>>();

function readStorageItem(key: string): string {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function writeStorageItem(key: string, value: string): void {
  try {
    if (value) {
      localStorage.setItem(key, value);
    } else {
      localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

export function getConnectionConfig(): ConnectionConfig {
  return {
    apiBaseUrl: readStorageItem(STORAGE_API_BASE_KEY).trim().replace(/\/+$/, ""),
    authToken: readStorageItem(STORAGE_AUTH_TOKEN_KEY).trim(),
  };
}

export function setConnectionConfig(
  partial: Partial<ConnectionConfig>,
): ConnectionConfig {
  const prev = getConnectionConfig();
  const next: ConnectionConfig = {
    apiBaseUrl:
      partial.apiBaseUrl !== undefined
        ? partial.apiBaseUrl.trim().replace(/\/+$/, "")
        : prev.apiBaseUrl,
    authToken:
      partial.authToken !== undefined
        ? partial.authToken.trim()
        : prev.authToken,
  };
  writeStorageItem(STORAGE_API_BASE_KEY, next.apiBaseUrl);
  writeStorageItem(STORAGE_AUTH_TOKEN_KEY, next.authToken);
  return next;
}

export function hasAuthToken(): boolean {
  return getConnectionConfig().authToken.length > 0;
}

export function getSyncWebSocketUrl(): string {
  const { apiBaseUrl, authToken } = getConnectionConfig();
  const base = apiBaseUrl || window.location.origin;
  const url = new URL("/api/ws", base);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  if (authToken) {
    url.searchParams.set("token", authToken);
  }
  return url.toString();
}

function resolveApiUrl(path: string): string {
  const { apiBaseUrl } = getConnectionConfig();
  if (!apiBaseUrl) return path;
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  return `${apiBaseUrl}${normalizedPath}`;
}

async function safeFetch(
  input: string,
  init?: RequestInit,
  timeoutMs = 8000,
  options?: { skipAuth?: boolean },
): Promise<Response | null> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers = new Headers(init?.headers);
    headers.set("x-client-id", CLIENT_ID);
    const { authToken } = getConnectionConfig();
    if (!options?.skipAuth && authToken && !headers.has("Authorization")) {
      headers.set("Authorization", `Bearer ${authToken}`);
    }
    return await fetch(resolveApiUrl(input), {
      ...init,
      headers,
      signal: controller.signal,
    });
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

async function readErrorMessage(res: Response): Promise<string> {
  if (res.status === 401) {
    return "認証が必要です（接続設定から Bearer トークンを入力）";
  }
  try {
    const data = (await res.json()) as { error?: string };
    if (data && typeof data.error === "string") return data.error;
  } catch {
    // Ignore non-JSON error payloads.
  }
  return `HTTP ${res.status} ${res.statusText}`;
}

export async function fetchHealth(timeoutMs = 2000): Promise<HealthResponse | null> {
  const res = await safeFetch(
    "/health",
    { method: "GET" },
    timeoutMs,
    { skipAuth: true },
  );
  if (!res || !res.ok) return null;
  try {
    const data = (await res.json()) as HealthResponse;
    return data?.ok ? data : null;
  } catch {
    return null;
  }
}

export async function fetchCharactersResult(): Promise<
  ApiResult<CharacterSummary[]>
> {
  const res = await safeFetch("/api/characters", { method: "GET" });
  if (!res) {
    return { ok: false, error: "Worker に接続できませんでした。" };
  }
  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      error: await readErrorMessage(res),
    };
  }
  try {
    const data = (await res.json()) as
      | { characters?: CharacterSummary[] }
      | CharacterSummary[];
    if (Array.isArray(data)) return { ok: true, data };
    if (Array.isArray(data?.characters)) {
      return { ok: true, data: data.characters };
    }
    return { ok: true, data: [] };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function fetchCharacters(): Promise<CharacterSummary[] | null> {
  const res = await fetchCharactersResult();
  return res.ok ? (res.data ?? []) : null;
}

export async function fetchCharacter(id: string): Promise<CharacterSpec | null> {
  const res = await safeFetch(
    `/api/characters/${encodeURIComponent(id)}`,
    { method: "GET" },
  );
  if (!res || !res.ok) return null;
  try {
    const data = (await res.json()) as
      | { character?: CharacterSpec }
      | CharacterSpec;
    if (data && typeof data === "object" && "character" in data && data.character) {
      return data.character;
    }
    if (data && typeof data === "object" && "id" in data) {
      return data as CharacterSpec;
    }
    return null;
  } catch {
    return null;
  }
}

export async function saveCharacter(
  character: CharacterSpec,
): Promise<ApiResult<CharacterSpec>> {
  const res = await safeFetch(
    `/api/characters/${encodeURIComponent(character.id)}`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(character),
    },
  );

  if (!res) {
    return { ok: false, error: "Worker に接続できませんでした。" };
  }

  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      error: await readErrorMessage(res),
    };
  }

  try {
    const data = (await res.json()) as { character?: CharacterSpec };
    return { ok: true, data: data.character ?? character };
  } catch {
    return { ok: true, data: character };
  }
}

export async function saveAnimation(
  characterId: string,
  animName: string,
  animation: AnimationSpec,
): Promise<ApiResult<AnimationSpec>> {
  const res = await safeFetch(
    `/api/characters/${encodeURIComponent(characterId)}/animations/${encodeURIComponent(animName)}`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ animation }),
    },
  );

  if (!res) {
    return { ok: false, error: "Worker に接続できませんでした。" };
  }

  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      error: await readErrorMessage(res),
    };
  }

  return { ok: true, data: animation };
}

async function deleteRemoteResource(
  path: string,
): Promise<ApiResult<{ deleted: boolean }>> {
  const res = await safeFetch(path, { method: "DELETE" });
  if (!res) {
    return { ok: false, error: "Worker に接続できませんでした。" };
  }
  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      error: await readErrorMessage(res),
    };
  }
  try {
    const data = (await res.json()) as { deleted?: boolean };
    return { ok: true, data: { deleted: data.deleted ?? true } };
  } catch {
    return { ok: true, data: { deleted: true } };
  }
}

export async function deleteCharacterRemote(
  characterId: string,
): Promise<ApiResult<{ deleted: boolean }>> {
  return deleteRemoteResource(`/api/characters/${encodeURIComponent(characterId)}`);
}

export async function deleteAnimationRemote(
  characterId: string,
  animName: string,
): Promise<ApiResult<{ deleted: boolean }>> {
  return deleteRemoteResource(
    `/api/characters/${encodeURIComponent(characterId)}/animations/${encodeURIComponent(animName)}`,
  );
}

export async function createAnimationSnapshot(
  characterId: string,
  animName: string,
  source: "human" | "ai",
  note?: string,
): Promise<ApiResult<SnapshotResponse>> {
  const trimmedNote = note?.trim();
  const res = await safeFetch(
    `/api/characters/${encodeURIComponent(characterId)}/animations/${encodeURIComponent(animName)}/snapshots`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        source,
        ...(trimmedNote ? { note: trimmedNote } : {}),
      }),
    },
  );

  if (!res) {
    return { ok: false, error: "Worker に接続できませんでした。" };
  }

  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      error: await readErrorMessage(res),
    };
  }

  try {
    const data = (await res.json()) as SnapshotResponse;
    return { ok: true, data };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function uploadCharacterZip(
  file: Blob | File,
  projectId?: string,
): Promise<ApiResult<ImportZipServerResponse>> {
  const form = new FormData();
  form.append("file", file, file instanceof File ? file.name : "character.zip");
  if (projectId) {
    form.append("projectId", projectId);
  }

  const res = await safeFetch(
    "/api/characters/import-zip",
    {
      method: "POST",
      body: form,
    },
    15000,
  );

  if (!res) {
    return { ok: false, error: "Worker に接続できませんでした。" };
  }

  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      error: await readErrorMessage(res),
    };
  }

  try {
    const data = (await res.json()) as ImportZipServerResponse;
    return { ok: true, data };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function uploadPartAsset(
  characterId: string,
  file: File,
  projectId?: string,
): Promise<ApiResult<UploadedAssetResponse>> {
  const form = new FormData();
  form.append("file", file, file.name);
  form.append("characterId", characterId);
  form.append("filename", file.name);
  if (projectId) {
    form.append("projectId", projectId);
  }

  const res = await safeFetch(
    "/api/assets",
    {
      method: "POST",
      body: form,
    },
    15000,
  );

  if (!res) {
    return { ok: false, error: "Worker に接続できませんでした。" };
  }

  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      error: await readErrorMessage(res),
    };
  }

  try {
    const data = (await res.json()) as UploadedAssetResponse;
    return { ok: true, data };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function getAssetUrl(r2Key: string): string {
  return `/api/assets/${encodeURIComponent(r2Key)}`;
}

export function invalidateAssetUrlCache(r2Key?: string): void {
  if (!r2Key) {
    assetUrlCache.clear();
    return;
  }
  const suffix = `\0${r2Key}`;
  for (const key of Array.from(assetUrlCache.keys())) {
    if (key.endsWith(suffix)) {
      assetUrlCache.delete(key);
    }
  }
}

export async function fetchAssetObjectUrl(r2Key: string): Promise<string | null> {
  const { apiBaseUrl, authToken } = getConnectionConfig();
  const cacheKey = `${apiBaseUrl}\0${authToken}\0${r2Key}`;
  const cached = assetUrlCache.get(cacheKey);
  if (cached) return cached;

  const existing = assetInFlight.get(cacheKey);
  if (existing) return existing;

  const task = (async () => {
    const res = await safeFetch(getAssetUrl(r2Key), { method: "GET" }, 15000);
    if (!res || !res.ok) return null;
    try {
      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      assetUrlCache.set(cacheKey, objectUrl);
      return objectUrl;
    } catch {
      return null;
    } finally {
      assetInFlight.delete(cacheKey);
    }
  })();

  assetInFlight.set(cacheKey, task);
  return task;
}
