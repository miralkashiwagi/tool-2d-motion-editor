import { describe, expect, it } from "vitest";
import {
  computePivotFromScreenDrag,
  normalizeDeg,
  solveTwoBoneIK,
  worldDeltaToParentLocalDelta,
} from "../bone-ik";

function forwardKinematicsTip(
  parentPos: { x: number; y: number },
  upperLen: number,
  lowerLen: number,
  grandparentWorldRot: number,
  parentLocalRot: number,
  childLocalRot: number,
): { elbow: { x: number; y: number }; tip: { x: number; y: number } } {
  const parentWorldRad = ((grandparentWorldRot + parentLocalRot) * Math.PI) / 180;
  const elbow = {
    x: parentPos.x - upperLen * Math.sin(parentWorldRad),
    y: parentPos.y + upperLen * Math.cos(parentWorldRad),
  };
  const childWorldRad =
    ((grandparentWorldRot + parentLocalRot + childLocalRot) * Math.PI) / 180;
  const tip = {
    x: elbow.x - lowerLen * Math.sin(childWorldRad),
    y: elbow.y + lowerLen * Math.cos(childWorldRad),
  };
  return { elbow, tip };
}

describe("worldDeltaToParentLocalDelta", () => {
  it("passes through world delta when parentWorld is null/undefined and dir=1", () => {
    expect(worldDeltaToParentLocalDelta(12, -8, null, 1)).toEqual({
      dx: 12,
      dy: -8,
    });
    expect(worldDeltaToParentLocalDelta(12, -8, undefined, 1)).toEqual({
      dx: 12,
      dy: -8,
    });
  });

  it("flips horizontal delta when facing left (dir=-1)", () => {
    expect(worldDeltaToParentLocalDelta(15, 10, null, -1)).toEqual({
      dx: -15,
      dy: 10,
    });
  });

  it("accounts for parent world rotation and scale", () => {
    // Parent rotated +90 deg (local +X points world +Y, local +Y points world -X), scale (2, 0.5)
    // Moving world (+10, +20) with dir=1:
    // local +X = world +Y = +20 -> / 2 = +10
    // local +Y = world -X = -10 -> / 0.5 = -20
    const res = worldDeltaToParentLocalDelta(
      10,
      20,
      { rot: 90, sx: 2, sy: 0.5 },
      1,
    );
    expect(res.dx).toBeCloseTo(10, 6);
    expect(res.dy).toBeCloseTo(-20, 6);
  });

  it("accounts for both facing left (dir=-1) and parent world rotation", () => {
    // dir=-1 flips dxWorld=+10 to world dWx=-10, dWy=+20.
    // With parent rot=-90 deg (local +X -> world -Y, local +Y -> world +X):
    // ux = dWx*0 + dWy*(-1) = -20; uy = -dWx*(-1) + dWy*0 = -10
    const res = worldDeltaToParentLocalDelta(
      10,
      20,
      { rot: -90, sx: 1, sy: 1 },
      -1,
    );
    expect(res.dx).toBeCloseTo(-20, 6);
    expect(res.dy).toBeCloseTo(-10, 6);
  });

  it("guards against near-zero parent scale", () => {
    const res = worldDeltaToParentLocalDelta(
      5,
      -5,
      { rot: 0, sx: 0, sy: -1e-8 },
      1,
    );
    expect(Number.isFinite(res.dx)).toBe(true);
    expect(Number.isFinite(res.dy)).toBe(true);
    expect(res.dx).toBe(50000);
    expect(res.dy).toBe(50000);
  });
});

describe("computePivotFromScreenDrag", () => {
  function partCornerScreenOffset(
    pivotX: number,
    pivotY: number,
    partW: number,
    partH: number,
    zoom: number,
    boneWorld: { rot: number; sx: number; sy: number },
    dir: number,
  ): { x: number; y: number } {
    const lx = -pivotX * partW;
    const ly = -pivotY * partH;
    const angleRad = (-boneWorld.rot * dir * Math.PI) / 180;
    const sxLocal = lx * boneWorld.sx * dir * zoom;
    const syLocal = ly * boneWorld.sy * zoom;
    return {
      x: sxLocal * Math.cos(angleRad) - syLocal * Math.sin(angleRad),
      y: sxLocal * Math.sin(angleRad) + syLocal * Math.cos(angleRad),
    };
  }

  it("slides the part image under the cursor in unrotated right-facing space", () => {
    // Dragging image +10px right, +20px down on a 100x100 part at zoom=1 -> pivot shifts by (-0.1, -0.2)
    const next = computePivotFromScreenDrag(
      0.5,
      0.5,
      10,
      20,
      100,
      100,
      1,
      { rot: 0, sx: 1, sy: 1 },
      1,
    );
    expect(next).toEqual({ pivotX: 0.4, pivotY: 0.3 });
  });

  it("matches exact screen displacement under facing=left, rotation, scale, and zoom", () => {
    const startPivotX = 0.5;
    const startPivotY = 0.8;
    const dxScreen = 24;
    const dyScreen = -18;
    const partW = 80;
    const partH = 120;
    const zoom = 1.5;
    const boneWorld = { rot: 35, sx: 1.2, sy: 0.9 };
    const dir = -1;

    const next = computePivotFromScreenDrag(
      startPivotX,
      startPivotY,
      dxScreen,
      dyScreen,
      partW,
      partH,
      zoom,
      boneWorld,
      dir,
    );

    const beforeCorner = partCornerScreenOffset(
      startPivotX,
      startPivotY,
      partW,
      partH,
      zoom,
      boneWorld,
      dir,
    );
    const afterCorner = partCornerScreenOffset(
      next.pivotX,
      next.pivotY,
      partW,
      partH,
      zoom,
      boneWorld,
      dir,
    );

    expect(afterCorner.x - beforeCorner.x).toBeCloseTo(dxScreen, 1);
    expect(afterCorner.y - beforeCorner.y).toBeCloseTo(dyScreen, 1);
  });

  it("clamps pivot values to [-1.0, 2.0] and rounds to 3 decimal places", () => {
    const high = computePivotFromScreenDrag(
      0.5,
      0.5,
      -500,
      -500,
      100,
      100,
      1,
      { rot: 0, sx: 1, sy: 1 },
      1,
    );
    expect(high).toEqual({ pivotX: 2, pivotY: 2 });

    const low = computePivotFromScreenDrag(
      0.5,
      0.5,
      500,
      500,
      100,
      100,
      1,
      { rot: 0, sx: 1, sy: 1 },
      1,
    );
    expect(low).toEqual({ pivotX: -1, pivotY: -1 });

    const rounded = computePivotFromScreenDrag(
      0.5,
      0.5,
      -1,
      -1,
      300,
      300,
      1,
      { rot: 0, sx: 1, sy: 1 },
      1,
    );
    expect(rounded).toEqual({ pivotX: 0.503, pivotY: 0.503 });
  });
});

