import type {
  AnimationSpec,
  BoneKeyframe,
  BoneSpec,
  CollisionBoxTrack,
  FacingDirection,
  MeshKeyframe,
  MotionEvent,
  PartSpec,
  PhaseRange,
  SlotOrderKeyframe,
  SlotSpec,
  TransformTRS,
} from "./types";

export type MotionPhase = PhaseRange;

export interface BoneTrackFrameChange {
  frame: number;
  before: Partial<BoneKeyframe>;
  after: Partial<BoneKeyframe>;
}

export interface BoneTrackDiff {
  boneId: string;
  addedFrames: BoneKeyframe[];
  removedFrames: BoneKeyframe[];
  changedFrames: BoneTrackFrameChange[];
}

export interface MeshTrackFrameChange {
  frame: number;
  before: MeshKeyframe;
  after: MeshKeyframe;
}

export interface MeshTrackDiff {
  partId: string;
  addedFrames: MeshKeyframe[];
  removedFrames: MeshKeyframe[];
  changedFrames: MeshTrackFrameChange[];
}

export interface SlotOrderTrackFrameChange {
  frame: number;
  before: Partial<SlotOrderKeyframe>;
  after: Partial<SlotOrderKeyframe>;
}

export interface SlotOrderTrackDiff {
  slotId: string;
  addedFrames: SlotOrderKeyframe[];
  removedFrames: SlotOrderKeyframe[];
  changedFrames: SlotOrderTrackFrameChange[];
}

export interface PhaseChange {
  name: string;
  before: MotionPhase;
  after: MotionPhase;
}

export interface BoxChange {
  id: string;
  type: string;
  boneId: string;
  beforeActiveFrames: number[];
  afterActiveFrames: number[];
  payloadChanged: boolean;
}

export interface EventChange {
  frame: number;
  name: string;
  before: MotionEvent;
  after: MotionEvent;
}

export interface AnimationDiffResult {
  hasChanges: boolean;
  durationFrames?: { before: number; after: number };
  loop?: { before: boolean; after: boolean };
  boneTracks: BoneTrackDiff[];
  meshTracks: MeshTrackDiff[];
  slotOrderTracks: SlotOrderTrackDiff[];
  phases: {
    added: MotionPhase[];
    removed: MotionPhase[];
    changed: PhaseChange[];
  };
  boxes: {
    added: string[];
    removed: string[];
    changed: BoxChange[];
  };
  events: {
    added: MotionEvent[];
    removed: MotionEvent[];
    changed: EventChange[];
  };
}

export interface AnimationDiffContext {
  characterId?: string;
  animationName?: string;
  baseLabel?: string;
  targetLabel?: string;
}

export interface CharacterRigSnapshot {
  bones: BoneSpec[];
  slots: SlotSpec[];
  parts: Record<string, PartSpec>;
  facing?: FacingDirection;
  fps?: number;
}

export interface BoneRigChange {
  id: string;
  parentId?: { before: string | null; after: string | null };
  role?: { before: string; after: string };
  length?: { before: number; after: number };
  bindPose?: {
    before: Partial<TransformTRS>;
    after: Partial<TransformTRS>;
  };
}

export interface PartRigChange {
  id: string;
  before: Partial<PartSpec>;
  after: Partial<PartSpec>;
}

export interface SlotRigChange {
  id: string;
  before: Partial<SlotSpec>;
  after: Partial<SlotSpec>;
}

export interface RigDiffResult {
  hasChanges: boolean;
  facing?: { before?: FacingDirection; after?: FacingDirection };
  fps?: { before?: number; after?: number };
  bones: {
    added: string[];
    removed: string[];
    changed: BoneRigChange[];
  };
  parts: {
    added: string[];
    removed: string[];
    changed: PartRigChange[];
  };
  slots: {
    added: string[];
    removed: string[];
    changed: SlotRigChange[];
  };
}

const EPSILON = 1e-6;

function approxEqual(a: number, b: number): boolean {
  return Math.abs(a - b) <= EPSILON;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a === "number" && typeof b === "number") {
    return approxEqual(a, b);
  }
  if (
    typeof a !== "object" ||
    typeof b !== "object" ||
    a === null ||
    b === null
  ) {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    return a.every((item, idx) => deepEqual(item, b[idx]));
  }
  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA);
  const keysB = Object.keys(objB);
  if (keysA.length !== keysB.length) return false;
  return keysA.every(
    (key) =>
      Object.prototype.hasOwnProperty.call(objB, key) &&
      deepEqual(objA[key], objB[key]),
  );
}

