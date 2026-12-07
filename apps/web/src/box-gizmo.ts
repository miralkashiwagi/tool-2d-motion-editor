export type BoxHandle = "move" | "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

export interface ScreenRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
  cx: number;
  cy: number;
  width: number;
  height: number;
}

export interface BoxTransformParams {
  originX: number;
  originY: number;
  zoom: number;
  dir: 1 | -1;
  wbX: number;
  wbY: number;
  wbSx: number;
  wbSy: number;
}

export const MIN_BOX_SIZE = 4;

/** Compute the screen-space bounding rectangle for a collision box. */
export function getBoxScreenRect(
  box: { x: number; y: number; w: number; h: number },
  params: BoxTransformParams,
): ScreenRect {
  const scaleX = Math.abs(params.wbSx || 1);
  const scaleY = Math.abs(params.wbSy || 1);
  const cx = params.originX + (params.wbX + box.x) * params.dir * params.zoom;
  const cy = params.originY - (params.wbY + box.y) * params.zoom;
  const width = box.w * scaleX * params.zoom;
  const height = box.h * scaleY * params.zoom;
  const left = cx - width / 2;
  const right = cx + width / 2;
  const top = cy - height / 2;
  const bottom = cy + height / 2;
  return { left, right, top, bottom, cx, cy, width, height };
}

/** Return the 8 resize handle positions in screen coordinates for a ScreenRect. */
export function getBoxHandlePoints(
  rect: ScreenRect,
): Array<{ handle: Exclude<BoxHandle, "move">; x: number; y: number }> {
  return [
    { handle: "nw", x: rect.left, y: rect.top },
    { handle: "n", x: rect.cx, y: rect.top },
    { handle: "ne", x: rect.right, y: rect.top },
    { handle: "e", x: rect.right, y: rect.cy },
    { handle: "se", x: rect.right, y: rect.bottom },
    { handle: "s", x: rect.cx, y: rect.bottom },
    { handle: "sw", x: rect.left, y: rect.bottom },
    { handle: "w", x: rect.left, y: rect.cy },
  ];
}

/** Hit-test the 8 resize handles, returning the closest within handleRadius px. */
export function hitTestBoxHandle(
  sx: number,
  sy: number,
  rect: ScreenRect,
  handleRadius = 9,
): Exclude<BoxHandle, "move"> | null {
  let bestHandle: Exclude<BoxHandle, "move"> | null = null;
  let bestDist = handleRadius;
  for (const pt of getBoxHandlePoints(rect)) {
    const dist = Math.hypot(sx - pt.x, sy - pt.y);
    if (dist <= bestDist) {
      bestDist = dist;
      bestHandle = pt.handle;
    }
  }
  return bestHandle;
}

/** Check whether a screen point lies inside a ScreenRect (with optional padding). */
export function isPointInRect(
  sx: number,
  sy: number,
  rect: ScreenRect,
  padding = 2,
): boolean {
  return (
    sx >= rect.left - padding &&
    sx <= rect.right + padding &&
    sy >= rect.top - padding &&
    sy <= rect.bottom + padding
  );
}

/** Map a box gizmo handle to its CSS cursor name. */
export function getCursorForBoxHandle(handle: BoxHandle | null): string {
  switch (handle) {
    case "move":
      return "move";
    case "nw":
    case "se":
      return "nwse-resize";
    case "ne":
    case "sw":
      return "nesw-resize";
    case "n":
    case "s":
      return "ns-resize";
    case "e":
    case "w":
      return "ew-resize";
    default:
      return "";
  }
}

/** Compute updated box coordinates & dimensions from a screen-space drag delta. */
export function computeBoxDragResult(
  handle: BoxHandle,
  startBox: { x: number; y: number; w: number; h: number },
  dxScreen: number,
  dyScreen: number,
  params: BoxTransformParams,
): { x: number; y: number; w: number; h: number } {
  if (handle === "move") {
    return {
      x: Math.round(startBox.x + (dxScreen / params.zoom) * params.dir),
      y: Math.round(startBox.y - dyScreen / params.zoom),
      w: startBox.w,
      h: startBox.h,
    };
  }

  const startRect = getBoxScreenRect(startBox, params);
  const scaleX = Math.abs(params.wbSx || 1);
  const scaleY = Math.abs(params.wbSy || 1);
  const minScreenW = MIN_BOX_SIZE * scaleX * params.zoom;
  const minScreenH = MIN_BOX_SIZE * scaleY * params.zoom;

  let left = startRect.left;
  let right = startRect.right;
  let top = startRect.top;
  let bottom = startRect.bottom;

  if (handle.includes("w")) {
    left = Math.min(startRect.left + dxScreen, startRect.right - minScreenW);
  }
  if (handle.includes("e")) {
    right = Math.max(startRect.right + dxScreen, startRect.left + minScreenW);
  }
  if (handle.includes("n")) {
    top = Math.min(startRect.top + dyScreen, startRect.bottom - minScreenH);
  }
  if (handle.includes("s")) {
    bottom = Math.max(startRect.bottom + dyScreen, startRect.top + minScreenH);
  }

  const nextCx = (left + right) / 2;
  const nextCy = (top + bottom) / 2;
  const nextW = right - left;
  const nextH = bottom - top;

  return {
    x: Math.round(((nextCx - params.originX) / params.zoom) * params.dir - params.wbX),
    y: Math.round(-((nextCy - params.originY) / params.zoom) - params.wbY),
    w: Math.max(MIN_BOX_SIZE, Math.round(nextW / (scaleX * params.zoom))),
    h: Math.max(MIN_BOX_SIZE, Math.round(nextH / (scaleY * params.zoom))),
  };
}
