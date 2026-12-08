import type { AnimationSpec } from "@motion-editor/shared";
import { ArrayBufferTarget, Muxer } from "mp4-muxer";
import { getAnim, getChar, getState } from "./store";
import {
  computeAnimationCharacterBounds,
  getPhaseNamesAtFrame,
  renderAnimationFrameToContext,
  type CharacterBounds,
} from "./viewport";

export { getPhaseNamesAtFrame };

export const VIDEO_EXPORT_WIDTH = 640;
export const VIDEO_EXPORT_HEIGHT = 480;
export const CONTACT_SHEET_CELL_WIDTH = 360;
export const CONTACT_SHEET_CELL_HEIGHT = 270;
export const CONTACT_SHEET_AUTO_FIT_PADDING = {
  left: 20,
  right: 20,
  top: 36,
  bottom: 20,
} as const;

export function computeAutoFitCamera(
  bounds: CharacterBounds | null,
  width: number,
  height: number,
  padding: { left?: number; right?: number; top?: number; bottom?: number } = {},
): { zoom: number; panX: number; panY: number } {
  if (!bounds) {
    return { zoom: 1, panX: 0, panY: 0 };
  }

  const left = padding.left ?? 32;
  const right = padding.right ?? 32;
  const top = padding.top ?? 48;
  const bottom = padding.bottom ?? 32;

  const availW = Math.max(1, width - left - right);
  const availH = Math.max(1, height - top - bottom);
  const boundsW = Math.max(1, bounds.maxX - bounds.minX);
  const boundsH = Math.max(1, bounds.maxY - bounds.minY);
  const zoom = Math.max(
    0.05,
    Math.min(4, Math.min(availW / boundsW, availH / boundsH)),
  );

  const centerX = (bounds.minX + bounds.maxX) * 0.5;
  const centerY = (bounds.minY + bounds.maxY) * 0.5;
  const targetCx = left + availW * 0.5;
  const targetCy = top + availH * 0.5;

  const panX = targetCx - width * 0.5 - centerX * zoom;
  const panY = targetCy - height * 0.72 - centerY * zoom;

  return { zoom, panX, panY };
}

const VIDEO_MIME_CANDIDATES: ReadonlyArray<{
  mimeType: string;
  ext: "mp4" | "webm";
}> = [
  { mimeType: "video/mp4;codecs=avc1.42E01E", ext: "mp4" },
  { mimeType: "video/mp4", ext: "mp4" },
  { mimeType: "video/webm;codecs=vp9", ext: "webm" },
  { mimeType: "video/webm;codecs=vp8", ext: "webm" },
  { mimeType: "video/webm", ext: "webm" },
];

export function pickSupportedVideoMimeType(
  isTypeSupported: (mime: string) => boolean,
): { mimeType: string; ext: "mp4" | "webm" } | null {
  for (const candidate of VIDEO_MIME_CANDIDATES) {
    try {
      if (isTypeSupported(candidate.mimeType)) {
        return { mimeType: candidate.mimeType, ext: candidate.ext };
      }
    } catch {
      // Ignore probe errors from strict implementations and check next codec.
    }
  }
  return null;
}

export function resolveContactSheetLimits(durationFrames: number): {
  maxFrames: number;
  minFrames: number;
} {
  const duration = Math.floor(Number(durationFrames) || 0);
  if (duration <= 1) {
    return { maxFrames: 1, minFrames: 1 };
  }
  if (duration <= 16) {
    return { maxFrames: duration, minFrames: Math.min(duration, 8) };
  }
  if (duration <= 24) {
    return { maxFrames: 16, minFrames: 12 };
  }
  if (duration <= 40) {
    return { maxFrames: 20, minFrames: 16 };
  }
  if (duration <= 60) {
    return { maxFrames: 24, minFrames: 18 };
  }
  if (duration <= 90) {
    return { maxFrames: 30, minFrames: 24 };
  }
  if (duration <= 120) {
    return { maxFrames: 36, minFrames: 28 };
  }
  if (duration <= 160) {
    return { maxFrames: 40, minFrames: 32 };
  }
  return { maxFrames: 48, minFrames: 36 };
}

