import type { AnimationSpec, CharacterSpec } from "@motion-editor/shared";
import { describe, expect, it, vi } from "vitest";
import {
  CONTACT_SHEET_AUTO_FIT_PADDING,
  CONTACT_SHEET_CELL_HEIGHT,
  CONTACT_SHEET_CELL_WIDTH,
  VIDEO_EXPORT_HEIGHT,
  VIDEO_EXPORT_WIDTH,
  computeAutoFitCamera,
  computeFrameTimingUs,
  encodeFramesWithWebCodecs,
  getPhaseNamesAtFrame,
  pickSupportedVideoMimeType,
  pickSupportedWebCodecsConfig,
  resolveContactSheetLimits,
  selectContactSheetColumns,
  selectContactSheetFrames,
} from "../mediaExporter";
import { computeAnimationCharacterBounds } from "../viewport";

function makeBaseAnim(overrides?: Partial<AnimationSpec>): AnimationSpec {
  return {
    durationFrames: 40,
    loop: false,
    phases: [],
    boneTracks: {},
    meshTracks: {},
    slotOrderTracks: {},
    boxes: [],
    events: [],
    ...overrides,
  };
}

describe("getPhaseNamesAtFrame", () => {
  it("returns phase names (preferring label) at inclusive frame boundaries and supports overlaps", () => {
    const anim = makeBaseAnim({
      phases: [
        { name: "anticipation", label: "溜め", startFrame: 0, endFrame: 10 },
        { name: "active", startFrame: 10, endFrame: 18 },
        { name: "recovery", label: "硬直", startFrame: 19, endFrame: 39 },
      ],
    });

    expect(getPhaseNamesAtFrame(anim, 0)).toEqual(["溜め"]);
    expect(getPhaseNamesAtFrame(anim, 5)).toEqual(["溜め"]);
    expect(getPhaseNamesAtFrame(anim, 10)).toEqual(["溜め", "active"]);
    expect(getPhaseNamesAtFrame(anim, 18)).toEqual(["active"]);
    expect(getPhaseNamesAtFrame(anim, 19)).toEqual(["硬直"]);
    expect(getPhaseNamesAtFrame(anim, 40)).toEqual([]);
  });

  it("returns empty array when phases are empty", () => {
    const anim = makeBaseAnim({ phases: [] });
    expect(getPhaseNamesAtFrame(anim, 0)).toEqual([]);
  });
});

