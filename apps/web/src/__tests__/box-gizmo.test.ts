import { describe, expect, it } from "vitest";
import {
  computeBoxDragResult,
  getBoxHandlePoints,
  getBoxScreenRect,
  getCursorForBoxHandle,
  hitTestBoxHandle,
  isPointInRect,
  MIN_BOX_SIZE,
  type BoxHandle,
  type BoxTransformParams,
} from "../box-gizmo";

const rightParams: BoxTransformParams = {
  originX: 300,
  originY: 400,
  zoom: 2,
  dir: 1,
  wbX: 10,
  wbY: 20,
  wbSx: 1.5,
  wbSy: 0.5,
};

const leftParams: BoxTransformParams = {
  originX: 300,
  originY: 400,
  zoom: 2,
  dir: -1,
  wbX: 10,
  wbY: 20,
  wbSx: -1.5,
  wbSy: 0.5,
};

describe("getBoxScreenRect", () => {
  it("computes screen rect for right-facing (dir: 1) with zoom and bone scale", () => {
    const rect = getBoxScreenRect({ x: 30, y: 40, w: 20, h: 60 }, rightParams);
    // cx = 300 + (10 + 30) * 1 * 2 = 380
    // cy = 400 - (20 + 40) * 2 = 280
    // width = 20 * 1.5 * 2 = 60
    // height = 60 * 0.5 * 2 = 60
    expect(rect).toEqual({
      cx: 380,
      cy: 280,
      width: 60,
      height: 60,
      left: 350,
      right: 410,
      top: 250,
      bottom: 310,
    });
  });

  it("computes screen rect for left-facing (dir: -1) with negative scale", () => {
    const rect = getBoxScreenRect({ x: 30, y: 40, w: 20, h: 60 }, leftParams);
    // cx = 300 + (10 + 30) * (-1) * 2 = 220
    // cy = 400 - (20 + 40) * 2 = 280
    // width = 20 * |-1.5| * 2 = 60
    // height = 60 * 0.5 * 2 = 60
    expect(rect).toEqual({
      cx: 220,
      cy: 280,
      width: 60,
      height: 60,
      left: 190,
      right: 250,
      top: 250,
      bottom: 310,
    });
  });
});

describe("hitTestBoxHandle & isPointInRect", () => {
  const rect = getBoxScreenRect(
    { x: 0, y: 0, w: 100, h: 80 },
    {
      originX: 200,
      originY: 200,
      zoom: 1,
      dir: 1,
      wbX: 0,
      wbY: 0,
      wbSx: 1,
      wbSy: 1,
    },
  );
  // left: 150, right: 250, top: 160, bottom: 240, cx: 200, cy: 200

  it("detects all 8 handles within handleRadius and selects the closest", () => {
    const points = getBoxHandlePoints(rect);
    expect(points).toHaveLength(8);
    for (const pt of points) {
      expect(hitTestBoxHandle(pt.x + 3, pt.y - 4, rect)).toBe(pt.handle);
    }
    expect(hitTestBoxHandle(200, 200, rect)).toBeNull();
    expect(hitTestBoxHandle(150 - 10, 160, rect, 9)).toBeNull();
  });

  it("checks point containment with padding", () => {
    expect(isPointInRect(200, 200, rect)).toBe(true);
    expect(isPointInRect(148, 160, rect, 2)).toBe(true);
    expect(isPointInRect(147, 160, rect, 2)).toBe(false);
    expect(isPointInRect(253, 200, rect, 2)).toBe(false);
  });

  it("maps handles to expected CSS cursors", () => {
    expect(getCursorForBoxHandle("move")).toBe("move");
    expect(getCursorForBoxHandle("nw")).toBe("nwse-resize");
    expect(getCursorForBoxHandle("se")).toBe("nwse-resize");
    expect(getCursorForBoxHandle("ne")).toBe("nesw-resize");
    expect(getCursorForBoxHandle("sw")).toBe("nesw-resize");
    expect(getCursorForBoxHandle("n")).toBe("ns-resize");
    expect(getCursorForBoxHandle("s")).toBe("ns-resize");
    expect(getCursorForBoxHandle("e")).toBe("ew-resize");
    expect(getCursorForBoxHandle("w")).toBe("ew-resize");
    expect(getCursorForBoxHandle(null)).toBe("");
  });
});

