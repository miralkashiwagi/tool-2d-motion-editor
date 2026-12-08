import {
  computeBoneTipWorld,
  computeWorldBones,
  evalBoxesAtFrame,
  evalEventsAtFrame,
  getSortedSlotsAtFrame,
  type Point2D,
} from "./interpolate";
import type {
  AnimationSpec,
  BoneKeyframe,
  BoneSpec,
  CharacterSpec,
  MotionEvent,
  WorldBoneTransform,
} from "./types";

export interface InspectPoseOptions {
  boneIds?: string[];
  includeBoxes?: boolean;
  includeEvents?: boolean;
  includeSlots?: boolean;
}

export interface BonePoseInspection {
  boneId: string;
  role: string;
  parentId: string | null;
  length: number;
  world: {
    x: number;
    y: number;
    rot: number;
    sx: number;
    sy: number;
  };
  tip: Point2D;
  local: {
    x: number;
    y: number;
    rot: number;
    sx: number;
    sy: number;
  };
}

export interface BoxPoseInspection {
  id: string;
  type: "hitbox" | "hurtbox";
  boneId: string;
  worldCenter: Point2D;
  worldSize: {
    w: number;
    h: number;
  };
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  payload?: Record<string, unknown>;
}

export interface PoseInspectionResult {
  frame: number;
  durationFrames: number;
  outOfRange: boolean;
  phases: string[];
  bones: BonePoseInspection[];
  activeBoxes: BoxPoseInspection[];
  events: MotionEvent[];
  slotOrder?: Array<{
    slotId: string;
    boneId: string;
    zOrder: number;
  }>;
}

export type AnalysisSeverity = "error" | "warning" | "info";

export interface AnalysisIssue {
  severity: AnalysisSeverity;
  category:
    | "integrity"
    | "spike"
    | "loop"
    | "attack_sync"
    | "joint_translation";
  message: string;
  boneId?: string;
  slotId?: string;
  boxId?: string;
  frame?: number;
  details?: Record<string, unknown>;
}

export interface BoneMotionRangeSummary {
  boneId: string;
  role: string;
  keyCount: number;
  worldX: [number, number];
  worldY: [number, number];
  tipX: [number, number];
  tipY: [number, number];
  localRot: {
    min: number;
    max: number;
    peakFrame: number;
    peakAbsRot: number;
  };
}

export interface HitboxActiveRange {
  boxId: string;
  boneId: string;
  ranges: Array<[number, number]>;
}

export interface AnimationAnalysisResult {
  durationFrames: number;
  loop: boolean;
  issueCounts: {
    error: number;
    warning: number;
    info: number;
  };
  totalIssues: number;
  truncated: boolean;
  issues: AnalysisIssue[];
  hitboxRanges: HitboxActiveRange[];
  movingBones: BoneMotionRangeSummary[];
  staticBoneCount: number;
}

export interface AnalyzeAnimationOptions {
  maxIssues?: number;
  posSpikeThreshold?: number;
  rotSpikeThreshold?: number;
  scaleSpikeThreshold?: number;
  loopPosThreshold?: number;
  loopRotThreshold?: number;
  loopScaleThreshold?: number;
}

function fmtNum(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  const rounded = Number(n.toFixed(1));
  return rounded === 0 ? "0" : String(rounded);
}

function shortestSignedAngleDelta(a: number, b: number): number {
  return ((((b - a) % 360) + 540) % 360) - 180;
}