function sortedUnionKeys(
  a: Record<string, unknown> | undefined,
  b: Record<string, unknown> | undefined,
): string[] {
  const keys = new Set<string>([
    ...Object.keys(a ?? {}),
    ...Object.keys(b ?? {}),
  ]);
  return [...keys].sort((x, y) => x.localeCompare(y));
}

function indexByFrame<T extends { frame: number }>(
  keys: T[] | undefined,
): Map<number, T> {
  const map = new Map<number, T>();
  for (const key of keys ?? []) {
    map.set(key.frame, key);
  }
  return map;
}

function sortedNumericUnion(
  a: Map<number, unknown>,
  b: Map<number, unknown>,
): number[] {
  const frames = new Set<number>([...a.keys(), ...b.keys()]);
  return [...frames].sort((x, y) => x - y);
}

function indexById<T extends { id: string }>(
  items: T[] | undefined,
): Map<string, T> {
  const map = new Map<string, T>();
  for (const item of items ?? []) {
    map.set(item.id, item);
  }
  return map;
}

function sortedMapKeys(
  a: Map<string, unknown>,
  b: Map<string, unknown>,
): string[] {
  const keys = new Set<string>([...a.keys(), ...b.keys()]);
  return [...keys].sort((x, y) => x.localeCompare(y));
}

function diffBoneTrack(
  boneId: string,
  beforeKeys: BoneKeyframe[] | undefined,
  afterKeys: BoneKeyframe[] | undefined,
): BoneTrackDiff | null {
  const beforeMap = indexByFrame(beforeKeys);
  const afterMap = indexByFrame(afterKeys);
  const addedFrames: BoneKeyframe[] = [];
  const removedFrames: BoneKeyframe[] = [];
  const changedFrames: BoneTrackFrameChange[] = [];

  for (const frame of sortedNumericUnion(beforeMap, afterMap)) {
    const b = beforeMap.get(frame);
    const a = afterMap.get(frame);
    if (!b && a) {
      addedFrames.push(a);
      continue;
    }
    if (b && !a) {
      removedFrames.push(b);
      continue;
    }
    if (!b || !a) continue;

    const beforeDiff: Partial<BoneKeyframe> = {};
    const afterDiff: Partial<BoneKeyframe> = {};
    let changed = false;

    for (const field of ["x", "y", "rot", "sx", "sy"] as const) {
      if (!approxEqual(b[field], a[field])) {
        beforeDiff[field] = b[field];
        afterDiff[field] = a[field];
        changed = true;
      }
    }
    if (b.ease !== a.ease) {
      beforeDiff.ease = b.ease;
      afterDiff.ease = a.ease;
      changed = true;
    }

    if (changed) {
      changedFrames.push({ frame, before: beforeDiff, after: afterDiff });
    }
  }

  if (
    addedFrames.length === 0 &&
    removedFrames.length === 0 &&
    changedFrames.length === 0
  ) {
    return null;
  }

  return { boneId, addedFrames, removedFrames, changedFrames };
}

function meshOffsetsEqual(a: MeshKeyframe, b: MeshKeyframe): boolean {
  if (a.ease !== b.ease) return false;

  const mapA = new Map<string, { dx: number; dy: number }>();
  for (const o of a.offsets ?? []) {
    mapA.set(`${o.c},${o.r}`, { dx: o.dx, dy: o.dy });
  }
  const mapB = new Map<string, { dx: number; dy: number }>();
  for (const o of b.offsets ?? []) {
    mapB.set(`${o.c},${o.r}`, { dx: o.dx, dy: o.dy });
  }

  const allCoords = new Set<string>([...mapA.keys(), ...mapB.keys()]);
  for (const coord of allCoords) {
    const va = mapA.get(coord) ?? { dx: 0, dy: 0 };
    const vb = mapB.get(coord) ?? { dx: 0, dy: 0 };
    if (!approxEqual(va.dx, vb.dx) || !approxEqual(va.dy, vb.dy)) {
      return false;
    }
  }
  return true;
}

function diffMeshTrack(
  partId: string,
  beforeKeys: MeshKeyframe[] | undefined,
  afterKeys: MeshKeyframe[] | undefined,
): MeshTrackDiff | null {
  const beforeMap = indexByFrame(beforeKeys);
  const afterMap = indexByFrame(afterKeys);
  const addedFrames: MeshKeyframe[] = [];
  const removedFrames: MeshKeyframe[] = [];
  const changedFrames: MeshTrackFrameChange[] = [];

  for (const frame of sortedNumericUnion(beforeMap, afterMap)) {
    const b = beforeMap.get(frame);
    const a = afterMap.get(frame);
    if (!b && a) {
      addedFrames.push(a);
    } else if (b && !a) {
      removedFrames.push(b);
    } else if (b && a && !meshOffsetsEqual(b, a)) {
      changedFrames.push({ frame, before: b, after: a });
    }
  }

  if (
    addedFrames.length === 0 &&
    removedFrames.length === 0 &&
    changedFrames.length === 0
  ) {
    return null;
  }

  return { partId, addedFrames, removedFrames, changedFrames };
}

