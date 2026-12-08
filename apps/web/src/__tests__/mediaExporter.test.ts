import type { AnimationSpec } from "@motion-editor/shared";
import { describe, expect, it } from "vitest";
import {
  getPhaseNamesAtFrame,
  pickSupportedVideoMimeType,
  selectContactSheetFrames,
} from "../mediaExporter";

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
