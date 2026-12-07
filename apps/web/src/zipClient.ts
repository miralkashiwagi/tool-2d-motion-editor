import {
  extractZipArchive,
  findEntryByPath,
  guessMimeType,
  normalizeAnimation,
  type AnimationSpec,
  type CharacterSpec,
  type PartSpec,
} from "@motion-editor/shared";
import { fetchAssetObjectUrl, uploadCharacterZip } from "./api";
import {
  clearCharacterDirty,
  getPartImage,
  getState,
  isCharacterDirty,
  markCharacterDirty,
  notify,
  saveToLocalStorage,
  setPartImage,
  setSyncState,
  upsertCharacter,
} from "./store";

interface CharacterJsonWrapper {
  character?: CharacterSpec;
  animationName?: string;
  animation?: AnimationSpec;
}

export interface ZipImportOutcome {
  character: CharacterSpec;
  loadedCount: number;
  animCount: number;
  syncedToWorker: boolean;
  warnings: string[];
}

function findJsonEntry(entries: Map<string, Uint8Array>): Uint8Array | null {
  const exact = findEntryByPath(entries, "character.json");
  if (exact) return exact.bytes;

  for (const [path, bytes] of entries.entries()) {
    if (!path.includes("/") && path.toLowerCase().endsWith(".json")) {
      return bytes;
    }
  }

  for (const [path, bytes] of entries.entries()) {
    if (path.toLowerCase().endsWith(".json")) {
      return bytes;
    }
  }

  return null;
}

function resolvePartEntry(
  entries: Map<string, Uint8Array>,
  partId: string,
  part: PartSpec,
): { path: string; bytes: Uint8Array } | null {
  const explicit = part.file || part.src;
  if (explicit) {
    const found = findEntryByPath(entries, explicit);
    if (found) return found;
  }

  const candidates = [
    `parts/${partId}.svg`,
    `parts/${partId}.png`,
    `parts/${partId}.webp`,
    `parts/${partId}.jpg`,
    `parts/${partId}.jpeg`,
    `parts/${partId}.gif`,
  ];

  for (const candidate of candidates) {
    const hit = findEntryByPath(entries, candidate);
    if (hit) return hit;
  }

  return null;
}

