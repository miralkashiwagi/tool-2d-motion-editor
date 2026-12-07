export interface WorldTransform2D {
  rot: number;
  sx: number;
  sy: number;
}

export interface Point2D {
  x: number;
  y: number;
}

const MIN_SCALE = 1e-4;

function clampNonZeroScale(value: number, fallback = 1): number {
  const finite = Number.isFinite(value) ? value : fallback;
  if (Math.abs(finite) < MIN_SCALE) {
    return finite < 0 ? -MIN_SCALE : MIN_SCALE;
  }
  return finite;
}

/** Normalize an angle in degrees into [-180, 180). */
export function normalizeDeg(deg: number): number {
  const normalized = (((deg + 180) % 360) + 360) % 360 - 180;
  return Object.is(normalized, -0) ? 0 : normalized;
}

/**
 * Convert a world-space drag delta (Y-up, screen X direction before facing flip)
 * into a local (dx, dy) delta in the parent bone's coordinate space.
 */
export function worldDeltaToParentLocalDelta(
  dxWorld: number,
  dyWorld: number,
  parentWorld: WorldTransform2D | null | undefined,
  dir: number,
): { dx: number; dy: number } {
  const facingSign = dir < 0 ? -1 : 1;
  const dWx = dxWorld * facingSign;
  const dWy = dyWorld;

  if (!parentWorld) {
    return { dx: dWx, dy: dWy };
  }

  const rad = (parentWorld.rot * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const ux = dWx * cos + dWy * sin;
  const uy = -dWx * sin + dWy * cos;

  const safeSx = clampNonZeroScale(parentWorld.sx);
  const safeSy = clampNonZeroScale(parentWorld.sy);

  return {
    dx: ux / safeSx,
    dy: uy / safeSy,
  };
}

/**
 * Convert a screen-space drag of a part image into updated normalized pivotX/pivotY
 * so the part image follows the cursor while the bone joint stays fixed.
 */
export function computePivotFromScreenDrag(
  startPivotX: number,
  startPivotY: number,
  dxScreen: number,
  dyScreen: number,
  partW: number,
  partH: number,
  zoom: number,
  boneWorld: WorldTransform2D,
  dir: number,
): { pivotX: number; pivotY: number } {
  const facingSign = dir < 0 ? -1 : 1;
  const safeZoom = clampNonZeroScale(zoom);
  const safeW = Math.max(MIN_SCALE, Math.abs(partW));
  const safeH = Math.max(MIN_SCALE, Math.abs(partH));

  // Matches viewport.ts getSlotTransformInfo(): angleRad = (-wb.rot * dir * PI) / 180
  const angleRad = (-boneWorld.rot * facingSign * Math.PI) / 180;
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);
  const rx = dxScreen * cos + dyScreen * sin;
  const ry = -dxScreen * sin + dyScreen * cos;

  const scaleX = clampNonZeroScale(boneWorld.sx) * facingSign * safeZoom;
  const scaleY = clampNonZeroScale(boneWorld.sy) * safeZoom;

  const dlx = rx / scaleX;
  const dly = ry / scaleY;

  const clampAndRound = (v: number): number => {
    const clamped = Math.max(-1, Math.min(2, v));
    const rounded = Math.round(clamped * 1000) / 1000;
    return Object.is(rounded, -0) ? 0 : rounded;
  };

  return {
    pivotX: clampAndRound(startPivotX - dlx / safeW),
    pivotY: clampAndRound(startPivotY - dly / safeH),
  };
}

/**
 * Analytic 2-bone IK solver matching the editor's Y-up bone angle convention
 * (0 deg points +Y, positive deg rotates counter-clockwise).
 * Preserves the current bend direction (sign of childLocalRot) to prevent flipping.
 */
export function solveTwoBoneIK(
  parentPos: Point2D,
  childPos: Point2D,
  targetPos: Point2D,
  upperLen: number,
  lowerLen: number,
  currentParentWorldRot: number,
  currentChildLocalRot: number,
  grandparentWorldRot: number,
): { parentLocalRot: number; childLocalRot: number } {
  const L1 = Math.max(MIN_SCALE, upperLen);
  const L2 = Math.max(0, lowerLen);

  const dx = targetPos.x - parentPos.x;
  const dy = targetPos.y - parentPos.y;
  const rawDist = Math.hypot(dx, dy);
  const targetAngleRad =
    rawDist > 1e-6
      ? Math.atan2(dy, dx)
      : ((currentParentWorldRot + 90) * Math.PI) / 180;

  if (L2 < MIN_SCALE) {
    const parentWorldRotDeg = (targetAngleRad * 180) / Math.PI - 90;
    return {
      parentLocalRot: normalizeDeg(parentWorldRotDeg - grandparentWorldRot),
      childLocalRot: normalizeDeg(currentChildLocalRot),
    };
  }

  const normChild = normalizeDeg(currentChildLocalRot);
  let bendSign: 1 | -1 = 1;
  if (Math.abs(normChild) > 1e-3) {
    bendSign = normChild >= 0 ? 1 : -1;
  } else {
    const vx = childPos.x - parentPos.x;
    const vy = childPos.y - parentPos.y;
    const cross = vx * dy - vy * dx;
    if (Math.abs(cross) > 1e-4) {
      bendSign = cross > 0 ? 1 : -1;
    }
  }

  const minDist = Math.abs(L1 - L2);
  const maxDist = L1 + L2;
  const d = Math.max(minDist, Math.min(maxDist, rawDist));

  if (d < 1e-6) {
    return {
      parentLocalRot: normalizeDeg(currentParentWorldRot - grandparentWorldRot),
      childLocalRot: normalizeDeg(bendSign * 180),
    };
  }

  const cosAlpha = Math.max(
    -1,
    Math.min(1, (L1 * L1 + d * d - L2 * L2) / (2 * L1 * d)),
  );
  const alpha = Math.acos(cosAlpha);

  const cosBeta = Math.max(
    -1,
    Math.min(1, (d * d - L1 * L1 - L2 * L2) / (2 * L1 * L2)),
  );
  const beta = Math.acos(cosBeta);

  const theta1 = targetAngleRad - bendSign * alpha;
  const parentWorldRotDeg = (theta1 * 180) / Math.PI - 90;
  const childLocalRotDeg = (bendSign * beta * 180) / Math.PI;

  return {
    parentLocalRot: normalizeDeg(parentWorldRotDeg - grandparentWorldRot),
    childLocalRot: normalizeDeg(childLocalRotDeg),
  };
}
