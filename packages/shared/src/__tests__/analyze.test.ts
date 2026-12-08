import { describe, expect, it } from "vitest";
import {
  analyzeAnimation,
  computeBoneTipWorld,
  createEmptyAnimation,
  DEFAULT_TRANSFORM,
  formatAnimationAnalysisText,
  formatPoseInspectionText,
  inspectPoseAtFrame,
  type AnimationSpec,
  type CharacterSpec,
} from "../index";

function makeCharacter(): CharacterSpec {
  return {
    id: "hero",
    name: "Hero",
    fps: 60,
    facing: "right",
    parts: {
      torso: {
        id: "torso",
        name: "Torso",
        w: 40,
        h: 60,
        pivotX: 0.5,
        pivotY: 0.5,
        meshCols: 4,
        meshRows: 4,
      },
      sword: {
        id: "sword",
        name: "Sword",
        w: 20,
        h: 80,
        pivotX: 0.5,
        pivotY: 0.1,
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
        bindPose: { x: 10, y: 20, rot: 0, sx: 1, sy: 1 },
      },
      {
        id: "weapon",
        role: "weapon",
        parentId: "arm",
        length: 60,
        bindPose: { x: 0, y: 50, rot: 0, sx: 1, sy: 1 },
      },
      {
        id: "cape",
        role: "cape",
        parentId: "root",
        length: 40,
        bindPose: { x: -10, y: 15, rot: 0, sx: 1, sy: 1 },
      },
    ],
    slots: [
      {
        id: "slot_torso",
        boneId: "root",
        partId: "torso",
        zOrder: 10,
        visible: true,
      },
      {
        id: "slot_sword",
        boneId: "weapon",
        partId: "sword",
        zOrder: 20,
        visible: true,
      },
    ],
    animations: {},
  };
}

describe("computeBoneTipWorld", () => {
  it("computes tip world coordinates at rot=0, 90, -90 and with sy scaling", () => {
    const baseBone = {
      id: "b",
      role: "limb",
      parentId: null,
      length: 50,
      bindPose: { ...DEFAULT_TRANSFORM },
    };

    const tip0 = computeBoneTipWorld({
      bone: baseBone,
      x: 10,
      y: 20,
      rot: 0,
      sx: 1,
      sy: 1,
      local: { frame: 0, ...DEFAULT_TRANSFORM },
    });
    expect(tip0.x).toBeCloseTo(10, 6);
    expect(tip0.y).toBeCloseTo(70, 6);

    const tip90 = computeBoneTipWorld({
      bone: baseBone,
      x: 10,
      y: 20,
      rot: 90,
      sx: 1,
      sy: 1,
      local: { frame: 0, ...DEFAULT_TRANSFORM },
    });
    expect(tip90.x).toBeCloseTo(-40, 6);
    expect(tip90.y).toBeCloseTo(20, 6);

    const tipNeg90 = computeBoneTipWorld({
      bone: baseBone,
      x: 10,
      y: 20,
      rot: -90,
      sx: 1,
      sy: 1,
      local: { frame: 0, ...DEFAULT_TRANSFORM },
    });
    expect(tipNeg90.x).toBeCloseTo(60, 6);
    expect(tipNeg90.y).toBeCloseTo(20, 6);

    const tipScaled = computeBoneTipWorld({
      bone: baseBone,
      x: 0,
      y: 0,
      rot: 90,
      sx: 1,
      sy: 2,
      local: { frame: 0, ...DEFAULT_TRANSFORM },
    });
    expect(tipScaled.x).toBeCloseTo(-100, 6);
    expect(tipScaled.y).toBeCloseTo(0, 6);
  });
});