describe("selectContactSheetFrames", () => {
  it("returns [0] when durationFrames <= 1", () => {
    expect(selectContactSheetFrames(makeBaseAnim({ durationFrames: 0 }))).toEqual([0]);
    expect(selectContactSheetFrames(makeBaseAnim({ durationFrames: 1 }))).toEqual([0]);
  });

  it("collects and clamps candidate frames from all animation tracks, boxes, events, and phases", () => {
    const anim = makeBaseAnim({
      durationFrames: 40,
      phases: [
        { name: "start", startFrame: 3, endFrame: 12 },
        { name: "end", startFrame: 25, endFrame: 99 },
      ],
      boneTracks: {
        arm: [
          { frame: -4, x: 0, y: 0, rot: 0, sx: 1, sy: 1 },
          { frame: 7.4, x: 10, y: 0, rot: 20, sx: 1, sy: 1 },
        ],
      },
      meshTracks: {
        cape: [{ frame: 14, offsets: [{ c: 0, r: 0, dx: 2, dy: 3 }] }],
      },
      slotOrderTracks: {
        cape: [{ frame: 18, zOrder: 5 }],
      },
      boxes: [
        {
          id: "hit_1",
          type: "hitbox",
          boneId: "arm",
          keys: [{ frame: 21, active: true, x: 0, y: 0, w: 20, h: 20 }],
        },
      ],
      events: [{ frame: 30, name: "slash" }],
    });

    const frames = selectContactSheetFrames(anim, 16);
    expect(frames[0]).toBe(0);
    expect(frames[frames.length - 1]).toBe(39);
    expect(frames).toEqual([0, 3, 7, 12, 14, 18, 21, 25, 30, 39]);
  });

  it("supplements sparse animations with evenly sampled frames while respecting maxFrames", () => {
    const anim = makeBaseAnim({
      durationFrames: 48,
      boneTracks: {
        root: [{ frame: 0, x: 0, y: 0, rot: 0, sx: 1, sy: 1 }],
      },
    });

    const frames = selectContactSheetFrames(anim, 16);
    expect(frames[0]).toBe(0);
    expect(frames[frames.length - 1]).toBe(47);
    expect(frames.length).toBeGreaterThanOrEqual(8);
    expect(frames.length).toBeLessThanOrEqual(16);
    for (let i = 1; i < frames.length; i++) {
      expect(frames[i]).toBeGreaterThan(frames[i - 1]);
    }
  });

  it("thins candidates evenly when exceeding maxFrames while keeping first and last frames", () => {
    const keys = Array.from({ length: 30 }, (_, i) => ({
      frame: i,
      x: i,
      y: 0,
      rot: 0,
      sx: 1,
      sy: 1,
    }));
    const anim = makeBaseAnim({
      durationFrames: 30,
      boneTracks: { root: keys },
    });

    const frames = selectContactSheetFrames(anim, 12);
    expect(frames).toHaveLength(12);
    expect(frames[0]).toBe(0);
    expect(frames[frames.length - 1]).toBe(29);
    for (let i = 1; i < frames.length; i++) {
      expect(frames[i]).toBeGreaterThan(frames[i - 1]);
    }
  });

  it("auto-scales frame limits for short, medium, and long sparse animations", () => {
    const cases = [
      { durationFrames: 12, expectedMin: 8, expectedMax: 12 },
      { durationFrames: 48, expectedMin: 18, expectedMax: 24 },
      { durationFrames: 120, expectedMin: 28, expectedMax: 36 },
      { durationFrames: 200, expectedMin: 36, expectedMax: 48 },
    ];

    for (const { durationFrames, expectedMin, expectedMax } of cases) {
      const sparseAnim = makeBaseAnim({
        durationFrames,
        boneTracks: {
          root: [{ frame: 0, x: 0, y: 0, rot: 0, sx: 1, sy: 1 }],
        },
      });
      const frames = selectContactSheetFrames(sparseAnim);
      expect(frames[0]).toBe(0);
      expect(frames[frames.length - 1]).toBe(durationFrames - 1);
      expect(frames.length).toBeGreaterThanOrEqual(expectedMin);
      expect(frames.length).toBeLessThanOrEqual(expectedMax);
      for (let i = 1; i < frames.length; i++) {
        expect(frames[i]).toBeGreaterThan(frames[i - 1]);
      }
    }
  });

  it("auto-scales frame limits for short, medium, and long dense animations", () => {
    const cases = [
      { durationFrames: 12, expectedCount: 12 },
      { durationFrames: 48, expectedCount: 24 },
      { durationFrames: 120, expectedCount: 36 },
      { durationFrames: 200, expectedCount: 48 },
    ];

    for (const { durationFrames, expectedCount } of cases) {
      const keys = Array.from({ length: durationFrames }, (_, frame) => ({
        frame,
        x: frame,
        y: 0,
        rot: 0,
        sx: 1,
        sy: 1,
      }));
      const denseAnim = makeBaseAnim({
        durationFrames,
        boneTracks: { root: keys },
      });
      const frames = selectContactSheetFrames(denseAnim);
      expect(frames).toHaveLength(expectedCount);
      expect(frames[0]).toBe(0);
      expect(frames[frames.length - 1]).toBe(durationFrames - 1);
      for (let i = 1; i < frames.length; i++) {
        expect(frames[i]).toBeGreaterThan(frames[i - 1]);
      }
    }
  });

  it("covers the latter half evenly when supplementing keys pushed past limit", () => {
    // durationFrames = 48 -> auto limit = 24, minTarget = 18.
    // 15 dense keys in frames 1..15 (+ 0 and 47 = 17 < 18) triggers full supplementation,
    // which pushes candidates past 24 and must still retain latter-half samples.
    const frontLoadedKeys = Array.from({ length: 15 }, (_, i) => ({
      frame: i + 1,
      x: i + 1,
      y: 0,
      rot: 0,
      sx: 1,
      sy: 1,
    }));
    const anim = makeBaseAnim({
      durationFrames: 48,
      boneTracks: { root: frontLoadedKeys },
    });

    const frames = selectContactSheetFrames(anim);
    expect(frames).toHaveLength(24);
    expect(frames[0]).toBe(0);
    expect(frames[frames.length - 1]).toBe(47);
    for (let i = 1; i < frames.length; i++) {
      expect(frames[i]).toBeGreaterThan(frames[i - 1]);
    }

    const latterHalfFrames = frames.filter((f) => f >= 24 && f < 47);
    expect(latterHalfFrames.length).toBeGreaterThanOrEqual(6);
    expect(frames.some((f) => f >= 36 && f < 47)).toBe(true);
  });
});

