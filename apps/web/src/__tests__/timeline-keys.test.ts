import type { AnimationSpec } from "@motion-editor/shared";
import { describe, expect, it } from "vitest";
import {
  clampKeyMoveDelta,
  copyTrackKeys,
  dedupeTrackKeys,
  deleteTrackKeys,
  getTrackKeyFrame,
  isSameTrackKey,
  moveTrackKeys,
  pasteTrackKeys,
  type SelectedTrackKey,
} from "../timeline-keys";

function createSampleAnim(): AnimationSpec {
  return {
    durationFrames: 40,
    loop: false,
    phases: [],
    boneTracks: {
      arm_r: [
        { frame: 0, x: 0, y: 0, rot: 0, sx: 1, sy: 1, ease: "linear" },
        { frame: 10, x: 5, y: -3, rot: 45, sx: 1, sy: 1, ease: "cubic-out" },
        { frame: 20, x: 10, y: 0, rot: 90, sx: 1, sy: 1, ease: "cubic-in" },
      ],
      torso: [
        { frame: 5, x: 0, y: 2, rot: -10, sx: 1, sy: 1, ease: "linear" },
      ],
    },
    meshTracks: {
      cape_slot: [
        {
          frame: 4,
          ease: "linear",
          offsets: [{ c: 0, r: 0, dx: 3, dy: -2 }],
        },
        {
          frame: 14,
          ease: "cubic-out",
          offsets: [{ c: 1, r: 1, dx: 8, dy: 4 }],
        },
      ],
    },
    slotOrderTracks: {
      cape_slot: [
        { frame: 2, zOrder: 10, ease: "stepped" },
        { frame: 16, zOrder: 30, ease: "stepped" },
      ],
    },
    boxes: [
      {
        id: "hit_1",
        type: "hitbox",
        boneId: "arm_r",
        keys: [
          { frame: 8, active: true, x: 10, y: 20, w: 40, h: 40 },
          { frame: 15, active: false, x: 10, y: 20, w: 40, h: 40 },
        ],
      },
    ],
    events: [
      { frame: 12, name: "swing_sfx", params: { vol: 0.8 } },
      { frame: 18, name: "hit_vfx", params: { vfx: "slash" } },
    ],
  };
}

describe("timeline-keys helpers", () => {
  it("dedupeTrackKeys and isSameTrackKey handle duplicates properly", () => {
    const k1: SelectedTrackKey = { kind: "bone", targetId: "arm_r", index: 0 };
    const k2: SelectedTrackKey = { kind: "bone", targetId: "arm_r", index: 0 };
    const k3: SelectedTrackKey = { kind: "bone", targetId: "arm_r", index: 1 };
    const k4: SelectedTrackKey = { kind: "event", targetId: "swing_sfx", index: 0 };

    expect(isSameTrackKey(k1, k2)).toBe(true);
    expect(isSameTrackKey(k1, k3)).toBe(false);
    expect(dedupeTrackKeys([k1, k3, k2, k4, k3])).toEqual([k1, k3, k4]);
  });

  it("getTrackKeyFrame returns frame for all track kinds and null when out of range", () => {
    const anim = createSampleAnim();
    expect(getTrackKeyFrame(anim, { kind: "bone", targetId: "arm_r", index: 1 })).toBe(10);
    expect(getTrackKeyFrame(anim, { kind: "mesh", targetId: "cape_slot", index: 0 })).toBe(4);
    expect(getTrackKeyFrame(anim, { kind: "slotOrder", targetId: "cape_slot", index: 1 })).toBe(16);
    expect(getTrackKeyFrame(anim, { kind: "box", targetId: "hit_1", index: 0 })).toBe(8);
    expect(getTrackKeyFrame(anim, { kind: "event", targetId: "hit_vfx", index: 1 })).toBe(18);

    expect(getTrackKeyFrame(anim, { kind: "bone", targetId: "arm_r", index: -1 })).toBeNull();
    expect(getTrackKeyFrame(anim, { kind: "bone", targetId: "arm_r", index: 99 })).toBeNull();
    expect(getTrackKeyFrame(anim, { kind: "box", targetId: "missing", index: 0 })).toBeNull();
    expect(getTrackKeyFrame(anim, { kind: "event", targetId: "x", index: 5 })).toBeNull();
  });
});