export function inspectPoseAtFrame(
  character: CharacterSpec,
  animation: AnimationSpec,
  frame: number,
  options?: InspectPoseOptions,
): PoseInspectionResult {
  const durationFrames = animation.durationFrames;
  const outOfRange =
    !Number.isFinite(frame) || frame < 0 || frame >= durationFrames;
  const evalFrame = Number.isFinite(frame) ? frame : 0;

  const { world } = computeWorldBones(character, animation, evalFrame);

  const phases = (animation.phases ?? [])
    .filter((p) => evalFrame >= p.startFrame && evalFrame <= p.endFrame)
    .map((p) => p.name);

  const filterIds =
    options?.boneIds && options.boneIds.length > 0
      ? new Set(options.boneIds)
      : null;

  const bones: BonePoseInspection[] = [];
  for (const bone of character.bones ?? []) {
    if (filterIds && !filterIds.has(bone.id)) continue;
    const wb = world.get(bone.id);
    if (!wb) continue;
    bones.push({
      boneId: bone.id,
      role: bone.role,
      parentId: bone.parentId,
      length: bone.length,
      world: {
        x: wb.x,
        y: wb.y,
        rot: wb.rot,
        sx: wb.sx,
        sy: wb.sy,
      },
      tip: computeBoneTipWorld(wb),
      local: {
        x: wb.local.x,
        y: wb.local.y,
        rot: wb.local.rot,
        sx: wb.local.sx,
        sy: wb.local.sy,
      },
    });
  }

  const activeBoxes: BoxPoseInspection[] = [];
  if (options?.includeBoxes !== false) {
    for (const box of evalBoxesAtFrame(animation, evalFrame)) {
      const wb = world.get(box.boneId) ?? world.get("root");
      if (!wb) continue;
      const cx = wb.x + (box.current.x ?? 0);
      const cy = wb.y + (box.current.y ?? 0);
      const w = (box.current.w ?? 40) * Math.abs(wb.sx || 1);
      const h = (box.current.h ?? 40) * Math.abs(wb.sy || 1);
      activeBoxes.push({
        id: box.id,
        type: box.type,
        boneId: box.boneId,
        worldCenter: { x: cx, y: cy },
        worldSize: { w, h },
        minX: cx - w / 2,
        maxX: cx + w / 2,
        minY: cy - h / 2,
        maxY: cy + h / 2,
        ...(box.payload !== undefined ? { payload: box.payload } : {}),
      });
    }
  }

  const events =
    options?.includeEvents !== false
      ? evalEventsAtFrame(animation, evalFrame)
      : [];

  const result: PoseInspectionResult = {
    frame: evalFrame,
    durationFrames,
    outOfRange,
    phases,
    bones,
    activeBoxes,
    events,
  };

  if (options?.includeSlots === true) {
    result.slotOrder = getSortedSlotsAtFrame(character, animation, evalFrame).map(
      (s) => ({
        slotId: s.id,
        boneId: s.boneId,
        zOrder: s.evaluatedZOrder,
      }),
    );
  }

  return result;
}

export function formatPoseInspectionText(result: PoseInspectionResult): string {
  const lines: string[] = [];
  const rangeFlag = result.outOfRange ? " [OUT_OF_RANGE]" : "";
  const phaseStr =
    result.phases.length > 0 ? ` phases=[${result.phases.join(",")}]` : "";
  lines.push(
    `Pose @ ${fmtNum(result.frame)}/${fmtNum(result.durationFrames)}F${rangeFlag}${phaseStr}`,
  );

  lines.push(`Bones (${result.bones.length}):`);
  for (const b of result.bones) {
    const scaleDiff =
      Math.abs(b.world.sx - 1) > 0.05 || Math.abs(b.world.sy - 1) > 0.05
        ? ` s=(${fmtNum(b.world.sx)},${fmtNum(b.world.sy)})`
        : "";
    lines.push(
      `  ${b.boneId}[${b.role}]: w=(${fmtNum(b.world.x)},${fmtNum(b.world.y)},${fmtNum(b.world.rot)}deg${scaleDiff}) tip=(${fmtNum(b.tip.x)},${fmtNum(b.tip.y)}) l=(${fmtNum(b.local.x)},${fmtNum(b.local.y)},${fmtNum(b.local.rot)}deg)`,
    );
  }

  if (result.activeBoxes.length > 0) {
    lines.push(`Boxes (${result.activeBoxes.length}):`);
    for (const box of result.activeBoxes) {
      lines.push(
        `  [${box.type}] ${box.id}(${box.boneId}): c=(${fmtNum(box.worldCenter.x)},${fmtNum(box.worldCenter.y)}) sz=${fmtNum(box.worldSize.w)}x${fmtNum(box.worldSize.h)} x=[${fmtNum(box.minX)}..${fmtNum(box.maxX)}] y=[${fmtNum(box.minY)}..${fmtNum(box.maxY)}]`,
      );
    }
  }

  if (result.events.length > 0) {
    const evText = result.events
      .map((ev) =>
        ev.params && Object.keys(ev.params).length > 0
          ? `${ev.name}${JSON.stringify(ev.params)}`
          : ev.name,
      )
      .join(", ");
    lines.push(`Events: ${evText}`);
  }

  if (result.slotOrder) {
    const slotText = result.slotOrder
      .map((s) => `${s.slotId}:${fmtNum(s.zOrder)}`)
      .join(", ");
    lines.push(`Slots: ${slotText}`);
  }

  return lines.join("\n");
}