export function selectContactSheetColumns(frameCount: number): number {
  const count = Math.max(1, Math.floor(Number(frameCount) || 1));
  if (count <= 4) return count;
  if (count <= 16) return 4;
  if (count <= 20) return 5;
  if (count <= 36) return 6;
  return 8;
}

export function selectContactSheetFrames(
  anim: AnimationSpec,
  maxFrames?: number,
): number[] {
  const durationFrames = Math.floor(Number(anim.durationFrames) || 0);
  if (durationFrames <= 1 || (maxFrames !== undefined && maxFrames <= 1)) {
    return [0];
  }

  let limit: number;
  let minTarget: number;
  if (maxFrames === undefined) {
    const auto = resolveContactSheetLimits(durationFrames);
    limit = Math.max(2, auto.maxFrames);
    minTarget = Math.min(durationFrames, limit, auto.minFrames);
  } else {
    limit = Math.max(2, Math.floor(maxFrames));
    minTarget = Math.min(durationFrames, limit, 8);
  }

  const lastFrame = durationFrames - 1;
  const candidates = new Set<number>([0, lastFrame]);

  const addCandidate = (rawFrame: number) => {
    if (!Number.isFinite(rawFrame)) return;
    const clamped = Math.max(0, Math.min(lastFrame, Math.round(rawFrame)));
    candidates.add(clamped);
  };

  for (const keys of Object.values(anim.boneTracks ?? {})) {
    for (const k of keys ?? []) {
      addCandidate(k.frame);
    }
  }
  for (const keys of Object.values(anim.meshTracks ?? {})) {
    for (const k of keys ?? []) {
      addCandidate(k.frame);
    }
  }
  for (const keys of Object.values(anim.slotOrderTracks ?? {})) {
    for (const k of keys ?? []) {
      addCandidate(k.frame);
    }
  }
  for (const box of anim.boxes ?? []) {
    for (const k of box.keys ?? []) {
      addCandidate(k.frame);
    }
  }
  for (const ev of anim.events ?? []) {
    addCandidate(ev.frame);
  }
  for (const phase of anim.phases ?? []) {
    addCandidate(phase.startFrame);
    addCandidate(phase.endFrame);
  }

  if (candidates.size < minTarget && minTarget >= 2) {
    for (let i = 0; i < minTarget; i++) {
      const sampled = Math.round((i * lastFrame) / (minTarget - 1));
      candidates.add(sampled);
    }
  }

  const sorted = Array.from(candidates).sort((a, b) => a - b);
  if (sorted.length <= limit) {
    return sorted;
  }

  const thinned: number[] = [];
  for (let i = 0; i < limit; i++) {
    const idx = Math.round((i * (sorted.length - 1)) / (limit - 1));
    thinned.push(sorted[idx]);
  }
  return thinned;
}

function triggerDownloadUrl(url: string, filename: string, revokeAfterMs?: number): void {
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  if (revokeAfterMs !== undefined) {
    window.setTimeout(() => URL.revokeObjectURL(url), revokeAfterMs);
  }
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  triggerDownloadUrl(url, filename, 1000);
}

const WEBCODECS_CANDIDATES: ReadonlyArray<{
  codec: string;
  muxerCodec: "avc" | "vp9";
}> = [
  { codec: "avc1.640028", muxerCodec: "avc" },
  { codec: "avc1.4d0028", muxerCodec: "avc" },
  { codec: "avc1.420028", muxerCodec: "avc" },
  { codec: "avc1.64001f", muxerCodec: "avc" },
  { codec: "avc1.42001f", muxerCodec: "avc" },
  { codec: "vp09.00.10.08", muxerCodec: "vp9" },
];

