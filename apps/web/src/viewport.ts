import {
  computeWorldBones,
  createEmptyAnimation,
  evalBoxesAtFrame,
  getSortedSlotsAtFrame,
  sampleMeshTrack,
  type ActiveBoxEvaluation,
  type AnimationSpec,
  type BoneSpec,
  type CharacterSpec,
  type EaseType,
  type MeshVertexOffset,
  type PartSpec,
  type SlotSpec,
  type TransformTRS,
  type WorldBoneTransform,
} from "@motion-editor/shared";
import {
  computePivotFromScreenDrag,
  normalizeDeg,
  solveTwoBoneIK,
  worldDeltaToParentLocalDelta,
} from "./bone-ik";
import {
  computeBoxDragResult,
  getBoxScreenRect,
  getCursorForBoxHandle,
  hitTestBoxHandle,
  isPointInRect,
  type BoxHandle,
  type BoxTransformParams,
  type ScreenRect,
} from "./box-gizmo";
import {
  captureHistorySnapshot,
  getAnim,
  getChar,
  getPartImage,
  getState,
  isBoneAiEdited,
  notify,
  pushHistory,
  saveToLocalStorage,
  setPausedAtFrame,
  upsertBoneKeyAtFrame,
  upsertBoxKeyAtFrame,
  upsertMeshVertexAtFrame,
  type HistorySnapshot,
} from "./store";

interface Point2D {
  x: number;
  y: number;
}

interface MeshVertex extends Point2D {
  u: number;
  v: number;
}

interface SlotTransformInfo {
  part: PartSpec;
  wb: WorldBoneTransform;
  dir: 1 | -1;
  w: number;
  h: number;
  px: number;
  py: number;
  cols: number;
  rows: number;
  localToScreen: (lx: number, ly: number) => Point2D;
  screenToLocal: (sx: number, sy: number) => Point2D;
  getBaseLocal: (col: number, row: number) => Point2D;
}

type DragState =
  | {
      type: "mesh";
      slotId: string;
      c: number;
      r: number;
      beforeSnapshot: HistorySnapshot;
      mutated: boolean;
    }
  | {
      type: "bone";
      bone: BoneSpec;
      jx: number;
      jy: number;
      dir: 1 | -1;
      downSx: number;
      downSy: number;
      overlappingBoneIds: string[];
      wasAlreadySelected: boolean;
      beforeSnapshot: HistorySnapshot;
      mutated: boolean;
    }
  | {
      type: "boneMove";
      bone: BoneSpec;
      startSx: number;
      startSy: number;
      startLocalX: number;
      startLocalY: number;
      parentWorld: { rot: number; sx: number; sy: number } | null;
      dir: 1 | -1;
      downSx: number;
      downSy: number;
      overlappingBoneIds: string[];
      wasAlreadySelected: boolean;
      beforeSnapshot: HistorySnapshot;
      mutated: boolean;
    }
  | {
      type: "ik";
      bone: BoneSpec;
      parentBone: BoneSpec;
      upperLen: number;
      lowerLen: number;
      offsetDeg: number;
      bendSign: 1 | -1;
      grabOffsetWorld: Point2D;
      dir: 1 | -1;
      downSx: number;
      downSy: number;
      overlappingBoneIds: string[];
      wasAlreadySelected: boolean;
      beforeSnapshot: HistorySnapshot;
      mutated: boolean;
    }
  | {
      type: "pivot";
      partId: string;
      startSx: number;
      startSy: number;
      startPivotX: number;
      startPivotY: number;
      partW: number;
      partH: number;
      boneWorld: { rot: number; sx: number; sy: number };
      dir: 1 | -1;
      beforeSnapshot: HistorySnapshot;
      mutated: boolean;
    }
  | {
      type: "box";
      boxId: string;
      handle: BoxHandle;
      startSx: number;
      startSy: number;
      startBox: { x: number; y: number; w: number; h: number };
      params: BoxTransformParams;
      beforeSnapshot: HistorySnapshot;
      mutated: boolean;
    }
  | {
      type: "pan";
      panX: number;
      panY: number;
      clientX: number;
      clientY: number;
    };

let canvasEl: HTMLCanvasElement | null = null;
let ctx2d: CanvasRenderingContext2D | null = null;
let hudBadgeEl: HTMLElement | null = null;
let dragState: DragState | null = null;

const SETUP_EMPTY_ANIM: AnimationSpec = createEmptyAnimation(36, false);

function getEffectiveEvalTarget(anim: AnimationSpec | null): {
  evalAnim: AnimationSpec;
  evalFrame: number;
  isSetup: boolean;
} {
  const state = getState();
  const isSetup = state.editPoseMode === "setup";
  if (isSetup || !anim) {
    return { evalAnim: SETUP_EMPTY_ANIM, evalFrame: 0, isSetup };
  }
  return { evalAnim: anim, evalFrame: state.frame, isSetup: false };
}

function getBoneTipWorld(
  wb: WorldBoneTransform,
  length: number,
): Point2D {
  const rad = (wb.rot * Math.PI) / 180;
  const scaledLen = length * (wb.sy || 1);
  return {
    x: wb.x - scaledLen * Math.sin(rad),
    y: wb.y + scaledLen * Math.cos(rad),
  };
}

function applyBoneTransform(
  anim: AnimationSpec | null,
  bone: BoneSpec,
  frame: number,
  patch: Partial<TransformTRS>,
  baseLocal: TransformTRS,
  ease?: EaseType,
): void {
  if (getState().editPoseMode === "setup") {
    bone.bindPose = {
      x: patch.x ?? bone.bindPose?.x ?? 0,
      y: patch.y ?? bone.bindPose?.y ?? 0,
      rot: patch.rot ?? bone.bindPose?.rot ?? 0,
      sx: patch.sx ?? bone.bindPose?.sx ?? 1,
      sy: patch.sy ?? bone.bindPose?.sy ?? 1,
    };
    return;
  }
  if (!anim) return;
  upsertBoneKeyAtFrame(anim, bone.id, frame, {
    x: patch.x ?? baseLocal.x ?? 0,
    y: patch.y ?? baseLocal.y ?? 0,
    rot: patch.rot ?? baseLocal.rot ?? 0,
    sx: patch.sx ?? baseLocal.sx ?? 1,
    sy: patch.sy ?? baseLocal.sy ?? 1,
    ease: ease ?? "cubic-out",
  });
}

function getOrigin(rect: DOMRect): Point2D {
  const state = getState();
  return {
    x: rect.width * 0.5 + state.pan.x,
    y: rect.height * 0.72 + state.pan.y,
  };
}

