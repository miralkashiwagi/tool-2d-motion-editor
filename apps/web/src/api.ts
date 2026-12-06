import type { AnimationSpec, CharacterSpec } from "@motion-editor/shared";

export interface HealthResponse {
  ok: boolean;
  service?: string;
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

async function safeFetch(
  input: string,
  init?: RequestInit,
  timeoutMs = 8000,
): Promise<Response | null> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, {
      ...init,
      signal: controller.signal,
    });
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

async function readErrorMessage(res: Response): Promise<string> {
  try {
    const data = (await res.json()) as { error?: string };
    if (data && typeof data.error === "string") return data.error;
  } catch {
    // Ignore non-JSON error payloads.
  }
  return `HTTP ${res.status} ${res.statusText}`;
}

export async function fetchHealth(timeoutMs = 2000): Promise<HealthResponse | null> {
  const res = await safeFetch("/health", { method: "GET" }, timeoutMs);
  if (!res || !res.ok) return null;
  try {
    const data = (await res.json()) as HealthResponse;
    return data?.ok ? data : null;
  } catch {
    return null;
  }
}

export async function fetchCharacters(): Promise<CharacterSummary[] | null> {
  const res = await safeFetch("/api/characters", { method: "GET" });
  if (!res || !res.ok) return null;
  try {
    const data = (await res.json()) as
      | { characters?: CharacterSummary[] }
      | CharacterSummary[];
    if (Array.isArray(data)) return data;
    if (Array.isArray(data?.characters)) return data.characters;
    return null;
  } catch {
    return null;
  }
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
