import {
  computeWorldBones,
  sampleMeshTrack,
  upsertMeshKeyframeOffsets,
  type AnimationSpec,
} from "@motion-editor/shared";
import {
  advancePlaybackFrame,
  deleteSelectedKey,
  getAnim,
  getChar,
  getState,
  isBoneAiEdited,
  isSlotAiEdited,
  notify,
  pushHistory,
  setPausedAtFrame,
  stop,
  togglePlay,
  upsertBoneKeyAtFrame,
  type TrackKind,
} from "./store";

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
    dom.timelineRuler.innerHTML = "";
    dom.phasesBar.innerHTML = "";
    dom.tracksContainer.innerHTML = `<div class="hint" style="padding:12px;">アニメーションがありません。</div>`;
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
  dom.timelineRuler.innerHTML = `<div class="ruler-label">フレーム</div><div class="ruler-ticks">${rulerTicks.join("")}</div>`;

  dom.phasesBar.style.width = `${totalWidthPx}px`;

  dom.phasesBar.innerHTML = (anim.phases ?? [])
    .map((p) => {
      const start = Math.max(0, Number(p.startFrame) || 0);
      const end = Math.max(start, Number(p.endFrame) || start);
      const w = Math.max(14, (end - start) * PX_PER_FRAME);
      const leftPx = LABEL_COL_WIDTH + start * PX_PER_FRAME;
      const text = escapeHtml(`${p.label || p.name} (${start}-${end}F)`);
      return `<div class="phase-seg" style="left:${leftPx}px;width:${w}px;background:${escapeHtml(p.color || "#334155")}" title="${text}">${text}</div>`;
    })
    .join("");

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

  dom.tracksContainer.innerHTML = rows
    .map((row) => {
      const dotsHtml = row.dots
        .map((d) => {
          const left = d.frame * PX_PER_FRAME;
          const isSel =
            state.selectedKey?.kind === row.kind &&
            state.selectedKey.targetId === row.id &&
            state.selectedKey.index === d.index;
          const aiClass = d.aiEdited ? "ai-edited" : "";
          const selClass = isSel ? "selected" : "";
          return `<div class="kf-dot ${row.dotClass} ${aiClass} ${selClass}" style="left:${left}px" data-kind="${row.kind}" data-target="${escapeHtml(row.id)}" data-idx="${d.index}" data-frame="${d.frame}" title="${d.frame}F"></div>`;
        })
        .join("");

      return `<div class="track-row" style="width:${totalWidthPx}px">
        <div class="track-label">${row.labelHtml}</div>
        <div class="track-lane" data-kind="${row.kind}" data-target="${escapeHtml(row.id)}">${dotsHtml}</div>
      </div>`;
    })
    .join("");

  dom.tracksContainer.querySelectorAll<HTMLElement>(".track-lane").forEach((lane) => {
    attachScrubHandler(
      lane,
      (clientX) => {
        const currentDur = Math.max(1, Number(getAnim()?.durationFrames) || 42);
        const rect = lane.getBoundingClientRect();
        return Math.max(
          0,
          Math.min(currentDur, Math.round((clientX - rect.left) / PX_PER_FRAME)),
        );
      },
      {
        shouldIgnore: (e) =>
          Boolean((e.target as HTMLElement | null)?.closest(".kf-dot")),
        onStart: () => {
          const st = getState();
          const kind = lane.dataset.kind as TrackKind | undefined;
          const targetId = lane.dataset.target ?? "";
          st.selectedKey = null;
          if (kind === "bone" && targetId) {
            st.selectedBoneId = targetId;
          } else if ((kind === "mesh" || kind === "slotOrder") && targetId) {
            st.selectedSlotId = targetId;
          }
        },
      },
    );
  });

  dom.tracksContainer.querySelectorAll<HTMLElement>(".kf-dot").forEach((dot) => {
    dot.addEventListener("click", (e) => {
      e.stopPropagation();
      const kind = dot.dataset.kind as TrackKind | undefined;
      const targetId = dot.dataset.target ?? "";
      const index = Number(dot.dataset.idx);
      const frame = Number(dot.dataset.frame);
      if (!kind) return;

      state.selectedKey = { kind, targetId, index };
      if (kind === "bone" && targetId) {
        state.selectedBoneId = targetId;
      } else if ((kind === "mesh" || kind === "slotOrder") && targetId) {
        state.selectedSlotId = targetId;
      }
      setPausedAtFrame(frame);
    });
  });

  syncPlaybackUI();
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

  lastTick = performance.now();
  requestAnimationFrame(tick);
}