function diffSlotOrderTrack(
  slotId: string,
  beforeKeys: SlotOrderKeyframe[] | undefined,
  afterKeys: SlotOrderKeyframe[] | undefined,
): SlotOrderTrackDiff | null {
  const beforeMap = indexByFrame(beforeKeys);
  const afterMap = indexByFrame(afterKeys);
  const addedFrames: SlotOrderKeyframe[] = [];
  const removedFrames: SlotOrderKeyframe[] = [];
  const changedFrames: SlotOrderTrackFrameChange[] = [];

  for (const frame of sortedNumericUnion(beforeMap, afterMap)) {
    const b = beforeMap.get(frame);
    const a = afterMap.get(frame);
    if (!b && a) {
      addedFrames.push(a);
      continue;
    }
    if (b && !a) {
      removedFrames.push(b);
      continue;
    }
    if (!b || !a) continue;

    const beforeDiff: Partial<SlotOrderKeyframe> = {};
    const afterDiff: Partial<SlotOrderKeyframe> = {};
    let changed = false;

    if (!approxEqual(b.zOrder, a.zOrder)) {
      beforeDiff.zOrder = b.zOrder;
      afterDiff.zOrder = a.zOrder;
      changed = true;
    }
    if (b.ease !== a.ease) {
      beforeDiff.ease = b.ease;
      afterDiff.ease = a.ease;
      changed = true;
    }

    if (changed) {
      changedFrames.push({ frame, before: beforeDiff, after: afterDiff });
    }
  }

  if (
    addedFrames.length === 0 &&
    removedFrames.length === 0 &&
    changedFrames.length === 0
  ) {
    return null;
  }

  return { slotId, addedFrames, removedFrames, changedFrames };
}

function diffPhases(
  beforePhases: MotionPhase[] | undefined,
  afterPhases: MotionPhase[] | undefined,
): AnimationDiffResult["phases"] {
  const beforeMap = new Map<string, MotionPhase>();
  for (const p of beforePhases ?? []) {
    beforeMap.set(p.name, p);
  }
  const afterMap = new Map<string, MotionPhase>();
  for (const p of afterPhases ?? []) {
    afterMap.set(p.name, p);
  }

  const added: MotionPhase[] = [];
  const removed: MotionPhase[] = [];
  const changed: PhaseChange[] = [];

  for (const p of afterPhases ?? []) {
    if (!beforeMap.has(p.name)) {
      added.push(p);
    }
  }
  for (const p of beforePhases ?? []) {
    const afterP = afterMap.get(p.name);
    if (!afterP) {
      removed.push(p);
    } else if (
      p.startFrame !== afterP.startFrame ||
      p.endFrame !== afterP.endFrame ||
      p.label !== afterP.label ||
      p.color !== afterP.color
    ) {
      changed.push({ name: p.name, before: p, after: afterP });
    }
  }

  return { added, removed, changed };
}

function extractActiveFrames(box: CollisionBoxTrack): number[] {
  return [...(box.keys ?? [])]
    .filter((k) => k.active)
    .map((k) => k.frame)
    .sort((a, b) => a - b);
}

function normalizedBoxKeys(box: CollisionBoxTrack) {
  return [...(box.keys ?? [])]
    .sort((a, b) => a.frame - b.frame)
    .map((k) => ({
      frame: k.frame,
      active: Boolean(k.active),
      x: k.x,
      y: k.y,
      w: k.w,
      h: k.h,
    }));
}