describe("resolveContactSheetLimits", () => {
  it("returns appropriate maxFrames and minFrames across duration bands", () => {
    expect(resolveContactSheetLimits(0)).toEqual({ maxFrames: 1, minFrames: 1 });
    expect(resolveContactSheetLimits(1)).toEqual({ maxFrames: 1, minFrames: 1 });
    expect(resolveContactSheetLimits(2)).toEqual({ maxFrames: 2, minFrames: 2 });
    expect(resolveContactSheetLimits(10)).toEqual({ maxFrames: 10, minFrames: 8 });
    expect(resolveContactSheetLimits(16)).toEqual({ maxFrames: 16, minFrames: 8 });
    expect(resolveContactSheetLimits(17)).toEqual({ maxFrames: 16, minFrames: 12 });
    expect(resolveContactSheetLimits(20)).toEqual({ maxFrames: 16, minFrames: 12 });
    expect(resolveContactSheetLimits(24)).toEqual({ maxFrames: 16, minFrames: 12 });
    expect(resolveContactSheetLimits(36)).toEqual({ maxFrames: 20, minFrames: 16 });
    expect(resolveContactSheetLimits(40)).toEqual({ maxFrames: 20, minFrames: 16 });
    expect(resolveContactSheetLimits(48)).toEqual({ maxFrames: 24, minFrames: 18 });
    expect(resolveContactSheetLimits(60)).toEqual({ maxFrames: 24, minFrames: 18 });
    expect(resolveContactSheetLimits(80)).toEqual({ maxFrames: 30, minFrames: 24 });
    expect(resolveContactSheetLimits(90)).toEqual({ maxFrames: 30, minFrames: 24 });
    expect(resolveContactSheetLimits(120)).toEqual({ maxFrames: 36, minFrames: 28 });
    expect(resolveContactSheetLimits(150)).toEqual({ maxFrames: 40, minFrames: 32 });
    expect(resolveContactSheetLimits(160)).toEqual({ maxFrames: 40, minFrames: 32 });
    expect(resolveContactSheetLimits(200)).toEqual({ maxFrames: 48, minFrames: 36 });
  });
});

describe("selectContactSheetColumns", () => {
  it("selects grid column count across frame count bands", () => {
    expect(selectContactSheetColumns(1)).toBe(1);
    expect(selectContactSheetColumns(3)).toBe(3);
    expect(selectContactSheetColumns(4)).toBe(4);
    expect(selectContactSheetColumns(8)).toBe(4);
    expect(selectContactSheetColumns(16)).toBe(4);
    expect(selectContactSheetColumns(20)).toBe(5);
    expect(selectContactSheetColumns(24)).toBe(6);
    expect(selectContactSheetColumns(30)).toBe(6);
    expect(selectContactSheetColumns(36)).toBe(6);
    expect(selectContactSheetColumns(40)).toBe(8);
    expect(selectContactSheetColumns(48)).toBe(8);
  });
});