function getSlotTransformInfo(
  ch: CharacterSpec,
  anim: AnimationSpec,
  frame: number,
  slot: SlotSpec,
): SlotTransformInfo | null {
  if (!canvasEl?.parentElement) return null;
  const part = ch.parts[slot.partId];
  const { world, dir } = computeWorldBones(ch, anim, frame);
  const wb = world.get(slot.boneId);
  if (!part || !wb) return null;

  const state = getState();
  const rect = canvasEl.parentElement.getBoundingClientRect();
  const origin = getOrigin(rect);

  const tx = origin.x + wb.x * dir * state.zoom;
  const ty = origin.y - wb.y * state.zoom;
  const angleRad = (-wb.rot * dir * Math.PI) / 180;
  const scaleX = wb.sx * dir * state.zoom;
  const scaleY = wb.sy * state.zoom;

  const w = part.w || 60;
  const h = part.h || 80;
  const px = (part.pivotX ?? 0.5) * w;
  const py = (part.pivotY ?? 0.5) * h;
  const cols = Math.max(2, part.meshCols || 4);
  const rows = Math.max(2, part.meshRows || 4);

  const localToScreen = (lx: number, ly: number): Point2D => {
    const sxLocal = lx * scaleX;
    const syLocal = ly * scaleY;
    const cos = Math.cos(angleRad);
    const sin = Math.sin(angleRad);
    return {
      x: tx + sxLocal * cos - syLocal * sin,
      y: ty + sxLocal * sin + syLocal * cos,
    };
  };

  const screenToLocal = (pxScreen: number, pyScreen: number): Point2D => {
    const dx0 = pxScreen - tx;
    const dy0 = pyScreen - ty;
    const cos = Math.cos(-angleRad);
    const sin = Math.sin(-angleRad);
    const rx = dx0 * cos - dy0 * sin;
    const ry = dx0 * sin + dy0 * cos;
    const safeSx =
      Math.abs(scaleX) < 1e-4 ? (scaleX < 0 ? -1e-4 : 1e-4) : scaleX;
    const safeSy =
      Math.abs(scaleY) < 1e-4 ? (scaleY < 0 ? -1e-4 : 1e-4) : scaleY;
    return {
      x: rx / safeSx,
      y: ry / safeSy,
    };
  };

  const getBaseLocal = (col: number, row: number): Point2D => ({
    x: (col / (cols - 1)) * w - px,
    y: (row / (rows - 1)) * h - py,
  });

  return {
    part,
    wb,
    dir,
    w,
    h,
    px,
    py,
    cols,
    rows,
    localToScreen,
    screenToLocal,
    getBaseLocal,
  };
}

function drawTexturedTriangle(
  c2d: CanvasRenderingContext2D,
  img: HTMLImageElement,
  p0: MeshVertex,
  p1: MeshVertex,
  p2: MeshVertex,
): void {
  const iw = img.naturalWidth;
  const ih = img.naturalHeight;
  if (!iw || !ih) return;

  const x0 = p0.x;
  const y0 = p0.y;
  const u0 = p0.u * iw;
  const v0 = p0.v * ih;
  const x1 = p1.x;
  const y1 = p1.y;
  const u1 = p1.u * iw;
  const v1 = p1.v * ih;
  const x2 = p2.x;
  const y2 = p2.y;
  const u2 = p2.u * iw;
  const v2 = p2.v * ih;

  const denom = u0 * (v1 - v2) + u1 * (v2 - v0) + u2 * (v0 - v1);
  if (Math.abs(denom) < 1e-5) return;

  const m11 = (x0 * (v1 - v2) + x1 * (v2 - v0) + x2 * (v0 - v1)) / denom;
  const m12 = (y0 * (v1 - v2) + y1 * (v2 - v0) + y2 * (v0 - v1)) / denom;
  const m21 = (x0 * (u2 - u1) + x1 * (u0 - u2) + x2 * (u1 - u0)) / denom;
  const m22 = (y0 * (u2 - u1) + y1 * (u0 - u2) + y2 * (u1 - u0)) / denom;
  const dx =
    (x0 * (u1 * v2 - u2 * v1) +
      x1 * (u2 * v0 - u0 * v2) +
      x2 * (u0 * v1 - u1 * v0)) /
    denom;
  const dy =
    (y0 * (u1 * v2 - u2 * v1) +
      y1 * (u2 * v0 - u0 * v2) +
      y2 * (u0 * v1 - u1 * v0)) /
    denom;

  c2d.save();
  c2d.beginPath();
  c2d.moveTo(x0, y0);
  c2d.lineTo(x1, y1);
  c2d.lineTo(x2, y2);
  c2d.closePath();
  c2d.clip();
  c2d.transform(m11, m12, m21, m22, dx, dy);
  c2d.drawImage(img, 0, 0);
  c2d.restore();
}

function drawPartWithMesh(
  c2d: CanvasRenderingContext2D,
  chId: string,
  part: PartSpec,
  slot: SlotSpec,
  meshOffsets: MeshVertexOffset[],
  alpha: number,
  drawGridHandles: boolean,
): void {
  const state = getState();
  const w = part.w || 60;
  const h = part.h || 80;
  const px = (part.pivotX ?? 0.5) * w;
  const py = (part.pivotY ?? 0.5) * h;
  const cols = Math.max(2, part.meshCols || 4);
  const rows = Math.max(2, part.meshRows || 4);

  const offsetMap = new Map<string, MeshVertexOffset>();
  for (const offset of meshOffsets) {
    offsetMap.set(`${offset.c}_${offset.r}`, offset);
  }

  const getVert = (col: number, row: number): MeshVertex => {
    const hit = offsetMap.get(`${col}_${row}`);
    const dx = hit ? hit.dx : 0;
    const dy = hit ? hit.dy : 0;
    const bx = (col / (cols - 1)) * w - px;
    const by = (row / (rows - 1)) * h - py;
    return {
      x: bx + dx,
      y: by + dy,
      u: col / (cols - 1),
      v: row / (rows - 1),
    };
  };

  c2d.save();
  c2d.globalAlpha = alpha;

  const img = getPartImage(chId, part.id);
  if (img && img.complete && img.naturalWidth > 0) {
    for (let r = 0; r < rows - 1; r++) {
      for (let c = 0; c < cols - 1; c++) {
        const p00 = getVert(c, r);
        const p10 = getVert(c + 1, r);
        const p01 = getVert(c, r + 1);
        const p11 = getVert(c + 1, r + 1);
        drawTexturedTriangle(c2d, img, p00, p10, p11);
        drawTexturedTriangle(c2d, img, p00, p11, p01);
      }
    }
  } else {
    for (let r = 0; r < rows - 1; r++) {
      for (let c = 0; c < cols - 1; c++) {
        const p00 = getVert(c, r);
        const p10 = getVert(c + 1, r);
        const p11 = getVert(c + 1, r + 1);
        const p01 = getVert(c, r + 1);
        c2d.beginPath();
        c2d.moveTo(p00.x, p00.y);
        c2d.lineTo(p10.x, p10.y);
        c2d.lineTo(p11.x, p11.y);
        c2d.lineTo(p01.x, p01.y);
        c2d.closePath();
        c2d.fillStyle = part.color || "#4ea1ff";
        c2d.fill();
        c2d.strokeStyle = "rgba(255,255,255,0.16)";
        c2d.lineWidth = 1;
        c2d.stroke();
      }
    }
  }

  if (drawGridHandles && slot.id === state.selectedSlotId && state.toolMode === "mesh") {
    c2d.strokeStyle = "rgba(56, 189, 248, 0.52)";
    c2d.lineWidth = 1;
    for (let r = 0; r < rows; r++) {
      c2d.beginPath();
      for (let c = 0; c < cols; c++) {
        const pt = getVert(c, r);
        if (c === 0) c2d.moveTo(pt.x, pt.y);
        else c2d.lineTo(pt.x, pt.y);
      }
      c2d.stroke();
    }
    for (let c = 0; c < cols; c++) {
      c2d.beginPath();
      for (let r = 0; r < rows; r++) {
        const pt = getVert(c, r);
        if (r === 0) c2d.moveTo(pt.x, pt.y);
        else c2d.lineTo(pt.x, pt.y);
      }
      c2d.stroke();
    }

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const pt = getVert(c, r);
        const isSel =
          c === state.selectedMeshVertex.c && r === state.selectedMeshVertex.r;
        c2d.beginPath();
        c2d.arc(pt.x, pt.y, isSel ? 5.5 : 3.8, 0, Math.PI * 2);
        c2d.fillStyle = isSel ? "#fbbf24" : "#38bdf8";
        c2d.fill();
        c2d.strokeStyle = "#0b0f17";
        c2d.lineWidth = 1.5;
        c2d.stroke();
      }
    }
  }

  c2d.restore();
}

