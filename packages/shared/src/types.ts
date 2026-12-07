export type FacingDirection = "right" | "left";
export type EaseType =
  | "linear"
  | "stepped"
  | "cubic-in"
  | "cubic-out"
  | "cubic-in-out";

export const EASINGS: readonly EaseType[] = [
  "linear",
  "stepped",
  "cubic-in",
  "cubic-out",
  "cubic-in-out",
] as const;

export interface TransformTRS {
  x: number;
  y: number;
  rot: number; // deg
  sx: number;
  sy: number;
}

export const DEFAULT_TRANSFORM: Readonly<TransformTRS> = {
  x: 0,
  y: 0,
  rot: 0,
  sx: 1,
  sy: 1,
};

export interface PartSpec {
  id: string;
  name: string;
  file?: string; // Relative path inside ZIP/R2 (e.g. "parts/dragon_wing_front.svg")
  src?: string;  // Legacy/alias image path
  r2Key?: string;
  kind?: string;
  w: number;
  h: number;
  color?: string;
  pivotX: number; // 0.0 - 1.0
  pivotY: number; // 0.0 - 1.0
  meshCols: number; // Default 4
  meshRows: number; // Default 4
}

export interface BoneSpec {
  id: string;
  role: string; // Free-form role string (e.g. "root", "core", "pelvis", "limb", "wing", "tail", "weapon")
  parentId: string | null;
  length: number;
  notes?: string;
  bindPose: TransformTRS;
}

export interface SlotSpec {
  id: string;
  boneId: string;
  partId: string;
  zOrder: number;
  visible: boolean;
  tags?: string[];
}

export interface PhaseRange {
  name: string; // e.g. "anticipation", "active", "recovery"
  label?: string;
  startFrame: number;
  endFrame: number;
  color?: string;
}

export interface BoneKeyframe extends TransformTRS {
  frame: number;
  ease?: EaseType;
  _aiEdited?: boolean;
}

export interface MeshVertexOffset {
  c: number;
  r: number;
  dx: number;
  dy: number;
}

export interface MeshKeyframe {
  frame: number;
  ease?: EaseType;
  offsets: MeshVertexOffset[];
  _aiEdited?: boolean;
}

export interface SlotOrderKeyframe {
  frame: number;
  zOrder: number;
  ease?: EaseType;
  _aiEdited?: boolean;
}

export interface BoxKeyframe {
  frame: number;
  active: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface CollisionBoxTrack {
  id: string;
  type: "hitbox" | "hurtbox";
  boneId: string;
  payload?: Record<string, unknown>;
  keys: BoxKeyframe[];
}

export interface MotionEvent {
  frame: number;
  name: string;
  params?: Record<string, unknown>;
}

export interface AnimationSpec {
  durationFrames: number;
  loop: boolean;
  phases: PhaseRange[];
  boneTracks: Record<string, BoneKeyframe[]>;
  meshTracks: Record<string, MeshKeyframe[]>;
  slotOrderTracks: Record<string, SlotOrderKeyframe[]>;
  boxes: CollisionBoxTrack[];
  events: MotionEvent[];
}

export interface CharacterSpec {
  id: string;
  projectId?: string;
  name: string;
  archetypeHint?: string;
  notes?: string;
  fps: number;
  facing: FacingDirection;
  parts: Record<string, PartSpec>;
  bones: BoneSpec[];
  slots: SlotSpec[];
  animations: Record<string, AnimationSpec>;
}

export interface WorldBoneTransform {
  bone: BoneSpec;
  x: number;
  y: number;
  rot: number;
  sx: number;
  sy: number;
  local: BoneKeyframe;
}

export interface WorldBoneMapResult {
  world: Map<string, WorldBoneTransform>;
  dir: 1 | -1;
}

export interface ActiveBoxEvaluation extends CollisionBoxTrack {
  current: BoxKeyframe;
}

export interface ExportPayload {
  format: string;
  coordinateSystem: "y-up";
  angleUnit: "deg";
  character: CharacterSpec;
  animationName: string;
  animation: AnimationSpec;
}

export type SyncEventSource = "ai" | "human";

export type SyncEventType =
  | "character.updated"
  | "character.deleted"
  | "animation.updated"
  | "animation.deleted"
  | "asset.updated";

export interface SyncChangeEvent {
  type: SyncEventType;
  characterId?: string;
  animationName?: string;
  assetKey?: string;
  updatedAt: string;
  source: SyncEventSource;
  clientId?: string;
}

export type SyncServerMessage =
  | { kind: "connected"; timestamp: string }
  | { kind: "change"; event: SyncChangeEvent }
  | { kind: "pong"; timestamp: string };