function loadImageElement(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function fillDimensionsFromImage(part: PartSpec, img: HTMLImageElement): void {
  const nw = img.naturalWidth;
  const nh = img.naturalHeight;
  if (!nw || !nh) return;

  const maxDim = 240;
  const scale = Math.min(1, maxDim / Math.max(nw, nh));
  if (!part.w || part.w <= 0) {
    part.w = Math.max(1, Math.round(nw * scale));
  }
  if (!part.h || part.h <= 0) {
    part.h = Math.max(1, Math.round(nh * scale));
  }
}

export async function importCharacterZip(file: File): Promise<ZipImportOutcome> {
  const buf = await file.arrayBuffer();
  const entries = await extractZipArchive(buf);
  const jsonBytes = findJsonEntry(entries);

  if (!jsonBytes) {
    throw new Error("ZIP内に character.json（または .json）が見つかりません。");
  }

  const text = new TextDecoder("utf-8").decode(jsonBytes);
  const parsed = JSON.parse(text) as CharacterSpec | CharacterJsonWrapper;

  let ch: CharacterSpec;
  let preferredAnimName: string | undefined;

  if (parsed && typeof parsed === "object" && "character" in parsed && parsed.character) {
    ch = {
      ...parsed.character,
      animations: { ...(parsed.character.animations ?? {}) },
    };
    preferredAnimName = parsed.animationName;
    if (parsed.animation) {
      const animKey = parsed.animationName || "default";
      ch.animations[animKey] = parsed.animation;
    }
  } else {
    ch = { ...(parsed as CharacterSpec) };
  }

  ch.id = ch.id || `char_${Date.now().toString().slice(-4)}`;
  ch.name = ch.name || ch.id;
  ch.fps = ch.fps || 60;
  ch.facing = ch.facing || "right";
  ch.parts = ch.parts ?? {};
  ch.bones = ch.bones ?? [];
  ch.slots = ch.slots ?? [];
  const normalizedAnimations: Record<string, AnimationSpec> = {};
  for (const [animName, anim] of Object.entries(ch.animations ?? {})) {
    normalizedAnimations[animName] = normalizeAnimation(anim);
  }
  ch.animations = normalizedAnimations;

  const warnings: string[] = [];
  let loadedCount = 0;

  const imageTasks = Object.entries(ch.parts).map(async ([partId, part]) => {
    part.id = part.id || partId;
    part.meshCols = part.meshCols || 4;
    part.meshRows = part.meshRows || 4;
    part.pivotX = part.pivotX ?? 0.5;
    part.pivotY = part.pivotY ?? 0.5;

    const found = resolvePartEntry(entries, partId, part);
    if (!found) {
      if (part.file || part.src) {
        warnings.push(`画像が見つかりません: ${part.file || part.src}`);
      }
      return;
    }

    const mime = guessMimeType(found.path);
    const copy = new Uint8Array(found.bytes);
    const blob = new Blob([copy], { type: mime });
    const objectUrl = URL.createObjectURL(blob);
    const img = await loadImageElement(objectUrl);

    if (img) {
      setPartImage(ch.id, part.id, img);
      fillDimensionsFromImage(part, img);
      loadedCount += 1;
    } else {
      URL.revokeObjectURL(objectUrl);
      warnings.push(`画像のデコードに失敗しました: ${found.path}`);
    }
  });

  await Promise.all(imageTasks);

  const prevActiveId = getState().activeCharId;
  const wasPrevDirty = isCharacterDirty(prevActiveId);
  upsertCharacter(ch, preferredAnimName, { recordHistory: true });
  if (prevActiveId !== ch.id && !wasPrevDirty) {
    clearCharacterDirty(prevActiveId, false);
  }
  saveToLocalStorage();

  let syncedToWorker = false;
  if (getState().workerOnline) {
    setSyncState(true, "syncing", "Worker へ ZIP 同期中...");
    const remoteRes = await uploadCharacterZip(file, ch.projectId);
    if (remoteRes.ok && remoteRes.data) {
      syncedToWorker = true;
      for (const uploaded of remoteRes.data.uploadedAssets) {
        const targetPart = ch.parts[uploaded.partId];
        if (targetPart) {
          targetPart.r2Key = uploaded.r2Key;
        }
      }
      if (remoteRes.data.warnings?.length) {
        warnings.push(...remoteRes.data.warnings);
      }
      clearCharacterDirty(ch.id);
      saveToLocalStorage();
      setSyncState(true, "synced", "Worker 同期済み");
    } else {
      markCharacterDirty(ch.id);
      warnings.push(
        `Worker ZIP同期失敗（ローカル読込は完了）: ${remoteRes.error ?? "unknown error"}`,
      );
      setSyncState(true, "error", "Worker 同期失敗（ローカル保持）");
    }
  } else {
    markCharacterDirty(ch.id);
  }

  return {
    character: ch,
    loadedCount,
    animCount: Object.keys(ch.animations).length,
    syncedToWorker,
    warnings,
  };
}

export function resolvePartSrcToImageUrl(src: string): string | null {
  const trimmed = src.trim();
  if (!trimmed) return null;
  if (/^data:image\//i.test(trimmed)) return trimmed;
  if (
    trimmed.startsWith("<svg") ||
    (trimmed.startsWith("<?xml") && trimmed.includes("<svg"))
  ) {
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(trimmed)}`;
  }
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return null;
}

export async function loadCharacterImagesFromWorker(
  ch: CharacterSpec,
): Promise<number> {
  let loaded = 0;
  const tasks = Object.entries(ch.parts ?? {}).map(async ([partId, part]) => {
    const id = part.id || partId;
    if (getPartImage(ch.id, id)) return;

    let url: string | null = null;
    if (part.r2Key) {
      url = await fetchAssetObjectUrl(part.r2Key);
    }
    if (!url && part.src) {
      url = resolvePartSrcToImageUrl(part.src);
    }
    if (!url) return;

    const img = await loadImageElement(url);
    if (img) {
      setPartImage(ch.id, id, img);
      fillDimensionsFromImage(part, img);
      loaded += 1;
    }
  });

  await Promise.all(tasks);
  if (loaded > 0) {
    notify("viewport");
  }
  return loaded;
}