describe("pickSupportedVideoMimeType", () => {
  it("picks the highest priority supported MIME type", () => {
    const allSupported = pickSupportedVideoMimeType(() => true);
    expect(allSupported).toEqual({
      mimeType: "video/mp4;codecs=avc1.42E01E",
      ext: "mp4",
    });

    const webmOnly = pickSupportedVideoMimeType(
      (mime) => mime === "video/webm;codecs=vp8" || mime === "video/webm",
    );
    expect(webmOnly).toEqual({
      mimeType: "video/webm;codecs=vp8",
      ext: "webm",
    });

    const vp9OverVp8 = pickSupportedVideoMimeType((mime) =>
      mime.startsWith("video/webm"),
    );
    expect(vp9OverVp8).toEqual({
      mimeType: "video/webm;codecs=vp9",
      ext: "webm",
    });
  });

  it("returns null when no MIME types are supported and handles thrown probe errors", () => {
    expect(pickSupportedVideoMimeType(() => false)).toBeNull();

    const fallback = pickSupportedVideoMimeType((mime) => {
      if (mime.includes("mp4")) {
        throw new Error("probe error");
      }
      return mime === "video/webm";
    });
    expect(fallback).toEqual({ mimeType: "video/webm", ext: "webm" });
  });
});

describe("computeFrameTimingUs", () => {
  it("produces contiguous timestamps with zero drift over 1 second at 60fps", () => {
    const fps = 60;
    const timings = Array.from({ length: 60 }, (_, frame) =>
      computeFrameTimingUs(frame, fps),
    );
    expect(timings[0].timestamp).toBe(0);
    let totalDuration = 0;
    for (let i = 0; i < timings.length; i++) {
      expect(timings[i].duration).toBeGreaterThanOrEqual(1);
      totalDuration += timings[i].duration;
      if (i + 1 < timings.length) {
        expect(timings[i].timestamp + timings[i].duration).toBe(
          timings[i + 1].timestamp,
        );
      }
    }
    expect(totalDuration).toBe(1_000_000);
  });

  it("produces gapless, non-overlapping timings at 30fps and 24fps", () => {
    for (const fps of [30, 24]) {
      const timings = Array.from({ length: fps * 2 }, (_, frame) =>
        computeFrameTimingUs(frame, fps),
      );
      expect(timings[0].timestamp).toBe(0);
      let totalDuration = 0;
      for (let i = 0; i < timings.length; i++) {
        expect(timings[i].duration).toBeGreaterThanOrEqual(1);
        totalDuration += timings[i].duration;
        if (i + 1 < timings.length) {
          expect(timings[i].timestamp + timings[i].duration).toBe(
            timings[i + 1].timestamp,
          );
        }
      }
      expect(totalDuration).toBe(2_000_000);
    }
  });
});