describe("inspectPoseAtFrame", () => {
  it("filters bones, evaluates unrotated AABB boxes, events, and optional slotOrder", () => {
    const ch = makeCharacter();
    const anim: AnimationSpec = {
      ...createEmptyAnimation(20, false),
      phases: [
        { name: "anticipation", startFrame: 0, endFrame: 5 },
        { name: "active", startFrame: 6, endFrame: 12 },
      ],
      boneTracks: {
        arm: [
          {
            frame: 8,
            x: 10,
            y: 20,
            rot: 90,
            sx: 2,
            sy: 0.5,
          },
        ],
      },
      slotOrderTracks: {
        slot_sword: [{ frame: 8, zOrder: 5 }],
      },
      boxes: [
        {
          id: "hb_slash",
          type: "hitbox",
          boneId: "arm",
          payload: { damage: 15 },
          keys: [
            { frame: 0, active: false, x: 0, y: 0, w: 30, h: 40 },
            { frame: 6, active: true, x: 5, y: -10, w: 30, h: 40 },
            { frame: 13, active: false, x: 5, y: -10, w: 30, h: 40 },
          ],
        },
      ],
      events: [{ frame: 8, name: "sfx_slash", params: { vol: 0.8 } }],
    };

    const poseDefault = inspectPoseAtFrame(ch, anim, 8, {
      boneIds: ["weapon", "arm"],
    });
    expect(poseDefault.outOfRange).toBe(false);
    expect(poseDefault.phases).toEqual(["active"]);
    // Preserves character bone order: arm comes before weapon
    expect(poseDefault.bones.map((b) => b.boneId)).toEqual(["arm", "weapon"]);
    expect(poseDefault.slotOrder).toBeUndefined();
    expect(poseDefault.events).toHaveLength(1);
    expect(poseDefault.events[0].name).toBe("sfx_slash");

    // Box AABB uses wb.x/y + box.x/y and |wb.sx|/|wb.sy| WITHOUT rotation
    expect(poseDefault.activeBoxes).toHaveLength(1);
    const box = poseDefault.activeBoxes[0];
    expect(box.worldCenter).toEqual({ x: 15, y: 10 });
    expect(box.worldSize).toEqual({ w: 60, h: 20 });
    expect(box.minX).toBe(-15);
    expect(box.maxX).toBe(45);
    expect(box.minY).toBe(0);
    expect(box.maxY).toBe(20);
    expect(box.payload).toEqual({ damage: 15 });

    const poseWithSlots = inspectPoseAtFrame(ch, anim, 8, {
      includeBoxes: false,
      includeEvents: false,
      includeSlots: true,
    });
    expect(poseWithSlots.activeBoxes).toEqual([]);
    expect(poseWithSlots.events).toEqual([]);
    expect(poseWithSlots.slotOrder).toEqual([
      { slotId: "slot_sword", boneId: "weapon", zOrder: 5 },
      { slotId: "slot_torso", boneId: "root", zOrder: 10 },
    ]);

    const outRange = inspectPoseAtFrame(ch, anim, 20);
    expect(outRange.outOfRange).toBe(true);

    const text = formatPoseInspectionText(poseDefault);
    expect(text).toContain("Pose @ 8/20F phases=[active]");
    expect(text).toContain("arm[limb]");
    expect(text).toContain("hb_slash(arm)");
    expect(text).toContain("sfx_slash");
    expect(text).not.toContain(".0,");
  });
});

