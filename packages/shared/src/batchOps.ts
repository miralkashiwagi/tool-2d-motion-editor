import { analyzeAnimation, type AnimationAnalysisResult } from "./analyze";
import { diffAnimations, type AnimationDiffResult } from "./diff";
import {
  DEFAULT_TRANSFORM,
  EASINGS,
  type AnimationSpec,
  type BoneKeyframe,
  type BoneSpec,
  type BoxKeyframe,
  type CharacterSpec,
  type CollisionBoxTrack,
  type EaseType,
  type MeshKeyframe,
  type MeshVertexOffset,
  type MotionEvent,
  type PhaseRange,
  type SlotOrderKeyframe,
  type SlotSpec,
} from "./types";

export type MotionOp =
  | {
      op: "upsert_bone_key";
      boneId: string;
      frame: number;
      x?: number;
      y?: number;
      rot?: number;
      sx?: number;
      sy?: number;
      ease?: EaseType;
    }
  | {
      op: "delete_bone_key";
      boneId: string;
      frame: number;
    }
  | {
      op: "upsert_mesh_key";
      slotId: string;
      frame: number;
      offsets: MeshVertexOffset[];
      ease?: EaseType;
    }
  | {
      op: "delete_mesh_key";
      slotId: string;
      frame: number;
    }
  | {
      op: "upsert_slot_order_key";
      slotId: string;
      frame: number;
      zOrder: number;
      ease?: EaseType;
    }
  | {
      op: "delete_slot_order_key";
      slotId: string;
      frame: number;
    }
  | {
      op: "set_meta";
      durationFrames?: number;
      loop?: boolean;
    }
  | {
      op: "set_phases";
      phases: PhaseRange[];
    }
  | {
      op: "upsert_box";
      id: string;
      type: "hitbox" | "hurtbox";
      boneId: string;
      payload?: Record<string, unknown>;
      startFrame?: number;
      endFrame?: number;
      x?: number;
      y?: number;
      w?: number;
      h?: number;
      keys?: BoxKeyframe[];
    }
  | {
      op: "delete_box";
      id: string;
    }
  | {
      op: "set_events";
      events: MotionEvent[];
    }
  | {
      op: "upsert_event";
      frame: number;
      name: string;
      params?: Record<string, unknown>;
    }
  | {
      op: "delete_event";
      frame: number;
      name?: string;
    };