describe("pickSupportedWebCodecsConfig", () => {
  it("picks avc1.640028 when all candidates are supported", async () => {
    const seen: VideoEncoderConfig[] = [];
    const picked = await pickSupportedWebCodecsConfig(1280, 720, 60, async (cfg) => {
      seen.push(cfg);
      return { supported: true, config: cfg };
    });

    expect(picked).not.toBeNull();
    expect(picked?.muxerCodec).toBe("avc");
    expect(picked?.config.codec).toBe("avc1.640028");
    expect(picked?.config.avc).toEqual({ format: "avc" });
    expect(seen).toHaveLength(1);
  });

  it("falls back to vp09.00.10.08 when all AVC codecs are unsupported", async () => {
    const picked = await pickSupportedWebCodecsConfig(800, 600, 60, async (cfg) => ({
      supported: cfg.codec.startsWith("vp09"),
      config: cfg,
    }));

    expect(picked).not.toBeNull();
    expect(picked?.muxerCodec).toBe("vp9");
    expect(picked?.config.codec).toBe("vp09.00.10.08");
    expect(picked?.config.avc).toBeUndefined();
  });

  it("ignores thrown/rejected errors and continues to the next candidate", async () => {
    const picked = await pickSupportedWebCodecsConfig(800, 600, 30, async (cfg) => {
      if (cfg.codec === "avc1.640028") {
        throw new Error("probe crash");
      }
      if (cfg.codec === "avc1.4d0028") {
        return { supported: false };
      }
      return { supported: cfg.codec === "avc1.420028" };
    });

    expect(picked).not.toBeNull();
    expect(picked?.muxerCodec).toBe("avc");
    expect(picked?.config.codec).toBe("avc1.420028");
    expect(picked?.config.width).toBe(800);
    expect(picked?.config.height).toBe(600);
    expect(picked?.config.framerate).toBe(30);
    expect(picked?.config.bitrate).toBe(4_000_000);
  });

  it("returns null when no codec is supported", async () => {
    const picked = await pickSupportedWebCodecsConfig(800, 600, 60, async () => ({
      supported: false,
    }));
    expect(picked).toBeNull();
  });
});