describe("computeBoxDragResult", () => {
  it("moves box in world space for dir: 1 and dir: -1", () => {
    const startBox = { x: 20, y: 30, w: 50, h: 40 };
    // dxScreen = +20, dyScreen = -10 at zoom=2 -> dxWorld=+10, dyWorld=+5
    expect(
      computeBoxDragResult("move", startBox, 20, -10, rightParams),
    ).toEqual({
      x: 30,
      y: 35,
      w: 50,
      h: 40,
    });

    // For dir: -1, dxScreen = +20 moves left in character-facing local X (-10)
    expect(
      computeBoxDragResult("move", startBox, 20, -10, leftParams),
    ).toEqual({
      x: 10,
      y: 35,
      w: 50,
      h: 40,
    });
  });

  it("resizes from each of the 8 handles while keeping the opposite edge anchored", () => {
    const params: BoxTransformParams = {
      originX: 300,
      originY: 300,
      zoom: 2,
      dir: 1,
      wbX: 0,
      wbY: 0,
      wbSx: 1,
      wbSy: 1,
    };
    const startBox = { x: 0, y: 0, w: 40, h: 30 };
    const startRect = getBoxScreenRect(startBox, params);

    const cases: Array<{
      handle: Exclude<BoxHandle, "move">;
      dx: number;
      dy: number;
      anchorCheck: (nextRect: ReturnType<typeof getBoxScreenRect>) => void;
    }> = [
      {
        handle: "nw",
        dx: -20,
        dy: -12,
        anchorCheck: (r) => {
          expect(r.right).toBeCloseTo(startRect.right);
          expect(r.bottom).toBeCloseTo(startRect.bottom);
          expect(r.left).toBeCloseTo(startRect.left - 20);
          expect(r.top).toBeCloseTo(startRect.top - 12);
        },
      },
      {
        handle: "ne",
        dx: 20,
        dy: -12,
        anchorCheck: (r) => {
          expect(r.left).toBeCloseTo(startRect.left);
          expect(r.bottom).toBeCloseTo(startRect.bottom);
          expect(r.right).toBeCloseTo(startRect.right + 20);
          expect(r.top).toBeCloseTo(startRect.top - 12);
        },
      },
      {
        handle: "se",
        dx: 20,
        dy: 12,
        anchorCheck: (r) => {
          expect(r.left).toBeCloseTo(startRect.left);
          expect(r.top).toBeCloseTo(startRect.top);
          expect(r.right).toBeCloseTo(startRect.right + 20);
          expect(r.bottom).toBeCloseTo(startRect.bottom + 12);
        },
      },
      {
        handle: "sw",
        dx: -20,
        dy: 12,
        anchorCheck: (r) => {
          expect(r.right).toBeCloseTo(startRect.right);
          expect(r.top).toBeCloseTo(startRect.top);
          expect(r.left).toBeCloseTo(startRect.left - 20);
          expect(r.bottom).toBeCloseTo(startRect.bottom + 12);
        },
      },
      {
        handle: "n",
        dx: 99,
        dy: -16,
        anchorCheck: (r) => {
          expect(r.left).toBeCloseTo(startRect.left);
          expect(r.right).toBeCloseTo(startRect.right);
          expect(r.bottom).toBeCloseTo(startRect.bottom);
          expect(r.top).toBeCloseTo(startRect.top - 16);
        },
      },
      {
        handle: "s",
        dx: 99,
        dy: 16,
        anchorCheck: (r) => {
          expect(r.left).toBeCloseTo(startRect.left);
          expect(r.right).toBeCloseTo(startRect.right);
          expect(r.top).toBeCloseTo(startRect.top);
          expect(r.bottom).toBeCloseTo(startRect.bottom + 16);
        },
      },
      {
        handle: "e",
        dx: 24,
        dy: 99,
        anchorCheck: (r) => {
          expect(r.left).toBeCloseTo(startRect.left);
          expect(r.top).toBeCloseTo(startRect.top);
          expect(r.bottom).toBeCloseTo(startRect.bottom);
          expect(r.right).toBeCloseTo(startRect.right + 24);
        },
      },
      {
        handle: "w",
        dx: -24,
        dy: 99,
        anchorCheck: (r) => {
          expect(r.right).toBeCloseTo(startRect.right);
          expect(r.top).toBeCloseTo(startRect.top);
          expect(r.bottom).toBeCloseTo(startRect.bottom);
          expect(r.left).toBeCloseTo(startRect.left - 24);
        },
      },
    ];

    for (const c of cases) {
      const next = computeBoxDragResult(c.handle, startBox, c.dx, c.dy, params);
      const nextRect = getBoxScreenRect(next, params);
      c.anchorCheck(nextRect);
    }
  });

  it("resizes correctly when facing left (dir: -1) with bone scale", () => {
    const startBox = { x: 20, y: 10, w: 40, h: 40 };
    const startRect = getBoxScreenRect(startBox, leftParams);
    // scaleX = 1.5, zoom = 2 -> 3 px per world width unit; dx = 12 -> +4 world width, +2 world center shift
    const next = computeBoxDragResult("e", startBox, 12, 0, leftParams);
    expect(next).toEqual({ x: 17, y: 10, w: 44, h: 40 });
    const nextRect = getBoxScreenRect(next, leftParams);
    expect(nextRect.left).toBeCloseTo(startRect.left);
    expect(nextRect.right).toBeCloseTo(startRect.right + 12);
  });

  it("clamps box size to MIN_BOX_SIZE without flipping opposite edge", () => {
    const params: BoxTransformParams = {
      originX: 200,
      originY: 200,
      zoom: 1,
      dir: 1,
      wbX: 0,
      wbY: 0,
      wbSx: 1,
      wbSy: 1,
    };
    const startBox = { x: 0, y: 0, w: 40, h: 40 };
    const startRect = getBoxScreenRect(startBox, params);

    const resNW = computeBoxDragResult("nw", startBox, 200, 200, params);
    expect(resNW.w).toBe(MIN_BOX_SIZE);
    expect(resNW.h).toBe(MIN_BOX_SIZE);
    const rectNW = getBoxScreenRect(resNW, params);
    expect(rectNW.right).toBe(startRect.right);
    expect(rectNW.bottom).toBe(startRect.bottom);

    const resSE = computeBoxDragResult("se", startBox, -200, -200, params);
    expect(resSE.w).toBe(MIN_BOX_SIZE);
    expect(resSE.h).toBe(MIN_BOX_SIZE);
    const rectSE = getBoxScreenRect(resSE, params);
    expect(rectSE.left).toBe(startRect.left);
    expect(rectSE.top).toBe(startRect.top);
  });
});
