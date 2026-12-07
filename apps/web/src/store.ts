import {
  computeWorldBones,
  createEmptyAnimation,
  normalizeAnimation,
  resampleMeshOffsets,
  sampleMeshTrack,
  upsertMeshKeyframeOffsets,
  type AnimationSpec,
  type BoneKeyframe,
  type BoxKeyframe,
  type CharacterSpec,
  type CollisionBoxTrack,
  type EaseType,
  type MeshKeyframe,
  type SlotOrderKeyframe,
  type SyncChangeEvent,
} from "@motion-editor/shared";
import { cloneSnapshot, HistoryStack } from "./history";
import { createDefaultCharacters } from "./presets";
import {
  copyTrackKeys,
  dedupeTrackKeys,
  deleteTrackKeys,
  getTrackKeyFrame,
  moveTrackKeys,
  pasteTrackKeys,
  type CopiedTrackKey,
  type SelectedTrackKey,
} from "./timeline-keys";

export type { SelectedTrackKey, TrackKind } from "./timeline-keys";
export type ToolMode = "bone" | "pivot" | "ik" | "mesh" | "box";
export type BoneDragMode = "rotate" | "move";
export type EditPoseMode = "animate" | "setup";
export type SyncStatus = "local" | "synced" | "syncing" | "error";
export type StoreEvent = "full" | "playback" | "viewport" | "sync";

export interface HistorySnapshot {
  characters: CharacterSpec[];
  activeCharId: string;
  activeAnimName: string;
  frame: number;
  selectedBoneId: string | null;
  selectedSlotId: string | null;
  selectedBoxId: string | null;
  selectedMeshVertex: { c: number; r: number };
  selectedKey: SelectedTrackKey | null;
  selectedKeys: SelectedTrackKey[];
}

export interface EditorState {
  characters: CharacterSpec[];
  activeCharId: string;
  activeAnimName: string;
  frame: number;
  playing: boolean;
  stopped: boolean;
  selectedBoneId: string | null;
  selectedSlotId: string | null;
  selectedBoxId: string | null;
  selectedMeshVertex: { c: number; r: number };
  selectedKey: SelectedTrackKey | null;
  selectedKeys: SelectedTrackKey[];
  toolMode: ToolMode;
  boneDragMode: BoneDragMode;
  editPoseMode: EditPoseMode;
  showOnionSkin: boolean;
  showBones: boolean;
  showBoxes: boolean;
  zoom: number;
  pan: { x: number; y: number };
  partImages: Map<string, HTMLImageElement>;
  workerOnline: boolean;
  syncStatus: SyncStatus;
  syncMessage: string;
  dirtyCharIds: Set<string>;
  pendingRemoteUpdates: Map<string, SyncChangeEvent>;
}

interface PersistedState {
  characters: CharacterSpec[];
  activeCharId: string;
  activeAnimName: string;
}

const STORAGE_KEY = "motion_editor_web_v1";

function loadInitialPersisted(): PersistedState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PersistedState>;
      if (Array.isArray(parsed.characters) && parsed.characters.length > 0) {
        const activeCharId =
          typeof parsed.activeCharId === "string" &&
          parsed.characters.some((c) => c.id === parsed.activeCharId)
            ? parsed.activeCharId
            : parsed.characters[0].id;
        const ch =
          parsed.characters.find((c) => c.id === activeCharId) ??
          parsed.characters[0];
        const animNames = Object.keys(ch.animations ?? {});
        const activeAnimName =
          typeof parsed.activeAnimName === "string" &&
          ch.animations?.[parsed.activeAnimName]
            ? parsed.activeAnimName
            : animNames[0] ?? "default";
        return {
          characters: parsed.characters,
          activeCharId,
          activeAnimName,
        };
      }
    }
  } catch {
    // Fallback to default presets when localStorage is unavailable or corrupt.
  }

  const defaults = createDefaultCharacters();
  return {
    characters: defaults,
    activeCharId: defaults[0].id,
    activeAnimName: Object.keys(defaults[0].animations)[0] ?? "glide_dive",
  };
}

const initial = loadInitialPersisted();
const initialChar =
  initial.characters.find((c) => c.id === initial.activeCharId) ??
  initial.characters[0];

