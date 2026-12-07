import {
  computeWorldBones,
  sampleMeshTrack,
  sampleSlotZOrder,
  upsertMeshKeyframeOffsets,
  type AnimationSpec,
} from "@motion-editor/shared";
import { patchHtml } from "./dom-patch";
import { cloneSnapshot } from "./history";
import {
  advancePlaybackFrame,
  captureHistorySnapshot,
  clearSelectedKeys,
  deleteSelectedKey,
  getAnim,
  getChar,
  getState,
  isBoneAiEdited,
  isSlotAiEdited,
  notify,
  pushHistory,
  setPausedAtFrame,
  setSelectedKeys,
  stop,
  togglePlay,
  upsertBoneKeyAtFrame,
  upsertBoxKeyAtFrame,
  upsertSlotOrderKeyAtFrame,
  type SelectedTrackKey,
  type TrackKind,
} from "./store";
import {
  getTrackKeyFrame,
  isSameTrackKey,
  moveTrackKeys,
} from "./timeline-keys";

const PX_PER_FRAME = 14;
const LABEL_COL_WIDTH = 185;
const SCRUBBER_THUMB_SIZE = 12;
const TIMELINE_RIGHT_PAD = 24;

interface TimelineDom {
  playBtn: HTMLButtonElement;
  stopBtn: HTMLButtonElement;
  prevFrameBtn: HTMLButtonElement;
  nextFrameBtn: HTMLButtonElement;
  loopChk: HTMLInputElement;
  fpsInput: HTMLInputElement;
  durationInput: HTMLInputElement;
  playbackStateBadge: HTMLElement;
  frameInfoBadge: HTMLElement;
  setKeyBtn: HTMLButtonElement;
  delKeyBtn: HTMLButtonElement;
  timelineRuler: HTMLElement;
  timelineScrubberBar: HTMLElement;
  timelineScrubber: HTMLInputElement;
  scrubberFrameLabel: HTMLElement;
  scrubberDurationLabel: HTMLElement;
  phasesBar: HTMLElement;
  tracksContainer: HTMLElement;
  playheadLine: HTMLElement;
}

interface TimelineDot {
  frame: number;
  index: number;
  aiEdited?: boolean;
}

interface TimelineRow {
  kind: TrackKind;
  id: string;
  labelHtml: string;
  dots: TimelineDot[];
  dotClass: string;
}

let dom: TimelineDom | null = null;
let lastTick = performance.now();
let accMs = 0;
let lastEmptyLaneClick: {
  time: number;
  x: number;
  y: number;
  kind: TrackKind;
  targetId: string;
} | null = null;
let handledDblClickAt = 0;

function selectTrackTarget(kind: TrackKind, targetId: string): void {
  const st = getState();
  if (kind === "bone" && targetId) {
    st.selectedBoneId = targetId;
  } else if ((kind === "mesh" || kind === "slotOrder") && targetId) {
    st.selectedSlotId = targetId;
  } else if (kind === "box" && targetId) {
    st.selectedBoxId = targetId;
  }
}

function getKeysInTrackRange(
  anim: AnimationSpec,
  kind: TrackKind,
  targetId: string,
  minFrame: number,
  maxFrame: number,
): SelectedTrackKey[] {
  const out: SelectedTrackKey[] = [];
  if (kind === "bone") {
    (anim.boneTracks?.[targetId] ?? []).forEach((k, index) => {
      if (k.frame >= minFrame && k.frame <= maxFrame) {
        out.push({ kind, targetId, index });
      }
    });
  } else if (kind === "mesh") {
    (anim.meshTracks?.[targetId] ?? []).forEach((k, index) => {
      if (k.frame >= minFrame && k.frame <= maxFrame) {
        out.push({ kind, targetId, index });
      }
    });
  } else if (kind === "slotOrder") {
    (anim.slotOrderTracks?.[targetId] ?? []).forEach((k, index) => {
      if (k.frame >= minFrame && k.frame <= maxFrame) {
        out.push({ kind, targetId, index });
      }
    });
  } else if (kind === "box") {
    const box = anim.boxes?.find((b) => b.id === targetId);
    (box?.keys ?? []).forEach((k, index) => {
      if (k.frame >= minFrame && k.frame <= maxFrame) {
        out.push({ kind, targetId, index });
      }
    });
  } else if (kind === "event") {
    (anim.events ?? []).forEach((ev, index) => {
      if (ev.name === targetId && ev.frame >= minFrame && ev.frame <= maxFrame) {
        out.push({ kind, targetId, index });
      }
    });
  }
  return out;
}