function diffBoxes(
  beforeBoxes: CollisionBoxTrack[] | undefined,
  afterBoxes: CollisionBoxTrack[] | undefined,
): AnimationDiffResult["boxes"] {
  const beforeMap = new Map<string, CollisionBoxTrack>();
  for (const box of beforeBoxes ?? []) {
    beforeMap.set(box.id, box);
  }
  const afterMap = new Map<string, CollisionBoxTrack>();
  for (const box of afterBoxes ?? []) {
    afterMap.set(box.id, box);
  }

  const added: string[] = [];
  const removed: string[] = [];
  const changed: BoxChange[] = [];

  for (const id of sortedUnionKeys(
    Object.fromEntries(beforeMap),
    Object.fromEntries(afterMap),
  )) {
    const b = beforeMap.get(id);
    const a = afterMap.get(id);
    if (!b && a) {
      added.push(id);
      continue;
    }
    if (b && !a) {
      removed.push(id);
      continue;
    }
    if (!b || !a) continue;

    const payloadChanged = !deepEqual(b.payload ?? {}, a.payload ?? {});
    const keysChanged = !deepEqual(normalizedBoxKeys(b), normalizedBoxKeys(a));
    if (b.type !== a.type || b.boneId !== a.boneId || keysChanged || payloadChanged) {
      changed.push({
        id,
        type: a.type,
        boneId: a.boneId,
        beforeActiveFrames: extractActiveFrames(b),
        afterActiveFrames: extractActiveFrames(a),
        payloadChanged,
      });
    }
  }

  return { added, removed, changed };
}

function indexEvents(events: MotionEvent[] | undefined): Map<string, MotionEvent> {
  const sorted = [...(events ?? [])].sort(
    (a, b) => a.frame - b.frame || a.name.localeCompare(b.name),
  );
  const counts = new Map<string, number>();
  const map = new Map<string, MotionEvent>();
  for (const ev of sorted) {
    const baseKey = `${ev.frame}\0${ev.name}`;
    const idx = counts.get(baseKey) ?? 0;
    counts.set(baseKey, idx + 1);
    map.set(`${baseKey}\0${idx}`, ev);
  }
  return map;
}

function diffEvents(
  beforeEvents: MotionEvent[] | undefined,
  afterEvents: MotionEvent[] | undefined,
): AnimationDiffResult["events"] {
  const beforeMap = indexEvents(beforeEvents);
  const afterMap = indexEvents(afterEvents);
  const added: MotionEvent[] = [];
  const removed: MotionEvent[] = [];
  const changed: EventChange[] = [];

  const allKeys = new Set<string>([...beforeMap.keys(), ...afterMap.keys()]);
  for (const key of allKeys) {
    const b = beforeMap.get(key);
    const a = afterMap.get(key);
    if (!b && a) {
      added.push(a);
    } else if (b && !a) {
      removed.push(b);
    } else if (b && a && !deepEqual(b.params ?? {}, a.params ?? {})) {
      changed.push({
        frame: a.frame,
        name: a.name,
        before: b,
        after: a,
      });
    }
  }

  added.sort((a, b) => a.frame - b.frame || a.name.localeCompare(b.name));
  removed.sort((a, b) => a.frame - b.frame || a.name.localeCompare(b.name));
  changed.sort((a, b) => a.frame - b.frame || a.name.localeCompare(b.name));

  return { added, removed, changed };
}

/**
 * Compute a structured semantic diff between two AnimationSpec snapshots.
 */
export function diffAnimations(
  before: AnimationSpec,
  after: AnimationSpec,
): AnimationDiffResult {
  const durationFrames =
    before.durationFrames !== after.durationFrames
      ? { before: before.durationFrames, after: after.durationFrames }
      : undefined;
  const loop =
    before.loop !== after.loop
      ? { before: before.loop, after: after.loop }
      : undefined;

  const boneTracks: BoneTrackDiff[] = [];
  for (const boneId of sortedUnionKeys(before.boneTracks, after.boneTracks)) {
    const diff = diffBoneTrack(
      boneId,
      before.boneTracks?.[boneId],
      after.boneTracks?.[boneId],
    );
    if (diff) boneTracks.push(diff);
  }

  const meshTracks: MeshTrackDiff[] = [];
  for (const partId of sortedUnionKeys(before.meshTracks, after.meshTracks)) {
    const diff = diffMeshTrack(
      partId,
      before.meshTracks?.[partId],
      after.meshTracks?.[partId],
    );
    if (diff) meshTracks.push(diff);
  }

  const slotOrderTracks: SlotOrderTrackDiff[] = [];
  for (const slotId of sortedUnionKeys(
    before.slotOrderTracks,
    after.slotOrderTracks,
  )) {
    const diff = diffSlotOrderTrack(
      slotId,
      before.slotOrderTracks?.[slotId],
      after.slotOrderTracks?.[slotId],
    );
    if (diff) slotOrderTracks.push(diff);
  }

  const phases = diffPhases(before.phases, after.phases);
  const boxes = diffBoxes(before.boxes, after.boxes);
  const events = diffEvents(before.events, after.events);

  const hasChanges = Boolean(
    durationFrames ||
      loop ||
      boneTracks.length > 0 ||
      meshTracks.length > 0 ||
      slotOrderTracks.length > 0 ||
      phases.added.length > 0 ||
      phases.removed.length > 0 ||
      phases.changed.length > 0 ||
      boxes.added.length > 0 ||
      boxes.removed.length > 0 ||
      boxes.changed.length > 0 ||
      events.added.length > 0 ||
      events.removed.length > 0 ||
      events.changed.length > 0,
  );

  return {
    hasChanges,
    ...(durationFrames ? { durationFrames } : {}),
    ...(loop ? { loop } : {}),
    boneTracks,
    meshTracks,
    slotOrderTracks,
    phases,
    boxes,
    events,
  };
}