export type ApplyMotionOpsResult =
  | {
      ok: false;
      errors: string[];
      animation: AnimationSpec;
    }
  | {
      ok: true;
      animation: AnimationSpec;
      appliedCount: number;
      opCounts: Record<string, number>;
      diff: AnimationDiffResult;
      analysis: AnimationAnalysisResult;
    };

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isValidEase(value: unknown): value is EaseType {
  return (
    typeof value === "string" &&
    (EASINGS as readonly string[]).includes(value)
  );
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function cloneAnimation(animation: AnimationSpec): AnimationSpec {
  const cloned = structuredClone(animation);
  cloned.phases ??= [];
  cloned.boneTracks ??= {};
  cloned.meshTracks ??= {};
  cloned.slotOrderTracks ??= {};
  cloned.boxes ??= [];
  cloned.events ??= [];
  return cloned;
}

function validateOp(
  op: MotionOp,
  index: number,
  character: CharacterSpec,
  boneMap: Map<string, BoneSpec>,
  slotMap: Map<string, SlotSpec>,
): string[] {
  const errors: string[] = [];
  const prefix = `ops[${index}] (${(op as { op?: unknown })?.op ?? "unknown"})`;

  if (!op || typeof op !== "object") {
    return [`${prefix}: operation must be an object`];
  }

  switch (op.op) {
    case "upsert_bone_key": {
      if (!boneMap.has(op.boneId)) {
        errors.push(`${prefix}: unknown boneId "${op.boneId}"`);
      }
      if (!isNonNegativeInt(op.frame)) {
        errors.push(`${prefix}: frame must be an integer >= 0`);
      }
      if (op.ease !== undefined && !isValidEase(op.ease)) {
        errors.push(`${prefix}: invalid ease "${String(op.ease)}"`);
      }
      for (const field of ["x", "y", "rot", "sx", "sy"] as const) {
        const val = op[field];
        if (val !== undefined && !isFiniteNumber(val)) {
          errors.push(`${prefix}: ${field} must be a finite number`);
        }
      }
      break;
    }

    case "delete_bone_key": {
      if (!boneMap.has(op.boneId)) {
        errors.push(`${prefix}: unknown boneId "${op.boneId}"`);
      }
      if (!isNonNegativeInt(op.frame)) {
        errors.push(`${prefix}: frame must be an integer >= 0`);
      }
      break;
    }

    case "upsert_mesh_key": {
      const slot = slotMap.get(op.slotId);
      if (!slot) {
        errors.push(`${prefix}: unknown slotId "${op.slotId}"`);
      }
      if (!isNonNegativeInt(op.frame)) {
        errors.push(`${prefix}: frame must be an integer >= 0`);
      }
      if (op.ease !== undefined && !isValidEase(op.ease)) {
        errors.push(`${prefix}: invalid ease "${String(op.ease)}"`);
      }
      if (!Array.isArray(op.offsets)) {
        errors.push(`${prefix}: offsets must be an array`);
      } else {
        const part = slot ? character.parts?.[slot.partId] : undefined;
        const maxCols =
          part && isFiniteNumber(part.meshCols) && part.meshCols > 0
            ? part.meshCols
            : null;
        const maxRows =
          part && isFiniteNumber(part.meshRows) && part.meshRows > 0
            ? part.meshRows
            : null;

        op.offsets.forEach((off, oi) => {
          if (!off || typeof off !== "object") {
            errors.push(`${prefix}: offsets[${oi}] must be an object`);
            return;
          }
          if (!isNonNegativeInt(off.c) || !isNonNegativeInt(off.r)) {
            errors.push(
              `${prefix}: offsets[${oi}] c and r must be integers >= 0`,
            );
          } else {
            if (maxCols !== null && off.c >= maxCols) {
              errors.push(
                `${prefix}: offsets[${oi}].c (${off.c}) out of bounds for meshCols (${maxCols})`,
              );
            }
            if (maxRows !== null && off.r >= maxRows) {
              errors.push(
                `${prefix}: offsets[${oi}].r (${off.r}) out of bounds for meshRows (${maxRows})`,
              );
            }
          }
          if (!isFiniteNumber(off.dx) || !isFiniteNumber(off.dy)) {
            errors.push(
              `${prefix}: offsets[${oi}] dx and dy must be finite numbers`,
            );
          }
        });
      }
      break;
    }

    case "delete_mesh_key": {
      if (!slotMap.has(op.slotId)) {
        errors.push(`${prefix}: unknown slotId "${op.slotId}"`);
      }
      if (!isNonNegativeInt(op.frame)) {
        errors.push(`${prefix}: frame must be an integer >= 0`);
      }
      break;
    }

    case "upsert_slot_order_key": {
      if (!slotMap.has(op.slotId)) {
        errors.push(`${prefix}: unknown slotId "${op.slotId}"`);
      }
      if (!isNonNegativeInt(op.frame)) {
        errors.push(`${prefix}: frame must be an integer >= 0`);
      }
      if (!isFiniteNumber(op.zOrder)) {
        errors.push(`${prefix}: zOrder must be a finite number`);
      }
      if (op.ease !== undefined && !isValidEase(op.ease)) {
        errors.push(`${prefix}: invalid ease "${String(op.ease)}"`);
      }
      break;
    }

    case "delete_slot_order_key": {
      if (!slotMap.has(op.slotId)) {
        errors.push(`${prefix}: unknown slotId "${op.slotId}"`);
      }
      if (!isNonNegativeInt(op.frame)) {
        errors.push(`${prefix}: frame must be an integer >= 0`);
      }
      break;
    }

    case "set_meta": {
      if (
        op.durationFrames !== undefined &&
        (!isNonNegativeInt(op.durationFrames) || op.durationFrames < 1)
      ) {
        errors.push(`${prefix}: durationFrames must be an integer >= 1`);
      }
      if (op.loop !== undefined && typeof op.loop !== "boolean") {
        errors.push(`${prefix}: loop must be a boolean`);
      }
      break;
    }

    case "set_phases": {
      if (!Array.isArray(op.phases)) {
        errors.push(`${prefix}: phases must be an array`);
      } else {
        op.phases.forEach((p, pi) => {
          if (!p || typeof p !== "object") {
            errors.push(`${prefix}: phases[${pi}] must be an object`);
            return;
          }
          if (!isNonEmptyString(p.name)) {
            errors.push(`${prefix}: phases[${pi}].name must be non-empty`);
          }
          if (!isNonNegativeInt(p.startFrame) || !isNonNegativeInt(p.endFrame)) {
            errors.push(
              `${prefix}: phases[${pi}] startFrame and endFrame must be integers >= 0`,
            );
          } else if (p.startFrame > p.endFrame) {
            errors.push(
              `${prefix}: phases[${pi}] startFrame (${p.startFrame}) > endFrame (${p.endFrame})`,
            );
          }
        });
      }
      break;
    }

    case "upsert_box": {
      if (!isNonEmptyString(op.id)) {
        errors.push(`${prefix}: id must be a non-empty string`);
      }
      if (op.type !== "hitbox" && op.type !== "hurtbox") {
        errors.push(`${prefix}: type must be "hitbox" or "hurtbox"`);
      }
      if (!boneMap.has(op.boneId)) {
        errors.push(`${prefix}: unknown boneId "${op.boneId}"`);
      }
      if (op.keys !== undefined) {
        if (!Array.isArray(op.keys)) {
          errors.push(`${prefix}: keys must be an array`);
        } else {
          op.keys.forEach((k, ki) => {
            if (!k || typeof k !== "object") {
              errors.push(`${prefix}: keys[${ki}] must be an object`);
              return;
            }
            if (!isNonNegativeInt(k.frame)) {
              errors.push(`${prefix}: keys[${ki}].frame must be an integer >= 0`);
            }
            if (typeof k.active !== "boolean") {
              errors.push(`${prefix}: keys[${ki}].active must be a boolean`);
            }
            for (const f of ["x", "y", "w", "h"] as const) {
              if (!isFiniteNumber(k[f])) {
                errors.push(
                  `${prefix}: keys[${ki}].${f} must be a finite number`,
                );
              }
            }
          });
        }
      } else {
        if (!isNonNegativeInt(op.startFrame) || !isNonNegativeInt(op.endFrame)) {
          errors.push(
            `${prefix}: requires keys array or startFrame/endFrame integers >= 0`,
          );
        } else if (op.startFrame > op.endFrame) {
          errors.push(
            `${prefix}: startFrame (${op.startFrame}) > endFrame (${op.endFrame})`,
          );
        }
        for (const f of ["x", "y", "w", "h"] as const) {
          const val = op[f];
          if (val !== undefined && !isFiniteNumber(val)) {
            errors.push(`${prefix}: ${f} must be a finite number`);
          }
        }
      }
      break;
    }

    case "delete_box": {
      if (!isNonEmptyString(op.id)) {
        errors.push(`${prefix}: id must be a non-empty string`);
      }
      break;
    }

    case "set_events": {
      if (!Array.isArray(op.events)) {
        errors.push(`${prefix}: events must be an array`);
      } else {
        op.events.forEach((ev, ei) => {
          if (!ev || typeof ev !== "object") {
            errors.push(`${prefix}: events[${ei}] must be an object`);
            return;
          }
          if (!isNonNegativeInt(ev.frame)) {
            errors.push(`${prefix}: events[${ei}].frame must be an integer >= 0`);
          }
          if (!isNonEmptyString(ev.name)) {
            errors.push(`${prefix}: events[${ei}].name must be non-empty`);
          }
        });
      }
      break;
    }

    case "upsert_event": {
      if (!isNonNegativeInt(op.frame)) {
        errors.push(`${prefix}: frame must be an integer >= 0`);
      }
      if (!isNonEmptyString(op.name)) {
        errors.push(`${prefix}: name must be a non-empty string`);
      }
      break;
    }

    case "delete_event": {
      if (!isNonNegativeInt(op.frame)) {
        errors.push(`${prefix}: frame must be an integer >= 0`);
      }
      break;
    }

    default: {
      errors.push(`${prefix}: unknown operation "${String((op as { op?: unknown }).op)}"`);
      break;
    }
  }

  return errors;
}

function applySingleOp(
  anim: AnimationSpec,
  op: MotionOp,
  boneMap: Map<string, BoneSpec>,
): void {
  switch (op.op) {
    case "upsert_bone_key": {
      const track = anim.boneTracks[op.boneId] ?? [];
      const existing = track.find((k) => k.frame === op.frame);
      const bone = boneMap.get(op.boneId);
      const fallback = existing ?? bone?.bindPose ?? DEFAULT_TRANSFORM;
      const nextKey: BoneKeyframe = {
        frame: op.frame,
        x: op.x ?? fallback.x,
        y: op.y ?? fallback.y,
        rot: op.rot ?? fallback.rot,
        sx: op.sx ?? fallback.sx,
        sy: op.sy ?? fallback.sy,
        ...(op.ease !== undefined
          ? { ease: op.ease }
          : existing?.ease !== undefined
            ? { ease: existing.ease }
            : {}),
        _aiEdited: true,
      };
      const filtered = track.filter((k) => k.frame !== op.frame);
      filtered.push(nextKey);
      filtered.sort((a, b) => a.frame - b.frame);
      anim.boneTracks[op.boneId] = filtered;
      break;
    }

    case "delete_bone_key": {
      const track = anim.boneTracks[op.boneId];
      if (!track) break;
      const filtered = track.filter((k) => k.frame !== op.frame);
      if (filtered.length === 0) {
        delete anim.boneTracks[op.boneId];
      } else {
        anim.boneTracks[op.boneId] = filtered;
      }
      break;
    }

    case "upsert_mesh_key": {
      const track = anim.meshTracks[op.slotId] ?? [];
      const existing = track.find((k) => k.frame === op.frame);
      const nextKey: MeshKeyframe = {
        frame: op.frame,
        offsets: op.offsets.map((o) => ({
          c: o.c,
          r: o.r,
          dx: o.dx,
          dy: o.dy,
        })),
        ...(op.ease !== undefined
          ? { ease: op.ease }
          : existing?.ease !== undefined
            ? { ease: existing.ease }
            : {}),
        _aiEdited: true,
      };
      const filtered = track.filter((k) => k.frame !== op.frame);
      filtered.push(nextKey);
      filtered.sort((a, b) => a.frame - b.frame);
      anim.meshTracks[op.slotId] = filtered;
      break;
    }

    case "delete_mesh_key": {
      const track = anim.meshTracks[op.slotId];
      if (!track) break;
      const filtered = track.filter((k) => k.frame !== op.frame);
      if (filtered.length === 0) {
        delete anim.meshTracks[op.slotId];
      } else {
        anim.meshTracks[op.slotId] = filtered;
      }
      break;
    }

    case "upsert_slot_order_key": {
      const track = anim.slotOrderTracks[op.slotId] ?? [];
      const existing = track.find((k) => k.frame === op.frame);
      const nextKey: SlotOrderKeyframe = {
        frame: op.frame,
        zOrder: op.zOrder,
        ...(op.ease !== undefined
          ? { ease: op.ease }
          : existing?.ease !== undefined
            ? { ease: existing.ease }
            : {}),
        _aiEdited: true,
      };
      const filtered = track.filter((k) => k.frame !== op.frame);
      filtered.push(nextKey);
      filtered.sort((a, b) => a.frame - b.frame);
      anim.slotOrderTracks[op.slotId] = filtered;
      break;
    }

    case "delete_slot_order_key": {
      const track = anim.slotOrderTracks[op.slotId];
      if (!track) break;
      const filtered = track.filter((k) => k.frame !== op.frame);
      if (filtered.length === 0) {
        delete anim.slotOrderTracks[op.slotId];
      } else {
        anim.slotOrderTracks[op.slotId] = filtered;
      }
      break;
    }

    case "set_meta": {
      if (op.durationFrames !== undefined) {
        anim.durationFrames = op.durationFrames;
      }
      if (op.loop !== undefined) {
        anim.loop = op.loop;
      }
      break;
    }

    case "set_phases": {
      anim.phases = op.phases.map((p) => ({ ...p }));
      break;
    }

    case "upsert_box": {
      let keys: BoxKeyframe[];
      if (op.keys !== undefined) {
        keys = op.keys
          .map((k) => ({
            frame: k.frame,
            active: k.active,
            x: k.x,
            y: k.y,
            w: k.w,
            h: k.h,
          }))
          .sort((a, b) => a.frame - b.frame);
      } else {
        const startFrame = op.startFrame!;
        const endFrame = op.endFrame!;
        const x = op.x ?? 0;
        const y = op.y ?? 0;
        const w = op.w ?? 40;
        const h = op.h ?? 40;
        keys = [];
        if (startFrame > 0) {
          keys.push({ frame: 0, active: false, x, y, w, h });
        }
        keys.push({ frame: startFrame, active: true, x, y, w, h });
        keys.push({ frame: endFrame + 1, active: false, x, y, w, h });
      }

      const nextBox: CollisionBoxTrack = {
        id: op.id,
        type: op.type,
        boneId: op.boneId,
        ...(op.payload !== undefined
          ? { payload: structuredClone(op.payload) }
          : {}),
        keys,
      };
      const idx = anim.boxes.findIndex((b) => b.id === op.id);
      if (idx >= 0) {
        anim.boxes[idx] = nextBox;
      } else {
        anim.boxes.push(nextBox);
      }
      break;
    }

    case "delete_box": {
      anim.boxes = anim.boxes.filter((b) => b.id !== op.id);
      break;
    }

    case "set_events": {
      anim.events = op.events
        .map((ev) => ({
          frame: ev.frame,
          name: ev.name,
          ...(ev.params !== undefined
            ? { params: structuredClone(ev.params) }
            : {}),
        }))
        .sort((a, b) => a.frame - b.frame || a.name.localeCompare(b.name));
      break;
    }

    case "upsert_event": {
      const nextEvent: MotionEvent = {
        frame: op.frame,
        name: op.name,
        ...(op.params !== undefined
          ? { params: structuredClone(op.params) }
          : {}),
      };
      const filtered = anim.events.filter(
        (ev) => !(ev.frame === op.frame && ev.name === op.name),
      );
      filtered.push(nextEvent);
      filtered.sort((a, b) => a.frame - b.frame || a.name.localeCompare(b.name));
      anim.events = filtered;
      break;
    }

    case "delete_event": {
      anim.events = anim.events.filter((ev) => {
        if (ev.frame !== op.frame) return true;
        if (op.name !== undefined && ev.name !== op.name) return true;
        return false;
      });
      break;
    }
  }
}

export function applyMotionOps(
  character: CharacterSpec,
  animation: AnimationSpec,
  ops: MotionOp[],
): ApplyMotionOpsResult {
  if (!Array.isArray(ops)) {
    return {
      ok: false,
      errors: ["ops must be an array"],
      animation,
    };
  }

  const boneMap = new Map<string, BoneSpec>(
    (character.bones ?? []).map((b) => [b.id, b]),
  );
  const slotMap = new Map<string, SlotSpec>(
    (character.slots ?? []).map((s) => [s.id, s]),
  );

  const errors: string[] = [];
  for (let i = 0; i < ops.length; i++) {
    errors.push(...validateOp(ops[i], i, character, boneMap, slotMap));
  }

  if (errors.length > 0) {
    return {
      ok: false,
      errors,
      animation,
    };
  }

  const nextAnim = cloneAnimation(animation);
  const opCounts: Record<string, number> = {};

  for (const op of ops) {
    applySingleOp(nextAnim, op, boneMap);
    opCounts[op.op] = (opCounts[op.op] ?? 0) + 1;
  }

  const diff = diffAnimations(animation, nextAnim);
  const analysis = analyzeAnimation(character, nextAnim);

  return {
    ok: true,
    animation: nextAnim,
    appliedCount: ops.length,
    opCounts,
    diff,
    analysis,
  };
}