function isBoneSteppedTransition(
  sortedKeys: BoneKeyframe[] | undefined,
  f: number,
): boolean {
  if (!sortedKeys || sortedKeys.length === 0) return false;
  let activeKey: BoneKeyframe | null = null;
  let nextKey: BoneKeyframe | null = null;
  for (let i = 0; i < sortedKeys.length; i++) {
    const k = sortedKeys[i];
    if (k.frame <= f) {
      activeKey = k;
      nextKey = sortedKeys[i + 1] ?? null;
    } else {
      break;
    }
  }
  return Boolean(activeKey && nextKey && activeKey.ease === "stepped");
}

function hasSteppedAncestor(
  bone: BoneSpec,
  boneMap: Map<string, BoneSpec>,
  sortedTracks: Map<string, BoneKeyframe[]>,
  f: number,
): boolean {
  const visited = new Set<string>([bone.id]);
  let curParentId = bone.parentId;
  while (curParentId && !visited.has(curParentId)) {
    visited.add(curParentId);
    if (isBoneSteppedTransition(sortedTracks.get(curParentId), f)) {
      return true;
    }
    const parent = boneMap.get(curParentId);
    if (!parent) break;
    curParentId = parent.parentId;
  }
  return false;
}

const SEVERITY_RANK: Record<AnalysisSeverity, number> = {
  error: 0,
  warning: 1,
  info: 2,
};