function formatFrameList(frames: number[]): string {
  return frames.map((f) => `${f}F`).join(", ");
}

function formatBoneKeyframe(kf: BoneKeyframe): string {
  const parts = [
    `x: ${kf.x}`,
    `y: ${kf.y}`,
    `rot: ${kf.rot}`,
    `sx: ${kf.sx}`,
    `sy: ${kf.sy}`,
  ];
  if (kf.ease) {
    parts.push(`ease: ${kf.ease}`);
  }
  return `${kf.frame}F (${parts.join(", ")})`;
}

function formatBoneDelta(change: BoneTrackFrameChange): string {
  const parts: string[] = [];
  for (const field of ["x", "y", "rot", "sx", "sy", "ease"] as const) {
    if (field in change.before || field in change.after) {
      parts.push(`${field}: ${String(change.before[field])} -> ${String(change.after[field])}`);
    }
  }
  return `${change.frame}F (${parts.join(", ")})`;
}

function formatMeshKeyframe(kf: MeshKeyframe): string {
  const count = kf.offsets?.length ?? 0;
  const label = `${count} offset${count === 1 ? "" : "s"}`;
  return `${kf.frame}F (${label}${kf.ease ? `, ease: ${kf.ease}` : ""})`;
}

function formatMeshChange(change: MeshTrackFrameChange): string {
  const beforeCount = change.before.offsets?.length ?? 0;
  const afterCount = change.after.offsets?.length ?? 0;
  return `${change.frame}F (${beforeCount} -> ${afterCount} offsets)`;
}

function formatSlotOrderKeyframe(kf: SlotOrderKeyframe): string {
  const parts = [`zOrder: ${kf.zOrder}`];
  if (kf.ease) {
    parts.push(`ease: ${kf.ease}`);
  }
  return `${kf.frame}F (${parts.join(", ")})`;
}

function formatSlotOrderDelta(change: SlotOrderTrackFrameChange): string {
  const parts: string[] = [];
  for (const field of ["zOrder", "ease"] as const) {
    if (field in change.before || field in change.after) {
      parts.push(`${field}: ${String(change.before[field])} -> ${String(change.after[field])}`);
    }
  }
  return `${change.frame}F (${parts.join(", ")})`;
}

/**
 * Format an AnimationDiffResult as concise Markdown for human or AI review.
 */