const state: EditorState = {
  characters: initial.characters,
  activeCharId: initial.activeCharId,
  activeAnimName: initial.activeAnimName,
  frame: 0,
  playing: false,
  stopped: true,
  selectedBoneId: initialChar?.bones[1]?.id ?? initialChar?.bones[0]?.id ?? null,
  selectedSlotId: initialChar?.slots[0]?.id ?? null,
  selectedBoxId: null,
  selectedMeshVertex: { c: 3, r: 0 },
  selectedKey: null,
  selectedKeys: [],
  toolMode: "bone",
  boneDragMode: "rotate",
  editPoseMode: "animate",
  showOnionSkin: true,
  showBones: true,
  showBoxes: true,
  zoom: 1.15,
  pan: { x: 0, y: 0 },
  partImages: new Map<string, HTMLImageElement>(),
  workerOnline: false,
  syncStatus: "local",
  syncMessage: "ローカルモード",
  dirtyCharIds: new Set<string>(),
  pendingRemoteUpdates: new Map<string, SyncChangeEvent>(),
};

type Listener = (event: StoreEvent) => void;
const listeners = new Set<Listener>();
const history = new HistoryStack<HistorySnapshot>();
let keyClipboard: CopiedTrackKey[] = [];

export function setSelectedKeys(keys: SelectedTrackKey[]): void {
  const deduped = dedupeTrackKeys(keys);
  state.selectedKeys = deduped;
  state.selectedKey = deduped[deduped.length - 1] ?? null;
}

export function clearSelectedKeys(): void {
  state.selectedKeys = [];
  state.selectedKey = null;
}

export function captureHistorySnapshot(): HistorySnapshot {
  return cloneSnapshot({
    characters: state.characters,
    activeCharId: state.activeCharId,
    activeAnimName: state.activeAnimName,
    frame: state.frame,
    selectedBoneId: state.selectedBoneId,
    selectedSlotId: state.selectedSlotId,
    selectedBoxId: state.selectedBoxId,
    selectedMeshVertex: state.selectedMeshVertex,
    selectedKey: state.selectedKey,
    selectedKeys: state.selectedKeys,
  });
}

function applyHistorySnapshot(snapshot: HistorySnapshot): void {
  state.characters = snapshot.characters;
  state.activeCharId = snapshot.activeCharId;
  state.activeAnimName = snapshot.activeAnimName;
  state.frame = snapshot.frame;
  state.selectedBoneId = snapshot.selectedBoneId;
  state.selectedSlotId = snapshot.selectedSlotId;
  state.selectedBoxId = snapshot.selectedBoxId;
  state.selectedMeshVertex = { ...snapshot.selectedMeshVertex };
  const fallbackKeys = snapshot.selectedKey ? [{ ...snapshot.selectedKey }] : [];
  const restoredKeys = dedupeTrackKeys(snapshot.selectedKeys ?? fallbackKeys);
  state.selectedKeys = restoredKeys;
  state.selectedKey = restoredKeys[restoredKeys.length - 1] ?? null;
  state.playing = false;
  state.stopped = false;
}

export function pushHistory(snapshot?: HistorySnapshot): void {
  history.push(snapshot ?? captureHistorySnapshot());
  markCharacterDirty(snapshot?.activeCharId ?? state.activeCharId, true);
}

export function undo(): boolean {
  const prev = history.undo(captureHistorySnapshot());
  if (!prev) return false;
  applyHistorySnapshot(prev);
  markCharacterDirty(state.activeCharId, false);
  saveToLocalStorage();
  notify("full");
  return true;
}

export function redo(): boolean {
  const next = history.redo(captureHistorySnapshot());
  if (!next) return false;
  applyHistorySnapshot(next);
  markCharacterDirty(state.activeCharId, false);
  saveToLocalStorage();
  notify("full");
  return true;
}

export function canUndo(): boolean {
  return history.canUndo();
}

export function canRedo(): boolean {
  return history.canRedo();
}

export function clearHistory(): void {
  history.clear();
}

export function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function notify(event: StoreEvent = "full"): void {
  for (const listener of listeners) {
    listener(event);
  }
}