function renderCharacterPose(
  c2d: CanvasRenderingContext2D,
  ch: CharacterSpec,
  anim: AnimationSpec,
  frame: number,
  alpha: number,
  drawOverlays: boolean,
  zoomScale = getState().zoom,
): void {
  const state = getState();
  const safeZoom = Math.max(0.05, zoomScale);
  const { world, dir } = computeWorldBones(ch, anim, frame);
  const toScreen = (wx: number, wy: number): Point2D => ({
    x: wx * dir,
    y: -wy,
  });

  const sortedSlots = getSortedSlotsAtFrame(ch, anim, frame).filter(
    (s) => s.visible !== false,
  );

  for (const slot of sortedSlots) {
    const part = ch.parts[slot.partId];
    const wb = world.get(slot.boneId);
    if (!part || !wb) continue;
    const pos = toScreen(wb.x, wb.y);
    const meshOffsets = sampleMeshTrack(
      anim.meshTracks?.[slot.id],
      frame,
      part.meshCols || 4,
      part.meshRows || 4,
    );

    c2d.save();
    c2d.translate(pos.x, pos.y);
    c2d.rotate((-wb.rot * dir * Math.PI) / 180);
    c2d.scale(wb.sx * dir, wb.sy);
    drawPartWithMesh(c2d, ch.id, part, slot, meshOffsets, alpha, drawOverlays);
    c2d.restore();
  }

  if (!drawOverlays) return;

  if (state.showBones) {
    for (const b of ch.bones) {
      const wb = world.get(b.id);
      if (!wb) continue;
      const p1 = toScreen(wb.x, wb.y);
      const isSelected = b.id === state.selectedBoneId;
      const aiEdited = isBoneAiEdited(anim, b.id);

      if (b.parentId && world.has(b.parentId)) {
        const wp = world.get(b.parentId)!;
        const p0 = toScreen(wp.x, wp.y);
        c2d.beginPath();
        c2d.moveTo(p0.x, p0.y);
        c2d.lineTo(p1.x, p1.y);
        c2d.strokeStyle = isSelected
          ? "#fbbf24"
          : aiEdited
            ? "#c084fc"
            : "rgba(148, 163, 184, 0.72)";
        c2d.lineWidth = isSelected ? 2.8 : 1.5;
        c2d.stroke();
      }

      if (b.length > 0 && (state.toolMode === "ik" || isSelected)) {
        const tipW = getBoneTipWorld(wb, b.length);
        const pTip = toScreen(tipW.x, tipW.y);
        c2d.save();
        c2d.beginPath();
        c2d.moveTo(p1.x, p1.y);
        c2d.lineTo(pTip.x, pTip.y);
        c2d.strokeStyle = isSelected
          ? "rgba(251, 191, 36, 0.8)"
          : "rgba(56, 189, 248, 0.55)";
        c2d.lineWidth = isSelected ? 1.8 : 1.2;
        c2d.setLineDash([4, 3]);
        c2d.stroke();
        c2d.restore();

        c2d.beginPath();
        c2d.arc(pTip.x, pTip.y, isSelected ? 3.5 : 2.6, 0, Math.PI * 2);
        c2d.fillStyle = isSelected ? "#fbbf24" : "rgba(56, 189, 248, 0.85)";
        c2d.fill();
      }

      if (aiEdited) {
        c2d.beginPath();
        c2d.arc(p1.x, p1.y, isSelected ? 9 : 7, 0, Math.PI * 2);
        c2d.strokeStyle = "rgba(192, 132, 252, 0.8)";
        c2d.lineWidth = 1.5;
        c2d.stroke();
      }

      c2d.beginPath();
      c2d.arc(p1.x, p1.y, isSelected ? 5.5 : 3.8, 0, Math.PI * 2);
      c2d.fillStyle = isSelected ? "#fbbf24" : aiEdited ? "#c084fc" : "#38bdf8";
      c2d.fill();
    }
  }

  if (state.toolMode === "pivot") {
    const selectedSlot = ch.slots.find((s) => s.id === state.selectedSlotId);
    const part = selectedSlot ? ch.parts[selectedSlot.partId] : undefined;
    const wb = selectedSlot ? world.get(selectedSlot.boneId) : undefined;
    if (selectedSlot && part && wb) {
      const pos = toScreen(wb.x, wb.y);
      const w = part.w || 60;
      const h = part.h || 80;
      const px = (part.pivotX ?? 0.5) * w;
      const py = (part.pivotY ?? 0.5) * h;

      c2d.save();
      c2d.translate(pos.x, pos.y);
      c2d.rotate((-wb.rot * dir * Math.PI) / 180);
      c2d.scale(wb.sx * dir, wb.sy);
      c2d.strokeStyle = "rgba(251, 191, 36, 0.9)";
      c2d.lineWidth = 1.6 / safeZoom;
      c2d.setLineDash([5 / safeZoom, 3 / safeZoom]);
      c2d.strokeRect(-px, -py, w, h);
      c2d.restore();

      const arm = 14 / safeZoom;
      const ringR = 9 / safeZoom;
      c2d.save();
      c2d.translate(pos.x, pos.y);
      c2d.strokeStyle = "#0b0f17";
      c2d.lineWidth = 3.5 / safeZoom;
      c2d.beginPath();
      c2d.arc(0, 0, ringR, 0, Math.PI * 2);
      c2d.moveTo(-arm, 0);
      c2d.lineTo(arm, 0);
      c2d.moveTo(0, -arm);
      c2d.lineTo(0, arm);
      c2d.stroke();

      c2d.strokeStyle = "#fbbf24";
      c2d.lineWidth = 1.8 / safeZoom;
      c2d.beginPath();
      c2d.arc(0, 0, ringR, 0, Math.PI * 2);
      c2d.moveTo(-arm, 0);
      c2d.lineTo(arm, 0);
      c2d.moveTo(0, -arm);
      c2d.lineTo(0, arm);
      c2d.stroke();

      c2d.beginPath();
      c2d.arc(0, 0, 3 / safeZoom, 0, Math.PI * 2);
      c2d.fillStyle = "#fbbf24";
      c2d.fill();
      c2d.restore();
    }
  }

  if (state.showBoxes) {
    const isBoxMode = state.toolMode === "box";
    for (const box of evalBoxesAtFrame(anim, frame)) {
      const wb = world.get(box.boneId) ?? world.get("root");
      if (!wb) continue;
      const p = toScreen(
        wb.x + (box.current.x ?? 0),
        wb.y + (box.current.y ?? 0),
      );
      const bw = (box.current.w ?? 40) * Math.abs(wb.sx || 1);
      const bh = (box.current.h ?? 40) * Math.abs(wb.sy || 1);
      const isSelected = isBoxMode && box.id === state.selectedBoxId;
      const baseColor = box.type === "hitbox" ? "#f87171" : "#34d399";

      c2d.save();
      c2d.translate(p.x, p.y);
      c2d.fillStyle =
        box.type === "hitbox"
          ? "rgba(248, 113, 113, 0.28)"
          : "rgba(52, 211, 153, 0.22)";
      c2d.strokeStyle = isSelected ? "#fbbf24" : baseColor;
      c2d.lineWidth = isSelected
        ? 2.2 / safeZoom
        : isBoxMode
          ? 1.8 / safeZoom
          : 1.5;
      c2d.fillRect(-bw / 2, -bh / 2, bw, bh);
      c2d.strokeRect(-bw / 2, -bh / 2, bw, bh);

      if (isSelected) {
        const hs = 7 / safeZoom;
        const handleCoords: Array<[number, number]> = [
          [-bw / 2, -bh / 2],
          [0, -bh / 2],
          [bw / 2, -bh / 2],
          [bw / 2, 0],
          [bw / 2, bh / 2],
          [0, bh / 2],
          [-bw / 2, bh / 2],
          [-bw / 2, 0],
        ];
        c2d.fillStyle = "#fbbf24";
        c2d.strokeStyle = "#0b0f17";
        c2d.lineWidth = 1.5 / safeZoom;
        for (const [hx, hy] of handleCoords) {
          c2d.fillRect(hx - hs / 2, hy - hs / 2, hs, hs);
          c2d.strokeRect(hx - hs / 2, hy - hs / 2, hs, hs);
        }
      } else if (isBoxMode) {
        const dotR = 2.2 / safeZoom;
        const corners: Array<[number, number]> = [
          [-bw / 2, -bh / 2],
          [bw / 2, -bh / 2],
          [bw / 2, bh / 2],
          [-bw / 2, bh / 2],
        ];
        c2d.fillStyle = baseColor;
        for (const [cx, cy] of corners) {
          c2d.beginPath();
          c2d.arc(cx, cy, dotR, 0, Math.PI * 2);
          c2d.fill();
        }
      }

      c2d.fillStyle = isSelected
        ? "#fef08a"
        : box.type === "hitbox"
          ? "#fecaca"
          : "#a7f3d0";
      c2d.font = "10px ui-monospace, monospace";
      c2d.fillText(box.id, -bw / 2 + 3, -bh / 2 - 4);
      c2d.restore();
    }
  }
}