export function formatAnimationDiffSummary(
  diff: AnimationDiffResult,
  context?: AnimationDiffContext,
): string {
  const titleTarget =
    context?.characterId && context?.animationName
      ? `${context.characterId} / ${context.animationName}`
      : context?.animationName || context?.characterId || "Animation";
  const lines: string[] = [`# Motion Diff: ${titleTarget}`];

  if (context?.baseLabel || context?.targetLabel) {
    lines.push(
      `- Comparing: \`${context.baseLabel ?? "base"}\` -> \`${context.targetLabel ?? "target"}\``,
    );
  }

  if (!diff.hasChanges) {
    lines.push("", "No changes detected.");
    return lines.join("\n");
  }

  if (diff.durationFrames || diff.loop) {
    lines.push("", "## Timing & Playback");
    if (diff.durationFrames) {
      lines.push(
        `- Duration: ${diff.durationFrames.before}F -> ${diff.durationFrames.after}F`,
      );
    }
    if (diff.loop) {
      lines.push(`- Loop: ${diff.loop.before} -> ${diff.loop.after}`);
    }
  }

  if (
    diff.phases.added.length > 0 ||
    diff.phases.removed.length > 0 ||
    diff.phases.changed.length > 0
  ) {
    lines.push("", "## Phases");
    for (const p of diff.phases.added) {
      lines.push(`- Added \`${p.name}\`: ${p.startFrame}F - ${p.endFrame}F`);
    }
    for (const p of diff.phases.removed) {
      lines.push(`- Removed \`${p.name}\`: ${p.startFrame}F - ${p.endFrame}F`);
    }
    for (const c of diff.phases.changed) {
      lines.push(
        `- Changed \`${c.name}\`: ${c.before.startFrame}F-${c.before.endFrame}F -> ${c.after.startFrame}F-${c.after.endFrame}F`,
      );
    }
  }

  if (diff.boneTracks.length > 0) {
    lines.push("", "## Bone Tracks");
    for (const track of diff.boneTracks) {
      const details: string[] = [];
      if (track.addedFrames.length > 0) {
        details.push(
          `added [${track.addedFrames.map(formatBoneKeyframe).join("; ")}]`,
        );
      }
      if (track.removedFrames.length > 0) {
        details.push(
          `removed [${track.removedFrames.map(formatBoneKeyframe).join("; ")}]`,
        );
      }
      if (track.changedFrames.length > 0) {
        details.push(
          `changed [${track.changedFrames.map(formatBoneDelta).join("; ")}]`,
        );
      }
      lines.push(`- \`${track.boneId}\`: ${details.join(" | ")}`);
    }
  }

  if (diff.meshTracks.length > 0) {
    lines.push("", "## Mesh Tracks");
    for (const track of diff.meshTracks) {
      const details: string[] = [];
      if (track.addedFrames.length > 0) {
        details.push(
          `added [${track.addedFrames.map(formatMeshKeyframe).join("; ")}]`,
        );
      }
      if (track.removedFrames.length > 0) {
        details.push(
          `removed [${track.removedFrames.map(formatMeshKeyframe).join("; ")}]`,
        );
      }
      if (track.changedFrames.length > 0) {
        details.push(
          `changed [${track.changedFrames.map(formatMeshChange).join("; ")}]`,
        );
      }
      lines.push(`- \`${track.partId}\`: ${details.join(" | ")}`);
    }
  }

  if (diff.slotOrderTracks.length > 0) {
    lines.push("", "## Slot Order Tracks");
    for (const track of diff.slotOrderTracks) {
      const details: string[] = [];
      if (track.addedFrames.length > 0) {
        details.push(
          `added [${track.addedFrames.map(formatSlotOrderKeyframe).join("; ")}]`,
        );
      }
      if (track.removedFrames.length > 0) {
        details.push(
          `removed [${track.removedFrames.map(formatSlotOrderKeyframe).join("; ")}]`,
        );
      }
      if (track.changedFrames.length > 0) {
        details.push(
          `changed [${track.changedFrames.map(formatSlotOrderDelta).join("; ")}]`,
        );
      }
      lines.push(`- \`${track.slotId}\`: ${details.join(" | ")}`);
    }
  }

  if (
    diff.boxes.added.length > 0 ||
    diff.boxes.removed.length > 0 ||
    diff.boxes.changed.length > 0
  ) {
    lines.push("", "## Hit/Hurt Boxes");
    for (const id of diff.boxes.added) {
      lines.push(`- Added box \`${id}\``);
    }
    for (const id of diff.boxes.removed) {
      lines.push(`- Removed box \`${id}\``);
    }
    for (const box of diff.boxes.changed) {
      const beforeActive = formatFrameList(box.beforeActiveFrames) || "none";
      const afterActive = formatFrameList(box.afterActiveFrames) || "none";
      const payloadNote = box.payloadChanged ? " | payload changed" : "";
      lines.push(
        `- Changed [${box.type}] \`${box.id}\` (bone: ${box.boneId}): active [${beforeActive}] -> [${afterActive}]${payloadNote}`,
      );
    }
  }

  if (
    diff.events.added.length > 0 ||
    diff.events.removed.length > 0 ||
    diff.events.changed.length > 0
  ) {
    lines.push("", "## Events");
    for (const ev of diff.events.added) {
      lines.push(
        `- Added ${ev.frame}F \`${ev.name}\`${ev.params ? ` ${JSON.stringify(ev.params)}` : ""}`,
      );
    }
    for (const ev of diff.events.removed) {
      lines.push(`- Removed ${ev.frame}F \`${ev.name}\``);
    }
    for (const ev of diff.events.changed) {
      lines.push(
        `- Changed ${ev.frame}F \`${ev.name}\`: ${JSON.stringify(ev.before.params ?? {})} -> ${JSON.stringify(ev.after.params ?? {})}`,
      );
    }
  }

  return lines.join("\n");
}

export const formatDiffMarkdown = formatAnimationDiffSummary;

/**
 * Compute a structured semantic diff between two CharacterRigSnapshot objects.
 */