describe("solveTwoBoneIK", () => {
  it("reaches reachable targets accurately with bone 0deg pointing +Y", () => {
    const parentPos = { x: 10, y: 20 };
    const upperLen = 60;
    const lowerLen = 45;
    const grandparentWorldRot = 15;
    const targetPos = { x: 75, y: 65 };

    const res = solveTwoBoneIK(
      parentPos,
      { x: 10, y: 80 },
      targetPos,
      upperLen,
      lowerLen,
      0,
      -30,
      grandparentWorldRot,
    );

    expect(res.childLocalRot).toBeLessThan(0); // preserves negative bend sign
    const fk = forwardKinematicsTip(
      parentPos,
      upperLen,
      lowerLen,
      grandparentWorldRot,
      res.parentLocalRot,
      res.childLocalRot,
    );
    expect(fk.tip.x).toBeCloseTo(targetPos.x, 4);
    expect(fk.tip.y).toBeCloseTo(targetPos.y, 4);
  });

  it("preserves positive vs negative elbow/knee bend direction", () => {
    const parentPos = { x: 0, y: 0 };
    const childPos = { x: 0, y: 50 };
    const targetPos = { x: 0, y: 70 };

    const posBend = solveTwoBoneIK(
      parentPos,
      childPos,
      targetPos,
      50,
      50,
      0,
      25,
      0,
    );
    expect(posBend.childLocalRot).toBeGreaterThan(0);
    const fkPos = forwardKinematicsTip(
      parentPos,
      50,
      50,
      0,
      posBend.parentLocalRot,
      posBend.childLocalRot,
    );
    expect(fkPos.tip.x).toBeCloseTo(targetPos.x, 4);
    expect(fkPos.tip.y).toBeCloseTo(targetPos.y, 4);

    const negBend = solveTwoBoneIK(
      parentPos,
      childPos,
      targetPos,
      50,
      50,
      0,
      -25,
      0,
    );
    expect(negBend.childLocalRot).toBeLessThan(0);
    const fkNeg = forwardKinematicsTip(
      parentPos,
      50,
      50,
      0,
      negBend.parentLocalRot,
      negBend.childLocalRot,
    );
    expect(fkNeg.tip.x).toBeCloseTo(targetPos.x, 4);
    expect(fkNeg.tip.y).toBeCloseTo(targetPos.y, 4);
  });

  it("points straight toward unreachable distant targets (right = -90deg, left = +90deg)", () => {
    const resRight = solveTwoBoneIK(
      { x: 0, y: 0 },
      { x: 50, y: 0 },
      { x: 200, y: 0 },
      50,
      50,
      -90,
      -10,
      0,
    );
    expect(resRight.parentLocalRot).toBeCloseTo(-90, 5);
    expect(resRight.childLocalRot).toBeCloseTo(0, 5);

    const resLeft = solveTwoBoneIK(
      { x: 0, y: 0 },
      { x: -50, y: 0 },
      { x: -200, y: 0 },
      50,
      50,
      90,
      10,
      0,
    );
    expect(resLeft.parentLocalRot).toBeCloseTo(90, 5);
    expect(resLeft.childLocalRot).toBeCloseTo(0, 5);
  });

  it("folds cleanly when target is closer than |upperLen - lowerLen|", () => {
    const res = solveTwoBoneIK(
      { x: 0, y: 0 },
      { x: 0, y: 70 },
      { x: 5, y: 0 },
      70,
      30,
      0,
      -40,
      0,
    );
    const fk = forwardKinematicsTip(
      { x: 0, y: 0 },
      70,
      30,
      0,
      res.parentLocalRot,
      res.childLocalRot,
    );
    // Closest reachable distance along +X is 70 - 30 = 40
    expect(fk.tip.x).toBeCloseTo(40, 4);
    expect(fk.tip.y).toBeCloseTo(0, 4);
    expect(Math.abs(normalizeDeg(res.childLocalRot))).toBeCloseTo(180, 4);
  });

  it("falls back to pointing parent bone when lowerLen is 0", () => {
    const res = solveTwoBoneIK(
      { x: 0, y: 0 },
      { x: 0, y: 50 },
      { x: 50, y: 50 },
      50,
      0,
      0,
      15,
      10,
    );
    // Target angle is 45 deg from +X -> bone world rot = 45 - 90 = -45 deg -> local = -55 deg
    expect(res.parentLocalRot).toBeCloseTo(-55, 5);
    expect(res.childLocalRot).toBeCloseTo(15, 5);
  });
});