export function getState(): EditorState {
  return state;
}

export function getChar(): CharacterSpec {
  const found = state.characters.find((c) => c.id === state.activeCharId);
  if (found) return found;
  if (state.characters.length === 0) {
    const defaults = createDefaultCharacters();
    state.characters = defaults;
  }
  state.activeCharId = state.characters[0].id;
  return state.characters[0];
}

export function getAnim(ch: CharacterSpec = getChar()): AnimationSpec | null {
  const animations = ch.animations ?? {};
  const names = Object.keys(animations);
  if (names.length === 0) return null;
  if (!animations[state.activeAnimName]) {
    state.activeAnimName = names[0];
  }
  return animations[state.activeAnimName] ?? null;
}

export function ensureAnim(ch: CharacterSpec = getChar()): AnimationSpec {
  const existing = getAnim(ch);
  if (existing) return existing;
  const created = createEmptyAnimation(36, false);
  ch.animations = ch.animations ?? {};
  const animName = state.activeAnimName || "default";
  ch.animations[animName] = created;
  state.activeAnimName = animName;
  return created;
}

export function getImageKey(charId: string, partId: string): string {
  return `${charId}:${partId}`;
}

export function getPartImage(
  charId: string,
  partId: string,
): HTMLImageElement | undefined {
  return state.partImages.get(getImageKey(charId, partId));
}

export function setPartImage(
  charId: string,
  partId: string,
  image: HTMLImageElement,
): void {
  state.partImages.set(getImageKey(charId, partId), image);
}