export function diffCharacterRigs(
  before: CharacterRigSnapshot,
  after: CharacterRigSnapshot,
): RigDiffResult {
  const facing =
    before.facing !== after.facing
      ? { before: before.facing, after: after.facing }
      : undefined;
  const fps =
    before.fps !== after.fps
      ? { before: before.fps, after: after.fps }
      : undefined;

  const beforeBones = indexById(before.bones);
  const afterBones = indexById(after.bones);
  const bonesAdded: string[] = [];
  const bonesRemoved: string[] = [];
  const bonesChanged: BoneRigChange[] = [];

  for (const id of sortedMapKeys(beforeBones, afterBones)) {
    const b = beforeBones.get(id);
    const a = afterBones.get(id);
    if (!b && a) {
      bonesAdded.push(id);
      continue;
    }
    if (b && !a) {
      bonesRemoved.push(id);
      continue;
    }
    if (!b || !a) continue;

    const change: BoneRigChange = { id };
    let changed = false;

    if ((b.parentId ?? null) !== (a.parentId ?? null)) {
      change.parentId = {
        before: b.parentId ?? null,
        after: a.parentId ?? null,
      };
      changed = true;
    }
    if (b.role !== a.role) {
      change.role = { before: b.role, after: a.role };
      changed = true;
    }
    if (!approxEqual(b.length, a.length)) {
      change.length = { before: b.length, after: a.length };
      changed = true;
    }

    const beforeBindPose: Partial<TransformTRS> = {};
    const afterBindPose: Partial<TransformTRS> = {};
    let bindPoseChanged = false;
    for (const field of ["x", "y", "rot", "sx", "sy"] as const) {
      const fallback = field === "sx" || field === "sy" ? 1 : 0;
      const bv = b.bindPose?.[field] ?? fallback;
      const av = a.bindPose?.[field] ?? fallback;
      if (!approxEqual(bv, av)) {
        beforeBindPose[field] = bv;
        afterBindPose[field] = av;
        bindPoseChanged = true;
      }
    }
    if (bindPoseChanged) {
      change.bindPose = { before: beforeBindPose, after: afterBindPose };
      changed = true;
    }

    if (changed) {
      bonesChanged.push(change);
    }
  }

  const partsAdded: string[] = [];
  const partsRemoved: string[] = [];
  const partsChanged: PartRigChange[] = [];

  for (const id of sortedUnionKeys(before.parts, after.parts)) {
    const b = before.parts?.[id];
    const a = after.parts?.[id];
    if (!b && a) {
      partsAdded.push(id);
      continue;
    }
    if (b && !a) {
      partsRemoved.push(id);
      continue;
    }
    if (!b || !a) continue;

    const beforeDiff: Partial<PartSpec> = {};
    const afterDiff: Partial<PartSpec> = {};
    let changed = false;

    for (const field of ["name", "file"] as const) {
      if ((b[field] ?? undefined) !== (a[field] ?? undefined)) {
        beforeDiff[field] = b[field];
        afterDiff[field] = a[field];
        changed = true;
      }
    }
    for (const field of [
      "w",
      "h",
      "pivotX",
      "pivotY",
      "meshCols",
      "meshRows",
    ] as const) {
      if (!approxEqual(b[field], a[field])) {
        beforeDiff[field] = b[field];
        afterDiff[field] = a[field];
        changed = true;
      }
    }

    if (changed) {
      partsChanged.push({ id, before: beforeDiff, after: afterDiff });
    }
  }

  const beforeSlots = indexById(before.slots);
  const afterSlots = indexById(after.slots);
  const slotsAdded: string[] = [];
  const slotsRemoved: string[] = [];
  const slotsChanged: SlotRigChange[] = [];

  for (const id of sortedMapKeys(beforeSlots, afterSlots)) {
    const b = beforeSlots.get(id);
    const a = afterSlots.get(id);
    if (!b && a) {
      slotsAdded.push(id);
      continue;
    }
    if (b && !a) {
      slotsRemoved.push(id);
      continue;
    }
    if (!b || !a) continue;

    const beforeDiff: Partial<SlotSpec> = {};
    const afterDiff: Partial<SlotSpec> = {};
    let changed = false;

    for (const field of ["boneId", "partId"] as const) {
      if (b[field] !== a[field]) {
        beforeDiff[field] = b[field];
        afterDiff[field] = a[field];
        changed = true;
      }
    }
    if (!approxEqual(b.zOrder, a.zOrder)) {
      beforeDiff.zOrder = b.zOrder;
      afterDiff.zOrder = a.zOrder;
      changed = true;
    }
    if (Boolean(b.visible) !== Boolean(a.visible)) {
      beforeDiff.visible = Boolean(b.visible);
      afterDiff.visible = Boolean(a.visible);
      changed = true;
    }

    if (changed) {
      slotsChanged.push({ id, before: beforeDiff, after: afterDiff });
    }
  }

  const hasChanges = Boolean(
    facing ||
      fps ||
      bonesAdded.length > 0 ||
      bonesRemoved.length > 0 ||
      bonesChanged.length > 0 ||
      partsAdded.length > 0 ||
      partsRemoved.length > 0 ||
      partsChanged.length > 0 ||
      slotsAdded.length > 0 ||
      slotsRemoved.length > 0 ||
      slotsChanged.length > 0,
  );

  return {
    hasChanges,
    ...(facing ? { facing } : {}),
    ...(fps ? { fps } : {}),
    bones: {
      added: bonesAdded,
      removed: bonesRemoved,
      changed: bonesChanged,
    },
    parts: {
      added: partsAdded,
      removed: partsRemoved,
      changed: partsChanged,
    },
    slots: {
      added: slotsAdded,
      removed: slotsRemoved,
      changed: slotsChanged,
    },
  };
}