export function analyzeAnimation(
  character: CharacterSpec,
  animation: AnimationSpec,
  options?: AnalyzeAnimationOptions,
): AnimationAnalysisResult {
  const maxIssues = options?.maxIssues ?? 20;
  const posSpikeThreshold = options?.posSpikeThreshold ?? 40;
  const rotSpikeThreshold = options?.rotSpikeThreshold ?? 45;
  const scaleSpikeThreshold = options?.scaleSpikeThreshold ?? 0.5;
  const loopPosThreshold = options?.loopPosThreshold ?? 2;
  const loopRotThreshold = options?.loopRotThreshold ?? 5;
  const loopScaleThreshold = options?.loopScaleThreshold ?? 0.05;

  const durationFrames = animation.durationFrames;
  const loop = Boolean(animation.loop);
  const issues: AnalysisIssue[] = [];

  const bones = character.bones ?? [];
  const slots = character.slots ?? [];
  const boneMap = new Map<string, BoneSpec>(bones.map((b) => [b.id, b]));
  const slotSet = new Set<string>(slots.map((s) => s.id));

  const checkFrameRange = (
    frame: number,
    contextLabel: string,
    refs: Pick<AnalysisIssue, "boneId" | "slotId" | "boxId">,
  ): void => {
    if (!Number.isFinite(frame) || frame < 0) {
      issues.push({
        severity: "error",
        category: "integrity",
        message: `Out-of-range frame ${frame} (< 0) in ${contextLabel}`,
        frame,
        ...refs,
      });
      return;
    }
    if (frame >= durationFrames) {
      if (loop && frame === durationFrames) {
        return;
      }
      issues.push({
        severity: loop && frame > durationFrames ? "warning" : "error",
        category: "integrity",
        message: `Out-of-range frame ${frame} (>= ${durationFrames}) in ${contextLabel}`,
        frame,
        ...refs,
      });
    }
  };

  if (!Number.isFinite(durationFrames) || durationFrames <= 0) {
    issues.push({
      severity: "error",
      category: "integrity",
      message: `Invalid durationFrames (${durationFrames}); must be > 0`,
    });
  }

  // Integrity checks: boneTracks
  const sortedBoneTracks = new Map<string, BoneKeyframe[]>();
  for (const [boneId, keys] of Object.entries(animation.boneTracks ?? {})) {
    const bone = boneMap.get(boneId);
    if (!bone) {
      issues.push({
        severity: "error",
        category: "integrity",
        boneId,
        message: `Unknown boneId "${boneId}" in boneTracks`,
      });
      continue;
    }
    const sorted = [...(keys ?? [])].sort((a, b) => a.frame - b.frame);
    sortedBoneTracks.set(boneId, sorted);

    const isNonRoot = bone.parentId !== null && bone.role !== "root";
    for (const k of sorted) {
      checkFrameRange(k.frame, `boneTracks.${boneId}`, { boneId });
      if (isNonRoot) {
        const dx = k.x - bone.bindPose.x;
        const dy = k.y - bone.bindPose.y;
        const dist = Math.hypot(dx, dy);
        if (dist > 1) {
          issues.push({
            severity: "info",
            category: "joint_translation",
            boneId,
            frame: k.frame,
            message: `Non-root bone "${boneId}" translates ${fmtNum(dist)}px from bindPose at frame ${k.frame}`,
            details: { dx, dy, dist },
          });
        }
      }
    }
  }

  // Integrity checks: meshTracks
  for (const [slotId, keys] of Object.entries(animation.meshTracks ?? {})) {
    if (!slotSet.has(slotId)) {
      issues.push({
        severity: "error",
        category: "integrity",
        slotId,
        message: `Unknown slotId "${slotId}" in meshTracks`,
      });
      continue;
    }
    for (const k of keys ?? []) {
      checkFrameRange(k.frame, `meshTracks.${slotId}`, { slotId });
    }
  }

  // Integrity checks: slotOrderTracks
  for (const [slotId, keys] of Object.entries(
    animation.slotOrderTracks ?? {},
  )) {
    if (!slotSet.has(slotId)) {
      issues.push({
        severity: "error",
        category: "integrity",
        slotId,
        message: `Unknown slotId "${slotId}" in slotOrderTracks`,
      });
      continue;
    }
    for (const k of keys ?? []) {
      checkFrameRange(k.frame, `slotOrderTracks.${slotId}`, { slotId });
    }
  }

  // Integrity checks: boxes
  for (const box of animation.boxes ?? []) {
    if (!boneMap.has(box.boneId)) {
      issues.push({
        severity: "error",
        category: "integrity",
        boxId: box.id,
        boneId: box.boneId,
        message: `Box "${box.id}" references unknown boneId "${box.boneId}"`,
      });
    }
    for (const k of box.keys ?? []) {
      checkFrameRange(k.frame, `boxes.${box.id}`, {
        boxId: box.id,
        boneId: box.boneId,
      });
    }
  }

  // Integrity checks: phases
  for (const p of animation.phases ?? []) {
    if (p.startFrame > p.endFrame) {
      issues.push({
        severity: "error",
        category: "integrity",
        frame: p.startFrame,
        message: `Phase "${p.name}" has startFrame (${p.startFrame}) > endFrame (${p.endFrame})`,
      });
    }
    checkFrameRange(p.startFrame, `phase "${p.name}" startFrame`, {});
    checkFrameRange(p.endFrame, `phase "${p.name}" endFrame`, {});
  }

  // Integrity checks: events
  for (const ev of animation.events ?? []) {
    checkFrameRange(ev.frame, `event "${ev.name}"`, {});
  }

  // Sample frames 0 .. Math.max(0, durationFrames - 1)
  const frameCount = Math.max(0, Math.floor(durationFrames));
  const frameWorlds: Array<Map<string, WorldBoneTransform>> = [];
  for (let f = 0; f < frameCount; f++) {
    frameWorlds.push(computeWorldBones(character, animation, f).world);
  }

  // Spike detection
  for (let f = 0; f < frameCount - 1; f++) {
    const prevMap = frameWorlds[f];
    const currMap = frameWorlds[f + 1];
    for (const bone of bones) {
      const prev = prevMap.get(bone.id);
      const curr = currMap.get(bone.id);
      if (!prev || !curr) continue;

      const selfStepped = isBoneSteppedTransition(
        sortedBoneTracks.get(bone.id),
        f,
      );
      if (selfStepped) continue;

      const ancestorStepped = hasSteppedAncestor(
        bone,
        boneMap,
        sortedBoneTracks,
        f,
      );

      if (!ancestorStepped) {
        const posDelta = Math.hypot(curr.x - prev.x, curr.y - prev.y);
        if (posDelta > posSpikeThreshold) {
          issues.push({
            severity: "warning",
            category: "spike",
            boneId: bone.id,
            frame: f + 1,
            message: `Position spike on "${bone.id}" at frame ${f + 1}: ${fmtNum(posDelta)}px (> ${fmtNum(posSpikeThreshold)}px)`,
            details: { posDelta },
          });
        }
      }

      const rotDelta = Math.abs(
        shortestSignedAngleDelta(prev.local.rot, curr.local.rot),
      );
      if (rotDelta > rotSpikeThreshold) {
        issues.push({
          severity: "warning",
          category: "spike",
          boneId: bone.id,
          frame: f + 1,
          message: `Rotation spike on "${bone.id}" at frame ${f + 1}: ${fmtNum(rotDelta)}deg (> ${fmtNum(rotSpikeThreshold)}deg)`,
          details: { rotDelta },
        });
      }

      const scaleDelta = Math.max(
        Math.abs(curr.local.sx - prev.local.sx),
        Math.abs(curr.local.sy - prev.local.sy),
      );
      if (scaleDelta > scaleSpikeThreshold) {
        issues.push({
          severity: "warning",
          category: "spike",
          boneId: bone.id,
          frame: f + 1,
          message: `Scale spike on "${bone.id}" at frame ${f + 1}: ${fmtNum(scaleDelta)} (> ${fmtNum(scaleSpikeThreshold)})`,
          details: { scaleDelta },
        });
      }
    }
  }

  // Loop continuity
  if (loop && frameCount > 1) {
    const hasClosingKey = Array.from(sortedBoneTracks.values()).some((keys) =>
      keys.some((k) => k.frame === durationFrames),
    );
    const compareFrame = hasClosingKey ? durationFrames : frameCount - 1;
    const frame0 = frameWorlds[0];
    const frameEnd = hasClosingKey
      ? computeWorldBones(character, animation, durationFrames).world
      : frameWorlds[frameCount - 1];

    for (const bone of bones) {
      const w0 = frame0.get(bone.id);
      const w1 = frameEnd.get(bone.id);
      if (!w0 || !w1) continue;

      const posDelta = Math.hypot(
        w1.local.x - w0.local.x,
        w1.local.y - w0.local.y,
      );
      const rotDelta = Math.abs(
        shortestSignedAngleDelta(w0.local.rot, w1.local.rot),
      );
      const scaleDelta = Math.max(
        Math.abs(w1.local.sx - w0.local.sx),
        Math.abs(w1.local.sy - w0.local.sy),
      );

      if (
        posDelta > loopPosThreshold ||
        rotDelta > loopRotThreshold ||
        scaleDelta > loopScaleThreshold
      ) {
        issues.push({
          severity: "warning",
          category: "loop",
          boneId: bone.id,
          frame: compareFrame,
          message: `Loop discontinuity on "${bone.id}" (0F vs ${compareFrame}F): pos=${fmtNum(posDelta)}px, rot=${fmtNum(rotDelta)}deg, scale=${fmtNum(scaleDelta)}`,
          details: { posDelta, rotDelta, scaleDelta, compareFrame },
        });
      }
    }
  }

  // Attack sync & hitbox active ranges
  const hitboxRanges: HitboxActiveRange[] = [];
  const hitboxActiveFrames = new Map<string, Set<number>>();

  for (const box of animation.boxes ?? []) {
    if (box.type !== "hitbox") continue;
    const sortedKeys = [...(box.keys ?? [])].sort((a, b) => a.frame - b.frame);
    const activeSet = new Set<number>();
    const ranges: Array<[number, number]> = [];
    let rangeStart: number | null = null;

    for (let f = 0; f < frameCount; f++) {
      let active = false;
      for (const k of sortedKeys) {
        if (k.frame <= f) {
          active = Boolean(k.active);
        } else {
          break;
        }
      }
      if (active) {
        activeSet.add(f);
        if (rangeStart === null) rangeStart = f;
      } else if (rangeStart !== null) {
        ranges.push([rangeStart, f - 1]);
        rangeStart = null;
      }
    }
    if (rangeStart !== null) {
      ranges.push([rangeStart, frameCount - 1]);
    }

    hitboxRanges.push({
      boxId: box.id,
      boneId: box.boneId,
      ranges,
    });
    hitboxActiveFrames.set(box.id, activeSet);
  }

  const attackPhases = (animation.phases ?? []).filter((p) =>
    /active|attack|hit/i.test(p.name),
  );
  if (attackPhases.length > 0 && hitboxRanges.length > 0) {
    const isInAttackPhase = (f: number): boolean =>
      attackPhases.some((p) => f >= p.startFrame && f <= p.endFrame);

    for (const hr of hitboxRanges) {
      const frames = hitboxActiveFrames.get(hr.boxId);
      if (!frames) continue;
      let firstOutside: number | undefined;
      for (const f of frames) {
        if (!isInAttackPhase(f)) {
          firstOutside = f;
          break;
        }
      }
      if (firstOutside !== undefined) {
        issues.push({
          severity: "warning",
          category: "attack_sync",
          boxId: hr.boxId,
          boneId: hr.boneId,
          frame: firstOutside,
          message: `Hitbox "${hr.boxId}" is active at frame ${firstOutside} outside active/attack phases`,
        });
      }
    }

    for (const phase of attackPhases) {
      const start = Math.max(0, phase.startFrame);
      const end = Math.min(frameCount - 1, phase.endFrame);
      let anyActive = false;
      for (let f = start; f <= end; f++) {
        for (const frames of hitboxActiveFrames.values()) {
          if (frames.has(f)) {
            anyActive = true;
            break;
          }
        }
        if (anyActive) break;
      }
      if (!anyActive) {
        issues.push({
          severity: "warning",
          category: "attack_sync",
          frame: phase.startFrame,
          message: `Phase "${phase.name}" (${phase.startFrame}-${phase.endFrame}F) has no active hitbox`,
        });
      }
    }
  }

  // Moving bone range summaries
  const movingBones: BoneMotionRangeSummary[] = [];
  let staticBoneCount = 0;

  if (frameCount > 0) {
    for (const bone of bones) {
      const keyCount = (animation.boneTracks?.[bone.id] ?? []).length;
      let minWx = Infinity;
      let maxWx = -Infinity;
      let minWy = Infinity;
      let maxWy = -Infinity;
      let minTipX = Infinity;
      let maxTipX = -Infinity;
      let minTipY = Infinity;
      let maxTipY = -Infinity;
      let minRot = Infinity;
      let maxRot = -Infinity;
      let minWRot = Infinity;
      let maxWRot = -Infinity;
      let peakFrame = 0;
      let peakAbsRot = -1;

      for (let f = 0; f < frameCount; f++) {
        const wb = frameWorlds[f].get(bone.id);
        if (!wb) continue;
        const tip = computeBoneTipWorld(wb);

        if (wb.x < minWx) minWx = wb.x;
        if (wb.x > maxWx) maxWx = wb.x;
        if (wb.y < minWy) minWy = wb.y;
        if (wb.y > maxWy) maxWy = wb.y;

        if (tip.x < minTipX) minTipX = tip.x;
        if (tip.x > maxTipX) maxTipX = tip.x;
        if (tip.y < minTipY) minTipY = tip.y;
        if (tip.y > maxTipY) maxTipY = tip.y;

        if (wb.local.rot < minRot) minRot = wb.local.rot;
        if (wb.local.rot > maxRot) maxRot = wb.local.rot;
        if (wb.rot < minWRot) minWRot = wb.rot;
        if (wb.rot > maxWRot) maxWRot = wb.rot;

        const absRot = Math.abs(wb.local.rot);
        if (absRot > peakAbsRot) {
          peakAbsRot = absRot;
          peakFrame = f;
        }
      }

      if (!Number.isFinite(minWx)) continue;

      const worldSpan = Math.max(maxWx - minWx, maxWy - minWy);
      const tipSpan = Math.max(maxTipX - minTipX, maxTipY - minTipY);
      const rotSpan = Math.max(maxRot - minRot, maxWRot - minWRot);

      if (keyCount > 0 || worldSpan > 0.1 || tipSpan > 0.1 || rotSpan > 0.1) {
        movingBones.push({
          boneId: bone.id,
          role: bone.role,
          keyCount,
          worldX: [minWx, maxWx],
          worldY: [minWy, maxWy],
          tipX: [minTipX, maxTipX],
          tipY: [minTipY, maxTipY],
          localRot: {
            min: minRot,
            max: maxRot,
            peakFrame,
            peakAbsRot: peakAbsRot < 0 ? 0 : peakAbsRot,
          },
        });
      } else {
        staticBoneCount++;
      }
    }
  } else {
    staticBoneCount = bones.length;
  }

  const issueCounts = { error: 0, warning: 0, info: 0 };
  for (const issue of issues) {
    issueCounts[issue.severity]++;
  }

  issues.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
  const totalIssues = issues.length;
  const limit = Math.max(0, maxIssues);
  const truncated = totalIssues > limit;

  return {
    durationFrames,
    loop,
    issueCounts,
    totalIssues,
    truncated,
    issues: issues.slice(0, limit),
    hitboxRanges,
    movingBones,
    staticBoneCount,
  };
}

