import {
  computeWorldBones,
  evalBoxesAtFrame,
  getSortedSlotsAtFrame,
  sampleMeshTrack,
  type ActiveBoxEvaluation,
  type AnimationSpec,
  type BoneSpec,
  type CharacterSpec,
  type MeshVertexOffset,
  type PartSpec,
  type SlotSpec,
  type WorldBoneTransform,
} from "@motion-editor/shared";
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
): void {
  const state = getState();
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
        ? 2.2 / state.zoom
        : isBoxMode
          ? 1.8 / state.zoom
          : 1.5;
      c2d.fillRect(-bw / 2, -bh / 2, bw, bh);
      c2d.strokeRect(-bw / 2, -bh / 2, bw, bh);

      if (isSelected) {
        const hs = 7 / state.zoom;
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
        c2d.lineWidth = 1.5 / state.zoom;
        for (const [hx, hy] of handleCoords) {
          c2d.fillRect(hx - hs / 2, hy - hs / 2, hs, hs);
          c2d.strokeRect(hx - hs / 2, hy - hs / 2, hs, hs);
        }
      } else if (isBoxMode) {
        const dotR = 2.2 / state.zoom;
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
    hudBadgeEl.textContent = `${Math.round(state.zoom * 100)}% | ${facingLabel}`;
  }

  ctx2d.save();
  ctx2d.scale(dpr, dpr);
  ctx2d.clearRect(0, 0, rect.width, rect.height);

  const origin = getOrigin(rect);

  ctx2d.strokeStyle = "rgba(255,255,255,0.045)";
  ctx2d.lineWidth = 1;
  for (let gx = -600; gx <= 600; gx += 40) {
    const x = origin.x + gx * state.zoom;
    if (x < 0 || x > rect.width) continue;
    ctx2d.beginPath();
    ctx2d.moveTo(x, 0);
    ctx2d.lineTo(x, rect.height);
    ctx2d.stroke();
  }
  for (let gy = -400; gy <= 400; gy += 40) {
    const y = origin.y + gy * state.zoom;
    if (y < 0 || y > rect.height) continue;
    ctx2d.beginPath();
    ctx2d.moveTo(0, y);
    ctx2d.lineTo(rect.width, y);
    ctx2d.stroke();
  }

  ctx2d.strokeStyle = "rgba(148, 163, 184, 0.35)";
  ctx2d.beginPath();
  ctx2d.moveTo(0, origin.y);
  ctx2d.lineTo(rect.width, origin.y);
  ctx2d.stroke();

  if (anim) {
    ctx2d.save();
    ctx2d.translate(origin.x, origin.y);
    ctx2d.scale(state.zoom, state.zoom);

    if (state.showOnionSkin) {
      if (state.frame - 3 >= 0) {
        renderCharacterPose(ctx2d, ch, anim, state.frame - 3, 0.17, false);
      }
      if (state.frame + 3 <= anim.durationFrames) {
        renderCharacterPose(ctx2d, ch, anim, state.frame + 3, 0.12, false);
      }
    }

    renderCharacterPose(ctx2d, ch, anim, state.frame, 1.0, true);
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

function normalizeDeg(deg: number): number {
  return ((deg + 540) % 360) - 180;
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
    if (!anim) return;

    setPausedAtFrame(state.frame);

    if (state.toolMode === "mesh") {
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

    if (state.toolMode === "box" && state.showBoxes) {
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

    const { world, dir } = computeWorldBones(ch, anim, state.frame);

    if (state.toolMode === "bone") {
      const selectedBone = ch.bones.find((b) => b.id === state.selectedBoneId);
      const selectedWb = selectedBone ? world.get(selectedBone.id) : undefined;
      if (selectedBone && selectedWb) {
        const jx = origin.x + selectedWb.x * dir * state.zoom;
        const jy = origin.y - selectedWb.y * state.zoom;
        if (Math.hypot(sx - jx, sy - jy) < 48) {
          dragState = {
            type: "bone",
            bone: selectedBone,
            jx,
            jy,
            dir,
            beforeSnapshot: captureHistorySnapshot(),
            mutated: false,
          };
          canvas.setPointerCapture(e.pointerId);
          return;
        }
      }

      let closestBone: { bone: BoneSpec; jx: number; jy: number; dist: number } | null =
        null;
      for (const bone of ch.bones) {
        const wb = world.get(bone.id);
        if (!wb) continue;
        const jx = origin.x + wb.x * dir * state.zoom;
        const jy = origin.y - wb.y * state.zoom;
        const dist = Math.hypot(sx - jx, sy - jy);
        if (dist < 22 && (!closestBone || dist < closestBone.dist)) {
          closestBone = { bone, jx, jy, dist };
        }
      }
      if (closestBone) {
        state.selectedBoneId = closestBone.bone.id;
        dragState = {
          type: "bone",
          bone: closestBone.bone,
          jx: closestBone.jx,
          jy: closestBone.jy,
          dir,
          beforeSnapshot: captureHistorySnapshot(),
          mutated: false,
        };
        canvas.setPointerCapture(e.pointerId);
        notify("full");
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
      if (state.toolMode === "box" && state.showBoxes && anim) {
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
      } else {
        canvas.style.cursor = "";
      }
      return;
    }

    if (activeDrag.type === "mesh") {
      if (!anim) return;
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
      if (!anim) return;
      const angleDeg =
        (Math.atan2(-(sy - activeDrag.jy), (sx - activeDrag.jx) * activeDrag.dir) *
          180) /
          Math.PI -
        90;
      const { world } = computeWorldBones(ch, anim, state.frame);
      const wb = world.get(activeDrag.bone.id);
      const parentRot =
        activeDrag.bone.parentId && world.get(activeDrag.bone.parentId)
          ? world.get(activeDrag.bone.parentId)!.rot
          : 0;

      upsertBoneKeyAtFrame(anim, activeDrag.bone.id, state.frame, {
        x: wb?.local.x ?? activeDrag.bone.bindPose.x ?? 0,
        y: wb?.local.y ?? activeDrag.bone.bindPose.y ?? 0,
        rot: Math.round(normalizeDeg(angleDeg - parentRot)),
        sx: wb?.local.sx ?? activeDrag.bone.bindPose.sx ?? 1,
        sy: wb?.local.sy ?? activeDrag.bone.bindPose.sy ?? 1,
        ease: wb?.local.ease ?? "cubic-out",
      });
      activeDrag.mutated = true;
      notify("full");
    } else if (activeDrag.type === "box") {
      if (!anim) return;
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
    if (dragState && canvas.hasPointerCapture(e.pointerId)) {
      canvas.releasePointerCapture(e.pointerId);
    }
    if (
      dragState &&
      (dragState.type === "mesh" ||
        dragState.type === "bone" ||
        dragState.type === "box") &&
      dragState.mutated
    ) {
      pushHistory(dragState.beforeSnapshot);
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