export interface RenderFrameOptions {
  width: number;
  height: number;
  zoom?: number;
  panX?: number;
  panY?: number;
  background?: string;
  showGrid?: boolean;
  showGround?: boolean;
  showOverlay?: boolean;
  compactOverlay?: boolean;
}

export interface CharacterBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function computeAnimationCharacterBounds(
  ch: CharacterSpec,
  anim: AnimationSpec,
): CharacterBounds | null {
  const totalFrames = Math.max(1, Math.floor(Number(anim.durationFrames) || 1));
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const expand = (x: number, y: number): void => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };

  for (let frame = 0; frame < totalFrames; frame++) {
    const { world, dir } = computeWorldBones(ch, anim, frame);

    for (const wb of world.values()) {
      expand(wb.x * dir, -wb.y);
    }

    const sortedSlots = getSortedSlotsAtFrame(ch, anim, frame).filter(
      (s) => s.visible !== false,
    );

    for (const slot of sortedSlots) {
      const part = ch.parts[slot.partId];
      const wb = world.get(slot.boneId);
      if (!part || !wb) continue;

      const w = part.w || 60;
      const h = part.h || 80;
      const px = (part.pivotX ?? 0.5) * w;
      const py = (part.pivotY ?? 0.5) * h;
      const cols = Math.max(2, part.meshCols || 4);
      const rows = Math.max(2, part.meshRows || 4);
      const meshOffsets = sampleMeshTrack(
        anim.meshTracks?.[slot.id],
        frame,
        part.meshCols || 4,
        part.meshRows || 4,
      );

      const offsetMap = new Map<string, MeshVertexOffset>();
      for (const offset of meshOffsets) {
        offsetMap.set(`${offset.c}_${offset.r}`, offset);
      }

      const posX = wb.x * dir;
      const posY = -wb.y;
      const rad = (-wb.rot * dir * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const scaleX = wb.sx * dir;
      const scaleY = wb.sy;

      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const hit = offsetMap.get(`${c}_${r}`);
          const dx = hit ? hit.dx : 0;
          const dy = hit ? hit.dy : 0;
          const lx = (c / (cols - 1)) * w - px + dx;
          const ly = (r / (rows - 1)) * h - py + dy;
          const ux = lx * scaleX;
          const uy = ly * scaleY;
          const sx = posX + ux * cos - uy * sin;
          const sy = posY + ux * sin + uy * cos;
          expand(sx, sy);
        }
      }
    }
  }

  if (!Number.isFinite(minX)) {
    return null;
  }

  return { minX, minY, maxX, maxY };
}

export function getPhaseNamesAtFrame(
  anim: AnimationSpec,
  frame: number,
): string[] {
  return (anim.phases ?? [])
    .filter((p) => p.startFrame <= frame && frame <= p.endFrame)
    .map((p) => (p.label || p.name).trim())
    .filter(Boolean);
}

export function getViewportCssSize(): { width: number; height: number } | null {
  const host = canvasEl?.parentElement ?? canvasEl;
  if (!host) return null;
  const rect = host.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  return { width: rect.width, height: rect.height };
}

function drawViewportGridAndGround(
  c2d: CanvasRenderingContext2D,
  width: number,
  height: number,
  originX: number,
  originY: number,
  zoom: number,
  showGrid: boolean,
  showGround: boolean,
): void {
  if (showGrid) {
    c2d.strokeStyle = "rgba(255,255,255,0.045)";
    c2d.lineWidth = 1;
    for (let gx = -600; gx <= 600; gx += 40) {
      const x = originX + gx * zoom;
      if (x < 0 || x > width) continue;
      c2d.beginPath();
      c2d.moveTo(x, 0);
      c2d.lineTo(x, height);
      c2d.stroke();
    }
    for (let gy = -400; gy <= 400; gy += 40) {
      const y = originY + gy * zoom;
      if (y < 0 || y > height) continue;
      c2d.beginPath();
      c2d.moveTo(0, y);
      c2d.lineTo(width, y);
      c2d.stroke();
    }
  }

  if (showGround) {
    c2d.strokeStyle = "rgba(148, 163, 184, 0.35)";
    c2d.lineWidth = 1;
    c2d.beginPath();
    c2d.moveTo(0, originY);
    c2d.lineTo(width, originY);
    c2d.stroke();
  }
}