export function formatAnimationAnalysisText(
  result: AnimationAnalysisResult,
): string {
  const lines: string[] = [];
  const { error, warning, info } = result.issueCounts;
  const truncSuffix = result.truncated
    ? ` (showing ${result.issues.length}/${result.totalIssues})`
    : "";
  lines.push(
    `Analysis: ${fmtNum(result.durationFrames)}F loop=${result.loop} | issues=${result.totalIssues} (err=${error}, warn=${warning}, info=${info})${truncSuffix}`,
  );

  if (result.issues.length > 0) {
    lines.push("Issues:");
    for (const issue of result.issues) {
      lines.push(`  [${issue.severity}:${issue.category}] ${issue.message}`);
    }
  }

  if (result.hitboxRanges.length > 0) {
    lines.push("Hitboxes:");
    for (const hb of result.hitboxRanges) {
      const rangeStr =
        hb.ranges.length > 0
          ? hb.ranges.map(([s, e]) => `${s}-${e}F`).join(",")
          : "none";
      lines.push(`  ${hb.boxId}(${hb.boneId}): [${rangeStr}]`);
    }
  }

  lines.push(
    `Bones: ${result.movingBones.length} moving, ${result.staticBoneCount} static`,
  );
  for (const b of result.movingBones) {
    lines.push(
      `  ${b.boneId}[${b.role}] keys=${b.keyCount}: wx=[${fmtNum(b.worldX[0])}..${fmtNum(b.worldX[1])}] wy=[${fmtNum(b.worldY[0])}..${fmtNum(b.worldY[1])}] tipX=[${fmtNum(b.tipX[0])}..${fmtNum(b.tipX[1])}] tipY=[${fmtNum(b.tipY[0])}..${fmtNum(b.tipY[1])}] rot=[${fmtNum(b.localRot.min)}..${fmtNum(b.localRot.max)}] peak=${fmtNum(b.localRot.peakAbsRot)}deg@${b.localRot.peakFrame}F`,
    );
  }

  return lines.join("\n");
}