describe("moveTrackKeys", () => {
  it("moves single keys across all track kinds (bone, mesh, slotOrder, box, event)", () => {
    const anim = createSampleAnim();

    const boneRes = moveTrackKeys(
      anim,
      [{ kind: "bone", targetId: "torso", index: 0 }],
      5,
      anim.durationFrames,
    );
    expect(boneRes.appliedDelta).toBe(5);
    expect(boneRes.movedKeys).toEqual([{ kind: "bone", targetId: "torso", index: 0 }]);
    expect(anim.boneTracks.torso[0].frame).toBe(10);

    const meshRes = moveTrackKeys(
      anim,
      [{ kind: "mesh", targetId: "cape_slot", index: 0 }],
      3,
      anim.durationFrames,
    );
    expect(meshRes.appliedDelta).toBe(3);
    expect(anim.meshTracks.cape_slot[0].frame).toBe(7);

    const orderRes = moveTrackKeys(
      anim,
      [{ kind: "slotOrder", targetId: "cape_slot", index: 0 }],
      4,
      anim.durationFrames,
    );
    expect(orderRes.appliedDelta).toBe(4);
    expect(anim.slotOrderTracks.cape_slot[0].frame).toBe(6);

    const boxRes = moveTrackKeys(
      anim,
      [{ kind: "box", targetId: "hit_1", index: 0 }],
      2,
      anim.durationFrames,
    );
    expect(boxRes.appliedDelta).toBe(2);
    expect(anim.boxes[0].keys[0].frame).toBe(10);

    const evRes = moveTrackKeys(
      anim,
      [{ kind: "event", targetId: "swing_sfx", index: 0 }],
      6,
      anim.durationFrames,
    );
    expect(evRes.appliedDelta).toBe(6);
    expect(evRes.movedKeys).toEqual([{ kind: "event", targetId: "swing_sfx", index: 0 }]);
    expect(anim.events[0].frame).toBe(18);
    // Events at the same frame are preserved without overwriting
    expect(anim.events).toHaveLength(2);
  });

  it("moves multiple keys together and clamps delta to 0..durationFrames while preserving relative spacing", () => {
    const anim = createSampleAnim();
    const keys: SelectedTrackKey[] = [
      { kind: "bone", targetId: "torso", index: 0 }, // frame 5
      { kind: "event", targetId: "hit_vfx", index: 1 }, // frame 18
    ];

    expect(clampKeyMoveDelta(anim, keys, -20, anim.durationFrames)).toBe(-5);
    expect(clampKeyMoveDelta(anim, keys, 30, anim.durationFrames)).toBe(22);

    const resLeft = moveTrackKeys(anim, keys, -20, anim.durationFrames);
    expect(resLeft.appliedDelta).toBe(-5);
    expect(anim.boneTracks.torso[0].frame).toBe(0);
    expect(anim.events[1].frame).toBe(13);
    expect(13 - 0).toBe(18 - 5);

    const resRight = moveTrackKeys(anim, resLeft.movedKeys, 100, anim.durationFrames);
    expect(resRight.appliedDelta).toBe(27);
    expect(anim.boneTracks.torso[0].frame).toBe(27);
    expect(anim.events[1].frame).toBe(40);
    expect(40 - 27).toBe(13);
  });

  it("overwrites existing non-selected keys at destination, sorts ascending, and returns accurate indices", () => {
    const anim = createSampleAnim();
    // arm_r frames: [0 (rot 0), 10 (rot 45), 20 (rot 90)]
    // Move index 0 (frame 0) by +10 -> overwrites frame 10, stays before frame 20 (index 0)
    const res1 = moveTrackKeys(
      anim,
      [{ kind: "bone", targetId: "arm_r", index: 0 }],
      10,
      anim.durationFrames,
    );
    expect(res1.appliedDelta).toBe(10);
    expect(anim.boneTracks.arm_r.map((k) => [k.frame, k.rot])).toEqual([
      [10, 0],
      [20, 90],
    ]);
    expect(res1.movedKeys).toEqual([{ kind: "bone", targetId: "arm_r", index: 0 }]);

    // Now move index 0 (frame 10, rot 0) to frame 25 -> moves past frame 20, becomes index 1
    const res2 = moveTrackKeys(
      anim,
      res1.movedKeys,
      15,
      anim.durationFrames,
    );
    expect(anim.boneTracks.arm_r.map((k) => [k.frame, k.rot])).toEqual([
      [20, 90],
      [25, 0],
    ]);
    expect(res2.movedKeys).toEqual([{ kind: "bone", targetId: "arm_r", index: 1 }]);
  });

  it("duplicates keys on Alt+drag (duplicate: true) leaving originals intact, and skips duplication when delta is 0", () => {
    const anim = createSampleAnim();

    const noMove = moveTrackKeys(
      anim,
      [{ kind: "bone", targetId: "arm_r", index: 0 }],
      0,
      anim.durationFrames,
      { duplicate: true },
    );
    expect(noMove.appliedDelta).toBe(0);
    expect(anim.boneTracks.arm_r).toHaveLength(3);

    const dupRes = moveTrackKeys(
      anim,
      [
        { kind: "bone", targetId: "arm_r", index: 0 }, // frame 0, rot 0
        { kind: "event", targetId: "swing_sfx", index: 0 }, // frame 12
      ],
      6,
      anim.durationFrames,
      { duplicate: true },
    );
    expect(dupRes.appliedDelta).toBe(6);
    // Original bone keys at 0, 10, 20 remain, plus duplicate at 6
    expect(anim.boneTracks.arm_r.map((k) => [k.frame, k.rot])).toEqual([
      [0, 0],
      [6, 0],
      [10, 45],
      [20, 90],
    ]);
    // Deep-cloned event pushed at frame 18 alongside existing event at 18
    expect(anim.events).toHaveLength(3);
    expect(anim.events[0]).toEqual({ frame: 12, name: "swing_sfx", params: { vol: 0.8 } });
    expect(anim.events[2]).toEqual({ frame: 18, name: "swing_sfx", params: { vol: 0.8 } });
    expect(dupRes.movedKeys).toEqual([
      { kind: "bone", targetId: "arm_r", index: 1 },
      { kind: "event", targetId: "swing_sfx", index: 2 },
    ]);

    // Mutating duplicated event params does not mutate original
    anim.events[2].params!.vol = 0.2;
    expect(anim.events[0].params!.vol).toBe(0.8);
  });
});