describe("analyzeAnimation", () => {
  it("reports integrity errors, joint translations, and respects severity ordering & truncation", () => {
    const ch = makeCharacter();
    const anim: AnimationSpec = {
      ...createEmptyAnimation(10, false),
      phases: [{ name: "bad_phase", startFrame: 8, endFrame: 3 }],
      boneTracks: {
        missing_bone: [{ frame: 0, x: 0, y: 0, rot: 0, sx: 1, sy: 1 }],
        arm: [
          { frame: -1, x: 10, y: 20, rot: 0, sx: 1, sy: 1 },
          { frame: 2, x: 25, y: 20, rot: 0, sx: 1, sy: 1 },
          { frame: 10, x: 10, y: 20, rot: 0, sx: 1, sy: 1 },
        ],
      },
      meshTracks: {
        missing_slot: [{ frame: 0, offsets: [] }],
      },
      slotOrderTracks: {
        missing_slot2: [{ frame: 0, zOrder: 1 }],
      },
      boxes: [
        {
          id: "bad_box",
          type: "hitbox",
          boneId: "ghost_bone",
          keys: [{ frame: 0, active: true, x: 0, y: 0, w: 20, h: 20 }],
        },
      ],
    };

    const res = analyzeAnimation(ch, anim, { maxIssues: 4 });
    expect(res.totalIssues).toBeGreaterThan(4);
    expect(res.truncated).toBe(true);
    expect(res.issues).toHaveLength(4);
    expect(res.issueCounts.error).toBeGreaterThanOrEqual(7);
    expect(res.issueCounts.info).toBeGreaterThanOrEqual(1);
    expect(res.issues.every((i) => i.severity === "error")).toBe(true);

    const full = analyzeAnimation(ch, anim, { maxIssues: 50 });
    expect(full.truncated).toBe(false);
    expect(
      full.issues.some(
        (i) => i.category === "joint_translation" && i.boneId === "arm",
      ),
    ).toBe(true);
  });

  it("detects spikes, ignores stepped transitions and angle wraps (-179 -> +179)", () => {
    const ch = makeCharacter();
    const anim: AnimationSpec = {
      ...createEmptyAnimation(10, false),
      boneTracks: {
        // Angle wrap: -179 -> +179 is 2 deg delta, NOT a spike
        arm: [
          { frame: 0, x: 10, y: 20, rot: -179, sx: 1, sy: 1 },
          { frame: 1, x: 10, y: 20, rot: 179, sx: 1, sy: 1 },
          // Sudden rotation spike > 45 deg at frame 2 -> 3
          { frame: 2, x: 10, y: 20, rot: 179, sx: 1, sy: 1 },
          { frame: 3, x: 10, y: 20, rot: 90, sx: 1, sy: 1 },
        ],
        // Stepped jump on root: should NOT trigger position spike on root or child cape
        root: [
          { frame: 0, x: 0, y: 0, rot: 0, sx: 1, sy: 1, ease: "stepped" },
          { frame: 5, x: 200, y: 0, rot: 0, sx: 1, sy: 1 },
        ],
      },
    };

    const res = analyzeAnimation(ch, anim);
    const spikes = res.issues.filter((i) => i.category === "spike");
    expect(spikes).toHaveLength(1);
    expect(spikes[0].boneId).toBe("arm");
    expect(spikes[0].frame).toBe(3);
  });

  it("checks loop continuity using durationFrames when closing key exists, or durationFrames - 1", () => {
    const ch = makeCharacter();
    const closedLoop: AnimationSpec = {
      ...createEmptyAnimation(10, true),
      boneTracks: {
        arm: [
          { frame: 0, x: 10, y: 20, rot: 0, sx: 1, sy: 1 },
          { frame: 5, x: 10, y: 20, rot: 30, sx: 1, sy: 1 },
          { frame: 10, x: 10, y: 20, rot: 0, sx: 1, sy: 1 },
        ],
      },
    };
    const closedRes = analyzeAnimation(ch, closedLoop);
    expect(closedRes.issues.filter((i) => i.category === "loop")).toHaveLength(0);
    // frame === durationFrames allowed when loop=true
    expect(closedRes.issueCounts.error).toBe(0);

    const openLoop: AnimationSpec = {
      ...createEmptyAnimation(10, true),
      boneTracks: {
        arm: [
          { frame: 0, x: 10, y: 20, rot: 0, sx: 1, sy: 1 },
          { frame: 9, x: 10, y: 20, rot: 25, sx: 1, sy: 1 },
        ],
      },
    };
    const openRes = analyzeAnimation(ch, openLoop);
    const loopIssues = openRes.issues.filter((i) => i.category === "loop");
    expect(loopIssues).toHaveLength(1);
    expect(loopIssues[0].boneId).toBe("arm");
  });

  it("checks hitbox/phase sync and summarizes moving vs static bones", () => {
    const ch = makeCharacter();
    const anim: AnimationSpec = {
      ...createEmptyAnimation(12, false),
      phases: [
        { name: "anticipation", startFrame: 0, endFrame: 3 },
        { name: "active", startFrame: 4, endFrame: 7 },
        { name: "hit_followup", startFrame: 8, endFrame: 10 },
      ],
      boneTracks: {
        arm: [
          { frame: 0, x: 10, y: 20, rot: 0, sx: 1, sy: 1 },
          { frame: 4, x: 10, y: 20, rot: -45, sx: 1, sy: 1 },
          { frame: 11, x: 10, y: 20, rot: 0, sx: 1, sy: 1 },
        ],
      },
      boxes: [
        {
          id: "hb_main",
          type: "hitbox",
          boneId: "weapon",
          keys: [
            { frame: 0, active: false, x: 0, y: 0, w: 30, h: 30 },
            { frame: 2, active: true, x: 0, y: 0, w: 30, h: 30 },
            { frame: 6, active: false, x: 0, y: 0, w: 30, h: 30 },
          ],
        },
      ],
    };

    const res = analyzeAnimation(ch, anim);
    expect(res.hitboxRanges).toEqual([
      { boxId: "hb_main", boneId: "weapon", ranges: [[2, 5]] },
    ]);

    const syncIssues = res.issues.filter((i) => i.category === "attack_sync");
    // 1) hb_main active at frame 2 (anticipation)
    // 2) hit_followup (8-10F) has no active hitbox
    expect(syncIssues).toHaveLength(2);

    // arm moves (keyed) & weapon moves (child of arm); root and cape are static
    expect(res.movingBones.map((b) => b.boneId)).toEqual(["arm", "weapon"]);
    expect(res.staticBoneCount).toBe(2);
    const armSummary = res.movingBones.find((b) => b.boneId === "arm")!;
    expect(armSummary.localRot.peakFrame).toBe(4);
    expect(armSummary.localRot.peakAbsRot).toBe(45);

    const text = formatAnimationAnalysisText(res);
    expect(text).toContain("Analysis: 12F loop=false");
    expect(text).toContain("hb_main(weapon): [2-5F]");
    expect(text).toContain("Bones: 2 moving, 2 static");
  });
});