describe("encodeFramesWithWebCodecs", () => {
  it("encodes every frame in order, closes all VideoFrames, flushes encoder, and produces MP4 with ftyp box", async () => {
    const createdFrames: Array<{ timestamp: number; duration: number; closed: boolean }> = [];
    const encodedCalls: Array<{
      timestamp: number;
      duration: number;
      keyFrame: boolean | undefined;
    }> = [];
    const renderedFrames: number[] = [];
    const progressValues: number[] = [];
    let flushCalled = 0;
    let closeCalled = 0;

    class MockEncodedVideoChunk {
      readonly type: "key" | "delta";
      readonly timestamp: number;
      readonly duration: number;
      readonly byteLength: number;
      private readonly bytes: Uint8Array;

      constructor(init: {
        type: "key" | "delta";
        timestamp: number;
        duration: number;
        data: Uint8Array;
      }) {
        this.type = init.type;
        this.timestamp = init.timestamp;
        this.duration = init.duration;
        this.bytes = init.data;
        this.byteLength = init.data.byteLength;
      }

      copyTo(dest: Uint8Array): void {
        dest.set(this.bytes);
      }
    }

    class MockVideoFrame {
      readonly timestamp: number;
      readonly duration: number;
      closed = false;

      constructor(
        _source: CanvasImageSource,
        init: { timestamp: number; duration: number },
      ) {
        this.timestamp = init.timestamp;
        this.duration = init.duration;
        createdFrames.push(this);
      }

      close(): void {
        this.closed = true;
      }
    }

    class MockVideoEncoder {
      state: "unconfigured" | "configured" | "closed" = "unconfigured";
      encodeQueueSize = 0;
      private config: VideoEncoderConfig | null = null;
      private readonly output: (
        chunk: EncodedVideoChunk,
        meta?: EncodedVideoChunkMetadata,
      ) => void;
      private emittedFirstChunk = false;

      constructor(init: {
        output: (chunk: EncodedVideoChunk, meta?: EncodedVideoChunkMetadata) => void;
        error: (err: DOMException) => void;
      }) {
        this.output = init.output;
      }

      configure(config: VideoEncoderConfig): void {
        this.config = config;
        this.state = "configured";
      }

      encode(frame: MockVideoFrame, options?: { keyFrame?: boolean }): void {
        encodedCalls.push({
          timestamp: frame.timestamp,
          duration: frame.duration,
          keyFrame: options?.keyFrame,
        });

        const chunk = new MockEncodedVideoChunk({
          type: options?.keyFrame ? "key" : "delta",
          timestamp: frame.timestamp,
          duration: frame.duration,
          data: new Uint8Array([0x00, 0x00, 0x00, 0x02, 0x65, 0x88]),
        }) as unknown as EncodedVideoChunk;

        const meta: EncodedVideoChunkMetadata | undefined = this.emittedFirstChunk
          ? undefined
          : {
              decoderConfig: {
                codec: this.config?.codec ?? "avc1.640028",
                description: new Uint8Array([0x01, 0x64, 0x00, 0x28]),
              },
            };
        this.emittedFirstChunk = true;
        this.output(chunk, meta);
      }

      async flush(): Promise<void> {
        flushCalled++;
      }

      close(): void {
        if (this.state !== "closed") {
          this.state = "closed";
          closeCalled++;
        }
      }
    }

    vi.stubGlobal("EncodedVideoChunk", MockEncodedVideoChunk);
    vi.stubGlobal("VideoFrame", MockVideoFrame);
    vi.stubGlobal("VideoEncoder", MockVideoEncoder);

    try {
      const totalFrames = 10;
      const fps = 60;
      const blob = await encodeFramesWithWebCodecs({
        canvas: {} as CanvasImageSource,
        width: 800,
        height: 600,
        fps,
        durationFrames: totalFrames,
        config: {
          codec: "avc1.640028",
          width: 800,
          height: 600,
          bitrate: 4_000_000,
          framerate: fps,
          avc: { format: "avc" },
        },
        muxerCodec: "avc",
        renderFrame: (frame) => {
          renderedFrames.push(frame);
        },
        onProgress: (p) => {
          progressValues.push(p);
        },
      });

      expect(renderedFrames).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
      expect(encodedCalls).toHaveLength(10);
      expect(encodedCalls[0].keyFrame).toBe(true);
      expect(encodedCalls[1].keyFrame).toBe(false);
      expect(createdFrames).toHaveLength(10);
      expect(createdFrames.every((f) => f.closed)).toBe(true);
      expect(flushCalled).toBe(1);
      expect(closeCalled).toBe(1);
      expect(progressValues[progressValues.length - 1]).toBe(1);

      expect(blob.type).toBe("video/mp4");
      const bytes = new Uint8Array(await blob.arrayBuffer());
      expect(bytes.byteLength).toBeGreaterThan(8);
      const boxType = String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]);
      expect(boxType).toBe("ftyp");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

function makeTestCharacter(overrides?: Partial<CharacterSpec>): CharacterSpec {
  return {
    id: "hero",
    name: "Hero",
    fps: 60,
    facing: "right",
    parts: {
      body: {
        id: "body",
        name: "Body",
        w: 60,
        h: 80,
        pivotX: 0.5,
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
        bindPose: { x: 0, y: 0, rot: 0, sx: 1, sy: 1 },
      },
    ],
    slots: [
      {
        id: "slot_body",
        boneId: "root",
        partId: "body",
        zOrder: 0,
        visible: true,
      },
    ],
    animations: {},
    ...overrides,
  };
}

describe("computeAutoFitCamera", () => {
  it("returns default camera when bounds is null", () => {
    expect(
      computeAutoFitCamera(null, VIDEO_EXPORT_WIDTH, VIDEO_EXPORT_HEIGHT),
    ).toEqual({
      zoom: 1,
      panX: 0,
      panY: 0,
    });
    expect(VIDEO_EXPORT_WIDTH).toBe(640);
    expect(VIDEO_EXPORT_HEIGHT).toBe(480);
  });

  it("fits arbitrary bounds (wide, tall, large travel, negative coordinates) inside padded 640x480 viewport", () => {
    const left = 32;
    const right = 32;
    const top = 48;
    const bottom = 32;

    const cases = [
      { name: "wide movement", minX: -120, minY: -90, maxX: 820, maxY: 30 },
      { name: "tall jump", minX: -40, minY: -950, maxX: 60, maxY: 20 },
      { name: "negative biased", minX: -1400, minY: -800, maxX: -600, maxY: -300 },
      { name: "small sprite", minX: -15, minY: -20, maxX: 15, maxY: 20 },
    ];

    for (const c of cases) {
      const { zoom, panX, panY } = computeAutoFitCamera(
        c,
        VIDEO_EXPORT_WIDTH,
        VIDEO_EXPORT_HEIGHT,
      );

      expect(zoom).toBeGreaterThanOrEqual(0.05);
      expect(zoom).toBeLessThanOrEqual(4);

      const corners = [
        { x: c.minX, y: c.minY },
        { x: c.maxX, y: c.minY },
        { x: c.minX, y: c.maxY },
        { x: c.maxX, y: c.maxY },
      ];

      for (const corner of corners) {
        const cx = VIDEO_EXPORT_WIDTH * 0.5 + panX + corner.x * zoom;
        const cy = VIDEO_EXPORT_HEIGHT * 0.72 + panY + corner.y * zoom;
        expect(cx).toBeGreaterThanOrEqual(left - 1e-6);
        expect(cx).toBeLessThanOrEqual(VIDEO_EXPORT_WIDTH - right + 1e-6);
        expect(cy).toBeGreaterThanOrEqual(top - 1e-6);
        expect(cy).toBeLessThanOrEqual(VIDEO_EXPORT_HEIGHT - bottom + 1e-6);
      }
    }
  });

  it("fits arbitrary bounds inside contact sheet cell bounds [20, 340] x [36, 250] with CONTACT_SHEET_AUTO_FIT_PADDING", () => {
    expect(CONTACT_SHEET_CELL_WIDTH).toBe(360);
    expect(CONTACT_SHEET_CELL_HEIGHT).toBe(270);
    expect(CONTACT_SHEET_AUTO_FIT_PADDING).toEqual({
      left: 20,
      right: 20,
      top: 36,
      bottom: 20,
    });

    const cases = [
      { name: "wide movement", minX: -120, minY: -90, maxX: 820, maxY: 30 },
      { name: "tall jump", minX: -40, minY: -950, maxX: 60, maxY: 20 },
      { name: "negative biased", minX: -1400, minY: -800, maxX: -600, maxY: -300 },
      { name: "small sprite", minX: -15, minY: -20, maxX: 15, maxY: 20 },
    ];

    for (const c of cases) {
      const { zoom, panX, panY } = computeAutoFitCamera(
        c,
        CONTACT_SHEET_CELL_WIDTH,
        CONTACT_SHEET_CELL_HEIGHT,
        CONTACT_SHEET_AUTO_FIT_PADDING,
      );

      expect(zoom).toBeGreaterThanOrEqual(0.05);
      expect(zoom).toBeLessThanOrEqual(4);

      const corners = [
        { x: c.minX, y: c.minY },
        { x: c.maxX, y: c.minY },
        { x: c.minX, y: c.maxY },
        { x: c.maxX, y: c.maxY },
      ];

      for (const corner of corners) {
        const cx = CONTACT_SHEET_CELL_WIDTH * 0.5 + panX + corner.x * zoom;
        const cy = CONTACT_SHEET_CELL_HEIGHT * 0.72 + panY + corner.y * zoom;
        expect(cx).toBeGreaterThanOrEqual(20 - 1e-6);
        expect(cx).toBeLessThanOrEqual(340 + 1e-6);
        expect(cy).toBeGreaterThanOrEqual(36 - 1e-6);
        expect(cy).toBeLessThanOrEqual(250 + 1e-6);
      }
    }
  });
});

describe("computeAnimationCharacterBounds", () => {
  it("encloses all part vertices across frames with translation, rotation, and mesh deformation", () => {
    const ch = makeTestCharacter({
      parts: {
        arm: {
          id: "arm",
          name: "Arm",
          w: 100,
          h: 20,
          pivotX: 0,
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
          bindPose: { x: 0, y: 0, rot: 0, sx: 1, sy: 1 },
        },
        {
          id: "shoulder",
          role: "limb",
          parentId: "root",
          length: 100,
          bindPose: { x: 0, y: 0, rot: 0, sx: 1, sy: 1 },
        },
      ],
      slots: [
        {
          id: "slot_arm",
          boneId: "shoulder",
          partId: "arm",
          zOrder: 0,
          visible: true,
        },
      ],
    });

    const anim = makeBaseAnim({
      durationFrames: 3,
      boneTracks: {
        root: [
          { frame: 0, x: 0, y: 0, rot: 0, sx: 1, sy: 1 },
          { frame: 1, x: 0, y: 0, rot: 0, sx: 1, sy: 1 },
          { frame: 2, x: 250, y: 120, rot: 0, sx: 1, sy: 1 },
        ],
        shoulder: [
          { frame: 0, x: 0, y: 0, rot: 0, sx: 1, sy: 1 },
          { frame: 1, x: 0, y: 0, rot: 90, sx: 1, sy: 1 },
          { frame: 2, x: 0, y: 0, rot: 0, sx: 1, sy: 1 },
        ],
      },
      meshTracks: {
        slot_arm: [
          {
            frame: 2,
            offsets: [{ c: 3, r: 3, dx: 45, dy: -60 }],
          },
        ],
      },
    });

    const bounds = computeAnimationCharacterBounds(ch, anim);
    expect(bounds).not.toBeNull();
    // Frame 0: arm spans x=[0, 100], y=[-10, 10]
    expect(bounds!.minX).toBeLessThanOrEqual(0);
    // Frame 1: rotated 90 deg CCW (wb.rot=90 -> rad=-90 deg -> screen +x maps to -y):
    // tip (100, 0) goes to (0, -100), corners span x=[-10, 10], y=[-100, 0]
    expect(bounds!.minX).toBeLessThanOrEqual(-10);
    expect(bounds!.minY).toBeLessThanOrEqual(-100);
    // Frame 2: root at (250, 120) -> screen pos (250, -120).
    // Local vertex (c=3, r=3) is (100, 10) + offset (45, -60) = (145, -50) -> screen (395, -170)
    expect(bounds!.maxX).toBeCloseTo(395, 4);
    expect(bounds!.minY).toBeCloseTo(-170, 4);
    expect(bounds!.maxY).toBeCloseTo(10, 4);
  });

  it("ignores invisible slots and collision boxes (anim.boxes)", () => {
    const ch = makeTestCharacter({
      parts: {
        body: {
          id: "body",
          name: "Body",
          w: 40,
          h: 60,
          pivotX: 0.5,
          pivotY: 0.5,
          meshCols: 2,
          meshRows: 2,
        },
        hiddenCape: {
          id: "hiddenCape",
          name: "Hidden Cape",
          w: 800,
          h: 600,
          pivotX: 0.5,
          pivotY: 0.5,
          meshCols: 2,
          meshRows: 2,
        },
      },
      slots: [
        {
          id: "slot_body",
          boneId: "root",
          partId: "body",
          zOrder: 0,
          visible: true,
        },
        {
          id: "slot_hidden",
          boneId: "root",
          partId: "hiddenCape",
          zOrder: 1,
          visible: false,
        },
      ],
    });

    const anim = makeBaseAnim({
      durationFrames: 5,
      boxes: [
        {
          id: "huge_hitbox",
          type: "hitbox",
          boneId: "root",
          keys: [
            {
              frame: 0,
              active: true,
              x: 1000,
              y: 1000,
              w: 2000,
              h: 2000,
            },
          ],
        },
      ],
    });

    const bounds = computeAnimationCharacterBounds(ch, anim);
    expect(bounds).toEqual({
      minX: -20,
      minY: -30,
      maxX: 20,
      maxY: 30,
    });
  });

  it("returns null when character has no bones or visible parts", () => {
    const emptyCh = makeTestCharacter({
      parts: {},
      bones: [],
      slots: [],
    });
    expect(computeAnimationCharacterBounds(emptyCh, makeBaseAnim())).toBeNull();
  });
});
