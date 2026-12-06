import { applyEase, lerp } from "./interpolate";
import type { EaseType, MeshKeyframe, MeshVertexOffset } from "./types";

export function createDefaultMeshOffsets(cols = 4, rows = 4): MeshVertexOffset[] {
  const arr: MeshVertexOffset[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      arr.push({ c, r, dx: 0, dy: 0 });
    }
  }
  return arr;
}

function expandOffsets(
  base: MeshVertexOffset[],
  offsets: MeshVertexOffset[] | undefined,
): MeshVertexOffset[] {
  const map = new Map<string, MeshVertexOffset>();
  for (const v of offsets ?? []) {
    map.set(`${v.c}_${v.r}`, v);
  }
  return base.map((b) => {
    const hit = map.get(`${b.c}_${b.r}`);
    return {
      c: b.c,
      r: b.r,
      dx: hit ? hit.dx : 0,
      dy: hit ? hit.dy : 0,
    };
  });
}

export function sampleMeshTrack(
  keys: MeshKeyframe[] | undefined,
  frame: number,
  cols = 4,
  rows = 4,
): MeshVertexOffset[] {
  const base = createDefaultMeshOffsets(cols, rows);
  if (!keys || keys.length === 0) return base;

  const sorted = [...keys].sort((a, b) => a.frame - b.frame);
  if (frame <= sorted[0].frame) {
    return expandOffsets(base, sorted[0].offsets);
  }

  const last = sorted[sorted.length - 1];
  if (frame >= last.frame) {
    return expandOffsets(base, last.offsets);
  }

  for (let i = 0; i < sorted.length - 1; i++) {
    const k0 = sorted[i];
    const k1 = sorted[i + 1];
    if (frame >= k0.frame && frame <= k1.frame) {
      const span = Math.max(1, k1.frame - k0.frame);
      const t = applyEase((frame - k0.frame) / span, k0.ease ?? "linear");
      const a = expandOffsets(base, k0.offsets);
      const b = expandOffsets(base, k1.offsets);
      return a.map((pt, idx) => ({
        c: pt.c,
        r: pt.r,
        dx: lerp(pt.dx, b[idx].dx, t),
        dy: lerp(pt.dy, b[idx].dy, t),
      }));
    }
  }

  return base;
}

export interface UpsertMeshOptions {
  ease?: EaseType;
  aiEdited?: boolean;
}

function cloneKeyframes(keys: MeshKeyframe[]): MeshKeyframe[] {
  return keys.map((k) => ({
    ...k,
    offsets: (k.offsets ?? []).map((o) => ({ ...o })),
  }));
}

function applyMetadata(
  kf: MeshKeyframe,
  options: UpsertMeshOptions | undefined,
  isNew: boolean,
): void {
  if (options?.ease !== undefined) {
    kf.ease = options.ease;
  } else if (isNew && kf.ease === undefined) {
    kf.ease = "cubic-out";
  }

  if (options?.aiEdited === true) {
    kf._aiEdited = true;
  } else if (options?.aiEdited === false) {
    delete kf._aiEdited;
  }
}

export function upsertMeshVertexOffset(
  keys: MeshKeyframe[],
  frame: number,
  c: number,
  r: number,
  dx: number,
  dy: number,
  options?: UpsertMeshOptions,
): MeshKeyframe[] {
  const next = cloneKeyframes(keys);
  let kf = next.find((k) => k.frame === frame);
  const isNew = !kf;

  if (!kf) {
    const sampled = sampleMeshTrack(keys, frame, 4, 4);
    kf = { frame, ease: options?.ease ?? "cubic-out", offsets: sampled };
    next.push(kf);
  }

  const hit = kf.offsets.find((v) => v.c === c && v.r === r);
  if (hit) {
    hit.dx = dx;
    hit.dy = dy;
  } else {
    kf.offsets.push({ c, r, dx, dy });
  }

  applyMetadata(kf, options, isNew);
  next.sort((a, b) => a.frame - b.frame);
  return next;
}

export function upsertMeshKeyframeOffsets(
  keys: MeshKeyframe[],
  frame: number,
  offsets: MeshVertexOffset[],
  options?: UpsertMeshOptions,
): MeshKeyframe[] {
  const next = cloneKeyframes(keys);
  let kf = next.find((k) => k.frame === frame);
  const isNew = !kf;

  if (!kf) {
    kf = { frame, ease: options?.ease ?? "cubic-out", offsets: [] };
    next.push(kf);
  }

  const merged = new Map<string, MeshVertexOffset>();
  for (const existing of kf.offsets) {
    merged.set(`${existing.c}_${existing.r}`, { ...existing });
  }
  for (const incoming of offsets) {
    merged.set(`${incoming.c}_${incoming.r}`, {
      c: incoming.c,
      r: incoming.r,
      dx: incoming.dx,
      dy: incoming.dy,
    });
  }
  kf.offsets = Array.from(merged.values());

  applyMetadata(kf, options, isNew);
  next.sort((a, b) => a.frame - b.frame);
  return next;
}