export function computeFrameTimingUs(
  frame: number,
  fps: number,
): { timestamp: number; duration: number } {
  const timestamp = Math.round((frame * 1_000_000) / fps);
  const nextTimestamp = Math.round(((frame + 1) * 1_000_000) / fps);
  const duration = Math.max(1, nextTimestamp - timestamp);
  return { timestamp, duration };
}

export async function pickSupportedWebCodecsConfig(
  width: number,
  height: number,
  fps: number,
  isConfigSupported: (config: VideoEncoderConfig) => Promise<VideoEncoderSupport>,
): Promise<{ config: VideoEncoderConfig; muxerCodec: "avc" | "vp9" } | null> {
  for (const candidate of WEBCODECS_CANDIDATES) {
    const candidateConfig: VideoEncoderConfig = {
      codec: candidate.codec,
      width,
      height,
      bitrate: 4_000_000,
      framerate: fps,
      ...(candidate.muxerCodec === "avc" ? { avc: { format: "avc" } } : {}),
    };
    try {
      const support = await isConfigSupported(candidateConfig);
      if (support.supported) {
        return {
          config: support.config ?? candidateConfig,
          muxerCodec: candidate.muxerCodec,
        };
      }
    } catch {
      // Ignore probe errors and try next codec candidate.
    }
  }
  return null;
}

export interface EncodeFramesWithWebCodecsOptions {
  canvas: CanvasImageSource;
  width: number;
  height: number;
  fps: number;
  durationFrames: number;
  config: VideoEncoderConfig;
  muxerCodec: "avc" | "vp9";
  renderFrame: (frame: number) => void;
  onProgress?: (progress: number) => void;
}

export async function encodeFramesWithWebCodecs(
  options: EncodeFramesWithWebCodecsOptions,
): Promise<Blob> {
  const {
    canvas,
    width,
    height,
    fps,
    durationFrames,
    config,
    muxerCodec,
    renderFrame,
    onProgress,
  } = options;

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    fastStart: "in-memory",
    video: {
      codec: muxerCodec,
      width,
      height,
    },
  });

  let encoderError: Error | null = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      muxer.addVideoChunk(chunk, meta);
    },
    error: (err) => {
      encoderError = err instanceof Error ? err : new Error(String(err));
    },
  });

  const totalFrames = Math.max(1, Math.floor(Number(durationFrames) || 1));
  const keyFrameInterval = Math.max(1, Math.round(fps));

  try {
    encoder.configure(config);

    for (let frame = 0; frame < totalFrames; frame++) {
      if (encoderError) {
        throw encoderError;
      }

      renderFrame(frame);
      const { timestamp, duration } = computeFrameTimingUs(frame, fps);
      const videoFrame = new VideoFrame(canvas, { timestamp, duration });
      try {
        encoder.encode(videoFrame, {
          keyFrame: frame === 0 || frame % keyFrameInterval === 0,
        });
      } finally {
        videoFrame.close();
      }

      onProgress?.((frame + 1) / totalFrames);

      while (encoder.encodeQueueSize > 8) {
        if (encoderError) {
          throw encoderError;
        }
        await new Promise<void>((r) => setTimeout(r, 0));
      }

      if ((frame + 1) % 4 === 0) {
        await new Promise<void>((r) => setTimeout(r, 0));
      }
    }

    if (encoderError) {
      throw encoderError;
    }

    await encoder.flush();

    if (encoderError) {
      throw encoderError;
    }

    encoder.close();
    muxer.finalize();

    return new Blob([target.buffer], { type: "video/mp4" });
  } finally {
    if (encoder.state !== "closed") {
      encoder.close();
    }
  }
}

