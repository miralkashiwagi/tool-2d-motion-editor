import type {
  AnimationSpec,
  BoneKeyframe,
  BoxKeyframe,
  MeshKeyframe,
  MotionEvent,
  SlotOrderKeyframe,
} from "@motion-editor/shared";
import { cloneSnapshot } from "./history";

export type TrackKind = "bone" | "mesh" | "slotOrder" | "box" | "event";

export interface SelectedTrackKey {
  kind: TrackKind;
  targetId: string;
  index: number;
}

export type CopiedTrackKey =
  | { kind: "bone"; targetId: string; offset: number; data: BoneKeyframe }
  | { kind: "mesh"; targetId: string; offset: number; data: MeshKeyframe }
  | {
      kind: "slotOrder";
      targetId: string;
      offset: number;
      data: SlotOrderKeyframe;
    }
  | { kind: "box"; targetId: string; offset: number; data: BoxKeyframe }
  | { kind: "event"; targetId: string; offset: number; data: MotionEvent };

export function isSameTrackKey(
  a: SelectedTrackKey,
  b: SelectedTrackKey,
): boolean {
  return a.kind === b.kind && a.targetId === b.targetId && a.index === b.index;
}

export function dedupeTrackKeys(keys: SelectedTrackKey[]): SelectedTrackKey[] {
  const seen = new Set<string>();
  const out: SelectedTrackKey[] = [];
  for (const k of keys) {
    const id = `${k.kind}\0${k.targetId}\0${k.index}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ kind: k.kind, targetId: k.targetId, index: k.index });
  }
  return out;
}

function getArrayTrack(
  anim: AnimationSpec,
  kind: Exclude<TrackKind, "event">,
  targetId: string,
): Array<{ frame: number }> | undefined {
  if (kind === "bone") {
    return anim.boneTracks?.[targetId];
  }
  if (kind === "mesh") {
    return anim.meshTracks?.[targetId];
  }
  if (kind === "slotOrder") {
    return anim.slotOrderTracks?.[targetId];
  }
  return anim.boxes?.find((b) => b.id === targetId)?.keys;
}

export function getTrackKeyFrame(
  anim: AnimationSpec,
  key: SelectedTrackKey,
): number | null {
  if (!Number.isInteger(key.index) || key.index < 0) return null;
  if (key.kind === "event") {
    const ev = anim.events?.[key.index];
    return ev ? ev.frame : null;
  }
  const track = getArrayTrack(anim, key.kind, key.targetId);
  const kf = track?.[key.index];
  return kf ? kf.frame : null;
}

export function clampKeyMoveDelta(
  anim: AnimationSpec,
  keys: SelectedTrackKey[],
  deltaFrames: number,
  durationFrames: number,
): number {
  const frames: number[] = [];
  for (const k of keys) {
    const f = getTrackKeyFrame(anim, k);
    if (f !== null) frames.push(f);
  }
  if (frames.length === 0) return 0;

  const minFrame = Math.min(...frames);
  const maxFrame = Math.max(...frames);
  const clamped = Math.max(
    -minFrame,
    Math.min(durationFrames - maxFrame, Math.round(deltaFrames)),
  );
  return clamped === 0 ? 0 : clamped;
}

export function moveTrackKeys(
  anim: AnimationSpec,
  keys: SelectedTrackKey[],
  deltaFrames: number,
  durationFrames: number,
  options?: { duplicate?: boolean },
): { movedKeys: SelectedTrackKey[]; appliedDelta: number } {
  const validKeys = dedupeTrackKeys(keys).filter(
    (k) => getTrackKeyFrame(anim, k) !== null,
  );
  if (validKeys.length === 0) {
    return { movedKeys: [], appliedDelta: 0 };
  }

  const appliedDelta = clampKeyMoveDelta(
    anim,
    validKeys,
    deltaFrames,
    durationFrames,
  );
  if (appliedDelta === 0) {
    return {
      movedKeys: validKeys.map((k) => ({ ...k })),
      appliedDelta: 0,
    };
  }

  const duplicate = options?.duplicate === true;
  const trackedByInputIndex = new Map<
    number,
    { kind: TrackKind; targetId: string; ref: { frame: number } }
  >();

  // Group array-track keys by (kind, targetId)
  const arrayGroups = new Map<
    string,
    {
      kind: Exclude<TrackKind, "event">;
      targetId: string;
      entries: Array<{ inputIdx: number; trackIdx: number }>;
    }
  >();

  validKeys.forEach((k, inputIdx) => {
    if (k.kind === "event") {
      const ev = anim.events?.[k.index];
      if (!ev) return;
      if (duplicate) {
        const cloned = cloneSnapshot(ev);
        cloned.frame += appliedDelta;
        anim.events = anim.events ?? [];
        anim.events.push(cloned);
        trackedByInputIndex.set(inputIdx, {
          kind: "event",
          targetId: k.targetId,
          ref: cloned,
        });
      } else {
        ev.frame += appliedDelta;
        trackedByInputIndex.set(inputIdx, {
          kind: "event",
          targetId: k.targetId,
          ref: ev,
        });
      }
      return;
    }

    const groupKey = `${k.kind}\0${k.targetId}`;
    let group = arrayGroups.get(groupKey);
    if (!group) {
      group = { kind: k.kind, targetId: k.targetId, entries: [] };
      arrayGroups.set(groupKey, group);
    }
    group.entries.push({ inputIdx, trackIdx: k.index });
  });

  for (const group of arrayGroups.values()) {
    const track = getArrayTrack(anim, group.kind, group.targetId);
    if (!track) continue;

    const selectedSet = new Set(group.entries.map((e) => e.trackIdx));
    const placed: Array<{ frame: number }> = [];
    const destFrames = new Set<number>();

    for (const entry of group.entries) {
      const orig = track[entry.trackIdx];
      if (!orig) continue;
      const nextFrame = orig.frame + appliedDelta;
      destFrames.add(nextFrame);
      if (duplicate) {
        const cloned = cloneSnapshot(orig);
        cloned.frame = nextFrame;
        placed.push(cloned);
        trackedByInputIndex.set(entry.inputIdx, {
          kind: group.kind,
          targetId: group.targetId,
          ref: cloned,
        });
      } else {
        orig.frame = nextFrame;
        placed.push(orig);
        trackedByInputIndex.set(entry.inputIdx, {
          kind: group.kind,
          targetId: group.targetId,
          ref: orig,
        });
      }
    }

    const remaining = track.filter((kf, idx) => {
      if (!duplicate && selectedSet.has(idx)) return false;
      return !destFrames.has(kf.frame);
    });

    const nextTrack = [...remaining, ...placed].sort(
      (a, b) => a.frame - b.frame,
    );
    track.splice(0, track.length, ...nextTrack);
  }

  const movedKeys: SelectedTrackKey[] = [];
  for (let i = 0; i < validKeys.length; i++) {
    const tracked = trackedByInputIndex.get(i);
    if (!tracked) continue;
    if (tracked.kind === "event") {
      const idx = anim.events?.indexOf(tracked.ref as MotionEvent) ?? -1;
      if (idx >= 0) {
        movedKeys.push({
          kind: "event",
          targetId: tracked.targetId,
          index: idx,
        });
      }
    } else {
      const track = getArrayTrack(anim, tracked.kind, tracked.targetId);
      const idx = track?.indexOf(tracked.ref) ?? -1;
      if (idx >= 0) {
        movedKeys.push({
          kind: tracked.kind,
          targetId: tracked.targetId,
          index: idx,
        });
      }
    }
  }

  return { movedKeys: dedupeTrackKeys(movedKeys), appliedDelta };
}

export function deleteTrackKeys(
  anim: AnimationSpec,
  keys: SelectedTrackKey[],
): number {
  const unique = dedupeTrackKeys(keys);
  const groups = new Map<string, { kind: TrackKind; targetId: string; indices: number[] }>();

  for (const k of unique) {
    const groupKey =
      k.kind === "event" ? "event" : `${k.kind}\0${k.targetId}`;
    let g = groups.get(groupKey);
    if (!g) {
      g = { kind: k.kind, targetId: k.targetId, indices: [] };
      groups.set(groupKey, g);
    }
    g.indices.push(k.index);
  }

  let deleted = 0;
  for (const g of groups.values()) {
    const track =
      g.kind === "event"
        ? anim.events
        : getArrayTrack(anim, g.kind, g.targetId);
    if (!track) continue;

    const sortedDesc = [...new Set(g.indices)].sort((a, b) => b - a);
    for (const idx of sortedDesc) {
      if (Number.isInteger(idx) && idx >= 0 && idx < track.length) {
        track.splice(idx, 1);
        deleted++;
      }
    }
  }
  return deleted;
}

export function copyTrackKeys(
  anim: AnimationSpec,
  keys: SelectedTrackKey[],
): CopiedTrackKey[] {
  const unique = dedupeTrackKeys(keys);
  const items: Array<{
    kind: TrackKind;
    targetId: string;
    frame: number;
    data: BoneKeyframe | MeshKeyframe | SlotOrderKeyframe | BoxKeyframe | MotionEvent;
  }> = [];

  for (const k of unique) {
    if (!Number.isInteger(k.index) || k.index < 0) continue;
    if (k.kind === "bone") {
      const kf = anim.boneTracks?.[k.targetId]?.[k.index];
      if (kf) items.push({ kind: "bone", targetId: k.targetId, frame: kf.frame, data: cloneSnapshot(kf) });
    } else if (k.kind === "mesh") {
      const kf = anim.meshTracks?.[k.targetId]?.[k.index];
      if (kf) items.push({ kind: "mesh", targetId: k.targetId, frame: kf.frame, data: cloneSnapshot(kf) });
    } else if (k.kind === "slotOrder") {
      const kf = anim.slotOrderTracks?.[k.targetId]?.[k.index];
      if (kf) items.push({ kind: "slotOrder", targetId: k.targetId, frame: kf.frame, data: cloneSnapshot(kf) });
    } else if (k.kind === "box") {
      const kf = anim.boxes?.find((b) => b.id === k.targetId)?.keys?.[k.index];
      if (kf) items.push({ kind: "box", targetId: k.targetId, frame: kf.frame, data: cloneSnapshot(kf) });
    } else if (k.kind === "event") {
      const ev = anim.events?.[k.index];
      if (ev) items.push({ kind: "event", targetId: k.targetId, frame: ev.frame, data: cloneSnapshot(ev) });
    }
  }

  if (items.length === 0) return [];
  const minFrame = Math.min(...items.map((i) => i.frame));
  return items.map((i) => ({
    kind: i.kind,
    targetId: i.targetId,
    offset: i.frame - minFrame,
    data: i.data,
  })) as CopiedTrackKey[];
}

function upsertSortedTrackKey<T extends { frame: number }>(
  track: T[],
  key: T,
): void {
  const existingIdx = track.findIndex((k) => k.frame === key.frame);
  if (existingIdx >= 0) {
    track.splice(existingIdx, 1);
  }
  track.push(key);
  track.sort((a, b) => a.frame - b.frame);
}

export function pasteTrackKeys(
  anim: AnimationSpec,
  clipboard: CopiedTrackKey[],
  targetFrame: number,
  durationFrames: number,
): SelectedTrackKey[] {
  if (clipboard.length === 0) return [];

  const baseFrame = Math.round(targetFrame);
  const pastedRefs: Array<{
    kind: TrackKind;
    targetId: string;
    ref: { frame: number };
  }> = [];

  for (const item of clipboard) {
    const frame = Math.max(
      0,
      Math.min(durationFrames, baseFrame + item.offset),
    );
    const cloned = cloneSnapshot(item.data);
    cloned.frame = frame;

    if (item.kind === "bone") {
      anim.boneTracks = anim.boneTracks ?? {};
      const track = (anim.boneTracks[item.targetId] =
        anim.boneTracks[item.targetId] ?? []);
      upsertSortedTrackKey(track, cloned as BoneKeyframe);
      pastedRefs.push({ kind: "bone", targetId: item.targetId, ref: cloned });
    } else if (item.kind === "mesh") {
      anim.meshTracks = anim.meshTracks ?? {};
      const track = (anim.meshTracks[item.targetId] =
        anim.meshTracks[item.targetId] ?? []);
      upsertSortedTrackKey(track, cloned as MeshKeyframe);
      pastedRefs.push({ kind: "mesh", targetId: item.targetId, ref: cloned });
    } else if (item.kind === "slotOrder") {
      anim.slotOrderTracks = anim.slotOrderTracks ?? {};
      const track = (anim.slotOrderTracks[item.targetId] =
        anim.slotOrderTracks[item.targetId] ?? []);
      upsertSortedTrackKey(track, cloned as SlotOrderKeyframe);
      pastedRefs.push({
        kind: "slotOrder",
        targetId: item.targetId,
        ref: cloned,
      });
    } else if (item.kind === "box") {
      const box = anim.boxes?.find((b) => b.id === item.targetId);
      if (!box) continue;
      box.keys = box.keys ?? [];
      upsertSortedTrackKey(box.keys, cloned as BoxKeyframe);
      pastedRefs.push({ kind: "box", targetId: item.targetId, ref: cloned });
    } else if (item.kind === "event") {
      anim.events = anim.events ?? [];
      anim.events.push(cloned as MotionEvent);
      pastedRefs.push({ kind: "event", targetId: item.targetId, ref: cloned });
    }
  }

  const out: SelectedTrackKey[] = [];
  for (const p of pastedRefs) {
    if (p.kind === "event") {
      const idx = anim.events?.indexOf(p.ref as MotionEvent) ?? -1;
      if (idx >= 0) {
        out.push({ kind: "event", targetId: p.targetId, index: idx });
      }
    } else {
      const track = getArrayTrack(anim, p.kind, p.targetId);
      const idx = track?.indexOf(p.ref) ?? -1;
      if (idx >= 0) {
        out.push({ kind: p.kind, targetId: p.targetId, index: idx });
      }
    }
  }
  return dedupeTrackKeys(out);
}
