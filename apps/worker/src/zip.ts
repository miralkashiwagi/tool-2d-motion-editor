import {
  extractZipArchive,
  findEntryByPath,
  guessMimeType,
  type AnimationSpec,
  type CharacterSpec,
  type PartSpec,
} from "@motion-editor/shared";
import {
  partAssetKey,
  putAsset,
  resolveDefaultProjectId,
  StorageError,
  upsertCharacter,
  type Env,
} from "./storage";

export interface UploadedZipAsset {
  partId: string;
  r2Key: string;
  contentType: string;
  size: number;
}

export interface ImportZipResult {
  character: CharacterSpec;
  uploadedAssets: UploadedZipAsset[];
  warnings: string[];
}

interface CharacterWrapperPayload {
  character?: CharacterSpec;
  animationName?: string;
  animation?: AnimationSpec;
}

function findCharacterJsonEntry(
  entries: Map<string, Uint8Array>,
): { path: string; bytes: Uint8Array } | null {
  const exact = findEntryByPath(entries, "character.json");
  if (exact) return exact;

  for (const [path, bytes] of entries.entries()) {
    if (!path.includes("/") && path.toLowerCase().endsWith(".json")) {
      return { path, bytes };
    }
  }

  for (const [path, bytes] of entries.entries()) {
    if (path.toLowerCase().endsWith(".json")) {
      return { path, bytes };
    }
  }

  return null;
}

function extractPartFilename(matchedPath: string): string {
  const normalized = matchedPath.replace(/\\/g, "/").replace(/^(\.\/|\/)+/, "");
  const partsMarker = "/parts/";
  const idx = normalized.indexOf(partsMarker);
  if (idx >= 0) {
    return normalized.slice(idx + partsMarker.length);
  }
  if (normalized.startsWith("parts/")) {
    return normalized.slice("parts/".length);
  }
  return normalized.split("/").pop() || normalized;
}

function findPartAssetInZip(
  entries: Map<string, Uint8Array>,
  partId: string,
  part: PartSpec,
): { matched: { path: string; bytes: Uint8Array } | null; searched: string } {
  const explicitPath = part.file || part.src;
  if (explicitPath) {
    return {
      matched: findEntryByPath(entries, explicitPath),
      searched: explicitPath,
    };
  }

  const defaultCandidates = [
    `parts/${partId}.svg`,
    `parts/${partId}.png`,
    `parts/${partId}.webp`,
    `parts/${partId}.jpg`,
    `parts/${partId}.jpeg`,
    `parts/${partId}.gif`,
  ];

  for (const candidate of defaultCandidates) {
    const hit = findEntryByPath(entries, candidate);
    if (hit) {
      return { matched: hit, searched: candidate };
    }
  }

  return { matched: null, searched: defaultCandidates[0] };
}

export async function importCharacterZipBuffer(
  env: Env,
  zipBuffer: ArrayBuffer | Uint8Array,
  options?: { projectId?: string },
): Promise<ImportZipResult> {
  let entries: Map<string, Uint8Array>;
  try {
    entries = await extractZipArchive(zipBuffer);
  } catch (err) {
    throw new StorageError(
      400,
      `Invalid ZIP archive: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const jsonEntry = findCharacterJsonEntry(entries);
  if (!jsonEntry) {
    throw new StorageError(
      400,
      "ZIP archive does not contain character.json or any .json file.",
    );
  }

  let rawParsed: CharacterSpec | CharacterWrapperPayload;
  try {
    const text = new TextDecoder("utf-8").decode(jsonEntry.bytes);
    rawParsed = JSON.parse(text) as CharacterSpec | CharacterWrapperPayload;
  } catch (err) {
    throw new StorageError(
      400,
      `Failed to parse ${jsonEntry.path}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  let charSpec: CharacterSpec;
  if (
    rawParsed &&
    typeof rawParsed === "object" &&
    "character" in rawParsed &&
    rawParsed.character
  ) {
    charSpec = {
      ...rawParsed.character,
      animations: { ...(rawParsed.character.animations ?? {}) },
    };
    if (rawParsed.animation) {
      const animName = rawParsed.animationName || "default";
      charSpec.animations[animName] = rawParsed.animation;
    }
  } else {
    charSpec = { ...(rawParsed as CharacterSpec) };
  }

  if (!charSpec.id || !charSpec.name) {
    throw new StorageError(
      400,
      "Character JSON must include 'id' and 'name'.",
    );
  }

  const projectId =
    options?.projectId || charSpec.projectId || resolveDefaultProjectId(env);
  charSpec.projectId = projectId;
  charSpec.fps = charSpec.fps || 60;
  charSpec.facing = charSpec.facing || "right";
  charSpec.bones = charSpec.bones ?? [];
  charSpec.slots = charSpec.slots ?? [];
  charSpec.animations = charSpec.animations ?? {};

  const partsClone: Record<string, PartSpec> = {};
  const uploadedAssets: UploadedZipAsset[] = [];
  const warnings: string[] = [];

  for (const [partId, originalPart] of Object.entries(charSpec.parts ?? {})) {
    const part: PartSpec = { ...originalPart, id: originalPart.id || partId };
    const { matched, searched } = findPartAssetInZip(entries, partId, part);

    if (!matched) {
      warnings.push(
        `Asset not found in ZIP for part "${partId}" (searched "${searched}").`,
      );
      partsClone[partId] = part;
      continue;
    }

    const filename = extractPartFilename(matched.path);
    const r2Key = partAssetKey(projectId, charSpec.id, filename);
    const contentType = guessMimeType(matched.path);
    const putRes = await putAsset(env, r2Key, matched.bytes, contentType);

    part.r2Key = putRes.key;
    if (!part.file) {
      part.file = `parts/${filename}`;
    }

    uploadedAssets.push({
      partId,
      r2Key: putRes.key,
      contentType: putRes.contentType,
      size: putRes.size,
    });
    partsClone[partId] = part;
  }

  charSpec.parts = partsClone;
  const savedCharacter = await upsertCharacter(env, charSpec);

  return {
    character: savedCharacter,
    uploadedAssets,
    warnings,
  };
}