function formatRecordDelta(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  fields: readonly string[],
): string {
  const parts: string[] = [];
  for (const field of fields) {
    if (field in before || field in after) {
      parts.push(`${field}: ${String(before[field])} -> ${String(after[field])}`);
    }
  }
  return parts.join(", ");
}

/**
 * Format a RigDiffResult as concise Markdown for human or AI review.
 */
export function formatRigDiffMarkdown(diff: RigDiffResult): string {
  const lines: string[] = ["## Character Rig Changes"];

  if (!diff.hasChanges) {
    lines.push("", "No rig changes detected.");
    return lines.join("\n");
  }

  if (diff.facing || diff.fps) {
    lines.push("");
    if (diff.facing) {
      lines.push(
        `- Facing: ${diff.facing.before ?? "-"} -> ${diff.facing.after ?? "-"}`,
      );
    }
    if (diff.fps) {
      lines.push(`- FPS: ${diff.fps.before ?? "-"} -> ${diff.fps.after ?? "-"}`);
    }
  }

  if (
    diff.bones.added.length > 0 ||
    diff.bones.removed.length > 0 ||
    diff.bones.changed.length > 0
  ) {
    lines.push("", "### Bones");
    for (const id of diff.bones.added) {
      lines.push(`- Added bone \`${id}\``);
    }
    for (const id of diff.bones.removed) {
      lines.push(`- Removed bone \`${id}\``);
    }
    for (const bone of diff.bones.changed) {
      const details: string[] = [];
      if (bone.parentId) {
        details.push(
          `parentId: ${String(bone.parentId.before)} -> ${String(bone.parentId.after)}`,
        );
      }
      if (bone.role) {
        details.push(`role: ${bone.role.before} -> ${bone.role.after}`);
      }
      if (bone.length) {
        details.push(`length: ${bone.length.before} -> ${bone.length.after}`);
      }
      if (bone.bindPose) {
        const bp = formatRecordDelta(
          bone.bindPose.before as Record<string, unknown>,
          bone.bindPose.after as Record<string, unknown>,
          ["x", "y", "rot", "sx", "sy"],
        );
        if (bp) details.push(`bindPose(${bp})`);
      }
      lines.push(`- Changed bone \`${bone.id}\`: ${details.join(" | ")}`);
    }
  }

  if (
    diff.parts.added.length > 0 ||
    diff.parts.removed.length > 0 ||
    diff.parts.changed.length > 0
  ) {
    lines.push("", "### Parts");
    for (const id of diff.parts.added) {
      lines.push(`- Added part \`${id}\``);
    }
    for (const id of diff.parts.removed) {
      lines.push(`- Removed part \`${id}\``);
    }
    for (const part of diff.parts.changed) {
      const details = formatRecordDelta(
        part.before as Record<string, unknown>,
        part.after as Record<string, unknown>,
        ["name", "file", "w", "h", "pivotX", "pivotY", "meshCols", "meshRows"],
      );
      lines.push(`- Changed part \`${part.id}\`: ${details}`);
    }
  }

  if (
    diff.slots.added.length > 0 ||
    diff.slots.removed.length > 0 ||
    diff.slots.changed.length > 0
  ) {
    lines.push("", "### Slots");
    for (const id of diff.slots.added) {
      lines.push(`- Added slot \`${id}\``);
    }
    for (const id of diff.slots.removed) {
      lines.push(`- Removed slot \`${id}\``);
    }
    for (const slot of diff.slots.changed) {
      const details = formatRecordDelta(
        slot.before as Record<string, unknown>,
        slot.after as Record<string, unknown>,
        ["boneId", "partId", "zOrder", "visible"],
      );
      lines.push(`- Changed slot \`${slot.id}\`: ${details}`);
    }
  }

  return lines.join("\n");
}
