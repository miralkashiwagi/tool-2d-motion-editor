import { describe, expect, it } from "vitest";
import {
  applyEase,
  buildExportPayload,
  buildMotionSummary,
  computeWorldBones,
  createDefaultMeshOffsets,
  createEmptyAnimation,
  createZipArchive,
  DEFAULT_TRANSFORM,
  EASINGS,
  evalBoxesAtFrame,
  evalEventsAtFrame,
  extractZipArchive,
  findEntryByPath,
  getSortedSlotsAtFrame,
  guessMimeType,
  lerp,
  sampleMeshTrack,
  sampleSlotZOrder,
  sampleTrack,
  upsertMeshKeyframeOffsets,
  upsertMeshVertexOffset,
  type AnimationSpec,
  type BoneKeyframe,
  type CharacterSpec,
} from "../index";

function createTestCharacter(
  overrides: Partial<CharacterSpec> = {},
): CharacterSpec {
  return {
    id: "enemy_wyvern",
    name: "Wyvern",
    archetypeHint: "dragon_wyvern",
    notes: "Winged boss enemy",
    fps: 60,
    facing: "right",
    parts: {
      body: {
        id: "body",
        name: "Body",
        file: "parts/body.svg",
        w: 100,
        h: 80,
        pivotX: 0.5,
        pivotY: 0.5,
        meshCols: 4,
        meshRows: 4,
      },
      wing_front: {
        id: "wing_front",
        name: "Front Wing",
        file: "parts/wing_front.svg",
        w: 120,
        h: 90,
        pivotX: 0.2,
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
        id: "wing",
        role: "wing",
        parentId: "root",
        length: 60,
        bindPose: { x: 10, y: 20, rot: 0, sx: 1, sy: 1 },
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
      {
        id: "slot_wing",
        boneId: "wing",
        partId: "wing_front",
        zOrder: 20,
        visible: true,
      },
    ],
    animations: {},
    ...overrides,
  };
}

describe("EASINGS & applyEase / lerp", () => {
  it("exposes all 5 easing types", () => {
    expect(EASINGS).toEqual([
      "linear",
      "stepped",
      "cubic-in",
      "cubic-out",
      "cubic-in-out",
    ]);
  });

  it("evaluates all 5 easings and clamps boundary inputs", () => {
    expect(applyEase(-0.5, "linear")).toBe(0);
    expect(applyEase(1.5, "linear")).toBe(1);
    expect(applyEase(0.25, "linear")).toBeCloseTo(0.25);
    expect(applyEase(Number.NaN, "linear")).toBe(0);

    expect(applyEase(0, "stepped")).toBe(0);
    expect(applyEase(0.99, "stepped")).toBe(0);
    expect(applyEase(1, "stepped")).toBe(1);
    expect(applyEase(1.5, "stepped")).toBe(1);

    expect(applyEase(0.5, "cubic-in")).toBeCloseTo(0.125);
    expect(applyEase(0.5, "cubic-out")).toBeCloseTo(0.875);
    expect(applyEase(0.25, "cubic-in-out")).toBeCloseTo(4 * 0.25 ** 3);
    expect(applyEase(0.5, "cubic-in-out")).toBeCloseTo(0.5);
    expect(applyEase(0.75, "cubic-in-out")).toBeCloseTo(
      1 - ((-2 * 0.75 + 2) ** 3) / 2,
    );
  });

  it("lerps linearly", () => {
    expect(lerp(10, 30, 0)).toBe(10);
    expect(lerp(10, 30, 0.5)).toBe(20);
    expect(lerp(10, 30, 1)).toBe(30);
  });
});

describe("sampleTrack", () => {
  const defaultPose = { x: 0, y: 5, rot: 0, sx: 1, sy: 1 };

  it("returns defaults when keys are empty or undefined", () => {
    const resEmpty = sampleTrack<BoneKeyframe>(
      [],
      12,
      defaultPose,
      ["x", "y", "rot", "sx", "sy"],
    );
    expect(resEmpty).toMatchObject({ frame: 12, ...defaultPose });

    const resUndef = sampleTrack<BoneKeyframe>(
      undefined,
      0,
      defaultPose,
      ["x", "y", "rot", "sx", "sy"],
    );
    expect(resUndef).toMatchObject({ frame: 0, ...defaultPose });
  });

  it("clamps single keyframe across any frame", () => {
    const keys: BoneKeyframe[] = [
      { frame: 10, x: 40, y: 12, rot: 45, sx: 2, sy: 1 },
    ];
    expect(sampleTrack(keys, 0, defaultPose, ["x", "y", "rot", "sx", "sy"])).toMatchObject({
      x: 40,
      y: 12,
      rot: 45,
    });
    expect(sampleTrack(keys, 25, defaultPose, ["x", "y", "rot", "sx", "sy"])).toMatchObject({
      x: 40,
      y: 12,
      rot: 45,
    });
  });

  it("interpolates unsorted keyframes and clamps out-of-range frames", () => {
    const keys: BoneKeyframe[] = [
      { frame: 20, x: 100, y: 25, rot: 90, sx: 1, sy: 1 },
      { frame: 10, x: 0, y: 5, rot: 0, sx: 1, sy: 1, ease: "linear" },
    ];

    expect(sampleTrack(keys, 5, defaultPose, ["x", "y", "rot"])).toMatchObject({
      x: 0,
      y: 5,
      rot: 0,
    });
    expect(sampleTrack(keys, 15, defaultPose, ["x", "y", "rot"])).toMatchObject({
      x: 50,
      y: 15,
      rot: 45,
    });
    expect(sampleTrack(keys, 30, defaultPose, ["x", "y", "rot"])).toMatchObject({
      x: 100,
      y: 25,
      rot: 90,
    });
  });

  it("handles non-existent numeric fields safely without NaN", () => {
    const keys: BoneKeyframe[] = [
      { frame: 0, x: 0, y: 0, rot: 0, sx: 1, sy: 1 },
      { frame: 10, x: 20, y: 0, rot: 0, sx: 1, sy: 1 },
    ];
    const res = sampleTrack(keys, 5, defaultPose, [
      "x",
      "missingField" as keyof BoneKeyframe,
    ]);
    expect(res.x).toBeCloseTo(10);
    expect((res as unknown as Record<string, number>).missingField).toBe(0);
  });
});

describe("computeWorldBones", () => {
  it("propagates parent position, rotation, and scale in y-up deg coordinates", () => {
    const ch = createTestCharacter({
      bones: [
        {
          id: "root",
          role: "root",
          parentId: null,
          length: 0,
          bindPose: { x: 10, y: 5, rot: 90, sx: 2, sy: 1 },
        },
        {
          id: "child",
          role: "limb",
          parentId: "root",
          length: 30,
          bindPose: { x: 10, y: 0, rot: 30, sx: 1.5, sy: 2 },
        },
      ],
    });
    const anim = createEmptyAnimation();
    const { world, dir } = computeWorldBones(ch, anim, 0);

    expect(dir).toBe(1);
    const root = world.get("root")!;
    const child = world.get("child")!;
    expect(root).toMatchObject({ x: 10, y: 5, rot: 90, sx: 2, sy: 1 });
    // local x=10 scaled by parent sx=2 -> 20, rotated by 90 deg -> (0, 20) + (10, 5) = (10, 25)
    expect(child.x).toBeCloseTo(10, 5);
    expect(child.y).toBeCloseTo(25, 5);
    expect(child.rot).toBeCloseTo(120, 5);
    expect(child.sx).toBeCloseTo(3, 5);
    expect(child.sy).toBeCloseTo(2, 5);
  });

  it("handles missing parentId and circular parentId safely without crashing", () => {
    const ch = createTestCharacter({
      facing: "left",
      bones: [
        {
          id: "orphan",
          role: "custom",
          parentId: "does_not_exist",
          length: 10,
          bindPose: { x: 5, y: 7, rot: 15, sx: 1, sy: 1 },
        },
        {
          id: "cycle_a",
          role: "tentacle",
          parentId: "cycle_b",
          length: 10,
          bindPose: { x: 4, y: 0, rot: 10, sx: 1, sy: 1 },
        },
        {
          id: "cycle_b",
          role: "tentacle",
          parentId: "cycle_a",
          length: 10,
          bindPose: { x: 6, y: 0, rot: 20, sx: 1, sy: 1 },
        },
        {
          id: "self_cycle",
          role: "core",
          parentId: "self_cycle",
          length: 10,
          bindPose: { x: 1, y: 2, rot: 3, sx: 1, sy: 1 },
        },
      ],
    });
    const anim = createEmptyAnimation();
    const { world, dir } = computeWorldBones(ch, anim, 0);

    expect(dir).toBe(-1);
    expect(world.size).toBe(4);
    expect(world.get("orphan")).toMatchObject({ x: 5, y: 7, rot: 15 });
    expect(world.get("self_cycle")).toMatchObject({ x: 1, y: 2, rot: 3 });
    expect(Number.isFinite(world.get("cycle_a")!.x)).toBe(true);
    expect(Number.isFinite(world.get("cycle_b")!.x)).toBe(true);
  });
});

describe("slotOrderTracks & getSortedSlotsAtFrame", () => {
  it("returns default zOrder when unkeyed and interpolates when keyed", () => {
    const ch = createTestCharacter();
    const anim: AnimationSpec = {
      ...createEmptyAnimation(30, false),
      slotOrderTracks: {
        slot_wing: [
          { frame: 0, zOrder: 20, ease: "linear" },
          { frame: 10, zOrder: 0 },
        ],
      },
    };

    expect(sampleSlotZOrder(anim, ch.slots[0], 5)).toBe(10);
    expect(sampleSlotZOrder(anim, ch.slots[1], 5)).toBeCloseTo(10);
    expect(sampleSlotZOrder(anim, ch.slots[1], 10)).toBe(0);

    const atStart = getSortedSlotsAtFrame(ch, anim, 0);
    expect(atStart.map((s) => s.id)).toEqual(["slot_body", "slot_wing"]);

    const atEnd = getSortedSlotsAtFrame(ch, anim, 10);
    expect(atEnd.map((s) => s.id)).toEqual(["slot_wing", "slot_body"]);
    expect(atEnd[0].evaluatedZOrder).toBe(0);
  });
});

describe("mesh tracks", () => {
  it("creates 4x4 default offsets and samples/interpolates partial offsets", () => {
    const def = createDefaultMeshOffsets();
    expect(def).toHaveLength(16);
    expect(def.every((p) => p.dx === 0 && p.dy === 0)).toBe(true);

    const keys = [
      { frame: 0, ease: "linear" as const, offsets: [{ c: 1, r: 2, dx: 0, dy: 0 }] },
      { frame: 10, offsets: [{ c: 1, r: 2, dx: 20, dy: -10 }] },
    ];
    const sampled = sampleMeshTrack(keys, 5);
    expect(sampled).toHaveLength(16);
    const target = sampled.find((p) => p.c === 1 && p.r === 2)!;
    const untouched = sampled.find((p) => p.c === 0 && p.r === 0)!;
    expect(target.dx).toBeCloseTo(10);
    expect(target.dy).toBeCloseTo(-5);
    expect(untouched).toEqual({ c: 0, r: 0, dx: 0, dy: 0 });
  });

  it("upserts single vertex and bulk offsets immutably with metadata", () => {
    const initial = upsertMeshVertexOffset([], 10, 2, 3, 12, -4, {
      ease: "cubic-out",
      aiEdited: true,
    });
    expect(initial).toHaveLength(1);
    expect(initial[0]._aiEdited).toBe(true);
    expect(initial[0].offsets.find((o) => o.c === 2 && o.r === 3)).toEqual({
      c: 2,
      r: 3,
      dx: 12,
      dy: -4,
    });

    const bulk = upsertMeshKeyframeOffsets(
      initial,
      5,
      [{ c: 0, r: 0, dx: 5, dy: 5 }],
      { ease: "stepped", aiEdited: true },
    );
    expect(bulk.map((k) => k.frame)).toEqual([5, 10]);
    expect(bulk[0].ease).toBe("stepped");
    expect(initial).toHaveLength(1);
  });
});

describe("evalBoxesAtFrame & evalEventsAtFrame", () => {
  it("evaluates active boxes and exact-frame events", () => {
    const anim: AnimationSpec = {
      ...createEmptyAnimation(30, false),
      boxes: [
        {
          id: "atk_claw",
          type: "hitbox",
          boneId: "wing",
          payload: { damage: 18, hitstopFrames: 4 },
          keys: [
            { frame: 15, active: false, x: 0, y: 0, w: 0, h: 0 },
            { frame: 8, active: true, x: 20, y: 10, w: 60, h: 40 },
          ],
        },
      ],
      events: [
        { frame: 8, name: "play_se", params: { id: "wing_slash" } },
        { frame: 8, name: "spawn_vfx", params: { id: "wind_arc" } },
        { frame: 12, name: "ai_window", params: { cancelable: true } },
      ],
    };

    expect(evalBoxesAtFrame(anim, 7)).toHaveLength(0);
    const activeAt10 = evalBoxesAtFrame(anim, 10);
    expect(activeAt10).toHaveLength(1);
    expect(activeAt10[0].id).toBe("atk_claw");
    expect(activeAt10[0].current).toMatchObject({ active: true, w: 60, h: 40 });
    expect(evalBoxesAtFrame(anim, 15)).toHaveLength(0);

    expect(evalEventsAtFrame(anim, 8.7).map((e) => e.name)).toEqual([
      "play_se",
      "spawn_vfx",
    ]);
    expect(evalEventsAtFrame(anim, 9)).toHaveLength(0);
  });
});

describe("buildMotionSummary & buildExportPayload", () => {
  it("formats complete Markdown summary including payload and builds export payload", () => {
    const ch = createTestCharacter();
    const anim: AnimationSpec = {
      ...createEmptyAnimation(36, false),
      phases: [
        { name: "anticipation", label: "溜め", startFrame: 0, endFrame: 10 },
        { name: "active", label: "発生", startFrame: 11, endFrame: 18 },
      ],
      boxes: [
        {
          id: "wing_slam",
          type: "hitbox",
          boneId: "wing",
          payload: { damage: 25, knockbackX: 120 },
          keys: [
            { frame: 11, active: true, x: 10, y: 0, w: 50, h: 40 },
            { frame: 19, active: false, x: 0, y: 0, w: 0, h: 0 },
          ],
        },
      ],
      events: [{ frame: 11, name: "play_se", params: { se: "slam" } }],
    };

    const summary = buildMotionSummary(ch, "wing_slam_atk", anim);
    expect(summary).toContain("Wyvern (enemy_wyvern) / wing_slam_atk");
    expect(summary).toContain("dragon_wyvern");
    expect(summary).toContain("FPS: 60");
    expect(summary).toContain("Duration: 36F");
    expect(summary).toContain("Loop: false");
    expect(summary).toContain("Winged boss enemy");
    expect(summary).toContain("wing (role=wing, parent=root)");
    expect(summary).toContain("anticipation (溜め): 0F - 10F");
    expect(summary).toContain("[hitbox] wing_slam (bone: wing)");
    expect(summary).toContain("11F");
    expect(summary).toContain('"damage":25');
    expect(summary).toContain("11F: play_se");

    const payload = buildExportPayload(ch, "wing_slam_atk", anim);
    expect(payload).toMatchObject({
      coordinateSystem: "y-up",
      angleUnit: "deg",
      animationName: "wing_slam_atk",
      character: ch,
      animation: anim,
    });
  });
});

describe("zipUtils", () => {
  it("round-trips Store ZIP archives and resolves entry paths", async () => {
    const jsonStr = JSON.stringify({ id: "slime_01" });
    const svgStr = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    const archive = createZipArchive([
      { path: "character.json", data: jsonStr },
      { path: "parts/slime_body.svg", data: svgStr },
      { path: "parts/eye.png", data: pngBytes },
    ]);

    const entries = await extractZipArchive(archive);
    expect(entries.size).toBe(3);
    expect(new TextDecoder().decode(entries.get("character.json"))).toBe(jsonStr);
    expect(new TextDecoder().decode(entries.get("parts/slime_body.svg"))).toBe(svgStr);
    expect(entries.get("parts/eye.png")).toEqual(pngBytes);

    expect(findEntryByPath(entries, "./parts/slime_body.svg")?.path).toBe(
      "parts/slime_body.svg",
    );
    expect(findEntryByPath(entries, "\\parts\\slime_body.svg")?.path).toBe(
      "parts/slime_body.svg",
    );
    expect(findEntryByPath(entries, "slime_body.svg")?.path).toBe(
      "parts/slime_body.svg",
    );
    expect(findEntryByPath(entries, "nested/dir/eye.png")?.path).toBe(
      "parts/eye.png",
    );
    expect(findEntryByPath(entries, "missing.png")).toBeNull();
    expect(findEntryByPath(entries, undefined)).toBeNull();

    expect(guessMimeType("a.svg")).toBe("image/svg+xml");
    expect(guessMimeType("a.PNG")).toBe("image/png");
    expect(guessMimeType("a.webp")).toBe("image/webp");
    expect(guessMimeType("a.jpg")).toBe("image/jpeg");
    expect(guessMimeType("a.jpeg")).toBe("image/jpeg");
    expect(guessMimeType("a.gif")).toBe("image/gif");
    expect(guessMimeType("a.bin")).toBe("application/octet-stream");
  });

  it("extracts Deflate (method 8) ZIP entries when CompressionStream is available", async () => {
    if (typeof CompressionStream === "undefined") return;

    const payload = new TextEncoder().encode("Hello Deflate ZIP!".repeat(10));
    const cs = new CompressionStream("deflate-raw");
    const outPromise = new Response(cs.readable).arrayBuffer();
    const writer = cs.writable.getWriter();
    await writer.write(payload);
    await writer.close();
    const compressed = new Uint8Array(await outPromise);

    const fileName = new TextEncoder().encode("parts/compressed.txt");
    const local = new Uint8Array(30 + fileName.length + compressed.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, 8, true); // method 8 (deflate)
    lv.setUint32(18, compressed.length, true);
    lv.setUint32(22, payload.length, true);
    lv.setUint16(26, fileName.length, true);
    local.set(fileName, 30);
    local.set(compressed, 30 + fileName.length);

    const central = new Uint8Array(46 + fileName.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, 8, true);
    cv.setUint32(20, compressed.length, true);
    cv.setUint32(24, payload.length, true);
    cv.setUint16(28, fileName.length, true);
    central.set(fileName, 46);

    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, 1, true);
    ev.setUint16(10, 1, true);
    ev.setUint32(12, central.length, true);
    ev.setUint32(16, local.length, true);

    const zipBytes = new Uint8Array(local.length + central.length + eocd.length);
    zipBytes.set(local, 0);
    zipBytes.set(central, local.length);
    zipBytes.set(eocd, local.length + central.length);

    const extracted = await extractZipArchive(zipBytes);
    expect(extracted.get("parts/compressed.txt")).toEqual(payload);
  });
});