async function recordWithMediaRecorder(options: {
  canvas: HTMLCanvasElement;
  fps: number;
  durationFrames: number;
  filenameBase: string;
  renderFrame: (frame: number) => void;
  onProgress?: (progress: number) => void;
}): Promise<void> {
  const { canvas, fps, durationFrames, filenameBase, renderFrame, onProgress } =
    options;

  if (typeof MediaRecorder === "undefined") {
    throw new Error("このブラウザは MediaRecorder による動画録画に対応していません。");
  }

  if (typeof canvas.captureStream !== "function") {
    throw new Error("このブラウザは canvas.captureStream による動画録画に対応していません。");
  }

  const picked = pickSupportedVideoMimeType((mime) =>
    MediaRecorder.isTypeSupported(mime),
  );
  if (!picked) {
    throw new Error(
      "対応する動画コーデック (MP4 / WebM) が見つかりませんでした。",
    );
  }

  const maxFrame = Math.max(0, durationFrames - 1);
  const frameMs = 1000 / fps;

  renderFrame(0);
  onProgress?.(0);

  const stream = canvas.captureStream(fps);
  const chunks: BlobPart[] = [];
  const recorder = new MediaRecorder(stream, {
    mimeType: picked.mimeType,
    videoBitsPerSecond: 4_000_000,
  });

  const recordingFinished = new Promise<Blob>((resolve, reject) => {
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        chunks.push(ev.data);
      }
    };
    recorder.onerror = () => {
      reject(new Error("動画録画中にエラーが発生しました。"));
    };
    recorder.onstop = () => {
      resolve(new Blob(chunks, { type: picked.mimeType }));
    };
  });

  try {
    recorder.start();

    if (maxFrame === 0) {
      onProgress?.(1);
    } else {
      const startTime = performance.now();
      let lastRenderedFrame = 0;

      await new Promise<void>((resolve) => {
        const tick = (now: number) => {
          const elapsed = now - startTime;
          const targetFrame = Math.min(maxFrame, Math.floor(elapsed / frameMs));
          if (targetFrame !== lastRenderedFrame) {
            lastRenderedFrame = targetFrame;
            renderFrame(targetFrame);
          }
          onProgress?.(Math.min(1, targetFrame / maxFrame));
          if (targetFrame >= maxFrame) {
            resolve();
            return;
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
    }

    await new Promise<void>((resolve) => {
      window.setTimeout(resolve, 120);
    });

    if (recorder.state !== "inactive") {
      recorder.stop();
    }

    const blob = await recordingFinished;
    triggerBlobDownload(blob, `${filenameBase}.${picked.ext}`);
  } finally {
    for (const track of stream.getTracks()) {
      track.stop();
    }
  }
}

export async function downloadAnimationVideo(options?: {
  onProgress?: (progress: number) => void;
}): Promise<void> {
  const ch = getChar();
  const state = getState();
  const anim = getAnim(ch);
  if (!anim) {
    throw new Error("エクスポート対象のアニメーションがありません。");
  }

  if (typeof document === "undefined") {
    throw new Error("このブラウザは動画録画に対応していません。");
  }

  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("2D Canvas コンテキストの初期化に失敗しました。");
  }

  const width = VIDEO_EXPORT_WIDTH;
  const height = VIDEO_EXPORT_HEIGHT;
  canvas.width = width;
  canvas.height = height;

  const bounds = computeAnimationCharacterBounds(ch, anim);
  const { zoom, panX, panY } = computeAutoFitCamera(bounds, width, height);
  const fps = Math.max(1, Number(ch.fps) || 60);

  const renderFrame = (frame: number) => {
    renderAnimationFrameToContext(ctx, ch, anim, frame, {
      width,
      height,
      zoom,
      panX,
      panY,
      showGrid: true,
      showGround: true,
      showOverlay: true,
      compactOverlay: false,
    });
  };

  if (typeof VideoEncoder !== "undefined" && typeof VideoFrame !== "undefined") {
    const pickedWebCodecs = await pickSupportedWebCodecsConfig(
      width,
      height,
      fps,
      (cfg) => VideoEncoder.isConfigSupported(cfg),
    );
    if (pickedWebCodecs) {
      options?.onProgress?.(0);
      const blob = await encodeFramesWithWebCodecs({
        canvas,
        width,
        height,
        fps,
        durationFrames: anim.durationFrames,
        config: pickedWebCodecs.config,
        muxerCodec: pickedWebCodecs.muxerCodec,
        renderFrame,
        onProgress: options?.onProgress,
      });
      triggerBlobDownload(blob, `${ch.id}_${state.activeAnimName}.mp4`);
      return;
    }
  }

  await recordWithMediaRecorder({
    canvas,
    fps,
    durationFrames: anim.durationFrames,
    filenameBase: `${ch.id}_${state.activeAnimName}`,
    renderFrame,
    onProgress: options?.onProgress,
  });
}

export function downloadContactSheetPng(maxFrames?: number): void {
  const ch = getChar();
  const state = getState();
  const anim = getAnim(ch);
  if (!anim) {
    throw new Error("エクスポート対象のアニメーションがありません。");
  }

  const frames = selectContactSheetFrames(anim, maxFrames);
  const cols = selectContactSheetColumns(frames.length);
  const rows = Math.ceil(frames.length / cols);
  const headerHeight = 42;
  const cellW = CONTACT_SHEET_CELL_WIDTH;
  const cellH = CONTACT_SHEET_CELL_HEIGHT;
  const sheetW = cols * cellW;
  const sheetH = headerHeight + rows * cellH;

  const canvas = document.createElement("canvas");
  canvas.width = sheetW;
  canvas.height = sheetH;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("2D Canvas コンテキストの初期化に失敗しました。");
  }

  ctx.fillStyle = "#0b0e14";
  ctx.fillRect(0, 0, sheetW, sheetH);

  ctx.fillStyle = "#171c25";
  ctx.fillRect(0, 0, sheetW, headerHeight);
  ctx.strokeStyle = "#2c3648";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, headerHeight - 0.5);
  ctx.lineTo(sheetW, headerHeight - 0.5);
  ctx.stroke();

  const fps = Math.max(1, Number(ch.fps) || 60);
  const headerText = `${ch.name} (${ch.id}) / ${state.activeAnimName}  |  ${anim.durationFrames} frames @ ${fps} fps  |  facing: ${ch.facing}  |  ${frames.length} frames shown`;
  ctx.fillStyle = "#e6edf7";
  ctx.font = "600 13px ui-sans-serif, system-ui, -apple-system, sans-serif";
  ctx.textBaseline = "middle";
  ctx.fillText(headerText, 14, headerHeight / 2, sheetW - 28);

  const bounds = computeAnimationCharacterBounds(ch, anim);
  const {
    zoom: cellZoom,
    panX: cellPanX,
    panY: cellPanY,
  } = computeAutoFitCamera(bounds, cellW, cellH, CONTACT_SHEET_AUTO_FIT_PADDING);

  for (let i = 0; i < frames.length; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = col * cellW;
    const y = headerHeight + row * cellH;

    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, cellW, cellH);
    ctx.clip();
    ctx.translate(x, y);
    renderAnimationFrameToContext(ctx, ch, anim, frames[i], {
      width: cellW,
      height: cellH,
      zoom: cellZoom,
      panX: cellPanX,
      panY: cellPanY,
      showGrid: true,
      showGround: true,
      showOverlay: true,
      compactOverlay: true,
    });
    ctx.restore();

    ctx.strokeStyle = "#2c3648";
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, cellW - 1, cellH - 1);
  }

  const filename = `${ch.id}_${state.activeAnimName}_contact_sheet.png`;
  if (typeof canvas.toBlob === "function") {
    canvas.toBlob((blob) => {
      if (blob) {
        triggerBlobDownload(blob, filename);
      } else {
        triggerDownloadUrl(canvas.toDataURL("image/png"), filename);
      }
    }, "image/png");
  } else {
    triggerDownloadUrl(canvas.toDataURL("image/png"), filename);
  }
}
