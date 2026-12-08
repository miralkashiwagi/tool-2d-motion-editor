import { describe, expect, it } from "vitest";
import {
  applyMotionOps,
  createEmptyAnimation,
  DEFAULT_TRANSFORM,
  type AnimationSpec,
  type CharacterSpec,
  type MotionOp,
} from "../index";

function makeCharacter(): CharacterSpec {
  return {
    id: "hero",
    name: "Hero",
    fps: 60,
    facing: "right",
    parts: {
      body: {
        id: "body",
        name: "Body",
        w: 40,
        h: 60,
        pivotX: 0.5,
        pivotY: 0.5,
        meshCols: 4,
        meshRows: 4,
      },
    },
    bones: [
      {
        id: "root",
        role: "root",
        parentId: null,
        length: 0,
        bindPose: { ...DEFAULT_TRANSFORM },
      },
      {
        id: "arm",
        role: "limb",
        parentId: "root",
        length: 50,
        bindPose: { x: 12, y: 24, rot: 15, sx: 1, sy: 1 },
      },
    ],
    slots: [
      {
        id: "slot_body",
        boneId: "root",
        partId: "body",
        zOrder: 10,
        visible: true,
      },
    ],
    animations: {},
  };
}

describe("applyMotionOps", () => {
  it("applies all operation types, tags _aiEdited, uses bindPose fallback, and returns diff + analysis", () => {
    const ch = makeCharacter();
    const initial: AnimationSpec = {
      ...createEmptyAnimation(24, false),
      boneTracks: {
        arm: [{ frame: 0, x: 12, y: 24, rot: 15, sx: 1, sy: 1 }],
        root: [{ frame: 10, x: 5, y: 0, rot: 0, sx: 1, sy: 1 }],
      },
      meshTracks: {
        slot_body: [{ frame: 0, offsets: [{ c: 0, r: 0, dx: 1, dy: 2 }] }],
      },
      slotOrderTracks: {
        slot_body: [{ frame: 0, zOrder: 10 }],
      },
      boxes: [
        {
          id: "old_box",
          type: "hurtbox",
          boneId: "root",
          keys: [{ frame: 0, active: true, x: 0, y: 0, w: 30, h: 50 }],
        },
      ],
      events: [{ frame: 2, name: "temp_ev" }],
    };

    const ops: MotionOp[] = [
      { op: "set_meta", durationFrames: 30, loop: true },
      {
        op: "set_phases",
        phases: [
          { name: "anticipation", startFrame: 0, endFrame: 5 },
          { name: "active", startFrame: 6, endFrame: 12 },
        ],
      },
      // Partial upsert_bone_key falls back to bone.bindPose when no key at frame 6
      { op: "upsert_bone_key", boneId: "arm", frame: 6, rot: -40, ease: "cubic-out" },
      // Partial upsert_bone_key at existing frame 0 preserves existing fields
      { op: "upsert_bone_key", boneId: "arm", frame: 0, rot: 10 },
      { op: "delete_bone_key", boneId: "root", frame: 10 },
      {
        op: "upsert_mesh_key",
        slotId: "slot_body",
        frame: 6,
        offsets: [{ c: 3, r: 3, dx: 4, dy: -2 }],
        ease: "linear",
      },
      { op: "delete_mesh_key", slotId: "slot_body", frame: 0 },
      {
        op: "upsert_slot_order_key",
        slotId: "slot_body",
        frame: 6,
        zOrder: 25,
        ease: "stepped",
      },
      { op: "delete_slot_order_key", slotId: "slot_body", frame: 0 },
      {
        op: "upsert_box",
        id: "hb_swing",
        type: "hitbox",
        boneId: "arm",
        startFrame: 6,
        endFrame: 12,
        x: 10,
        y: 5,
        w: 45,
        h: 35,
        payload: { damage: 20 },
      },
      {
        op: "upsert_box",
        id: "hurt_body",
        type: "hurtbox",
        boneId: "root",
        keys: [{ frame: 0, active: true, x: 0, y: 0, w: 32, h: 52 }],
      },
      { op: "delete_box", id: "old_box" },
      { op: "set_events", events: [{ frame: 6, name: "swing_start" }] },
      { op: "upsert_event", frame: 12, name: "swing_end", params: { ok: true } },
      { op: "delete_event", frame: 6, name: "swing_start" },
    ];

    const res = applyMotionOps(ch, initial, ops);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.appliedCount).toBe(ops.length);
    expect(res.opCounts.upsert_bone_key).toBe(2);
    expect(res.animation.durationFrames).toBe(30);
    expect(res.animation.loop).toBe(true);
    expect(res.animation.phases).toHaveLength(2);

    // Bone keys sorted, bindPose fallback & _aiEdited
    const armKeys = res.animation.boneTracks.arm;
    expect(armKeys).toHaveLength(2);
    expect(armKeys[0]).toMatchObject({
      frame: 0,
      x: 12,
      y: 24,
      rot: 10,
      sx: 1,
      sy: 1,
      _aiEdited: true,
    });
    expect(armKeys[1]).toMatchObject({
      frame: 6,
      x: 12,
      y: 24,
      rot: -40,
      sx: 1,
      sy: 1,
      ease: "cubic-out",
      _aiEdited: true,
    });
    expect(res.animation.boneTracks.root).toBeUndefined();

    // Mesh & slotOrder tracks
    expect(res.animation.meshTracks.slot_body).toHaveLength(1);
    expect(res.animation.meshTracks.slot_body[0]._aiEdited).toBe(true);
    expect(res.animation.slotOrderTracks.slot_body).toHaveLength(1);
    expect(res.animation.slotOrderTracks.slot_body[0]).toMatchObject({
      frame: 6,
      zOrder: 25,
      ease: "stepped",
      _aiEdited: true,
    });

    // Boxes
    expect(res.animation.boxes.map((b) => b.id)).toEqual([
      "hb_swing",
      "hurt_body",
    ]);
    expect(res.animation.boxes[0].keys).toEqual([
      { frame: 0, active: false, x: 10, y: 5, w: 45, h: 35 },
      { frame: 6, active: true, x: 10, y: 5, w: 45, h: 35 },
      { frame: 13, active: false, x: 10, y: 5, w: 45, h: 35 },
    ]);

    // Events
    expect(res.animation.events).toEqual([
      { frame: 12, name: "swing_end", params: { ok: true } },
    ]);

    // Diff & analysis computed
    expect(res.diff.hasChanges).toBe(true);
    expect(res.analysis.durationFrames).toBe(30);
    expect(res.analysis.hitboxRanges).toEqual([
      { boxId: "hb_swing", boneId: "arm", ranges: [[6, 12]] },
    ]);

    // Original animation must remain untouched
    expect(initial.durationFrames).toBe(24);
    expect(initial.loop).toBe(false);
    expect(initial.boneTracks.arm).toHaveLength(1);
    expect(initial.boxes.map((b) => b.id)).toEqual(["old_box"]);
  });

  it("performs atomic rollback on invalid operations without mutating input", () => {
    const ch = makeCharacter();
    const initial: AnimationSpec = {
      ...createEmptyAnimation(20, false),
      boneTracks: {
        arm: [{ frame: 0, x: 12, y: 24, rot: 15, sx: 1, sy: 1 }],
      },
    };
    const snapshot = structuredClone(initial);

    const badCases: MotionOp[][] = [
      // Unknown boneId after a valid op
      [
        { op: "set_meta", durationFrames: 40 },
        { op: "upsert_bone_key", boneId: "no_such_bone", frame: 0, rot: 10 },
      ],
      // Unknown slotId
      [{ op: "upsert_slot_order_key", slotId: "missing", frame: 0, zOrder: 1 }],
      // Negative / non-integer frame
      [{ op: "upsert_bone_key", boneId: "arm", frame: -2, rot: 5 }],
      [{ op: "upsert_bone_key", boneId: "arm", frame: 1.5, rot: 5 }],
      // Invalid ease
      [{ op: "upsert_bone_key", boneId: "arm", frame: 1, ease: "bounce" as never }],
      // Out of bounds mesh vertex
      [
        {
          op: "upsert_mesh_key",
          slotId: "slot_body",
          frame: 0,
          offsets: [{ c: 4, r: 0, dx: 1, dy: 1 }],
        },
      ],
      // Invalid phase range
      [{ op: "set_phases", phases: [{ name: "bad", startFrame: 5, endFrame: 2 }] }],
      // Invalid durationFrames
      [{ op: "set_meta", durationFrames: 0 }],
      // Invalid box (unknown boneId & bad range)
      [
        {
          op: "upsert_box",
          id: "hb",
          type: "hitbox",
          boneId: "unknown",
          startFrame: 5,
          endFrame: 2,
        },
      ],
    ];

    for (const ops of badCases) {
      const res = applyMotionOps(ch, initial, ops);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.errors.length).toBeGreaterThan(0);
        expect(res.animation).toBe(initial);
      }
      expect(initial).toEqual(snapshot);
    }
  });
});