export function renderAnimationFrameToContext(
  ctx: CanvasRenderingContext2D,
  ch: CharacterSpec,
  anim: AnimationSpec,
  frame: number,
  options: RenderFrameOptions,
): void {
  const {
    width,
    height,
    zoom = 1,
    panX = 0,
    panY = 0,
    background = "#0b0e14",
    showGrid = true,
    showGround = true,
    showOverlay = true,
    compactOverlay = false,
  } = options;

  ctx.save();
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, width, height);

  const originX = width * 0.5 + panX;
  const originY = height * 0.72 + panY;

  drawViewportGridAndGround(
    ctx,
    width,
    height,
    originX,
    originY,
    zoom,
    showGrid,
    showGround,
  );

  ctx.save();
  ctx.translate(originX, originY);
  ctx.scale(zoom, zoom);
  renderCharacterPose(ctx, ch, anim, frame, 1.0, true, zoom);
  ctx.restore();

  if (showOverlay) {
    const maxFrame = Math.max(0, anim.durationFrames - 1);
    const phases = getPhaseNamesAtFrame(anim, frame);
    const phaseSuffix = phases.length > 0 ? ` | ${phases.join(", ")}` : "";
    const labelText = compactOverlay
      ? `F${frame}${phaseSuffix}`
      : `F${frame} / ${maxFrame}${phaseSuffix}`;

    const fontSize = compactOverlay ? 11 : 14;
    const padX = compactOverlay ? 6 : 10;
    const padY = compactOverlay ? 4 : 6;
    const margin = compactOverlay ? 6 : 12;

    ctx.font = `600 ${fontSize}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
    ctx.textBaseline = "top";
    const textWidth = ctx.measureText(labelText).width;
    const boxW = Math.min(Math.max(0, width - margin * 2), textWidth + padX * 2);
    const boxH = fontSize + padY * 2;

    ctx.fillStyle = "rgba(11, 14, 20, 0.78)";
    ctx.fillRect(margin, margin, boxW, boxH);
    ctx.strokeStyle = "rgba(148, 163, 184, 0.35)";
    ctx.lineWidth = 1;
    ctx.strokeRect(
      margin + 0.5,
      margin + 0.5,
      Math.max(0, boxW - 1),
      Math.max(0, boxH - 1),
    );
    ctx.fillStyle = "#e6edf7";
    ctx.fillText(
      labelText,
      margin + padX,
      margin + padY,
      Math.max(10, boxW - padX * 2),
    );
  }

  ctx.restore();
}

export function renderViewport(): void {
  if (!canvasEl || !ctx2d || !canvasEl.parentElement) return;
  const state = getState();
  const rect = canvasEl.parentElement.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  canvasEl.width = Math.max(1, Math.floor(rect.width * dpr));
  canvasEl.height = Math.max(1, Math.floor(rect.height * dpr));

  const ch = getChar();
  const anim = getAnim(ch);

  if (hudBadgeEl) {
    const facingLabel = ch.facing === "left" ? "L" : "R";
    const setupLabel = state.editPoseMode === "setup" ? " | SETUP" : "";
    hudBadgeEl.textContent = `${Math.round(state.zoom * 100)}% | ${facingLabel}${setupLabel}`;
  }

  ctx2d.save();
  ctx2d.scale(dpr, dpr);
  ctx2d.clearRect(0, 0, rect.width, rect.height);

  const origin = getOrigin(rect);
  drawViewportGridAndGround(
    ctx2d,
    rect.width,
    rect.height,
    origin.x,
    origin.y,
    state.zoom,
    true,
    true,
  );

  const { evalAnim, evalFrame, isSetup } = getEffectiveEvalTarget(anim);
  if (anim || isSetup) {
    ctx2d.save();
    ctx2d.translate(origin.x, origin.y);
    ctx2d.scale(state.zoom, state.zoom);

    if (state.showOnionSkin && !isSetup && anim) {
      if (state.frame - 3 >= 0) {
        renderCharacterPose(ctx2d, ch, anim, state.frame - 3, 0.17, false);
      }
      if (state.frame + 3 <= anim.durationFrames) {
        renderCharacterPose(ctx2d, ch, anim, state.frame + 3, 0.12, false);
      }
    }

    renderCharacterPose(ctx2d, ch, evalAnim, evalFrame, 1.0, true);
    ctx2d.restore();
  }

  ctx2d.restore();
}

function findHitMeshVertex(
  ch: CharacterSpec,
  anim: AnimationSpec,
  frame: number,
  slot: SlotSpec,
  sx: number,
  sy: number,
): { c: number; r: number } | null {
  const info = getSlotTransformInfo(ch, anim, frame, slot);
  if (!info) return null;
  const offsets = sampleMeshTrack(
    anim.meshTracks?.[slot.id],
    frame,
    info.cols,
    info.rows,
  );
  const offsetMap = new Map<string, MeshVertexOffset>();
  for (const offset of offsets) {
    offsetMap.set(`${offset.c}_${offset.r}`, offset);
  }

  let best: { c: number; r: number } | null = null;
  let bestDist = 14;

  for (let r = 0; r < info.rows; r++) {
    for (let c = 0; c < info.cols; c++) {
      const hit = offsetMap.get(`${c}_${r}`);
      const base = info.getBaseLocal(c, r);
      const lx = base.x + (hit ? hit.dx : 0);
      const ly = base.y + (hit ? hit.dy : 0);
      const sp = info.localToScreen(lx, ly);
      const d = Math.hypot(sx - sp.x, sy - sp.y);
      if (d <= bestDist) {
        bestDist = d;
        best = { c, r };
      }
    }
  }
  return best;
}

interface HitBoxResult {
  box: ActiveBoxEvaluation;
  handle: BoxHandle;
  startBox: { x: number; y: number; w: number; h: number };
  params: BoxTransformParams;
}

function findHitBox(
  ch: CharacterSpec,
  anim: AnimationSpec,
  frame: number,
  origin: Point2D,
  zoom: number,
  selectedBoxId: string | null,
  sx: number,
  sy: number,
): HitBoxResult | null {
  const { world, dir } = computeWorldBones(ch, anim, frame);
  const activeBoxes = evalBoxesAtFrame(anim, frame);
  const entries: Array<{
    box: ActiveBoxEvaluation;
    startBox: { x: number; y: number; w: number; h: number };
    params: BoxTransformParams;
    rect: ScreenRect;
  }> = [];

  for (const box of activeBoxes) {
    const wb = world.get(box.boneId) ?? world.get("root");
    if (!wb) continue;
    const startBox = {
      x: box.current.x ?? 0,
      y: box.current.y ?? 0,
      w: box.current.w ?? 40,
      h: box.current.h ?? 40,
    };
    const params: BoxTransformParams = {
      originX: origin.x,
      originY: origin.y,
      zoom,
      dir,
      wbX: wb.x,
      wbY: wb.y,
      wbSx: wb.sx,
      wbSy: wb.sy,
    };
    const rect = getBoxScreenRect(startBox, params);
    entries.push({ box, startBox, params, rect });
  }

  if (selectedBoxId) {
    const selectedEntry = entries.find((entry) => entry.box.id === selectedBoxId);
    if (selectedEntry) {
      const handle = hitTestBoxHandle(sx, sy, selectedEntry.rect);
      if (handle) {
        return {
          box: selectedEntry.box,
          handle,
          startBox: selectedEntry.startBox,
          params: selectedEntry.params,
        };
      }
    }
  }

  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry.box.id === selectedBoxId) continue;
    const handle = hitTestBoxHandle(sx, sy, entry.rect);
    if (handle) {
      return {
        box: entry.box,
        handle,
        startBox: entry.startBox,
        params: entry.params,
      };
    }
  }

  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (isPointInRect(sx, sy, entry.rect)) {
      return {
        box: entry.box,
        handle: "move",
        startBox: entry.startBox,
        params: entry.params,
      };
    }
  }

  return null;
}

export function initViewport(
  canvas: HTMLCanvasElement,
  hudBadge: HTMLElement | null = null,
): void {
  canvasEl = canvas;
  ctx2d = canvas.getContext("2d");
  hudBadgeEl = hudBadge;

  canvas.addEventListener("pointerdown", (e: PointerEvent) => {
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const state = getState();
    const ch = getChar();
    const anim = getAnim(ch);
    const { evalAnim, evalFrame, isSetup } = getEffectiveEvalTarget(anim);
    if (!anim && !isSetup) return;

    setPausedAtFrame(state.frame);

    if (state.toolMode === "mesh" && !isSetup && anim) {
      const slot =
        ch.slots.find((s) => s.id === state.selectedSlotId) ?? ch.slots[0];
      if (slot && slot.visible !== false) {
        const hitVert = findHitMeshVertex(ch, anim, state.frame, slot, sx, sy);
        if (hitVert) {
          state.selectedSlotId = slot.id;
          state.selectedMeshVertex = { c: hitVert.c, r: hitVert.r };
          dragState = {
            type: "mesh",
            slotId: slot.id,
            c: hitVert.c,
            r: hitVert.r,
            beforeSnapshot: captureHistorySnapshot(),
            mutated: false,
          };
          canvas.setPointerCapture(e.pointerId);
          notify("full");
          return;
        }
      }
    }

    const origin = getOrigin(rect);

    if (state.toolMode === "box" && state.showBoxes && !isSetup && anim) {
      const hitBox = findHitBox(
        ch,
        anim,
        state.frame,
        origin,
        state.zoom,
        state.selectedBoxId,
        sx,
        sy,
      );
      if (hitBox) {
        state.selectedBoxId = hitBox.box.id;
        dragState = {
          type: "box",
          boxId: hitBox.box.id,
          handle: hitBox.handle,
          startSx: sx,
          startSy: sy,
          startBox: hitBox.startBox,
          params: hitBox.params,
          beforeSnapshot: captureHistorySnapshot(),
          mutated: false,
        };
        canvas.setPointerCapture(e.pointerId);
        notify("full");
        return;
      }
    }

    const { world, dir } = computeWorldBones(ch, evalAnim, evalFrame);

    if (state.toolMode === "pivot") {
      const isPointInSlot = (slot: SlotSpec): boolean => {
        if (slot.visible === false) return false;
        const info = getSlotTransformInfo(ch, evalAnim, evalFrame, slot);
        if (!info) return false;
        const lp = info.screenToLocal(sx, sy);
        const pad = 6;
        return (
          lp.x >= -info.px - pad &&
          lp.x <= info.w - info.px + pad &&
          lp.y >= -info.py - pad &&
          lp.y <= info.h - info.py + pad
        );
      };

      const selectedSlot = ch.slots.find((s) => s.id === state.selectedSlotId);
      let targetSlot: SlotSpec | undefined =
        selectedSlot && isPointInSlot(selectedSlot) ? selectedSlot : undefined;

      if (!targetSlot) {
        const sortedSlots = getSortedSlotsAtFrame(ch, evalAnim, evalFrame);
        for (let i = sortedSlots.length - 1; i >= 0; i--) {
          if (isPointInSlot(sortedSlots[i])) {
            targetSlot = sortedSlots[i];
            break;
          }
        }
      }

      if (!targetSlot) {
        targetSlot = selectedSlot ?? ch.slots[0];
      }

      const part = targetSlot ? ch.parts[targetSlot.partId] : undefined;
      const wb = targetSlot ? world.get(targetSlot.boneId) : undefined;
      if (targetSlot && part && wb) {
        const selectionChanged = state.selectedSlotId !== targetSlot.id;
        state.selectedSlotId = targetSlot.id;
        dragState = {
          type: "pivot",
          partId: part.id,
          startSx: sx,
          startSy: sy,
          startPivotX: part.pivotX ?? 0.5,
          startPivotY: part.pivotY ?? 0.5,
          partW: part.w || 60,
          partH: part.h || 80,
          boneWorld: { rot: wb.rot, sx: wb.sx, sy: wb.sy },
          dir,
          beforeSnapshot: captureHistorySnapshot(),
          mutated: false,
        };
        canvas.setPointerCapture(e.pointerId);
        if (selectionChanged) {
          notify("full");
        }
        return;
      }
    }

    const isIkMode =
      state.toolMode === "ik" || (state.toolMode === "bone" && e.altKey);
    const isBoneMoveMode =
      state.toolMode === "bone" &&
      !e.altKey &&
      (state.boneDragMode === "move" || e.shiftKey);

    if (state.toolMode === "bone" || state.toolMode === "ik") {
      interface BoneCandidate {
        bone: BoneSpec;
        wb: WorldBoneTransform;
        jx: number;
        jy: number;
        dist: number;
        jointDist: number;
        tipDist: number;
      }

      const candidates: BoneCandidate[] = [];
      for (const bone of ch.bones) {
        const wb = world.get(bone.id);
        if (!wb) continue;
        const jx = origin.x + wb.x * dir * state.zoom;
        const jy = origin.y - wb.y * state.zoom;
        const jointDist = Math.hypot(sx - jx, sy - jy);
        let tipDist = jointDist;
        if (isIkMode && bone.length > 0) {
          const tipW = getBoneTipWorld(wb, bone.length);
          const tipSx = origin.x + tipW.x * dir * state.zoom;
          const tipSy = origin.y - tipW.y * state.zoom;
          tipDist = Math.hypot(sx - tipSx, sy - tipSy);
        }
        const dist = isIkMode ? Math.min(jointDist, tipDist) : jointDist;
        if (dist < 22) {
          candidates.push({ bone, wb, jx, jy, dist, jointDist, tipDist });
        }
      }
      candidates.sort((a, b) => a.dist - b.dist);

      let chosen: BoneCandidate | null = null;
      let overlappingBoneIds: string[] = [];
      let wasAlreadySelected = false;

      if (candidates.length > 0) {
        overlappingBoneIds = candidates.map((c) => c.bone.id);
        const selIdx = candidates.findIndex(
          (c) => c.bone.id === state.selectedBoneId,
        );
        wasAlreadySelected = selIdx >= 0;
        chosen = wasAlreadySelected ? candidates[selIdx] : candidates[0];
        if (!wasAlreadySelected) {
          state.selectedBoneId = chosen.bone.id;
        }
      } else {
        const selectedBone = ch.bones.find((b) => b.id === state.selectedBoneId);
        const selectedWb = selectedBone ? world.get(selectedBone.id) : undefined;
        if (selectedBone && selectedWb) {
          const jx = origin.x + selectedWb.x * dir * state.zoom;
          const jy = origin.y - selectedWb.y * state.zoom;
          const jointDist = Math.hypot(sx - jx, sy - jy);
          let tipDist = jointDist;
          if (isIkMode && selectedBone.length > 0) {
            const tipW = getBoneTipWorld(selectedWb, selectedBone.length);
            const tipSx = origin.x + tipW.x * dir * state.zoom;
            const tipSy = origin.y - tipW.y * state.zoom;
            tipDist = Math.hypot(sx - tipSx, sy - tipSy);
          }
          if (Math.min(jointDist, tipDist) < 48) {
            chosen = {
              bone: selectedBone,
              wb: selectedWb,
              jx,
              jy,
              dist: Math.min(jointDist, tipDist),
              jointDist,
              tipDist,
            };
            wasAlreadySelected = true;
          }
        }
      }

      if (chosen) {
        const parentBone = chosen.bone.parentId
          ? ch.bones.find((b) => b.id === chosen.bone.parentId)
          : undefined;
        const parentWb = parentBone ? world.get(parentBone.id) : undefined;

        if (isIkMode && parentBone && parentWb && parentBone.length > 0) {
          const dxUpper = chosen.wb.x - parentWb.x;
          const dyUpper = chosen.wb.y - parentWb.y;
          const upperDist = Math.hypot(dxUpper, dyUpper);
          const upperLen = upperDist > 1e-2 ? upperDist : parentBone.length;
          const lowerLen =
            chosen.bone.length > 0
              ? chosen.bone.length * Math.abs(chosen.wb.sy || 1)
              : 0;
          const offsetDeg =
            upperDist > 1e-2
              ? normalizeDeg(
                  (Math.atan2(dyUpper, dxUpper) * 180) / Math.PI -
                    90 -
                    parentWb.rot,
                )
              : 0;

          const pointerWx = ((sx - origin.x) / state.zoom) * dir;
          const pointerWy = -(sy - origin.y) / state.zoom;
          const tipAtDown =
            lowerLen > 1e-2
              ? getBoneTipWorld(chosen.wb, chosen.bone.length)
              : { x: chosen.wb.x, y: chosen.wb.y };
          const grabOffsetWorld =
            lowerLen > 1e-2 &&
            chosen.jointDist < chosen.tipDist &&
            chosen.tipDist > 22
              ? { x: tipAtDown.x - pointerWx, y: tipAtDown.y - pointerWy }
              : { x: 0, y: 0 };

          const effectiveChildRot = normalizeDeg(
            chosen.wb.rot - (parentWb.rot + offsetDeg),
          );
          const bendSign: 1 | -1 =
            Math.abs(effectiveChildRot) > 1e-3
              ? effectiveChildRot >= 0
                ? 1
                : -1
              : 1;

          dragState = {
            type: "ik",
            bone: chosen.bone,
            parentBone,
            upperLen,
            lowerLen,
            offsetDeg,
            bendSign,
            grabOffsetWorld,
            dir,
            downSx: sx,
            downSy: sy,
            overlappingBoneIds,
            wasAlreadySelected,
            beforeSnapshot: captureHistorySnapshot(),
            mutated: false,
          };
        } else if (isBoneMoveMode) {
          dragState = {
            type: "boneMove",
            bone: chosen.bone,
            startSx: sx,
            startSy: sy,
            startLocalX: chosen.wb.local.x ?? chosen.bone.bindPose.x ?? 0,
            startLocalY: chosen.wb.local.y ?? chosen.bone.bindPose.y ?? 0,
            parentWorld: parentWb
              ? { rot: parentWb.rot, sx: parentWb.sx, sy: parentWb.sy }
              : null,
            dir,
            downSx: sx,
            downSy: sy,
            overlappingBoneIds,
            wasAlreadySelected,
            beforeSnapshot: captureHistorySnapshot(),
            mutated: false,
          };
        } else {
          dragState = {
            type: "bone",
            bone: chosen.bone,
            jx: chosen.jx,
            jy: chosen.jy,
            dir,
            downSx: sx,
            downSy: sy,
            overlappingBoneIds,
            wasAlreadySelected,
            beforeSnapshot: captureHistorySnapshot(),
            mutated: false,
          };
        }

        canvas.setPointerCapture(e.pointerId);
        if (!wasAlreadySelected) {
          notify("full");
        }
        return;
      }
    }

    dragState = {
      type: "pan",
      panX: state.pan.x,
      panY: state.pan.y,
      clientX: e.clientX,
      clientY: e.clientY,
    };
    canvas.setPointerCapture(e.pointerId);
  });

  canvas.addEventListener("pointermove", (e: PointerEvent) => {
    const activeDrag = dragState;
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const state = getState();
    const ch = getChar();
    const anim = getAnim(ch);

    if (!activeDrag) {
      if (state.toolMode === "box" && state.showBoxes && state.editPoseMode !== "setup" && anim) {
        const origin = getOrigin(rect);
        const hitBox = findHitBox(
          ch,
          anim,
          state.frame,
          origin,
          state.zoom,
          state.selectedBoxId,
          sx,
          sy,
        );
        canvas.style.cursor = getCursorForBoxHandle(hitBox ? hitBox.handle : null);
      } else if (state.toolMode === "pivot" && state.selectedSlotId) {
        canvas.style.cursor = "move";
      } else {
        canvas.style.cursor = "";
      }
      return;
    }

    const { evalAnim, evalFrame, isSetup } = getEffectiveEvalTarget(anim);

    if (activeDrag.type === "mesh") {
      if (!anim || isSetup) return;
      const slot = ch.slots.find((s) => s.id === activeDrag.slotId);
      if (!slot) return;
      const info = getSlotTransformInfo(ch, anim, state.frame, slot);
      if (!info) return;

      const localPt = info.screenToLocal(sx, sy);
      const basePt = info.getBaseLocal(activeDrag.c, activeDrag.r);
      const dx = Math.round(localPt.x - basePt.x);
      const dy = Math.round(localPt.y - basePt.y);

      upsertMeshVertexAtFrame(
        anim,
        slot.id,
        state.frame,
        activeDrag.c,
        activeDrag.r,
        dx,
        dy,
        info.cols,
        info.rows,
      );
      activeDrag.mutated = true;
      notify("full");
    } else if (activeDrag.type === "bone") {
      if (!anim && !isSetup) return;
      if (Math.hypot(sx - activeDrag.downSx, sy - activeDrag.downSy) < 1e-3 && !activeDrag.mutated) {
        return;
      }
      const angleDeg =
        (Math.atan2(-(sy - activeDrag.jy), (sx - activeDrag.jx) * activeDrag.dir) *
          180) /
          Math.PI -
        90;
      const { world } = computeWorldBones(ch, evalAnim, evalFrame);
      const wb = world.get(activeDrag.bone.id);
      const parentRot =
        activeDrag.bone.parentId && world.get(activeDrag.bone.parentId)
          ? world.get(activeDrag.bone.parentId)!.rot
          : 0;
      const baseLocal = wb?.local ?? {
        ...activeDrag.bone.bindPose,
        frame: evalFrame,
      };

      applyBoneTransform(
        anim,
        activeDrag.bone,
        state.frame,
        { rot: Math.round(normalizeDeg(angleDeg - parentRot)) },
        baseLocal,
        wb?.local.ease,
      );
      activeDrag.mutated = true;
      notify("full");
    } else if (activeDrag.type === "boneMove") {
      if (!anim && !isSetup) return;
      const dxScreen = sx - activeDrag.startSx;
      const dyScreen = sy - activeDrag.startSy;
      if (dxScreen === 0 && dyScreen === 0) return;

      const dxWorld = dxScreen / state.zoom;
      const dyWorld = -dyScreen / state.zoom;
      const { dx, dy } = worldDeltaToParentLocalDelta(
        dxWorld,
        dyWorld,
        activeDrag.parentWorld,
        activeDrag.dir,
      );
      const { world } = computeWorldBones(ch, evalAnim, evalFrame);
      const wb = world.get(activeDrag.bone.id);
      const baseLocal = wb?.local ?? {
        ...activeDrag.bone.bindPose,
        frame: evalFrame,
      };

      applyBoneTransform(
        anim,
        activeDrag.bone,
        state.frame,
        {
          x: Math.round(activeDrag.startLocalX + dx),
          y: Math.round(activeDrag.startLocalY + dy),
        },
        baseLocal,
        wb?.local.ease,
      );
      activeDrag.mutated = true;
      notify("full");
    } else if (activeDrag.type === "ik") {
      if (!anim && !isSetup) return;
      if (Math.hypot(sx - activeDrag.downSx, sy - activeDrag.downSy) < 1e-3 && !activeDrag.mutated) {
        return;
      }
      const origin = getOrigin(rect);
      const pointerWx = ((sx - origin.x) / state.zoom) * activeDrag.dir;
      const pointerWy = -(sy - origin.y) / state.zoom;
      const targetPos = {
        x: pointerWx + activeDrag.grabOffsetWorld.x,
        y: pointerWy + activeDrag.grabOffsetWorld.y,
      };

      const { world } = computeWorldBones(ch, evalAnim, evalFrame);
      const parentWb = world.get(activeDrag.parentBone.id);
      const childWb = world.get(activeDrag.bone.id);
      if (!parentWb || !childWb) return;
      const grandparentWb = activeDrag.parentBone.parentId
        ? world.get(activeDrag.parentBone.parentId)
        : undefined;
      const grandparentWorldRot = grandparentWb ? grandparentWb.rot : 0;

      const currentEffectiveParentWorldRot = parentWb.rot + activeDrag.offsetDeg;
      let currentEffectiveChildLocalRot = normalizeDeg(
        childWb.rot - currentEffectiveParentWorldRot,
      );
      if (Math.abs(currentEffectiveChildLocalRot) <= 1e-3) {
        currentEffectiveChildLocalRot = activeDrag.bendSign * 0.01;
      } else {
        activeDrag.bendSign = currentEffectiveChildLocalRot >= 0 ? 1 : -1;
      }

      const solved = solveTwoBoneIK(
        { x: parentWb.x, y: parentWb.y },
        { x: childWb.x, y: childWb.y },
        targetPos,
        activeDrag.upperLen,
        activeDrag.lowerLen,
        currentEffectiveParentWorldRot,
        currentEffectiveChildLocalRot,
        grandparentWorldRot,
      );

      const nextParentLocalRot = Math.round(
        normalizeDeg(solved.parentLocalRot - activeDrag.offsetDeg),
      );
      const nextChildLocalRot = Math.round(
        normalizeDeg(solved.childLocalRot + activeDrag.offsetDeg),
      );

      applyBoneTransform(
        anim,
        activeDrag.parentBone,
        state.frame,
        { rot: nextParentLocalRot },
        parentWb.local,
        parentWb.local.ease,
      );
      applyBoneTransform(
        anim,
        activeDrag.bone,
        state.frame,
        { rot: nextChildLocalRot },
        childWb.local,
        childWb.local.ease,
      );
      activeDrag.mutated = true;
      notify("full");
    } else if (activeDrag.type === "pivot") {
      const dxScreen = sx - activeDrag.startSx;
      const dyScreen = sy - activeDrag.startSy;
      if (dxScreen === 0 && dyScreen === 0) return;
      const part = ch.parts[activeDrag.partId];
      if (!part) return;
      const next = computePivotFromScreenDrag(
        activeDrag.startPivotX,
        activeDrag.startPivotY,
        dxScreen,
        dyScreen,
        activeDrag.partW,
        activeDrag.partH,
        state.zoom,
        activeDrag.boneWorld,
        activeDrag.dir,
      );
      part.pivotX = next.pivotX;
      part.pivotY = next.pivotY;
      activeDrag.mutated = true;
      notify("full");
    } else if (activeDrag.type === "box") {
      if (!anim || isSetup) return;
      const dxScreen = sx - activeDrag.startSx;
      const dyScreen = sy - activeDrag.startSy;
      if (dxScreen === 0 && dyScreen === 0) return;
      const box = anim.boxes?.find((b) => b.id === activeDrag.boxId);
      if (!box) return;
      const next = computeBoxDragResult(
        activeDrag.handle,
        activeDrag.startBox,
        dxScreen,
        dyScreen,
        activeDrag.params,
      );
      upsertBoxKeyAtFrame(box, state.frame, {
        active: true,
        x: next.x,
        y: next.y,
        w: next.w,
        h: next.h,
      });
      activeDrag.mutated = true;
      notify("full");
    } else if (activeDrag.type === "pan") {
      state.pan.x = activeDrag.panX + (e.clientX - activeDrag.clientX);
      state.pan.y = activeDrag.panY + (e.clientY - activeDrag.clientY);
      notify("viewport");
    }
  });

  const endDrag = (e: PointerEvent) => {
    const activeDrag = dragState;
    if (activeDrag && canvas.hasPointerCapture(e.pointerId)) {
      canvas.releasePointerCapture(e.pointerId);
    }
    const rect = canvas.getBoundingClientRect();
    const ux = e.clientX - rect.left;
    const uy = e.clientY - rect.top;

    if (
      activeDrag &&
      (activeDrag.type === "bone" ||
        activeDrag.type === "boneMove" ||
        activeDrag.type === "ik")
    ) {
      if (activeDrag.mutated) {
        pushHistory(activeDrag.beforeSnapshot);
        saveToLocalStorage();
        notify("full");
      } else if (
        e.type === "pointerup" &&
        activeDrag.wasAlreadySelected &&
        activeDrag.overlappingBoneIds.length > 1 &&
        Math.hypot(ux - activeDrag.downSx, uy - activeDrag.downSy) <= 4
      ) {
        const state = getState();
        const curIdx = activeDrag.overlappingBoneIds.indexOf(
          state.selectedBoneId ?? "",
        );
        if (curIdx >= 0) {
          state.selectedBoneId =
            activeDrag.overlappingBoneIds[
              (curIdx + 1) % activeDrag.overlappingBoneIds.length
            ];
          notify("full");
        }
      }
    } else if (
      activeDrag &&
      (activeDrag.type === "mesh" ||
        activeDrag.type === "box" ||
        activeDrag.type === "pivot") &&
      activeDrag.mutated
    ) {
      pushHistory(activeDrag.beforeSnapshot);
      saveToLocalStorage();
      notify("full");
    }
    dragState = null;
  };
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);
  canvas.addEventListener("pointerleave", () => {
    if (!dragState) {
      canvas.style.cursor = "";
    }
  });

  canvas.addEventListener(
    "wheel",
    (e: WheelEvent) => {
      e.preventDefault();
      const state = getState();
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const prevZoom = state.zoom;
      const factor = e.deltaY < 0 ? 1.1 : 0.9;
      const nextZoom = Math.max(0.25, Math.min(4.0, prevZoom * factor));
      if (Math.abs(nextZoom - prevZoom) < 1e-4) return;

      const prevOrigin = getOrigin(rect);
      const worldScreenX = (sx - prevOrigin.x) / prevZoom;
      const worldScreenY = (sy - prevOrigin.y) / prevZoom;

      state.zoom = nextZoom;
      state.pan.x = sx - rect.width * 0.5 - worldScreenX * nextZoom;
      state.pan.y = sy - rect.height * 0.72 - worldScreenY * nextZoom;
      notify("viewport");
    },
    { passive: false },
  );

  window.addEventListener("resize", renderViewport);
}
