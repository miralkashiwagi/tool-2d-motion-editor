import {
  DEFAULT_TRANSFORM,
  type ActiveBoxEvaluation,
  type AnimationSpec,
  type BoneKeyframe,
  type BoneSpec,
  type BoxKeyframe,
  type CharacterSpec,
  type CollisionBoxTrack,
  type EaseType,
  type MeshKeyframe,
  type MotionEvent,
  type PhaseRange,
  type SlotOrderKeyframe,
  type SlotSpec,
  type TransformTRS,
  type WorldBoneMapResult,
  type WorldBoneTransform,
} from "./types";

export function applyEase(t: number, ease: EaseType = "linear"): number {
  if (!Number.isFinite(t)) return 0;
  const clamped = Math.max(0, Math.min(1, t));
  switch (ease) {
    case "stepped":
      return clamped >= 1 ? 1 : 0;
    case "cubic-in":
      return clamped ** 3;
    case "cubic-out":
      return 1 - (1 - clamped) ** 3;
    case "cubic-in-out":
      return clamped < 0.5
        ? 4 * clamped ** 3
        : 1 - ((-2 * clamped + 2) ** 3) / 2;
    case "linear":
    default:
      return clamped;
  }
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function sampleTrack<T extends { frame: number; ease?: EaseType }>(
  keys: T[] | undefined,
  frame: number,
  defaultObj: Omit<T, "frame" | "ease">,
  numericFields: (keyof T)[],
): T {
  if (!keys || keys.length === 0) {
    return { frame, ...defaultObj } as T;
  }

  const sorted = [...keys].sort((a, b) => a.frame - b.frame);
  if (frame <= sorted[0].frame) {
    return { ...defaultObj, ...sorted[0] } as T;
  }

  const last = sorted[sorted.length - 1];
  if (frame >= last.frame) {
    return { ...defaultObj, ...last } as T;
  }

  for (let i = 0; i < sorted.length - 1; i++) {
    const k0 = sorted[i];
    const k1 = sorted[i + 1];
    if (frame >= k0.frame && frame <= k1.frame) {
      const span = Math.max(1, k1.frame - k0.frame);
      const t = applyEase((frame - k0.frame) / span, k0.ease ?? "linear");
      const out = { ...defaultObj, ...k0 } as Record<string, unknown>;
      const defRecord = defaultObj as Record<string, unknown>;

      for (const field of numericFields) {
        const key = String(field);
        const raw0 = (k0 as Record<string, unknown>)[key] ?? defRecord[key];
        const raw1 = (k1 as Record<string, unknown>)[key] ?? defRecord[key];
        const v0 = typeof raw0 === "number" && Number.isFinite(raw0) ? raw0 : 0;
        const v1 = typeof raw1 === "number" && Number.isFinite(raw1) ? raw1 : 0;
        out[key] = lerp(v0, v1, t);
      }

      return out as T;
    }
  }

  return { frame, ...defaultObj } as T;
}

export function computeWorldBones(
  character: CharacterSpec,
  animation: AnimationSpec,
  frame: number,
): WorldBoneMapResult {
  const world = new Map<string, WorldBoneTransform>();
  const dir: 1 | -1 = character.facing === "left" ? -1 : 1;
  const bones = character.bones ?? [];
  const boneMap = new Map<string, BoneSpec>(bones.map((b) => [b.id, b]));
  const visiting = new Set<string>();

  const visit = (bone: BoneSpec): WorldBoneTransform => {
    const cached = world.get(bone.id);
    if (cached) return cached;

    const bp: TransformTRS = bone.bindPose ?? { ...DEFAULT_TRANSFORM };
    const track = animation.boneTracks?.[bone.id];
    const sampled = sampleTrack<BoneKeyframe>(
      track,
      frame,
      bp,
      ["x", "y", "rot", "sx", "sy"],
    );

    let px = 0;
    let py = 0;
    let pRot = 0;
    let pSx = 1;
    let pSy = 1;

    if (
      bone.parentId &&
      bone.parentId !== bone.id &&
      boneMap.has(bone.parentId) &&
      !visiting.has(bone.parentId)
    ) {
      visiting.add(bone.id);
      const parent = visit(boneMap.get(bone.parentId)!);
      visiting.delete(bone.id);
      px = parent.x;
      py = parent.y;
      pRot = parent.rot;
      pSx = parent.sx;
      pSy = parent.sy;
    }

    const rad = (pRot * Math.PI) / 180;
    const lx = sampled.x * pSx;
    const ly = sampled.y * pSy;
    const wx = px + lx * Math.cos(rad) - ly * Math.sin(rad);
    const wy = py + lx * Math.sin(rad) + ly * Math.cos(rad);
    const wRot = pRot + sampled.rot;
    const wSx = pSx * sampled.sx;
    const wSy = pSy * sampled.sy;

    const info: WorldBoneTransform = {
      bone,
      x: wx,
      y: wy,
      rot: wRot,
      sx: wSx,
      sy: wSy,
      local: sampled,
    };
    world.set(bone.id, info);
    return info;
  };

  for (const bone of bones) {
    visit(bone);
  }

  return { world, dir };
}

export interface Point2D {
  x: number;
  y: number;
}

export function computeBoneTipWorld(
  wb: WorldBoneTransform,
  length = wb.bone.length,
): Point2D {
  const rad = (wb.rot * Math.PI) / 180;
  const scaledLen = length * (wb.sy || 1);
  return {
    x: wb.x - scaledLen * Math.sin(rad),
    y: wb.y + scaledLen * Math.cos(rad),
  };
}

export function sampleSlotZOrder(
  animation: AnimationSpec,
  slot: SlotSpec,
  frame: number,
): number {
  const keys = animation.slotOrderTracks?.[slot.id];
  const sampled = sampleTrack<SlotOrderKeyframe>(
    keys,
    frame,
    { zOrder: slot.zOrder },
    ["zOrder"],
  );
  return sampled.zOrder ?? slot.zOrder;
}

export function getSortedSlotsAtFrame(
  character: CharacterSpec,
  animation: AnimationSpec,
  frame: number,
): Array<SlotSpec & { evaluatedZOrder: number }> {
  return (character.slots ?? [])
    .map((slot) => ({
      ...slot,
      evaluatedZOrder: sampleSlotZOrder(animation, slot, frame),
    }))
    .sort((a, b) => a.evaluatedZOrder - b.evaluatedZOrder);
}

export function evalBoxesAtFrame(
  animation: AnimationSpec,
  frame: number,
): ActiveBoxEvaluation[] {
  const activeBoxes: ActiveBoxEvaluation[] = [];
  for (const box of animation.boxes ?? []) {
    const keys = [...(box.keys ?? [])].sort((a, b) => a.frame - b.frame);
    let cur: BoxKeyframe | null = null;
    for (const key of keys) {
      if (key.frame <= frame) {
        cur = key;
      }
    }
    if (cur && cur.active) {
      activeBoxes.push({ ...box, current: cur });
    }
  }
  return activeBoxes;
}

export function evalEventsAtFrame(
  animation: AnimationSpec,
  frame: number,
): MotionEvent[] {
  const targetFrame = Math.floor(frame);
  return (animation.events ?? []).filter(
    (event) => Number(event.frame) === targetFrame,
  );
}

export function createEmptyAnimation(
  durationFrames = 36,
  loop = false,
): AnimationSpec {
  return {
    durationFrames,
    loop,
    phases: [],
    boneTracks: {},
    meshTracks: {},
    slotOrderTracks: {},
    boxes: [],
    events: [],
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function normalizeAnimation(
  raw?: Partial<AnimationSpec> | null,
): AnimationSpec {
  if (!isPlainRecord(raw)) {
    return createEmptyAnimation();
  }

  return {
    durationFrames:
      typeof raw.durationFrames === "number" &&
      Number.isFinite(raw.durationFrames) &&
      raw.durationFrames > 0
        ? raw.durationFrames
        : 36,
    loop: typeof raw.loop === "boolean" ? raw.loop : false,
    phases: Array.isArray(raw.phases) ? (raw.phases as PhaseRange[]) : [],
    boneTracks: isPlainRecord(raw.boneTracks)
      ? (raw.boneTracks as Record<string, BoneKeyframe[]>)
      : {},
    meshTracks: isPlainRecord(raw.meshTracks)
      ? (raw.meshTracks as Record<string, MeshKeyframe[]>)
      : {},
    slotOrderTracks: isPlainRecord(raw.slotOrderTracks)
      ? (raw.slotOrderTracks as Record<string, SlotOrderKeyframe[]>)
      : {},
    boxes: Array.isArray(raw.boxes)
      ? (raw.boxes as CollisionBoxTrack[]).map((box) => ({
          ...box,
          keys: Array.isArray(box?.keys) ? box.keys : [],
        }))
      : [],
    events: Array.isArray(raw.events) ? (raw.events as MotionEvent[]) : [],
  };
}