function insertKeyAtLaneFrame(
  kind: TrackKind,
  targetId: string,
  frame: number,
): void {
  const ch = getChar();
  const anim = getAnim(ch);
  const st = getState();
  if (!anim) return;

  const dur = Math.max(1, Number(anim.durationFrames) || 42);
  const clampedFrame = Math.max(0, Math.min(dur, Math.round(frame)));

  if (kind === "bone") {
    const wb = computeWorldBones(ch, anim, clampedFrame).world.get(targetId);
    if (!wb) return;
    pushHistory();
    upsertBoneKeyAtFrame(anim, targetId, clampedFrame, {
      x: wb.local.x,
      y: wb.local.y,
      rot: wb.local.rot,
      sx: wb.local.sx,
      sy: wb.local.sy,
      ease: wb.local.ease ?? "cubic-out",
    });
    const idx = (anim.boneTracks?.[targetId] ?? []).findIndex(
      (k) => k.frame === clampedFrame,
    );
    if (idx >= 0) {
      setSelectedKeys([{ kind: "bone", targetId, index: idx }]);
    }
    selectTrackTarget(kind, targetId);
    accMs = 0;
    setPausedAtFrame(clampedFrame);
    return;
  }

  if (kind === "mesh") {
    const slot = ch.slots.find((s) => s.id === targetId);
    if (!slot) return;
    const part = ch.parts[slot.partId];
    const cols = Math.max(2, part?.meshCols || 4);
    const rows = Math.max(2, part?.meshRows || 4);
    const sampled = sampleMeshTrack(
      anim.meshTracks?.[slot.id],
      clampedFrame,
      cols,
      rows,
    );
    pushHistory();
    anim.meshTracks = anim.meshTracks ?? {};
    anim.meshTracks[slot.id] = upsertMeshKeyframeOffsets(
      anim.meshTracks[slot.id] ?? [],
      clampedFrame,
      sampled,
      { ease: "cubic-out", aiEdited: false },
    );
    const idx = (anim.meshTracks[slot.id] ?? []).findIndex(
      (k) => k.frame === clampedFrame,
    );
    if (idx >= 0) {
      setSelectedKeys([{ kind: "mesh", targetId, index: idx }]);
    }
    selectTrackTarget(kind, targetId);
    accMs = 0;
    setPausedAtFrame(clampedFrame);
    return;
  }

  if (kind === "slotOrder") {
    const slot = ch.slots.find((s) => s.id === targetId);
    if (!slot) return;
    const zOrder = sampleSlotZOrder(anim, slot, clampedFrame);
    pushHistory();
    upsertSlotOrderKeyAtFrame(anim, slot.id, clampedFrame, zOrder);
    const idx = (anim.slotOrderTracks?.[slot.id] ?? []).findIndex(
      (k) => k.frame === clampedFrame,
    );
    if (idx >= 0) {
      setSelectedKeys([{ kind: "slotOrder", targetId, index: idx }]);
    }
    selectTrackTarget(kind, targetId);
    accMs = 0;
    setPausedAtFrame(clampedFrame);
    return;
  }

  if (kind === "box") {
    const box = anim.boxes?.find((b) => b.id === targetId);
    if (!box) return;
    pushHistory();
    upsertBoxKeyAtFrame(box, clampedFrame, {});
    const idx = (box.keys ?? []).findIndex((k) => k.frame === clampedFrame);
    if (idx >= 0) {
      setSelectedKeys([{ kind: "box", targetId, index: idx }]);
    }
    selectTrackTarget(kind, targetId);
    accMs = 0;
    st.selectedBoxId = box.id;
    setPausedAtFrame(clampedFrame);
  }
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function syncPlaybackUI(): void {
  if (!dom) return;
  const state = getState();
  const anim = getAnim();
  const dur = Math.max(1, Number(anim?.durationFrames) || 42);

  const trackWidthPx = dur * PX_PER_FRAME;
  const totalWidthPx = trackWidthPx + LABEL_COL_WIDTH + TIMELINE_RIGHT_PAD;

  dom.frameInfoBadge.textContent = `Frame ${state.frame} / ${dur}`;
  dom.playheadLine.style.left = `${LABEL_COL_WIDTH + state.frame * PX_PER_FRAME}px`;
  dom.timelineScrubberBar.style.width = `${totalWidthPx}px`;
  dom.timelineScrubber.style.width = `${trackWidthPx + SCRUBBER_THUMB_SIZE}px`;
  dom.timelineScrubber.disabled = !anim;
  dom.timelineScrubber.max = String(dur);
  dom.timelineScrubber.value = String(state.frame);
  dom.scrubberFrameLabel.textContent = `${state.frame}F`;
  dom.scrubberDurationLabel.textContent = `${dur}F`;

  if (state.playing) {
    dom.playBtn.textContent = "❚❚ 一時停止";
    dom.playbackStateBadge.textContent = "再生中";
  } else {
    dom.playBtn.textContent = "▶ 再生";
    dom.playbackStateBadge.textContent = state.stopped
      ? "停止 (0Fから再生)"
      : `一時停止 (${state.frame}Fから再開)`;
  }
}

export function renderTimeline(): void {
  if (!dom) return;
  const state = getState();
  const ch = getChar();
  const anim = getAnim(ch);

  if (!anim) {
    dom.timelineRuler.replaceChildren();
    dom.phasesBar.replaceChildren();
    patchHtml(
      dom.tracksContainer,
      `<div class="hint" style="padding:12px;">アニメーションがありません。</div>`,
    );
    syncPlaybackUI();
    return;
  }

  const dur = Math.max(1, Number(anim.durationFrames) || 42);
  state.frame = Math.max(0, Math.min(dur, state.frame));

  dom.fpsInput.value = String(ch.fps || 60);
  dom.durationInput.value = String(dur);
  dom.loopChk.checked = anim.loop === true;

  const totalWidthPx = dur * PX_PER_FRAME + LABEL_COL_WIDTH + TIMELINE_RIGHT_PAD;
  dom.timelineRuler.style.width = `${totalWidthPx}px`;
  const rulerTicks: string[] = [];
  for (let f = 0; f <= dur; f++) {
    const left = f * PX_PER_FRAME;
    if (f % 5 === 0) {
      rulerTicks.push(
        `<div class="ruler-tick major" style="left:${left}px"></div><span class="ruler-num" style="left:${left}px">${f}</span>`,
      );
    } else {
      rulerTicks.push(`<div class="ruler-tick" style="left:${left}px"></div>`);
    }
  }
  patchHtml(
    dom.timelineRuler,
    `<div class="ruler-label">フレーム</div><div class="ruler-ticks">${rulerTicks.join("")}</div>`,
  );

  dom.phasesBar.style.width = `${totalWidthPx}px`;

  patchHtml(
    dom.phasesBar,
    (anim.phases ?? [])
      .map((p) => {
        const start = Math.max(0, Number(p.startFrame) || 0);
        const end = Math.max(start, Number(p.endFrame) || start);
        const w = Math.max(14, (end - start) * PX_PER_FRAME);
        const leftPx = LABEL_COL_WIDTH + start * PX_PER_FRAME;
        const text = escapeHtml(`${p.label || p.name} (${start}-${end}F)`);
        return `<div class="phase-seg" style="left:${leftPx}px;width:${w}px;background:${escapeHtml(p.color || "#334155")}" title="${text}">${text}</div>`;
      })
      .join(""),
  );

  const rows: TimelineRow[] = [];

  for (const b of ch.bones) {
    const keys = anim.boneTracks?.[b.id] ?? [];
    const aiBadge = isBoneAiEdited(anim, b.id)
      ? `<span class="ai-badge">AI</span>`
      : "";
    rows.push({
      kind: "bone",
      id: b.id,
      labelHtml: `<span>🦴 ${escapeHtml(b.id)}</span>${aiBadge}`,
      dots: keys.map((k, index) => ({
        frame: k.frame,
        index,
        aiEdited: k._aiEdited,
      })),
      dotClass: "",
    });
  }

  for (const s of ch.slots) {
    const meshKeys = anim.meshTracks?.[s.id] ?? [];
    const aiBadge = isSlotAiEdited(anim, s.id)
      ? `<span class="ai-badge">AI</span>`
      : "";
    rows.push({
      kind: "mesh",
      id: s.id,
      labelHtml: `<span>🕸️ mesh:${escapeHtml(s.id)}</span>${aiBadge}`,
      dots: meshKeys.map((k, index) => ({
        frame: k.frame,
        index,
        aiEdited: k._aiEdited,
      })),
      dotClass: "",
    });

    const orderKeys = anim.slotOrderTracks?.[s.id] ?? [];
    if (orderKeys.length > 0) {
      rows.push({
        kind: "slotOrder",
        id: s.id,
        labelHtml: `<span>📚 order:${escapeHtml(s.id)}</span>`,
        dots: orderKeys.map((k, index) => ({
          frame: k.frame,
          index,
          aiEdited: k._aiEdited,
        })),
        dotClass: "slot-order-kf",
      });
    }
  }

  for (const box of anim.boxes ?? []) {
    rows.push({
      kind: "box",
      id: box.id,
      labelHtml: `<span>📦 ${escapeHtml(box.id)}</span><span class="badge">${escapeHtml(box.type)}</span>`,
      dots: (box.keys ?? []).map((k, index) => ({
        frame: k.frame,
        index,
      })),
      dotClass: "box-kf",
    });
  }

  (anim.events ?? []).forEach((ev, evIdx) => {
    rows.push({
      kind: "event",
      id: ev.name,
      labelHtml: `<span>⚡ ${escapeHtml(ev.name)}</span>`,
      dots: [{ frame: ev.frame, index: evIdx }],
      dotClass: "ev-kf",
    });
  });

  const selectedKeySet = new Set(
    state.selectedKeys.map((sk) => `${sk.kind}\0${sk.targetId}\0${sk.index}`),
  );

  patchHtml(
    dom.tracksContainer,
    rows
      .map((row) => {
        const dotsHtml = row.dots
          .map((d) => {
            const left = d.frame * PX_PER_FRAME;
            const isSel = selectedKeySet.has(`${row.kind}\0${row.id}\0${d.index}`);
            const aiClass = d.aiEdited ? "ai-edited" : "";
            const selClass = isSel ? "selected" : "";
            return `<div class="kf-dot ${row.dotClass} ${aiClass} ${selClass}" style="left:${left}px" data-morph-key="${row.kind}:${escapeHtml(row.id)}:${d.index}" data-kind="${row.kind}" data-target="${escapeHtml(row.id)}" data-idx="${d.index}" data-frame="${d.frame}" title="${d.frame}F"></div>`;
          })
          .join("");

        return `<div class="track-row" data-morph-key="${row.kind}:${escapeHtml(row.id)}" style="width:${totalWidthPx}px">
        <div class="track-label">${row.labelHtml}</div>
        <div class="track-lane" data-kind="${row.kind}" data-target="${escapeHtml(row.id)}">${dotsHtml}</div>
      </div>`;
      })
      .join(""),
  );

  syncPlaybackUI();
}

interface LaneDragState {
  mode: "lane";
  pointerId: number;
  lane: HTMLElement;
  startX: number;
  startY: number;
  isMarquee: boolean;
  marqueeEl: HTMLDivElement | null;
}

interface DotDragState {
  mode: "dot";
  pointerId: number;
  dot: HTMLElement;
  kind: TrackKind;
  targetId: string;
  keyRef: SelectedTrackKey;
  ch: ReturnType<typeof getChar>;
  st: ReturnType<typeof getState>;
  dragStartX: number;
  dragStartSnapshot: ReturnType<typeof captureHistorySnapshot>;
  baseAnim: AnimationSpec;
  dragKeys: SelectedTrackKey[];
  anchorStartFrame: number;
  frame: number;
  dur: number;
  dragDotMeta: Array<{
    el: HTMLElement;
    origFrame: number;
    lane: HTMLElement | null;
    cloneEl: HTMLElement | null;
  }>;
  isDragging: boolean;
  hasApplied: boolean;
  lastRawDelta: number | null;
  lastDuplicate: boolean | null;
  tooltipEl: HTMLDivElement | null;
}

function attachTracksDelegation(container: HTMLElement): void {
  let activeInteraction: LaneDragState | DotDragState | null = null;

  const calcLaneFrame = (lane: HTMLElement, clientX: number): number => {
    const currentDur = Math.max(1, Number(getAnim()?.durationFrames) || 42);
    const rect = lane.getBoundingClientRect();
    return Math.max(
      0,
      Math.min(currentDur, Math.round((clientX - rect.left) / PX_PER_FRAME)),
    );
  };

  const cleanupMarquee = (state: LaneDragState) => {
    if (state.marqueeEl) {
      state.marqueeEl.remove();
      state.marqueeEl = null;
    }
    container.querySelectorAll<HTMLElement>(".kf-dot.marquee-hit").forEach((el) => {
      el.classList.remove("marquee-hit");
    });
  };

  const cleanupDragVisuals = (state: DotDragState) => {
    if (state.tooltipEl) {
      state.tooltipEl.remove();
      state.tooltipEl = null;
    }
    for (const meta of state.dragDotMeta) {
      meta.el.classList.remove("dragging");
      if (meta.cloneEl) {
        meta.cloneEl.remove();
        meta.cloneEl = null;
      }
    }
  };

  container.addEventListener("pointerdown", (e: PointerEvent) => {
    if (e.button !== 0 || activeInteraction) return;
    const target = e.target as Element | null;
    if (!target) return;

    const dot = target.closest<HTMLElement>(".kf-dot");
    if (dot && container.contains(dot)) {
      e.stopPropagation();
      e.preventDefault();
      lastEmptyLaneClick = null;

      const kind = dot.dataset.kind as TrackKind | undefined;
      const targetId = dot.dataset.target ?? "";
      const index = Number(dot.dataset.idx);
      const frame = Number(dot.dataset.frame);
      if (!kind || !Number.isInteger(index) || Number.isNaN(frame)) return;

      const ch = getChar();
      const anim = getAnim(ch);
      if (!anim) return;

      const keyRef: SelectedTrackKey = { kind, targetId, index };
      const st = getState();

      if (e.ctrlKey || e.metaKey) {
        const exists = st.selectedKeys.some((k) => isSameTrackKey(k, keyRef));
        if (exists) {
          setSelectedKeys(st.selectedKeys.filter((k) => !isSameTrackKey(k, keyRef)));
        } else {
          setSelectedKeys([...st.selectedKeys, keyRef]);
          selectTrackTarget(kind, targetId);
        }
        notify("full");
        return;
      }

      if (e.shiftKey) {
        const anchor = st.selectedKey;
        if (anchor && anchor.kind === kind && anchor.targetId === targetId) {
          const anchorFrame = getTrackKeyFrame(anim, anchor);
          if (anchorFrame !== null) {
            const minF = Math.min(anchorFrame, frame);
            const maxF = Math.max(anchorFrame, frame);
            const rangeKeys = getKeysInTrackRange(anim, kind, targetId, minF, maxF);
            setSelectedKeys([...st.selectedKeys, ...rangeKeys, keyRef]);
          } else {
            setSelectedKeys([...st.selectedKeys, keyRef]);
          }
        } else {
          setSelectedKeys([...st.selectedKeys, keyRef]);
        }
        selectTrackTarget(kind, targetId);
        notify("full");
        return;
      }

      const alreadySelected = st.selectedKeys.some((k) => isSameTrackKey(k, keyRef));
      if (!alreadySelected) {
        setSelectedKeys([keyRef]);
        selectTrackTarget(kind, targetId);
        container.querySelectorAll<HTMLElement>(".kf-dot.selected").forEach((el) => {
          el.classList.remove("selected");
        });
        dot.classList.add("selected");
      }

      const dragStartSnapshot = captureHistorySnapshot();
      const baseAnim = cloneSnapshot(anim);
      const dragKeys = st.selectedKeys.map((k) => ({ ...k }));
      const dur = Math.max(1, Number(anim.durationFrames) || 42);
      const dragKeySet = new Set(
        dragKeys.map((dk) => `${dk.kind}\0${dk.targetId}\0${dk.index}`),
      );
      const dragDotMeta: DotDragState["dragDotMeta"] = [];
      container.querySelectorAll<HTMLElement>(".kf-dot").forEach((dotEl) => {
        const dkId = `${dotEl.dataset.kind ?? ""}\0${dotEl.dataset.target ?? ""}\0${dotEl.dataset.idx ?? ""}`;
        if (!dragKeySet.has(dkId)) return;
        const origFrame = Number(dotEl.dataset.frame);
        if (Number.isNaN(origFrame)) return;
        dragDotMeta.push({
          el: dotEl,
          origFrame,
          lane: dotEl.closest<HTMLElement>(".track-lane"),
          cloneEl: null,
        });
      });

      activeInteraction = {
        mode: "dot",
        pointerId: e.pointerId,
        dot,
        kind,
        targetId,
        keyRef,
        ch,
        st,
        dragStartX: e.clientX,
        dragStartSnapshot,
        baseAnim,
        dragKeys,
        anchorStartFrame: frame,
        frame,
        dur,
        dragDotMeta,
        isDragging: false,
        hasApplied: false,
        lastRawDelta: null,
        lastDuplicate: null,
        tooltipEl: null,
      };
      container.setPointerCapture(e.pointerId);
      return;
    }

    const lane = target.closest<HTMLElement>(".track-lane");
    if (lane && container.contains(lane)) {
      if (!getAnim()) return;
      e.preventDefault();
      activeInteraction = {
        mode: "lane",
        pointerId: e.pointerId,
        lane,
        startX: e.clientX,
        startY: e.clientY,
        isMarquee: false,
        marqueeEl: null,
      };
      container.setPointerCapture(e.pointerId);
    }
  });

  container.addEventListener("pointermove", (e: PointerEvent) => {
    if (!activeInteraction || activeInteraction.pointerId !== e.pointerId) return;

    if (activeInteraction.mode === "lane") {
      const dx = e.clientX - activeInteraction.startX;
      const dy = e.clientY - activeInteraction.startY;
      if (!activeInteraction.isMarquee && Math.hypot(dx, dy) >= 4) {
        activeInteraction.isMarquee = true;
        const marqueeEl = document.createElement("div");
        marqueeEl.className = "timeline-marquee";
        container.appendChild(marqueeEl);
        activeInteraction.marqueeEl = marqueeEl;
      }
      if (!activeInteraction.isMarquee || !activeInteraction.marqueeEl) return;

      const left = Math.min(activeInteraction.startX, e.clientX);
      const right = Math.max(activeInteraction.startX, e.clientX);
      const top = Math.min(activeInteraction.startY, e.clientY);
      const bottom = Math.max(activeInteraction.startY, e.clientY);
      const containerRect = container.getBoundingClientRect();

      activeInteraction.marqueeEl.style.left = `${left - containerRect.left}px`;
      activeInteraction.marqueeEl.style.top = `${top - containerRect.top}px`;
      activeInteraction.marqueeEl.style.width = `${right - left}px`;
      activeInteraction.marqueeEl.style.height = `${bottom - top}px`;

      container.querySelectorAll<HTMLElement>(".kf-dot").forEach((dotEl) => {
        const r = dotEl.getBoundingClientRect();
        const hit =
          r.right >= left &&
          r.left <= right &&
          r.bottom >= top &&
          r.top <= bottom;
        dotEl.classList.toggle("marquee-hit", hit);
      });
      return;
    }

    const drag = activeInteraction;
    const dx = e.clientX - drag.dragStartX;
    if (!drag.isDragging && Math.abs(dx) < 3) return;
    drag.isDragging = true;

    const rawDelta = Math.round(dx / PX_PER_FRAME);
    const duplicate = e.altKey;
    if (rawDelta === drag.lastRawDelta && duplicate === drag.lastDuplicate) return;

    drag.lastRawDelta = rawDelta;
    drag.lastDuplicate = duplicate;

    const clonedAnim = cloneSnapshot(drag.baseAnim);
    const result = moveTrackKeys(clonedAnim, drag.dragKeys, rawDelta, drag.dur, {
      duplicate,
    });
    drag.ch.animations[drag.st.activeAnimName] = clonedAnim;
    setSelectedKeys(result.movedKeys);

    const newAnchorFrame = Math.max(
      0,
      Math.min(drag.dur, drag.anchorStartFrame + result.appliedDelta),
    );
    accMs = 0;
    drag.st.frame = newAnchorFrame;
    drag.st.playing = false;
    drag.st.stopped = false;
    drag.hasApplied = result.appliedDelta !== 0;

    if (duplicate && result.appliedDelta !== 0) {
      for (const meta of drag.dragDotMeta) {
        meta.el.style.left = `${meta.origFrame * PX_PER_FRAME}px`;
        meta.el.classList.remove("dragging");
        if (!meta.cloneEl && meta.lane) {
          const clone = document.createElement("div");
          clone.className = `${meta.el.className} dragging`;
          meta.lane.appendChild(clone);
          meta.cloneEl = clone;
        }
        if (meta.cloneEl) {
          const nextF = Math.max(
            0,
            Math.min(drag.dur, meta.origFrame + result.appliedDelta),
          );
          meta.cloneEl.style.left = `${nextF * PX_PER_FRAME}px`;
        }
      }
    } else {
      for (const meta of drag.dragDotMeta) {
        if (meta.cloneEl) {
          meta.cloneEl.remove();
          meta.cloneEl = null;
        }
        const nextF = Math.max(
          0,
          Math.min(drag.dur, meta.origFrame + result.appliedDelta),
        );
        meta.el.style.left = `${nextF * PX_PER_FRAME}px`;
        meta.el.classList.add("dragging");
      }
    }

    if (!drag.tooltipEl) {
      const tooltipEl = document.createElement("div");
      tooltipEl.className = "kf-drag-tooltip";
      container.appendChild(tooltipEl);
      drag.tooltipEl = tooltipEl;
    }
    const sign =
      result.appliedDelta > 0
        ? `+${result.appliedDelta}`
        : `${result.appliedDelta}`;
    const prefix = duplicate && result.appliedDelta !== 0 ? "複製 " : "";
    drag.tooltipEl.textContent = `${prefix}${newAnchorFrame}F (${sign}F)`;
    const containerRect = container.getBoundingClientRect();
    const dotRect = drag.dot.getBoundingClientRect();
    const rawTop = dotRect.top - containerRect.top - 24;
    const topPx =
      rawTop >= 2 ? rawTop : dotRect.bottom - containerRect.top + 4;
    drag.tooltipEl.style.left = `${LABEL_COL_WIDTH + newAnchorFrame * PX_PER_FRAME + 10}px`;
    drag.tooltipEl.style.top = `${topPx}px`;

    syncPlaybackUI();
    notify("viewport");
  });

  const finishInteraction = (cancelled: boolean, ev: PointerEvent) => {
    if (!activeInteraction || activeInteraction.pointerId !== ev.pointerId) return;
    const interaction = activeInteraction;
    activeInteraction = null;
    if (container.hasPointerCapture(ev.pointerId)) {
      container.releasePointerCapture(ev.pointerId);
    }

    if (interaction.mode === "lane") {
      if (cancelled) {
        cleanupMarquee(interaction);
        return;
      }

      if (interaction.isMarquee) {
        const hitKeys: SelectedTrackKey[] = [];
        container
          .querySelectorAll<HTMLElement>(".kf-dot.marquee-hit")
          .forEach((dotEl) => {
            const kKind = dotEl.dataset.kind as TrackKind | undefined;
            const kTarget = dotEl.dataset.target ?? "";
            const kIdx = Number(dotEl.dataset.idx);
            if (kKind && Number.isInteger(kIdx)) {
              hitKeys.push({ kind: kKind, targetId: kTarget, index: kIdx });
            }
          });
        cleanupMarquee(interaction);
        lastEmptyLaneClick = null;
        if (ev.shiftKey) {
          setSelectedKeys([...getState().selectedKeys, ...hitKeys]);
        } else {
          setSelectedKeys(hitKeys);
        }
        notify("full");
        return;
      }

      cleanupMarquee(interaction);
      const kind = interaction.lane.dataset.kind as TrackKind | undefined;
      const targetId = interaction.lane.dataset.target ?? "";
      const frame = calcLaneFrame(interaction.lane, ev.clientX);

      if (kind && !ev.shiftKey && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
        const now = performance.now();
        if (
          lastEmptyLaneClick &&
          now - lastEmptyLaneClick.time <= 350 &&
          Math.hypot(ev.clientX - lastEmptyLaneClick.x, ev.clientY - lastEmptyLaneClick.y) <= 6 &&
          lastEmptyLaneClick.kind === kind &&
          lastEmptyLaneClick.targetId === targetId
        ) {
          lastEmptyLaneClick = null;
          handledDblClickAt = now;
          insertKeyAtLaneFrame(kind, targetId, frame);
          return;
        }
        lastEmptyLaneClick = {
          time: now,
          x: ev.clientX,
          y: ev.clientY,
          kind,
          targetId,
        };
      } else {
        lastEmptyLaneClick = null;
      }

      if (!ev.shiftKey && !ev.ctrlKey && !ev.metaKey) {
        clearSelectedKeys();
      }
      if (kind) {
        selectTrackTarget(kind, targetId);
      }
      accMs = 0;
      setPausedAtFrame(frame);
      return;
    }

    cleanupDragVisuals(interaction);

    if (cancelled) {
      interaction.ch.animations[interaction.st.activeAnimName] = interaction.baseAnim;
      setSelectedKeys(interaction.dragKeys);
      interaction.st.frame = interaction.dragStartSnapshot.frame;
      interaction.st.playing = false;
      interaction.st.stopped = false;
      notify("full");
      return;
    }

    if (!interaction.isDragging) {
      setSelectedKeys([interaction.keyRef]);
      selectTrackTarget(interaction.kind, interaction.targetId);
      accMs = 0;
      setPausedAtFrame(interaction.frame);
      return;
    }

    if (interaction.hasApplied) {
      pushHistory(interaction.dragStartSnapshot);
      notify("full");
    } else {
      interaction.ch.animations[interaction.st.activeAnimName] = interaction.baseAnim;
      setSelectedKeys(interaction.dragKeys);
      interaction.st.frame = interaction.dragStartSnapshot.frame;
      notify("full");
    }
  };

  container.addEventListener("pointerup", (ev: PointerEvent) => finishInteraction(false, ev));
  container.addEventListener("pointercancel", (ev: PointerEvent) => finishInteraction(true, ev));

  container.addEventListener("dblclick", (e: MouseEvent) => {
    const target = e.target as Element | null;
    if (target?.closest(".kf-dot")) return;
    if (performance.now() - handledDblClickAt < 50) return;
    const lane = target?.closest<HTMLElement>(".track-lane");
    if (!lane || !container.contains(lane)) return;
    const kind = lane.dataset.kind as TrackKind | undefined;
    const targetId = lane.dataset.target ?? "";
    if (!kind) return;
    const frame = calcLaneFrame(lane, e.clientX);
    insertKeyAtLaneFrame(kind, targetId, frame);
  });
}

function keyAtCurrentFrame(anim: AnimationSpec): void {
  const state = getState();
  const ch = getChar();

  if (state.toolMode === "mesh" && state.selectedSlotId) {
    const slot = ch.slots.find((s) => s.id === state.selectedSlotId);
    if (slot) {
      const part = ch.parts[slot.partId];
      const cols = Math.max(2, part?.meshCols || 4);
      const rows = Math.max(2, part?.meshRows || 4);
      const sampled = sampleMeshTrack(
        anim.meshTracks?.[slot.id],
        state.frame,
        cols,
        rows,
      );
      pushHistory();
      anim.meshTracks = anim.meshTracks ?? {};
      anim.meshTracks[slot.id] = upsertMeshKeyframeOffsets(
        anim.meshTracks[slot.id] ?? [],
        state.frame,
        sampled,
        { ease: "cubic-out", aiEdited: false },
      );
      notify("full");
      return;
    }
  }

  if (state.selectedBoneId) {
    const { world } = computeWorldBones(ch, anim, state.frame);
    const wb = world.get(state.selectedBoneId);
    if (wb) {
      pushHistory();
      upsertBoneKeyAtFrame(anim, state.selectedBoneId, state.frame, {
        x: wb.local.x,
        y: wb.local.y,
        rot: wb.local.rot,
        sx: wb.local.sx,
        sy: wb.local.sy,
        ease: wb.local.ease ?? "cubic-out",
      });
      notify("full");
    }
  }
}

function tick(now: number): void {
  const dt = Math.min(250, Math.max(0, now - lastTick));
  lastTick = now;

  const state = getState();
  const ch = getChar();
  const anim = getAnim(ch);
  const fps = Math.max(1, Number(ch.fps) || 60);
  const frameMs = 1000 / fps;

  if (state.playing && anim) {
    const dur = Math.max(1, Number(anim.durationFrames) || 42);
    accMs += dt;
    let nextFrame = state.frame;
    let reachedEnd = false;

    while (accMs >= frameMs) {
      accMs -= frameMs;
      if (nextFrame >= dur) {
        if (anim.loop) {
          nextFrame = 0;
        } else {
          nextFrame = dur;
          reachedEnd = true;
          accMs = 0;
          break;
        }
      } else {
        nextFrame += 1;
      }
    }

    if (reachedEnd || nextFrame !== state.frame) {
      advancePlaybackFrame(nextFrame, reachedEnd);
    }
  } else {
    accMs = 0;
  }

  requestAnimationFrame(tick);
}

function attachScrubHandler(
  el: HTMLElement,
  calcFrame: (clientX: number) => number,
  options?: {
    shouldIgnore?: (e: PointerEvent) => boolean;
    onStart?: (e: PointerEvent) => void;
  },
): void {
  let activePointerId: number | null = null;

  el.addEventListener("pointerdown", (e: PointerEvent) => {
    if (e.button !== 0) return;
    if (options?.shouldIgnore?.(e)) return;
    if (!getAnim()) return;

    e.preventDefault();
    activePointerId = e.pointerId;
    el.setPointerCapture(e.pointerId);
    options?.onStart?.(e);

    accMs = 0;
    const state = getState();
    const frame = calcFrame(e.clientX);
    if (frame !== state.frame || state.playing || state.stopped) {
      setPausedAtFrame(frame, "playback");
    }
  });

  el.addEventListener("pointermove", (e: PointerEvent) => {
    if (activePointerId !== e.pointerId) return;
    accMs = 0;
    const frame = calcFrame(e.clientX);
    if (frame !== getState().frame) {
      setPausedAtFrame(frame, "playback");
    }
  });

  const finishScrub = (e: PointerEvent) => {
    if (activePointerId !== e.pointerId) return;
    activePointerId = null;
    if (el.hasPointerCapture(e.pointerId)) {
      el.releasePointerCapture(e.pointerId);
    }
    notify("full");
  };

  el.addEventListener("pointerup", finishScrub);
  el.addEventListener("pointercancel", finishScrub);
}

export function initTimeline(elements: TimelineDom): void {
  dom = elements;

  dom.playBtn.addEventListener("click", () => {
    accMs = 0;
    togglePlay();
  });

  dom.stopBtn.addEventListener("click", () => {
    accMs = 0;
    stop();
  });

  dom.prevFrameBtn.addEventListener("click", () => {
    accMs = 0;
    setPausedAtFrame(getState().frame - 1);
  });

  dom.nextFrameBtn.addEventListener("click", () => {
    accMs = 0;
    setPausedAtFrame(getState().frame + 1);
  });

  dom.loopChk.addEventListener("change", () => {
    const anim = getAnim();
    if (!anim || !dom) return;
    pushHistory();
    anim.loop = dom.loopChk.checked;
    notify("full");
  });

  dom.fpsInput.addEventListener("change", () => {
    if (!dom) return;
    const ch = getChar();
    pushHistory();
    ch.fps = Math.max(1, Math.min(120, Number(dom.fpsInput.value) || 60));
    notify("full");
  });

  dom.durationInput.addEventListener("change", () => {
    const anim = getAnim();
    if (!anim || !dom) return;
    pushHistory();
    anim.durationFrames = Math.max(
      1,
      Math.min(600, Number(dom.durationInput.value) || 42),
    );
    notify("full");
  });

  dom.setKeyBtn.addEventListener("click", () => {
    const anim = getAnim();
    if (!anim) return;
    keyAtCurrentFrame(anim);
  });

  dom.delKeyBtn.addEventListener("click", () => {
    deleteSelectedKey();
  });

  dom.timelineScrubber.addEventListener("input", () => {
    if (!dom) return;
    accMs = 0;
    setPausedAtFrame(Number(dom.timelineScrubber.value), "playback");
  });

  dom.timelineScrubber.addEventListener("change", () => {
    notify("full");
  });

  const calcBarFrame = (el: HTMLElement, clientX: number): number => {
    const dur = Math.max(1, Number(getAnim()?.durationFrames) || 42);
    const rect = el.getBoundingClientRect();
    const x = clientX - rect.left - LABEL_COL_WIDTH;
    return Math.max(0, Math.min(dur, Math.round(x / PX_PER_FRAME)));
  };

  attachScrubHandler(
    dom.timelineRuler,
    (clientX) => calcBarFrame(dom!.timelineRuler, clientX),
    {
      shouldIgnore: (e) =>
        Boolean((e.target as HTMLElement | null)?.closest(".ruler-label")),
    },
  );

  attachScrubHandler(
    dom.phasesBar,
    (clientX) => calcBarFrame(dom!.phasesBar, clientX),
    {
      shouldIgnore: (e) => {
        const rect = dom!.phasesBar.getBoundingClientRect();
        return e.clientX - rect.left < LABEL_COL_WIDTH;
      },
    },
  );

  attachTracksDelegation(dom.tracksContainer);

  lastTick = performance.now();
  requestAnimationFrame(tick);
}