export function saveToLocalStorage(): boolean {
  try {
    const payload: PersistedState = {
      characters: state.characters,
      activeCharId: state.activeCharId,
      activeAnimName: state.activeAnimName,
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

export function setSyncState(
  workerOnline: boolean,
  syncStatus: SyncStatus,
  syncMessage: string,
): void {
  state.workerOnline = workerOnline;
  state.syncStatus = syncStatus;
  state.syncMessage = syncMessage;
  notify("sync");
}

export function markCharacterDirty(charId: string, emit = true): void {
  if (!charId) return;
  const changed = !state.dirtyCharIds.has(charId);
  state.dirtyCharIds.add(charId);
  if (emit && changed) {
    notify("sync");
  }
}

export function clearCharacterDirty(charId: string, emit = true): void {
  if (!charId) return;
  const changed = state.dirtyCharIds.delete(charId);
  if (emit && changed) {
    notify("sync");
  }
}

export function isCharacterDirty(charId: string = state.activeCharId): boolean {
  return state.dirtyCharIds.has(charId);
}

export function hasAnyDirtyCharacters(): boolean {
  return state.dirtyCharIds.size > 0;
}

export function setPendingRemoteUpdate(
  charId: string,
  event: SyncChangeEvent,
): void {
  if (!charId) return;
  state.pendingRemoteUpdates.set(charId, event);
  notify("sync");
}

export function clearPendingRemoteUpdate(charId: string, emit = true): void {
  if (!charId) return;
  const changed = state.pendingRemoteUpdates.delete(charId);
  if (emit && changed) {
    notify("sync");
  }
}

export function getPendingRemoteUpdate(
  charId: string = state.activeCharId,
): SyncChangeEvent | null {
  return state.pendingRemoteUpdates.get(charId) ?? null;
}

export function getAllPendingRemoteUpdates(): Array<{
  characterId: string;
  event: SyncChangeEvent;
}> {
  return Array.from(state.pendingRemoteUpdates.entries()).map(
    ([characterId, event]) => ({ characterId, event }),
  );
}

export function applyRemoteCharacter(
  remoteChar: CharacterSpec,
  options?: { activateIfNew?: boolean },
): { isNew: boolean; activated: boolean } {
  const normalizedAnimations: Record<string, AnimationSpec> = {};
  for (const [animName, anim] of Object.entries(remoteChar.animations ?? {})) {
    normalizedAnimations[animName] = normalizeAnimation(anim);
  }
  const nextChar: CharacterSpec = {
    ...remoteChar,
    animations: normalizedAnimations,
  };

  const idx = state.characters.findIndex((c) => c.id === nextChar.id);
  const isNew = idx < 0;
  if (idx >= 0) {
    state.characters[idx] = nextChar;
  } else {
    state.characters.unshift(nextChar);
  }

  state.dirtyCharIds.delete(nextChar.id);
  state.pendingRemoteUpdates.delete(nextChar.id);

  let activated = false;
  if (isNew && options?.activateIfNew === true) {
    state.activeCharId = nextChar.id;
    const animNames = Object.keys(nextChar.animations);
    state.activeAnimName = animNames[0] ?? "default";
    state.frame = 0;
    state.playing = false;
    state.stopped = true;
    state.selectedBoneId = nextChar.bones[1]?.id ?? nextChar.bones[0]?.id ?? null;
    state.selectedSlotId = nextChar.slots[0]?.id ?? null;
    state.selectedBoxId = null;
    clearSelectedKeys();
    activated = true;
  } else if (state.activeCharId === nextChar.id) {
    const animNames = Object.keys(nextChar.animations);
    if (!nextChar.animations[state.activeAnimName]) {
      state.activeAnimName = animNames[0] ?? "default";
    }
    const activeAnim = nextChar.animations[state.activeAnimName];
    if (activeAnim) {
      const maxFrame = Math.max(0, (Number(activeAnim.durationFrames) || 1) - 1);
      state.frame = Math.max(0, Math.min(maxFrame, state.frame));
    } else {
      state.frame = 0;
    }

    if (
      state.selectedBoneId &&
      !nextChar.bones.some((b) => b.id === state.selectedBoneId)
    ) {
      state.selectedBoneId = null;
    }
    if (
      state.selectedSlotId &&
      !nextChar.slots.some((s) => s.id === state.selectedSlotId)
    ) {
      state.selectedSlotId = null;
    }
    if (
      state.selectedBoxId &&
      !(activeAnim?.boxes ?? []).some((b) => b.id === state.selectedBoxId)
    ) {
      state.selectedBoxId = null;
    }
  }

  return { isNew, activated };
}

/**
 * 停止中 (stopped: true) または終端到達後の再生は 0F から開始。
 * 一時停止中 (stopped: false, playing: false) の再生は現在フレームから再開。
 */
export function play(): void {
  const anim = getAnim();
  if (!anim) return;
  const dur = Math.max(1, Number(anim.durationFrames) || 42);
  if (state.stopped || state.frame >= dur) {
    state.frame = 0;
  }
  state.playing = true;
  state.stopped = false;
  notify("full");
}

export function pause(): void {
  state.playing = false;
  state.stopped = false;
  notify("full");
}

export function togglePlay(): void {
  if (state.playing) {
    pause();
  } else {
    play();
  }
}

export function stop(): void {
  state.playing = false;
  state.stopped = true;
  state.frame = 0;
  notify("full");
}

export function setPausedAtFrame(nextFrame: number, emit: StoreEvent = "full"): void {
  const anim = getAnim();
  const dur = Math.max(1, Number(anim?.durationFrames) || 42);
  state.playing = false;
  state.stopped = false;
  state.frame = Math.max(0, Math.min(dur, Math.round(nextFrame)));
  notify(emit);
}

export function advancePlaybackFrame(nextFrame: number, reachedEnd: boolean): void {
  const anim = getAnim();
  const dur = Math.max(1, Number(anim?.durationFrames) || 42);
  if (reachedEnd) {
    state.frame = dur;
    state.playing = false;
    state.stopped = true;
    notify("full");
    return;
  }
  state.frame = Math.max(0, Math.min(dur, nextFrame));
  notify("playback");
}

export function setActiveCharacter(charId: string): void {
  const target = state.characters.find((c) => c.id === charId);
  if (!target) return;
  state.activeCharId = target.id;
  const animNames = Object.keys(target.animations ?? {});
  state.activeAnimName = animNames[0] ?? "default";
  state.frame = 0;
  state.playing = false;
  state.stopped = true;
  state.selectedBoneId = target.bones[1]?.id ?? target.bones[0]?.id ?? null;
  state.selectedSlotId = target.slots[0]?.id ?? null;
  state.selectedBoxId = null;
  clearSelectedKeys();
  notify("full");
}

export function setActiveAnimation(animName: string): void {
  const ch = getChar();
  if (!ch.animations?.[animName]) return;
  state.activeAnimName = animName;
  state.frame = 0;
  state.playing = false;
  state.stopped = true;
  state.selectedBoxId = null;
  clearSelectedKeys();
  notify("full");
}

export function upsertCharacter(
  charSpec: CharacterSpec,
  preferredAnimName?: string,
  options?: { recordHistory?: boolean },
): void {
  if (options?.recordHistory === true) {
    pushHistory();
  }
  const normalizedAnimations: Record<string, AnimationSpec> = {};
  for (const [animName, anim] of Object.entries(charSpec.animations ?? {})) {
    normalizedAnimations[animName] = normalizeAnimation(anim);
  }
  const nextChar: CharacterSpec = {
    ...charSpec,
    animations: normalizedAnimations,
  };
  const idx = state.characters.findIndex((c) => c.id === nextChar.id);
  if (idx >= 0) {
    state.characters[idx] = nextChar;
  } else {
    state.characters.push(nextChar);
  }
  state.activeCharId = nextChar.id;
  const animNames = Object.keys(nextChar.animations);
  state.activeAnimName =
    preferredAnimName && nextChar.animations[preferredAnimName]
      ? preferredAnimName
      : animNames[0] ?? "default";
  state.frame = 0;
  state.playing = false;
  state.stopped = true;
  state.selectedBoneId = nextChar.bones[1]?.id ?? nextChar.bones[0]?.id ?? null;
  state.selectedSlotId = nextChar.slots[0]?.id ?? null;
  state.selectedBoxId = null;
  clearSelectedKeys();
  if (options?.recordHistory === true) {
    markCharacterDirty(nextChar.id, false);
  }
  notify("full");
}

function createFallbackCharacter(): CharacterSpec {
  return {
    id: "new_character",
    name: "新規キャラ",
    fps: 60,
    facing: "right",
    parts: {},
    bones: [
      {
        id: "root",
        role: "root",
        parentId: null,
        length: 0,
        bindPose: { x: 0, y: 0, rot: 0, sx: 1, sy: 1 },
      },
    ],
    slots: [],
    animations: { idle: createEmptyAnimation() },
  };
}

function deleteCharacterInternal(charId: string): boolean {
  const idx = state.characters.findIndex((c) => c.id === charId);
  state.dirtyCharIds.delete(charId);
  state.pendingRemoteUpdates.delete(charId);
  if (idx < 0) return false;

  const wasActive = state.activeCharId === charId;
  state.characters.splice(idx, 1);
  const keyPrefix = `${charId}:`;
  for (const key of Array.from(state.partImages.keys())) {
    if (key.startsWith(keyPrefix)) {
      state.partImages.delete(key);
    }
  }

  if (state.characters.length === 0) {
    state.characters.push(createFallbackCharacter());
  }

  const activeStillExists = state.characters.some(
    (c) => c.id === state.activeCharId,
  );
  if (wasActive || !activeStillExists) {
    const nextChar = state.characters[0];
    state.activeCharId = nextChar.id;
    if (!nextChar.animations || Object.keys(nextChar.animations).length === 0) {
      nextChar.animations = { idle: createEmptyAnimation() };
    }
    const animNames = Object.keys(nextChar.animations);
    if (!nextChar.animations[state.activeAnimName]) {
      state.activeAnimName = animNames[0];
    }

    state.frame = 0;
    state.playing = false;
    state.stopped = true;
    state.selectedBoneId = nextChar.bones[1]?.id ?? nextChar.bones[0]?.id ?? null;
    state.selectedSlotId = nextChar.slots[0]?.id ?? null;
    state.selectedBoxId = null;
    clearSelectedKeys();
  }

  return true;
}

export function applyRemoteCharacterDeleted(charId: string): boolean {
  return deleteCharacterInternal(charId);
}

export function removeCharacter(charId: string): boolean {
  const removed = deleteCharacterInternal(charId);
  if (!removed) return false;

  saveToLocalStorage();
  notify("full");
  return true;
}

export function removeAnimation(charId: string, animName: string): boolean {
  const ch = state.characters.find((c) => c.id === charId);
  if (!ch || !ch.animations?.[animName]) return false;

  delete ch.animations[animName];
  if (Object.keys(ch.animations).length === 0) {
    ch.animations.idle = createEmptyAnimation();
  }

  if (state.activeCharId === charId) {
    const remaining = Object.keys(ch.animations);
    if (!ch.animations[state.activeAnimName]) {
      state.activeAnimName = remaining[0];
    }
    state.frame = 0;
    state.playing = false;
    state.stopped = true;
    state.selectedBoxId = null;
    clearSelectedKeys();
  }

  saveToLocalStorage();
  notify("full");
  return true;
}

export function upsertBoneKeyAtFrame(
  anim: AnimationSpec,
  boneId: string,
  frame: number,
  patch: Partial<Omit<BoneKeyframe, "frame">>,
  options?: { aiEdited?: boolean },
): void {
  anim.boneTracks = anim.boneTracks ?? {};
  const list = [...(anim.boneTracks[boneId] ?? [])];
  const existing = list.find((k) => k.frame === frame);
  if (existing) {
    Object.assign(existing, patch);
    if (options?.aiEdited === true) {
      existing._aiEdited = true;
    } else if (options?.aiEdited === false) {
      delete existing._aiEdited;
    }
  } else {
    const created: BoneKeyframe = {
      frame,
      x: 0,
      y: 0,
      rot: 0,
      sx: 1,
      sy: 1,
      ease: "cubic-out",
      ...patch,
    };
    if (options?.aiEdited === true) {
      created._aiEdited = true;
    }
    list.push(created);
    list.sort((a, b) => a.frame - b.frame);
  }
  anim.boneTracks[boneId] = list;
}

export function upsertMeshVertexAtFrame(
  anim: AnimationSpec,
  slotId: string,
  frame: number,
  c: number,
  r: number,
  dx: number,
  dy: number,
  cols = 4,
  rows = 4,
  options?: { ease?: EaseType; aiEdited?: boolean },
): void {
  anim.meshTracks = anim.meshTracks ?? {};
  const existingKeys: MeshKeyframe[] = anim.meshTracks[slotId] ?? [];
  const hasFrame = existingKeys.some((k) => k.frame === frame);
  const baseOffsets = hasFrame
    ? []
    : sampleMeshTrack(existingKeys, frame, cols, rows);

  const merged = new Map<string, { c: number; r: number; dx: number; dy: number }>();
  for (const pt of baseOffsets) {
    merged.set(`${pt.c}_${pt.r}`, pt);
  }
  merged.set(`${c}_${r}`, { c, r, dx, dy });

  anim.meshTracks[slotId] = upsertMeshKeyframeOffsets(
    existingKeys,
    frame,
    Array.from(merged.values()),
    {
      ease: options?.ease,
      aiEdited: options?.aiEdited ?? false,
    },
  );
}

export function resizePartMeshGrid(
  partId: string,
  nextCols: number,
  nextRows: number,
): void {
  const ch = getChar();
  const part = ch.parts[partId];
  if (!part) return;

  const oldCols = Math.max(2, Math.round(part.meshCols || 4));
  const oldRows = Math.max(2, Math.round(part.meshRows || 4));
  const cols = Math.max(2, Math.min(32, Math.round(nextCols) || 4));
  const rows = Math.max(2, Math.min(32, Math.round(nextRows) || 4));

  if (oldCols !== cols || oldRows !== rows) {
    pushHistory();
    const targetSlotIds = new Set(
      ch.slots.filter((s) => s.partId === partId).map((s) => s.id),
    );
    for (const anim of Object.values(ch.animations ?? {})) {
      if (!anim.meshTracks) continue;
      for (const slotId of targetSlotIds) {
        const track = anim.meshTracks[slotId];
        if (!track) continue;
        anim.meshTracks[slotId] = track.map((kf) => ({
          ...kf,
          offsets: resampleMeshOffsets(kf.offsets, oldCols, oldRows, cols, rows),
        }));
      }
    }
    part.meshCols = cols;
    part.meshRows = rows;
  }

  state.selectedMeshVertex.c = Math.max(
    0,
    Math.min(cols - 1, state.selectedMeshVertex.c),
  );
  state.selectedMeshVertex.r = Math.max(
    0,
    Math.min(rows - 1, state.selectedMeshVertex.r),
  );
  notify("full");
}

export function upsertSlotOrderKeyAtFrame(
  anim: AnimationSpec,
  slotId: string,
  frame: number,
  zOrder: number,
  ease: EaseType = "stepped",
  aiEdited = false,
): void {
  anim.slotOrderTracks = anim.slotOrderTracks ?? {};
  const list: SlotOrderKeyframe[] = [...(anim.slotOrderTracks[slotId] ?? [])];
  const existing = list.find((k) => k.frame === frame);
  if (existing) {
    existing.zOrder = zOrder;
    existing.ease = ease;
    if (aiEdited) {
      existing._aiEdited = true;
    } else {
      delete existing._aiEdited;
    }
  } else {
    const created: SlotOrderKeyframe = { frame, zOrder, ease };
    if (aiEdited) created._aiEdited = true;
    list.push(created);
    list.sort((a, b) => a.frame - b.frame);
  }
  anim.slotOrderTracks[slotId] = list;
}

export function upsertBoxKeyAtFrame(
  box: CollisionBoxTrack,
  frame: number,
  patch: Partial<Omit<BoxKeyframe, "frame">>,
): void {
  box.keys = box.keys ?? [];
  const existing = box.keys.find((k) => k.frame === frame);
  if (existing) {
    Object.assign(existing, patch);
  } else {
    const sorted = [...box.keys].sort((a, b) => a.frame - b.frame);
    let prev: BoxKeyframe | undefined;
    for (const k of sorted) {
      if (k.frame <= frame) prev = k;
    }
    const base = prev ?? { frame, active: true, x: 0, y: 0, w: 48, h: 48 };
    box.keys.push({
      ...base,
      frame,
      ...patch,
    });
    box.keys.sort((a, b) => a.frame - b.frame);
  }
}

function getActiveSelectedKeys(): SelectedTrackKey[] {
  if (state.selectedKeys.length > 0) return state.selectedKeys;
  return state.selectedKey ? [state.selectedKey] : [];
}

export function deleteSelectedKey(): boolean {
  const anim = getAnim();
  const targets = getActiveSelectedKeys();
  if (!anim || targets.length === 0) return false;

  const before = captureHistorySnapshot();
  const deleted = deleteTrackKeys(anim, targets);
  if (deleted === 0) return false;

  pushHistory(before);
  clearSelectedKeys();
  notify("full");
  return true;
}

export function copySelectedKeys(): number {
  const anim = getAnim();
  const targets = getActiveSelectedKeys();
  if (!anim || targets.length === 0) return 0;

  const copied = copyTrackKeys(anim, targets);
  if (copied.length === 0) return 0;
  keyClipboard = copied;
  return copied.length;
}

export function pasteCopiedKeys(): boolean {
  const anim = getAnim();
  if (!anim || keyClipboard.length === 0) return false;

  const dur = Math.max(1, Number(anim.durationFrames) || 42);
  const before = captureHistorySnapshot();
  const pasted = pasteTrackKeys(anim, keyClipboard, state.frame, dur);
  if (pasted.length === 0) return false;

  pushHistory(before);
  setSelectedKeys(pasted);
  notify("full");
  return true;
}

export function nudgeSelectedKeys(deltaFrames: number): boolean {
  const anim = getAnim();
  const targets = getActiveSelectedKeys();
  if (!anim || targets.length === 0) return false;

  const dur = Math.max(1, Number(anim.durationFrames) || 42);
  const before = captureHistorySnapshot();
  const anchorKey = state.selectedKey ?? targets[targets.length - 1];
  const anchorBeforeFrame = getTrackKeyFrame(anim, anchorKey);
  const result = moveTrackKeys(anim, targets, deltaFrames, dur);
  if (result.appliedDelta === 0) return false;

  pushHistory(before);
  setSelectedKeys(result.movedKeys);
  if (anchorBeforeFrame !== null) {
    state.frame = Math.max(
      0,
      Math.min(dur, anchorBeforeFrame + result.appliedDelta),
    );
    state.playing = false;
    state.stopped = false;
  }
  notify("full");
  return true;
}

export function isBoneAiEdited(anim: AnimationSpec | null, boneId: string): boolean {
  if (!anim) return false;
  return Boolean(anim.boneTracks?.[boneId]?.some((k) => k._aiEdited === true));
}

export function isSlotAiEdited(anim: AnimationSpec | null, slotId: string): boolean {
  if (!anim) return false;
  const meshEdited = Boolean(
    anim.meshTracks?.[slotId]?.some((k) => k._aiEdited === true),
  );
  const orderEdited = Boolean(
    anim.slotOrderTracks?.[slotId]?.some((k) => k._aiEdited === true),
  );
  return meshEdited || orderEdited;
}

export function resetBoneToBindPose(boneId: string): boolean {
  const ch = getChar();
  const anim = getAnim(ch);
  const bone = ch.bones.find((b) => b.id === boneId);
  if (!anim || !bone) return false;

  const before = captureHistorySnapshot();
  const bp = bone.bindPose;
  upsertBoneKeyAtFrame(anim, bone.id, state.frame, {
    x: bp?.x ?? 0,
    y: bp?.y ?? 0,
    rot: bp?.rot ?? 0,
    sx: bp?.sx ?? 1,
    sy: bp?.sy ?? 1,
  });
  pushHistory(before);
  saveToLocalStorage();
  notify("full");
  return true;
}

export function applyCurrentPoseToBindPose(boneId?: string): boolean {
  const ch = getChar();
  const anim = getAnim(ch) ?? createEmptyAnimation();
  const targets =
    boneId !== undefined ? ch.bones.filter((b) => b.id === boneId) : ch.bones;
  if (targets.length === 0) return false;

  const before = captureHistorySnapshot();
  const { world } = computeWorldBones(ch, anim, state.frame);
  let updated = false;
  for (const bone of targets) {
    const wb = world.get(bone.id);
    if (!wb) continue;
    bone.bindPose = {
      x: Number.isFinite(wb.local.x) ? wb.local.x : (bone.bindPose?.x ?? 0),
      y: Number.isFinite(wb.local.y) ? wb.local.y : (bone.bindPose?.y ?? 0),
      rot: Number.isFinite(wb.local.rot) ? wb.local.rot : (bone.bindPose?.rot ?? 0),
      sx: Number.isFinite(wb.local.sx) ? wb.local.sx : (bone.bindPose?.sx ?? 1),
      sy: Number.isFinite(wb.local.sy) ? wb.local.sy : (bone.bindPose?.sy ?? 1),
    };
    updated = true;
  }
  if (!updated) return false;

  pushHistory(before);
  saveToLocalStorage();
  notify("full");
  return true;
}

export function keyAllBonesAtCurrentFrame(): number {
  const ch = getChar();
  const anim = getAnim(ch);
  if (!anim || ch.bones.length === 0) return 0;

  const before = captureHistorySnapshot();
  const { world } = computeWorldBones(ch, anim, state.frame);
  let count = 0;
  for (const bone of ch.bones) {
    const wb = world.get(bone.id);
    const local = wb?.local ?? bone.bindPose;
    upsertBoneKeyAtFrame(anim, bone.id, state.frame, {
      x: Number.isFinite(local.x) ? local.x : 0,
      y: Number.isFinite(local.y) ? local.y : 0,
      rot: Number.isFinite(local.rot) ? local.rot : 0,
      sx: Number.isFinite(local.sx) ? local.sx : 1,
      sy: Number.isFinite(local.sy) ? local.sy : 1,
    });
    count++;
  }
  if (count > 0) {
    pushHistory(before);
    saveToLocalStorage();
    notify("full");
  }
  return count;
}

export function replacePartImage(
  charId: string,
  partId: string,
  img: HTMLImageElement,
  fileName?: string,
): boolean {
  const ch = state.characters.find((c) => c.id === charId);
  if (!ch) return false;
  const part = ch.parts[partId];
  if (!part) return false;

  setPartImage(charId, partId, img);
  if (fileName) {
    part.file = fileName;
  }
  markCharacterDirty(charId, false);
  saveToLocalStorage();
  notify("full");
  return true;
}