describe("deleteTrackKeys", () => {
  it("deletes multiple keys in the same track safely in descending index order", () => {
    const anim = createSampleAnim();
    const deleted = deleteTrackKeys(anim, [
      { kind: "bone", targetId: "arm_r", index: 0 }, // frame 0
      { kind: "bone", targetId: "arm_r", index: 2 }, // frame 20
      { kind: "bone", targetId: "arm_r", index: 0 }, // duplicate in input
      { kind: "event", targetId: "swing_sfx", index: 0 },
      { kind: "event", targetId: "hit_vfx", index: 1 },
      { kind: "box", targetId: "hit_1", index: 1 },
      { kind: "bone", targetId: "arm_r", index: 99 }, // invalid index ignored
    ]);

    expect(deleted).toBe(5);
    expect(anim.boneTracks.arm_r.map((k) => k.frame)).toEqual([10]);
    expect(anim.events).toEqual([]);
    expect(anim.boxes[0].keys.map((k) => k.frame)).toEqual([8]);
  });
});

describe("copyTrackKeys & pasteTrackKeys", () => {
  it("copies and pastes keys preserving relative frame offsets and deep-cloning data", () => {
    const anim = createSampleAnim();
    const copied = copyTrackKeys(anim, [
      { kind: "bone", targetId: "arm_r", index: 1 }, // frame 10 -> offset 0
      { kind: "mesh", targetId: "cape_slot", index: 1 }, // frame 14 -> offset +4
      { kind: "slotOrder", targetId: "cape_slot", index: 0 }, // frame 2? wait: minFrame is 2!
    ]);
    // With frames 10, 14, 2: minFrame is 2 -> offsets are 8, 12, 0
    expect(copied.map((c) => [c.kind, c.offset])).toEqual([
      ["bone", 8],
      ["mesh", 12],
      ["slotOrder", 0],
    ]);

    const pasted = pasteTrackKeys(anim, copied, 20, anim.durationFrames);
    // Pasted at frames: bone -> 28, mesh -> 32, slotOrder -> 20
    expect(pasted).toEqual([
      { kind: "bone", targetId: "arm_r", index: 3 },
      { kind: "mesh", targetId: "cape_slot", index: 2 },
      { kind: "slotOrder", targetId: "cape_slot", index: 2 },
    ]);
    expect(anim.boneTracks.arm_r[3].frame).toBe(28);
    expect(anim.boneTracks.arm_r[3].rot).toBe(45);
    expect(anim.meshTracks.cape_slot[2].frame).toBe(32);
    expect(anim.slotOrderTracks.cape_slot[2].frame).toBe(20);
    expect(anim.slotOrderTracks.cape_slot[2].zOrder).toBe(10);

    // Mutating pasted mesh offset does not affect original key
    anim.meshTracks.cape_slot[2].offsets[0].dx = 999;
    expect(anim.meshTracks.cape_slot[1].offsets[0].dx).toBe(8);
  });

  it("overwrites existing keys on paste, clamps to durationFrames, and skips missing box tracks", () => {
    const anim = createSampleAnim();
    const copied = copyTrackKeys(anim, [
      { kind: "bone", targetId: "arm_r", index: 0 }, // frame 0, rot 0 -> offset 0
      { kind: "box", targetId: "hit_1", index: 0 }, // frame 8 -> offset 8
      { kind: "event", targetId: "swing_sfx", index: 0 }, // frame 12 -> offset 12
    ]);

    // Paste at frame 35 with durationFrames=40 -> bone at 35, box at 40 (clamped), event at 40 (clamped)
    const pasted = pasteTrackKeys(anim, copied, 35, anim.durationFrames);
    expect(pasted).toHaveLength(3);
    expect(anim.boneTracks.arm_r[anim.boneTracks.arm_r.length - 1].frame).toBe(35);
    expect(anim.boxes[0].keys[anim.boxes[0].keys.length - 1].frame).toBe(40);
    expect(anim.events[anim.events.length - 1].frame).toBe(40);

    // Paste into an empty target animation without the box track
    const emptyAnim: AnimationSpec = {
      durationFrames: 30,
      loop: false,
      phases: [],
      boneTracks: {},
      meshTracks: {},
      slotOrderTracks: {},
      boxes: [],
      events: [],
    };
    const pastedEmpty = pasteTrackKeys(emptyAnim, copied, 5, emptyAnim.durationFrames);
    expect(pastedEmpty).toEqual([
      { kind: "bone", targetId: "arm_r", index: 0 },
      { kind: "event", targetId: "swing_sfx", index: 0 },
    ]);
    expect(emptyAnim.boneTracks.arm_r[0].frame).toBe(5);
    expect(emptyAnim.events[0].frame).toBe(17);
  });
});
