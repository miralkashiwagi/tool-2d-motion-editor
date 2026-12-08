import {
  buildExportPayload,
  buildMotionSummary,
  createEmptyAnimation,
  DEFAULT_TRANSFORM,
  diffAnimations,
  diffCharacterRigs,
  EASINGS,
  formatAnimationDiffSummary,
  formatRigDiffMarkdown,
  upsertMeshKeyframeOffsets,
  type AnimationSpec,
  type BoneKeyframe,
  type BoneSpec,
  type BoxKeyframe,
  type CharacterRigSnapshot,
  type CharacterSpec,
  type CollisionBoxTrack,
  type EaseType,
  type FacingDirection,
  type MeshVertexOffset,
  type MotionEvent,
  type PartSpec,
  type PhaseRange,
  type SlotOrderKeyframe,
  type SlotSpec,
} from "@motion-editor/shared";
import {
  buildCreatePartImagePromptText,
  buildPartImageGuideData,
  buildPlanCharacterPartAssetsPromptText,
  CHARACTER_IMAGE_GUIDE_URI_TEMPLATE,
  ImageGuideError,
  PART_IMAGE_GUIDE_URI,
} from "./imageGuide";
import {
  buildDesignNaturalMotionPromptText,
  buildMotionCraftGuideData,
  buildRefineMotionFeedbackPromptText,
  MOTION_CRAFT_GUIDE_URI,
} from "./motionGuide";
import {
  attachPartAsset,
  createSnapshot,
  getAnimation,
  getCharacter,
  getRevision,
  listCharacters,
  listRevisions,
  MAX_D1_ASSET_BYTES,
  putAnimation,
  resolveMaxMcpAssetBytes,
  StorageError,
  upsertCharacter,
  type Env,
} from "./storage";
import { notifySyncHub } from "./syncHub";

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

interface McpToolResult {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

const VALID_EASINGS = new Set<string>(EASINGS);

const MCP_INSTRUCTIONS = [
  "tool-2d-motion-editor MCP Server Conventions:",
  "- Coordinate system: y-up (character-local: +x is forward, +y is up, origin (0, 0) is at the character's feet).",
  "- Angle unit: deg (degrees, counter-clockwise CCW is positive).",
  "- Bones: bindPose (x, y, rot, sx, sy) is parent-bone local (NOT world coordinates). At rot=0, bone length extends along +Y (upward), which differs by 90 deg from +X-based tools like Spine.",
  "- Keyframes: boneTracks and upsert_bone_keyframes values (x, y, rot, sx, sy) are parent-local ABSOLUTE values (NOT deltas from bindPose). Only omitted fields fall back to an existing keyframe at the same frame or the bone's bindPose.",
  "- Part pivots: pivotX and pivotY are normalized 0.0-1.0 (NOT pixels) with image top-left origin (pivotX=0 left / 1 right, pivotY=0 top / 1 bottom).",
  "- Mesh deformation: meshTracks and upsert_mesh_keyframes use c (0..meshCols-1), r (0..meshRows-1), dx, dy in part image-local space (+x right, +y down, pixels).",
  "- Hitboxes/Hurtboxes: boxes and set_attack_window x, y are y-up offsets from the target boneId's world position (rotation not applied), with center-based w, h. startFrame..endFrame are inclusive on both ends.",
  "- Animations: Omit upsert_character.animations when registering a new character rig unless providing requested motion data. Animation editing tools (set_attack_window, upsert_bone_keyframes, upsert_mesh_keyframes) automatically create missing target animations by animationName.",
  "- Part images: Register part images via upload_part_asset (if inline SVG or data:image/... is passed to upsert_character parts[id].src, it is automatically stored as an asset with r2Key).",
  "- Image creation guidance: Before creating/generating part images or writing image-generation prompts, call get_image_creation_guide (or read motion-editor://guides/part-image-creation). Art style is unconstrained; parts require transparent backgrounds, neutral bind pose, and joint overlap margins.",
  "- Motion craft & feedback guidance: Before authoring a new animation or refining unnatural motion from user feedback, video, or contact sheet, call get_motion_craft_guide (or read motion-editor://guides/motion-craft) for easing, anticipation, overlap/lag, and feedback-to-keyframe recipes.",
  "- Workflow: Before converting external motion data or calling upsert_character, call get_schema_guide to inspect the exact schema and sample JSON. When editing existing characters/animations, follow: get_character_rig / get_animation -> create_snapshot -> edit tools (upsert_bone_keyframes, upsert_mesh_keyframes, set_attack_window).",
].join("\n");

const EASE_SCHEMA = {
  type: "string",
  enum: [...EASINGS],
  description: "Interpolation curve to the next keyframe (default linear).",
};

const ANIMATION_SPEC_SCHEMA = {
  type: "object",
  description:
    "AnimationSpec object containing timing, phases, tracks, collision boxes, and events.",
  properties: {
    durationFrames: {
      type: "number",
      description: "Positive total duration in frames (default 36).",
    },
    loop: {
      type: "boolean",
      description: "Whether the animation loops (default false).",
    },
    phases: {
      type: "array",
      description:
        "Motion phase ranges (e.g. anticipation, active, recovery).",
      items: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description: "Phase identifier (e.g. anticipation, active, recovery).",
          },
          label: {
            type: "string",
            description: "Optional UI display label.",
          },
          startFrame: {
            type: "number",
            description: "Inclusive start frame.",
          },
          endFrame: {
            type: "number",
            description: "Inclusive end frame.",
          },
          color: {
            type: "string",
            description: "Optional hex/CSS color for timeline display.",
          },
        },
        required: ["name", "startFrame", "endFrame"],
        additionalProperties: false,
      },
    },
    boneTracks: {
      type: "object",
      description:
        "Map of boneId -> array of BoneKeyframe. x, y, rot, sx, sy are parent-local ABSOLUTE values (NOT deltas from bindPose); omitted fields inherit from bone bindPose.",
      additionalProperties: {
        type: "array",
        items: {
          type: "object",
          properties: {
            frame: { type: "number", description: "Keyframe frame index." },
            x: {
              type: "number",
              description: "Parent-local absolute X in px (+x forward).",
            },
            y: {
              type: "number",
              description: "Parent-local absolute Y in px (+y up).",
            },
            rot: {
              type: "number",
              description: "Parent-local absolute angle in deg (CCW positive).",
            },
            sx: { type: "number", description: "Local X scale (default 1)." },
            sy: { type: "number", description: "Local Y scale (default 1)." },
            ease: EASE_SCHEMA,
            _aiEdited: {
              type: "boolean",
              description: "Optional flag marking AI-authored keyframes.",
            },
          },
          required: ["frame"],
          additionalProperties: false,
        },
      },
    },
    meshTracks: {
      type: "object",
      description:
        "Map of slotId -> array of MeshKeyframe in part image-local space (+x right, +y down, pixels).",
      additionalProperties: {
        type: "array",
        items: {
          type: "object",
          properties: {
            frame: { type: "number", description: "Keyframe frame index." },
            ease: EASE_SCHEMA,
            offsets: {
              type: "array",
              description: "Grid mesh vertex offsets at this frame.",
              items: {
                type: "object",
                properties: {
                  c: {
                    type: "number",
                    description: "Column index (0..meshCols-1).",
                  },
                  r: {
                    type: "number",
                    description: "Row index (0..meshRows-1).",
                  },
                  dx: {
                    type: "number",
                    description: "Image-local X offset in px (+x right).",
                  },
                  dy: {
                    type: "number",
                    description: "Image-local Y offset in px (+y down).",
                  },
                },
                required: ["c", "r", "dx", "dy"],
                additionalProperties: false,
              },
            },
            _aiEdited: {
              type: "boolean",
              description: "Optional flag marking AI-authored keyframes.",
            },
          },
          required: ["frame", "offsets"],
          additionalProperties: false,
        },
      },
    },
    slotOrderTracks: {
      type: "object",
      description: "Map of slotId -> array of SlotOrderKeyframe.",
      additionalProperties: {
        type: "array",
        items: {
          type: "object",
          properties: {
            frame: { type: "number", description: "Keyframe frame index." },
            zOrder: {
              type: "number",
              description: "Draw order at this frame (smaller behind, larger in front).",
            },
            ease: EASE_SCHEMA,
            _aiEdited: {
              type: "boolean",
              description: "Optional flag marking AI-authored keyframes.",
            },
          },
          required: ["frame", "zOrder"],
          additionalProperties: false,
        },
      },
    },
    boxes: {
      type: "array",
      description: "Collision box tracks (hitbox or hurtbox).",
      items: {
        type: "object",
        properties: {
          id: { type: "string", description: "Unique collision box track ID." },
          type: {
            type: "string",
            enum: ["hitbox", "hurtbox"],
            description: "Collision box type.",
          },
          boneId: {
            type: "string",
            description: "Anchor bone ID whose world position provides the origin.",
          },
          payload: {
            type: "object",
            description: "Optional gameplay metadata (e.g. damage, knockbackX).",
          },
          keys: {
            type: "array",
            description: "Stepped keyframes controlling box active state and bounds.",
            items: {
              type: "object",
              properties: {
                frame: { type: "number", description: "Keyframe frame index." },
                active: { type: "boolean", description: "Whether box is active from this frame." },
                x: {
                  type: "number",
                  description: "y-up X offset from boneId world position (unrotated, center-based).",
                },
                y: {
                  type: "number",
                  description: "y-up Y offset from boneId world position (unrotated, center-based).",
                },
                w: { type: "number", description: "Box width in px (center-based)." },
                h: { type: "number", description: "Box height in px (center-based)." },
              },
              required: ["frame", "active", "x", "y", "w", "h"],
              additionalProperties: false,
            },
          },
        },
        required: ["id", "type", "boneId", "keys"],
        additionalProperties: false,
      },
    },
    events: {
      type: "array",
      description: "Frame-triggered motion events (e.g. play_se, spawn_vfx).",
      items: {
        type: "object",
        properties: {
          frame: { type: "number", description: "Exact trigger frame." },
          name: { type: "string", description: "Event name." },
          params: { type: "object", description: "Optional event parameters." },
        },
        required: ["frame", "name"],
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
};

const MCP_TOOLS = [
  {
    name: "list_characters",
    description:
      "List registered characters with their IDs, names, archetype hints, and animation names.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "get_schema_guide",
    description:
      "Return the canonical coordinate/rig/animation conventions, external-format conversion checklist, and minimal runnable JSON examples for upsert_character, upsert_bone_keyframes, upsert_mesh_keyframes, and set_attack_window. Call this before registering or converting motion data.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "get_image_creation_guide",
    description:
      "Return style-agnostic technical guidelines, asset limits, reusable English/Japanese prompt templates, and optional character/part-specific rig briefs for creating 2D motion editor part images. Call this before generating or requesting character part images.",
    inputSchema: {
      type: "object",
      properties: {
        characterId: {
          type: "string",
          description:
            "Optional character ID to include character-specific rig, slot, bone, pivot, and mesh briefs.",
        },
        partId: {
          type: "string",
          description:
            "Optional part ID within the specified character (requires characterId).",
        },
        artStyle: {
          type: "string",
          description:
            "Optional art style / taste description. Leave omitted when unspecified so the user's or project's own style is followed without restriction.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_motion_craft_guide",
    description:
      "Return 2-stage natural 2D motion authoring principles (easing, anticipation, overshoot, 2-4f overlap/lag, grounding, squash/stretch), feedback-to-keyframe translation recipes, visual critique rubric for videos/contact sheets, and optional character/animation/feedback context.",
    inputSchema: {
      type: "object",
      properties: {
        characterId: {
          type: "string",
          description:
            "Optional character ID to include rig hierarchy, bindPose, slots/meshes, and existing animation names.",
        },
        animationName: {
          type: "string",
          description:
            "Optional target animation name to include current durationFrames, loop, phases, and used bone/mesh tracks if present.",
        },
        feedback: {
          type: "string",
          description:
            "Optional user or visual critique feedback (Japanese or English) to highlight matching parameter-adjustment recipes.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "upsert_character",
    description:
      "Register a new character with its rig (bones, slots, parts, optional animations) from game data, or update an existing character's rig. Uses y-up, deg CCW, parent-local bindPose, +Y bone axis at rot=0, absolute parent-local keyframes (NOT deltas), and normalized 0..1 top-left part pivots. Omit animations when registering a new character rig; set_attack_window, upsert_bone_keyframes, and upsert_mesh_keyframes automatically create missing target animations by animationName. When updating an existing character, omitting animations preserves existing animations stored on the server. Inline data:image/... or raw <svg> in parts[id].src is automatically saved as an asset (or use upload_part_asset).",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Unique character ID" },
        name: { type: "string", description: "Display character name" },
        projectId: { type: "string", description: "Optional project ID" },
        archetypeHint: {
          type: "string",
          description: "Optional archetype hint (e.g. dragon_wyvern, bipedal_warrior)",
        },
        notes: { type: "string", description: "Optional character/rig notes" },
        fps: { type: "number", description: "Frames per second (default 60)" },
        facing: {
          type: "string",
          enum: ["left", "right"],
          description: "Default facing direction (default right)",
        },
        bones: {
          type: "array",
          description: "Array of BoneSpec objects defining the skeleton hierarchy",
          items: {
            type: "object",
            properties: {
              id: { type: "string", description: "Unique bone ID (duplicates are rejected)" },
              role: {
                type: "string",
                description:
                  "Free-form bone role (e.g. root, core, pelvis, limb, wing, tail, weapon; default limb)",
              },
              parentId: {
                type: ["string", "null"],
                description: "Parent bone ID, or null for a root bone",
              },
              length: {
                type: "number",
                description:
                  "Visual/rig bone length in px extending along local +Y (upward) at rot=0 (unlike Spine's +X axis)",
              },
              notes: {
                type: "string",
                description: "Optional rig or motion notes for this bone",
              },
              bindPose: {
                type: "object",
                description:
                  "Parent-local rest transform (NOT world coordinates). Omitted fields default to {x:0, y:0, rot:0, sx:1, sy:1}.",
                properties: {
                  x: {
                    type: "number",
                    description: "Parent-local X offset in px (+x forward, default 0)",
                  },
                  y: {
                    type: "number",
                    description: "Parent-local Y offset in px (+y up, default 0)",
                  },
                  rot: {
                    type: "number",
                    description: "Parent-local angle in degrees (CCW positive, default 0)",
                  },
                  sx: {
                    type: "number",
                    description: "Parent-local X scale (default 1)",
                  },
                  sy: {
                    type: "number",
                    description: "Parent-local Y scale (default 1)",
                  },
                },
                additionalProperties: false,
              },
            },
            required: ["id"],
            additionalProperties: false,
          },
        },
        slots: {
          type: "array",
          description: "Optional array of SlotSpec objects (default [])",
          items: {
            type: "object",
            properties: {
              id: {
                type: "string",
                description: "Unique slot ID (referenced by meshTracks and slotOrderTracks)",
              },
              boneId: {
                type: "string",
                description: "ID of the BoneSpec driving this slot",
              },
              partId: {
                type: "string",
                description: "ID of the PartSpec in parts rendered by this slot",
              },
              zOrder: {
                type: "number",
                description: "Draw order (smaller behind, larger in front; default 0)",
              },
              visible: {
                type: "boolean",
                description: "Initial visibility (default true)",
              },
              tags: {
                type: "array",
                description: "Optional string tags for categorizing the slot",
                items: { type: "string" },
              },
            },
            required: ["id", "boneId", "partId"],
            additionalProperties: false,
          },
        },
        parts: {
          type: "object",
          description: "Optional object map of PartSpec by partId (default {})",
          additionalProperties: {
            type: "object",
            properties: {
              id: {
                type: "string",
                description: "Part ID (defaults to the map key when omitted)",
              },
              name: {
                type: "string",
                description: "Display name (defaults to part id)",
              },
              file: {
                type: "string",
                description: "Relative asset path inside ZIP/R2 (e.g. parts/blade.svg)",
              },
              src: {
                type: "string",
                description:
                  "Optional image URL, legacy relative path, or inline data:image/... / raw <svg> markup. Using upload_part_asset is recommended; if an inline data:image/... URI or raw <svg> is passed here, it is automatically stored as an asset and assigned an r2Key.",
              },
              r2Key: {
                type: "string",
                description: "Optional storage object key for the uploaded asset",
              },
              kind: {
                type: "string",
                description: "Optional part category (e.g. body, wing, weapon)",
              },
              w: { type: "number", description: "Part image width in pixels (default 64)" },
              h: { type: "number", description: "Part image height in pixels (default 64)" },
              color: {
                type: "string",
                description: "Optional fallback hex color for placeholder rendering",
              },
              pivotX: {
                type: "number",
                description:
                  "Normalized X pivot in [0.0, 1.0] from image LEFT edge (NOT pixels; 0=left, 0.5=center, 1=right; default 0.5)",
              },
              pivotY: {
                type: "number",
                description:
                  "Normalized Y pivot in [0.0, 1.0] from image TOP edge (NOT pixels; 0=top, 0.5=center, 1=bottom; default 0.5)",
              },
              meshCols: {
                type: "number",
                description: "Grid mesh column count (default 4; valid vertex c is 0..meshCols-1)",
              },
              meshRows: {
                type: "number",
                description: "Grid mesh row count (default 4; valid vertex r is 0..meshRows-1)",
              },
            },
            additionalProperties: false,
          },
        },
        animations: {
          type: "object",
          description:
            "Optional object map of animationName -> AnimationSpec. Omit when registering a new character rig unless providing requested animations; set_attack_window, upsert_bone_keyframes, and upsert_mesh_keyframes automatically create missing target animations by animationName. Validated strictly; if omitted on update, existing animations are preserved.",
          additionalProperties: ANIMATION_SPEC_SCHEMA,
        },
      },
      required: ["id", "name", "bones"],
      additionalProperties: false,
    },
  },
  {
    name: "get_character_rig",
    description:
      "Get a character's bones (id, role, parentId, length, notes, bindPose), slots, and part metadata.",
    inputSchema: {
      type: "object",
      properties: {
        characterId: { type: "string", description: "Target character ID" },
      },
      required: ["characterId"],
      additionalProperties: false,
    },
  },
  {
    name: "get_animation",
    description:
      "Get an animation's durationFrames, loop, phases, boneTracks, meshTracks, slotOrderTracks, boxes, and events.",
    inputSchema: {
      type: "object",
      properties: {
        characterId: { type: "string" },
        animationName: { type: "string" },
      },
      required: ["characterId", "animationName"],
      additionalProperties: false,
    },
  },
  {
    name: "create_snapshot",
    description:
      "Create a revision snapshot of the current animation in D1 and R2 before editing.",
    inputSchema: {
      type: "object",
      properties: {
        characterId: { type: "string" },
        animationName: { type: "string" },
        source: { type: "string", enum: ["human", "ai"] },
        note: { type: "string" },
      },
      required: ["characterId", "animationName"],
      additionalProperties: false,
    },
  },
  {
    name: "upsert_bone_keyframes",
    description:
      "Add or update bone keyframes with _aiEdited=true. x, y, rot, sx, sy are parent-local ABSOLUTE values (y-up, deg CCW), NOT deltas from bindPose; only omitted fields fall back to an existing keyframe at the same frame or the bone's bindPose. Non-existent boneIds are skipped with warnings.",
    inputSchema: {
      type: "object",
      properties: {
        characterId: { type: "string", description: "Target character ID" },
        animationName: { type: "string", description: "Target animation name (created if absent)" },
        keyframes: {
          type: "array",
          description: "Array of parent-local absolute bone keyframes",
          items: {
            type: "object",
            properties: {
              boneId: { type: "string", description: "Target bone ID" },
              frame: { type: "number", description: "Keyframe frame index" },
              x: {
                type: "number",
                description:
                  "Parent-local absolute X in px (+x forward, NOT a delta from bindPose). Defaults to existing key or bindPose.x.",
              },
              y: {
                type: "number",
                description:
                  "Parent-local absolute Y in px (+y up, NOT a delta from bindPose). Defaults to existing key or bindPose.y.",
              },
              rot: {
                type: "number",
                description:
                  "Parent-local absolute angle in degrees CCW (NOT a delta from bindPose). Defaults to existing key or bindPose.rot.",
              },
              sx: {
                type: "number",
                description:
                  "Parent-local absolute X scale (NOT a delta from bindPose). Defaults to existing key or bindPose.sx.",
              },
              sy: {
                type: "number",
                description:
                  "Parent-local absolute Y scale (NOT a delta from bindPose). Defaults to existing key or bindPose.sy.",
              },
              ease: EASE_SCHEMA,
            },
            required: ["boneId", "frame"],
            additionalProperties: false,
          },
        },
      },
      required: ["characterId", "animationName", "keyframes"],
      additionalProperties: false,
    },
  },
  {
    name: "upsert_mesh_keyframes",
    description:
      "Add or update grid mesh vertex offsets (c, r, dx, dy) for slots with _aiEdited=true in part image-local space (+x right, +y down, pixels). Non-existent slotIds are skipped with warnings.",
    inputSchema: {
      type: "object",
      properties: {
        characterId: { type: "string", description: "Target character ID" },
        animationName: { type: "string", description: "Target animation name (created if absent)" },
        keyframes: {
          type: "array",
          description: "Array of slot mesh keyframes",
          items: {
            type: "object",
            properties: {
              slotId: { type: "string", description: "Target slot ID" },
              frame: { type: "number", description: "Keyframe frame index" },
              ease: EASE_SCHEMA,
              offsets: {
                type: "array",
                description: "Vertex offsets in part image-local space (+x right, +y down, px)",
                items: {
                  type: "object",
                  properties: {
                    c: { type: "number", description: "Grid column index (0..meshCols-1)" },
                    r: { type: "number", description: "Grid row index (0..meshRows-1)" },
                    dx: {
                      type: "number",
                      description: "Image-local X displacement in pixels (+x right)",
                    },
                    dy: {
                      type: "number",
                      description: "Image-local Y displacement in pixels (+y down)",
                    },
                  },
                  required: ["c", "r", "dx", "dy"],
                  additionalProperties: false,
                },
              },
            },
            required: ["slotId", "frame", "offsets"],
            additionalProperties: false,
          },
        },
      },
      required: ["characterId", "animationName", "keyframes"],
      additionalProperties: false,
    },
  },
  {
    name: "set_attack_window",
    description:
      "Configure attack phases (anticipation/active/recovery), active hitbox range with payload metadata, and motion events in one call. Hitbox x, y are y-up offsets from boneId world position (unrotated, center-based w, h), and startFrame..endFrame are inclusive on both ends.",
    inputSchema: {
      type: "object",
      properties: {
        characterId: { type: "string", description: "Target character ID" },
        animationName: { type: "string", description: "Target animation name (created if absent)" },
        durationFrames: { type: "number", description: "Optional total animation duration in frames" },
        loop: { type: "boolean", description: "Optional loop flag" },
        phases: {
          type: "array",
          description: "Attack phase ranges (startFrame and endFrame are inclusive)",
          items: {
            type: "object",
            properties: {
              name: { type: "string", description: "Phase name (e.g. anticipation, active, recovery)" },
              label: { type: "string", description: "Optional UI display label" },
              startFrame: { type: "number", description: "Inclusive start frame" },
              endFrame: { type: "number", description: "Inclusive end frame" },
              color: { type: "string", description: "Optional hex/CSS color" },
            },
            required: ["name", "startFrame", "endFrame"],
            additionalProperties: false,
          },
        },
        hitbox: {
          type: "object",
          description:
            "Active hitbox window. x, y are y-up offsets from boneId world position (rotation not applied); w, h are center-based dimensions; startFrame..endFrame are inclusive.",
          properties: {
            id: { type: "string", description: "Hitbox track ID (default hitbox_main)" },
            boneId: {
              type: "string",
              description: "Anchor bone ID whose world position provides the offset origin",
            },
            startFrame: {
              type: "number",
              description: "First active frame (inclusive)",
            },
            endFrame: {
              type: "number",
              description: "Last active frame (inclusive; deactivated at endFrame + 1)",
            },
            x: {
              type: "number",
              description:
                "y-up X offset in px from target boneId world position (rotation not applied, center-based)",
            },
            y: {
              type: "number",
              description:
                "y-up Y offset in px from target boneId world position (rotation not applied, center-based)",
            },
            w: { type: "number", description: "Hitbox width in px (centered at offset)" },
            h: { type: "number", description: "Hitbox height in px (centered at offset)" },
            payload: { type: "object", description: "Optional gameplay hit payload (damage, knockback, etc.)" },
          },
          required: ["boneId", "startFrame", "endFrame", "x", "y", "w", "h"],
          additionalProperties: false,
        },
        events: {
          type: "array",
          description: "Frame-triggered motion events",
          items: {
            type: "object",
            properties: {
              frame: { type: "number", description: "Trigger frame" },
              name: { type: "string", description: "Event name" },
              params: { type: "object", description: "Optional event parameters" },
            },
            required: ["frame", "name"],
            additionalProperties: false,
          },
        },
        replaceEvents: {
          type: "boolean",
          description: "If true, replace all existing events instead of merging by (frame, name)",
        },
      },
      required: ["characterId", "animationName"],
      additionalProperties: false,
    },
  },
  {
    name: "list_revisions",
    description:
      "List saved revision snapshots (id, source, note, createdAt) for an animation, newest first.",
    inputSchema: {
      type: "object",
      properties: {
        characterId: { type: "string" },
        animationName: { type: "string" },
        limit: {
          type: "number",
          description: "Max number of revisions to return (default 20).",
        },
      },
      required: ["characterId", "animationName"],
      additionalProperties: false,
    },
  },
  {
    name: "get_motion_diff",
    description:
      "Compare two animation states (default: latest AI snapshot vs current saved animation) and return structured diff + Markdown summary + human notes.",
    inputSchema: {
      type: "object",
      properties: {
        characterId: { type: "string" },
        animationName: { type: "string" },
        baseRevisionId: {
          type: "string",
          description:
            "Optional baseline revision ID. Defaults to the latest 'ai' revision (or latest prior revision).",
        },
        targetRevisionId: {
          type: "string",
          description:
            "Optional target revision ID. Defaults to the current saved animation.",
        },
      },
      required: ["characterId", "animationName"],
      additionalProperties: false,
    },
  },
  {
    name: "get_export_payload",
    description:
      "Export full keshin-action-2d-v1 JSON payload and Markdown motion summary for game implementation.",
    inputSchema: {
      type: "object",
      properties: {
        characterId: { type: "string" },
        animationName: { type: "string" },
      },
      required: ["characterId", "animationName"],
      additionalProperties: false,
    },
  },
  {
    name: "upload_part_asset",
    description:
      "Attach a lightweight image asset (SVG text or base64-encoded PNG/WebP/JPEG/GIF, default limit 64KB) to an existing character part. To avoid token bloat, larger images (>64KB) are rejected—use HTTP POST /api/characters/{characterId}/parts/{partId}/asset or the Web UI instead.",
    inputSchema: {
      type: "object",
      properties: {
        characterId: { type: "string", description: "Target character ID" },
        partId: { type: "string", description: "Target part ID" },
        svg: {
          type: "string",
          description: "Raw SVG markup text (specify either svg or dataBase64, not both)",
        },
        dataBase64: {
          type: "string",
          description:
            "Base64-encoded image bytes or data:<mime>;base64,... URI (specify either svg or dataBase64, not both)",
        },
        contentType: {
          type: "string",
          description:
            "Optional image MIME type (image/png, image/webp, image/jpeg, image/gif, image/svg+xml)",
        },
        filename: {
          type: "string",
          description: "Optional asset filename (e.g. wing_front.png)",
        },
        w: {
          type: "number",
          description: "Optional positive width override",
        },
        h: {
          type: "number",
          description: "Optional positive height override",
        },
      },
      required: ["characterId", "partId"],
      additionalProperties: false,
    },
  },
] as const;

function jsonRpcSuccess(
  id: string | number | null,
  result: unknown,
  headers?: HeadersInit,
): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      ...headers,
    },
  });
}

function jsonRpcError(
  id: string | number | null,
  code: number,
  message: string,
  headers?: HeadersInit,
): Response {
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      id,
      error: { code, message },
    }),
    {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        ...headers,
      },
    },
  );
}

function toolError(text: string): McpToolResult {
  return {
    content: [{ type: "text", text }],
    isError: true,
  };
}

function toolSuccess(
  summary: string,
  structuredContent: Record<string, unknown>,
  options?: {
    omitJsonContent?: boolean;
    contentData?: Record<string, unknown>;
  },
): McpToolResult {
  const content: Array<{ type: "text"; text: string }> = [
    { type: "text", text: summary },
  ];
  if (!options?.omitJsonContent) {
    content.push({
      type: "text",
      text: JSON.stringify(options?.contentData ?? structuredContent),
    });
  }
  return {
    content,
    structuredContent,
  };
}

async function handleListCharacters(env: Env): Promise<McpToolResult> {
  const characters = await listCharacters(env);
  const names =
    characters
      .map(
        (c) =>
          `${c.id} (${c.name}${c.archetypeHint ? `, ${c.archetypeHint}` : ""}: [${c.animationNames.join(", ")}])`,
      )
      .join("; ") || "none";
  return toolSuccess(
    `Listed ${characters.length} character(s): ${names}.`,
    { characters },
  );
}

function handleGetSchemaGuide(): McpToolResult {
  const conventions = {
    coordinateSystem: {
      space: "y-up",
      forwardAxis: "+x",
      upAxis: "+y",
      origin: "(0, 0) at character feet",
    },
    angleUnit: "deg (counter-clockwise CCW positive)",
    boneAxis: "At rot=0, bone length extends along +Y (upward), 90 deg rotated from +X tools like Spine.",
    bindPoseSpace: "Parent-bone local (NOT world coordinates).",
    keyframeSemantics:
      "boneTracks and upsert_bone_keyframes (x, y, rot, sx, sy) are parent-local ABSOLUTE values, NOT deltas from bindPose. Omitted fields fall back to existing keyframe or bindPose.",
    pivotConvention:
      "pivotX and pivotY are normalized 0.0-1.0 (NOT pixels) with top-left image origin (pivotX: 0=left..1=right, pivotY: 0=top..1=bottom).",
    meshSpace:
      "meshTracks and upsert_mesh_keyframes use c (0..meshCols-1), r (0..meshRows-1), dx, dy in part image-local space (+x right, +y down, pixels).",
    boxOffsetConvention:
      "boxes and set_attack_window (x, y, w, h) are y-up offsets from target boneId world position (rotation not applied), center-based w/h. startFrame..endFrame are inclusive.",
    animationCreation:
      "Omit upsert_character.animations when registering a new character rig unless providing requested motion data. Animation editing tools (set_attack_window, upsert_bone_keyframes, and upsert_mesh_keyframes) automatically create missing target animations by animationName.",
    partAssets:
      "Call get_image_creation_guide before generating or preparing part images (art style is unconstrained; parts require transparent backgrounds, neutral bind pose, and joint overlap). Use upload_part_asset to attach part images (SVG or base64 PNG/WebP/JPEG/GIF). Inline data:image/... URIs or raw <svg> passed in upsert_character parts[id].src are automatically stored as assets with r2Key.",
    editingWorkflow: [
      "get_schema_guide (before converting/registering)",
      "get_character_rig / get_animation (when inspecting existing data)",
      "create_snapshot (before modifying existing animations)",
      "upsert_character / upload_part_asset / upsert_bone_keyframes / upsert_mesh_keyframes / set_attack_window",
    ],
  };

  const conversionChecklist = [
    "Radians -> Degrees: deg = rad * 180 / Math.PI (CCW positive in y-up).",
    "Y-down -> Y-up: invert Y positions (y_yup = -y_ydown) and flip angle sign if source uses CW-positive in Y-down.",
    "World -> Parent-local: convert world bone transforms to parent-relative (x, y, rot, sx, sy) before setting bindPose or boneTracks.",
    "+X bone axis -> +Y bone axis: rotate bone base orientation by -90 deg (or adjust child/part attachment) because rot=0 points along +Y here.",
    "Delta keyframes -> Absolute parent-local keyframes: add bindPose to delta values (abs = bindPose + delta) rather than passing deltas.",
    "Pixel pivots -> Normalized 0..1 top-left: pivotX = px / w, pivotY = py / h (from top edge).",
  ];

  const examples = {
    upsert_character: {
      id: "slime_knight",
      name: "Slime Knight",
      fps: 60,
      facing: "right",
      bones: [
        {
          id: "root",
          role: "root",
          parentId: null,
          length: 0,
          bindPose: { x: 0, y: 0, rot: 0, sx: 1, sy: 1 },
        },
        {
          id: "tail",
          role: "tail",
          parentId: "root",
          length: 40,
          bindPose: { x: -12, y: 18, rot: -20, sx: 1, sy: 1 },
        },
      ],
      slots: [
        { id: "slot_tail", boneId: "tail", partId: "tail_part", zOrder: 1, visible: true },
      ],
      parts: {
        tail_part: {
          id: "tail_part",
          name: "Tail",
          w: 64,
          h: 64,
          pivotX: 0.5,
          pivotY: 0.9,
          meshCols: 4,
          meshRows: 4,
        },
      },
    },
    upsert_bone_keyframes: {
      characterId: "slime_knight",
      animationName: "tail_slam",
      keyframes: [
        { boneId: "tail", frame: 5, rot: -45, ease: "cubic-in" },
        { boneId: "tail", frame: 10, x: -12, y: 18, rot: 75, sx: 1.1, sy: 1, ease: "cubic-out" },
      ],
    },
    upsert_mesh_keyframes: {
      characterId: "slime_knight",
      animationName: "tail_slam",
      keyframes: [
        {
          slotId: "slot_tail",
          frame: 10,
          ease: "cubic-out",
          offsets: [{ c: 3, r: 0, dx: 10, dy: -6 }],
        },
      ],
    },
    set_attack_window: {
      characterId: "slime_knight",
      animationName: "tail_slam",
      durationFrames: 30,
      loop: false,
      phases: [
        { name: "anticipation", startFrame: 0, endFrame: 9 },
        { name: "active", startFrame: 10, endFrame: 16 },
        { name: "recovery", startFrame: 17, endFrame: 29 },
      ],
      hitbox: {
        id: "hitbox_tail",
        boneId: "tail",
        startFrame: 10,
        endFrame: 16,
        x: 24,
        y: 12,
        w: 50,
        h: 40,
        payload: { damage: 18 },
      },
      events: [{ frame: 10, name: "play_se", params: { cue: "tail_hit" } }],
    },
  };

  const markdownGuide = [
    "# tool-2d-motion-editor Schema & Coordinate Guide",
    "",
    "## Conventions",
    `- **Coordinate system**: \`${conventions.coordinateSystem.space}\` (${conventions.coordinateSystem.forwardAxis} forward, ${conventions.coordinateSystem.upAxis} up, origin ${conventions.coordinateSystem.origin})`,
    `- **Angles**: \`${conventions.angleUnit}\``,
    `- **Bone axis**: ${conventions.boneAxis}`,
    `- **bindPose**: ${conventions.bindPoseSpace}`,
    `- **Keyframes**: ${conventions.keyframeSemantics}`,
    `- **Part pivots**: ${conventions.pivotConvention}`,
    `- **Mesh offsets**: ${conventions.meshSpace}`,
    `- **Collision boxes**: ${conventions.boxOffsetConvention}`,
    `- **Animation creation**: ${conventions.animationCreation}`,
    `- **Part assets**: ${conventions.partAssets}`,
    `- **Workflow**: ${conventions.editingWorkflow.join(" -> ")}`,
    "",
    "## External Format Conversion Checklist",
    ...conversionChecklist.map((item) => `- ${item}`),
    "",
    "## Minimal Runnable Examples",
    "### upsert_character",
    "```json",
    JSON.stringify(examples.upsert_character, null, 2),
    "```",
    "### upsert_bone_keyframes",
    "```json",
    JSON.stringify(examples.upsert_bone_keyframes, null, 2),
    "```",
    "### upsert_mesh_keyframes",
    "```json",
    JSON.stringify(examples.upsert_mesh_keyframes, null, 2),
    "```",
    "### set_attack_window",
    "```json",
    JSON.stringify(examples.set_attack_window, null, 2),
    "```",
  ].join("\n");

  return toolSuccess(
    markdownGuide,
    {
      conventions,
      conversionChecklist,
      examples,
    },
    { omitJsonContent: true },
  );
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === "object" && !Array.isArray(val);
}

function isFiniteNumber(val: unknown): val is number {
  return typeof val === "number" && Number.isFinite(val);
}

const GUIDE_HINT = "Call get_schema_guide for exact format.";

function validatePhases(
  rawPhases: unknown,
  prefix: string,
): { phases: PhaseRange[] } | { error: string } {
  if (!Array.isArray(rawPhases)) {
    return { error: `${prefix} must be an array. ${GUIDE_HINT}` };
  }
  const phases: PhaseRange[] = [];
  for (let i = 0; i < rawPhases.length; i++) {
    const item = rawPhases[i];
    const itemPath = `${prefix}[${i}]`;
    if (!isPlainObject(item)) {
      return { error: `${itemPath} must be an object. ${GUIDE_HINT}` };
    }
    if (typeof item.name !== "string" || !item.name.trim()) {
      return { error: `${itemPath}.name must be a non-empty string. ${GUIDE_HINT}` };
    }
    if (!isFiniteNumber(item.startFrame)) {
      return { error: `${itemPath}.startFrame must be a finite number. ${GUIDE_HINT}` };
    }
    if (!isFiniteNumber(item.endFrame)) {
      return { error: `${itemPath}.endFrame must be a finite number. ${GUIDE_HINT}` };
    }
    if (item.label !== undefined && typeof item.label !== "string") {
      return { error: `${itemPath}.label must be a string. ${GUIDE_HINT}` };
    }
    if (item.color !== undefined && typeof item.color !== "string") {
      return { error: `${itemPath}.color must be a string. ${GUIDE_HINT}` };
    }
    phases.push({
      name: item.name.trim(),
      ...(typeof item.label === "string" ? { label: item.label } : {}),
      startFrame: item.startFrame,
      endFrame: item.endFrame,
      ...(typeof item.color === "string" ? { color: item.color } : {}),
    });
  }
  return { phases };
}

function validateBoneTracks(
  rawTracks: unknown,
  prefix: string,
  boneMap: Map<string, BoneSpec>,
): { boneTracks: Record<string, BoneKeyframe[]> } | { error: string } {
  if (!isPlainObject(rawTracks)) {
    return { error: `${prefix} must be an object. ${GUIDE_HINT}` };
  }
  const boneTracks: Record<string, BoneKeyframe[]> = {};
  for (const [boneId, rawTrack] of Object.entries(rawTracks)) {
    const trackPath = `${prefix}.${boneId}`;
    if (!Array.isArray(rawTrack)) {
      return { error: `${trackPath} must be an array. ${GUIDE_HINT}` };
    }
    const base = boneMap.get(boneId)?.bindPose ?? DEFAULT_TRANSFORM;
    const keys: BoneKeyframe[] = [];
    for (let i = 0; i < rawTrack.length; i++) {
      const rawKey = rawTrack[i];
      const keyPath = `${trackPath}[${i}]`;
      if (!isPlainObject(rawKey)) {
        return { error: `${keyPath} must be an object. ${GUIDE_HINT}` };
      }
      if (!isFiniteNumber(rawKey.frame)) {
        return { error: `${keyPath}.frame must be a finite number. ${GUIDE_HINT}` };
      }
      for (const field of ["x", "y", "rot", "sx", "sy"] as const) {
        if (rawKey[field] !== undefined && !isFiniteNumber(rawKey[field])) {
          return { error: `${keyPath}.${field} must be a finite number. ${GUIDE_HINT}` };
        }
      }
      if (rawKey.ease !== undefined && (typeof rawKey.ease !== "string" || !VALID_EASINGS.has(rawKey.ease))) {
        return {
          error: `${keyPath}.ease must be one of ${EASINGS.join(", ")}. ${GUIDE_HINT}`,
        };
      }
      if (rawKey._aiEdited !== undefined && typeof rawKey._aiEdited !== "boolean") {
        return { error: `${keyPath}._aiEdited must be a boolean. ${GUIDE_HINT}` };
      }
      keys.push({
        frame: rawKey.frame,
        x: isFiniteNumber(rawKey.x) ? rawKey.x : base.x,
        y: isFiniteNumber(rawKey.y) ? rawKey.y : base.y,
        rot: isFiniteNumber(rawKey.rot) ? rawKey.rot : base.rot,
        sx: isFiniteNumber(rawKey.sx) ? rawKey.sx : base.sx,
        sy: isFiniteNumber(rawKey.sy) ? rawKey.sy : base.sy,
        ...(typeof rawKey.ease === "string" ? { ease: rawKey.ease as EaseType } : {}),
        ...(typeof rawKey._aiEdited === "boolean" ? { _aiEdited: rawKey._aiEdited } : {}),
      });
    }
    keys.sort((a, b) => a.frame - b.frame);
    boneTracks[boneId] = keys;
  }
  return { boneTracks };
}

function validateMeshTracks(
  rawTracks: unknown,
  prefix: string,
): { meshTracks: AnimationSpec["meshTracks"] } | { error: string } {
  if (!isPlainObject(rawTracks)) {
    return { error: `${prefix} must be an object. ${GUIDE_HINT}` };
  }
  const meshTracks: AnimationSpec["meshTracks"] = {};
  for (const [slotId, rawTrack] of Object.entries(rawTracks)) {
    const trackPath = `${prefix}.${slotId}`;
    if (!Array.isArray(rawTrack)) {
      return { error: `${trackPath} must be an array. ${GUIDE_HINT}` };
    }
    const keys: AnimationSpec["meshTracks"][string] = [];
    for (let i = 0; i < rawTrack.length; i++) {
      const rawKey = rawTrack[i];
      const keyPath = `${trackPath}[${i}]`;
      if (!isPlainObject(rawKey)) {
        return { error: `${keyPath} must be an object. ${GUIDE_HINT}` };
      }
      if (!isFiniteNumber(rawKey.frame)) {
        return { error: `${keyPath}.frame must be a finite number. ${GUIDE_HINT}` };
      }
      if (rawKey.ease !== undefined && (typeof rawKey.ease !== "string" || !VALID_EASINGS.has(rawKey.ease))) {
        return {
          error: `${keyPath}.ease must be one of ${EASINGS.join(", ")}. ${GUIDE_HINT}`,
        };
      }
      if (rawKey._aiEdited !== undefined && typeof rawKey._aiEdited !== "boolean") {
        return { error: `${keyPath}._aiEdited must be a boolean. ${GUIDE_HINT}` };
      }
      if (!Array.isArray(rawKey.offsets)) {
        return { error: `${keyPath}.offsets must be an array. ${GUIDE_HINT}` };
      }
      const offsets: MeshVertexOffset[] = [];
      for (let j = 0; j < rawKey.offsets.length; j++) {
        const rawOffset = rawKey.offsets[j];
        const offPath = `${keyPath}.offsets[${j}]`;
        if (!isPlainObject(rawOffset)) {
          return { error: `${offPath} must be an object. ${GUIDE_HINT}` };
        }
        for (const field of ["c", "r", "dx", "dy"] as const) {
          if (!isFiniteNumber(rawOffset[field])) {
            return { error: `${offPath}.${field} must be a finite number. ${GUIDE_HINT}` };
          }
        }
        offsets.push({
          c: rawOffset.c as number,
          r: rawOffset.r as number,
          dx: rawOffset.dx as number,
          dy: rawOffset.dy as number,
        });
      }
      keys.push({
        frame: rawKey.frame,
        offsets,
        ...(typeof rawKey.ease === "string" ? { ease: rawKey.ease as EaseType } : {}),
        ...(typeof rawKey._aiEdited === "boolean" ? { _aiEdited: rawKey._aiEdited } : {}),
      });
    }
    keys.sort((a, b) => a.frame - b.frame);
    meshTracks[slotId] = keys;
  }
  return { meshTracks };
}

function validateSlotOrderTracks(
  rawTracks: unknown,
  prefix: string,
): { slotOrderTracks: Record<string, SlotOrderKeyframe[]> } | { error: string } {
  if (!isPlainObject(rawTracks)) {
    return { error: `${prefix} must be an object. ${GUIDE_HINT}` };
  }
  const slotOrderTracks: Record<string, SlotOrderKeyframe[]> = {};
  for (const [slotId, rawTrack] of Object.entries(rawTracks)) {
    const trackPath = `${prefix}.${slotId}`;
    if (!Array.isArray(rawTrack)) {
      return { error: `${trackPath} must be an array. ${GUIDE_HINT}` };
    }
    const keys: SlotOrderKeyframe[] = [];
    for (let i = 0; i < rawTrack.length; i++) {
      const rawKey = rawTrack[i];
      const keyPath = `${trackPath}[${i}]`;
      if (!isPlainObject(rawKey)) {
        return { error: `${keyPath} must be an object. ${GUIDE_HINT}` };
      }
      if (!isFiniteNumber(rawKey.frame)) {
        return { error: `${keyPath}.frame must be a finite number. ${GUIDE_HINT}` };
      }
      if (!isFiniteNumber(rawKey.zOrder)) {
        return { error: `${keyPath}.zOrder must be a finite number. ${GUIDE_HINT}` };
      }
      if (rawKey.ease !== undefined && (typeof rawKey.ease !== "string" || !VALID_EASINGS.has(rawKey.ease))) {
        return {
          error: `${keyPath}.ease must be one of ${EASINGS.join(", ")}. ${GUIDE_HINT}`,
        };
      }
      if (rawKey._aiEdited !== undefined && typeof rawKey._aiEdited !== "boolean") {
        return { error: `${keyPath}._aiEdited must be a boolean. ${GUIDE_HINT}` };
      }
      keys.push({
        frame: rawKey.frame,
        zOrder: rawKey.zOrder,
        ...(typeof rawKey.ease === "string" ? { ease: rawKey.ease as EaseType } : {}),
        ...(typeof rawKey._aiEdited === "boolean" ? { _aiEdited: rawKey._aiEdited } : {}),
      });
    }
    keys.sort((a, b) => a.frame - b.frame);
    slotOrderTracks[slotId] = keys;
  }
  return { slotOrderTracks };
}

function validateBoxes(
  rawBoxes: unknown,
  prefix: string,
): { boxes: CollisionBoxTrack[] } | { error: string } {
  if (!Array.isArray(rawBoxes)) {
    return { error: `${prefix} must be an array. ${GUIDE_HINT}` };
  }
  const boxes: CollisionBoxTrack[] = [];
  for (let i = 0; i < rawBoxes.length; i++) {
    const rawBox = rawBoxes[i];
    const boxPath = `${prefix}[${i}]`;
    if (!isPlainObject(rawBox)) {
      return { error: `${boxPath} must be an object. ${GUIDE_HINT}` };
    }
    if (typeof rawBox.id !== "string" || !rawBox.id.trim()) {
      return { error: `${boxPath}.id must be a non-empty string. ${GUIDE_HINT}` };
    }
    if (rawBox.type !== "hitbox" && rawBox.type !== "hurtbox") {
      return { error: `${boxPath}.type must be "hitbox" or "hurtbox". ${GUIDE_HINT}` };
    }
    if (typeof rawBox.boneId !== "string" || !rawBox.boneId.trim()) {
      return { error: `${boxPath}.boneId must be a non-empty string. ${GUIDE_HINT}` };
    }
    if (rawBox.payload !== undefined && !isPlainObject(rawBox.payload)) {
      return { error: `${boxPath}.payload must be an object. ${GUIDE_HINT}` };
    }
    if (!Array.isArray(rawBox.keys)) {
      return { error: `${boxPath}.keys must be an array. ${GUIDE_HINT}` };
    }
    const keys: BoxKeyframe[] = [];
    for (let j = 0; j < rawBox.keys.length; j++) {
      const rawKey = rawBox.keys[j];
      const keyPath = `${boxPath}.keys[${j}]`;
      if (!isPlainObject(rawKey)) {
        return { error: `${keyPath} must be an object. ${GUIDE_HINT}` };
      }
      if (!isFiniteNumber(rawKey.frame)) {
        return { error: `${keyPath}.frame must be a finite number. ${GUIDE_HINT}` };
      }
      if (typeof rawKey.active !== "boolean") {
        return { error: `${keyPath}.active must be a boolean. ${GUIDE_HINT}` };
      }
      for (const field of ["x", "y", "w", "h"] as const) {
        if (!isFiniteNumber(rawKey[field])) {
          return { error: `${keyPath}.${field} must be a finite number. ${GUIDE_HINT}` };
        }
      }
      keys.push({
        frame: rawKey.frame,
        active: rawKey.active,
        x: rawKey.x as number,
        y: rawKey.y as number,
        w: rawKey.w as number,
        h: rawKey.h as number,
      });
    }
    keys.sort((a, b) => a.frame - b.frame);
    boxes.push({
      id: rawBox.id.trim(),
      type: rawBox.type,
      boneId: rawBox.boneId.trim(),
      ...(isPlainObject(rawBox.payload) ? { payload: rawBox.payload } : {}),
      keys,
    });
  }
  return { boxes };
}

function validateEvents(
  rawEvents: unknown,
  prefix: string,
): { events: MotionEvent[] } | { error: string } {
  if (!Array.isArray(rawEvents)) {
    return { error: `${prefix} must be an array. ${GUIDE_HINT}` };
  }
  const events: MotionEvent[] = [];
  for (let i = 0; i < rawEvents.length; i++) {
    const rawEv = rawEvents[i];
    const evPath = `${prefix}[${i}]`;
    if (!isPlainObject(rawEv)) {
      return { error: `${evPath} must be an object. ${GUIDE_HINT}` };
    }
    if (!isFiniteNumber(rawEv.frame)) {
      return { error: `${evPath}.frame must be a finite number. ${GUIDE_HINT}` };
    }
    if (typeof rawEv.name !== "string" || !rawEv.name.trim()) {
      return { error: `${evPath}.name must be a non-empty string. ${GUIDE_HINT}` };
    }
    if (rawEv.params !== undefined && !isPlainObject(rawEv.params)) {
      return { error: `${evPath}.params must be an object. ${GUIDE_HINT}` };
    }
    events.push({
      frame: rawEv.frame,
      name: rawEv.name.trim(),
      ...(isPlainObject(rawEv.params) ? { params: rawEv.params } : {}),
    });
  }
  events.sort((a, b) => a.frame - b.frame);
  return { events };
}

function validateAndNormalizeAnimationInput(
  animName: string,
  rawAnim: unknown,
  boneMap: Map<string, BoneSpec>,
): { animation: AnimationSpec } | { error: string } {
  const prefix = `animations.${animName}`;
  if (!isPlainObject(rawAnim)) {
    return { error: `${prefix} must be an object. ${GUIDE_HINT}` };
  }

  let durationFrames = 36;
  if (rawAnim.durationFrames !== undefined) {
    if (!isFiniteNumber(rawAnim.durationFrames) || rawAnim.durationFrames <= 0) {
      return {
        error: `${prefix}.durationFrames must be a positive finite number. ${GUIDE_HINT}`,
      };
    }
    durationFrames = rawAnim.durationFrames;
  }

  let loop = false;
  if (rawAnim.loop !== undefined) {
    if (typeof rawAnim.loop !== "boolean") {
      return { error: `${prefix}.loop must be a boolean. ${GUIDE_HINT}` };
    }
    loop = rawAnim.loop;
  }

  let phases: PhaseRange[] = [];
  if (rawAnim.phases !== undefined) {
    const res = validatePhases(rawAnim.phases, `${prefix}.phases`);
    if ("error" in res) return res;
    phases = res.phases;
  }

  let boneTracks: Record<string, BoneKeyframe[]> = {};
  if (rawAnim.boneTracks !== undefined) {
    const res = validateBoneTracks(rawAnim.boneTracks, `${prefix}.boneTracks`, boneMap);
    if ("error" in res) return res;
    boneTracks = res.boneTracks;
  }

  let meshTracks: AnimationSpec["meshTracks"] = {};
  if (rawAnim.meshTracks !== undefined) {
    const res = validateMeshTracks(rawAnim.meshTracks, `${prefix}.meshTracks`);
    if ("error" in res) return res;
    meshTracks = res.meshTracks;
  }

  let slotOrderTracks: Record<string, SlotOrderKeyframe[]> = {};
  if (rawAnim.slotOrderTracks !== undefined) {
    const res = validateSlotOrderTracks(
      rawAnim.slotOrderTracks,
      `${prefix}.slotOrderTracks`,
    );
    if ("error" in res) return res;
    slotOrderTracks = res.slotOrderTracks;
  }

  let boxes: CollisionBoxTrack[] = [];
  if (rawAnim.boxes !== undefined) {
    const res = validateBoxes(rawAnim.boxes, `${prefix}.boxes`);
    if ("error" in res) return res;
    boxes = res.boxes;
  }

  let events: MotionEvent[] = [];
  if (rawAnim.events !== undefined) {
    const res = validateEvents(rawAnim.events, `${prefix}.events`);
    if ("error" in res) return res;
    events = res.events;
  }

  return {
    animation: {
      durationFrames,
      loop,
      phases,
      boneTracks,
      meshTracks,
      slotOrderTracks,
      boxes,
      events,
    },
  };
}

function parseInlinePartImageSrc(
  src: string,
): { bytes: Uint8Array; contentType: string } | { error: string } | null {
  const trimmed = src.trim();
  if (!trimmed) return null;

  const base64Match = trimmed.match(
    /^data:(image\/[^;,]+)(?:;[^,]*)?;base64,([\s\S]+)$/i,
  );
  if (base64Match) {
    const contentType = base64Match[1].trim().toLowerCase();
    const decoded = decodeBase64ToBytes(base64Match[2]);
    if (!decoded) {
      return { error: `Invalid base64 payload in inline ${contentType} data URI.` };
    }
    return { bytes: decoded, contentType };
  }

  const svgDataUriMatch = trimmed.match(
    /^data:image\/svg\+xml(?:;[^,]*)?,([\s\S]*)$/i,
  );
  if (svgDataUriMatch) {
    const rawPayload = svgDataUriMatch[1];
    let decodedText: string;
    try {
      decodedText = decodeURIComponent(rawPayload);
    } catch {
      decodedText = rawPayload;
    }
    return {
      bytes: new TextEncoder().encode(decodedText),
      contentType: "image/svg+xml",
    };
  }

  if (
    trimmed.startsWith("<svg") ||
    (trimmed.startsWith("<?xml") && trimmed.includes("<svg"))
  ) {
    return {
      bytes: new TextEncoder().encode(trimmed),
      contentType: "image/svg+xml",
    };
  }

  return null;
}

function isPlaceholderAnimationName(name: string): boolean {
  return (
    /(?:placeholder|dummy)/i.test(name) ||
    /(?:^|[_\-\s])(?:temp|tmp)(?:$|[_\-\s])/i.test(name)
  );
}

function isEmptyAnimationContent(anim: AnimationSpec): boolean {
  const hasBoneKeys = Object.values(anim.boneTracks).some(
    (keys) => keys.length > 0,
  );
  if (hasBoneKeys) return false;

  const hasMeshKeys = Object.values(anim.meshTracks).some(
    (keys) => keys.length > 0,
  );
  if (hasMeshKeys) return false;

  const hasSlotOrderKeys = Object.values(anim.slotOrderTracks).some(
    (keys) => keys.length > 0,
  );
  if (hasSlotOrderKeys) return false;

  const hasBoxKeys = anim.boxes.some((box) => box.keys.length > 0);
  if (hasBoxKeys) return false;

  if (anim.events.length > 0) return false;

  return true;
}

async function handleUpsertCharacter(
  env: Env,
  args: Record<string, unknown>,
): Promise<McpToolResult> {
  const id = typeof args.id === "string" ? args.id.trim() : "";
  const name = typeof args.name === "string" ? args.name.trim() : "";
  if (!id || !name) {
    return toolError("id and name must be non-empty strings.");
  }
  if (!Array.isArray(args.bones)) {
    return toolError("bones must be an array.");
  }

  const bones: BoneSpec[] = [];
  const seenBoneIds = new Set<string>();
  for (const rawBone of args.bones) {
    if (!rawBone || typeof rawBone !== "object" || Array.isArray(rawBone)) {
      return toolError("Each item in bones must be an object.");
    }
    const b = rawBone as Record<string, unknown>;
    const boneId = typeof b.id === "string" ? b.id.trim() : "";
    if (!boneId) {
      return toolError("Each bone must include a non-empty string id.");
    }
    if (seenBoneIds.has(boneId)) {
      return toolError(`Duplicate bone id "${boneId}" in bones.`);
    }
    seenBoneIds.add(boneId);

    const rawPose =
      b.bindPose && typeof b.bindPose === "object" && !Array.isArray(b.bindPose)
        ? (b.bindPose as Record<string, unknown>)
        : {};
    bones.push({
      id: boneId,
      role: typeof b.role === "string" && b.role.trim() ? b.role.trim() : "limb",
      parentId:
        typeof b.parentId === "string" && b.parentId.trim()
          ? b.parentId.trim()
          : null,
      length:
        typeof b.length === "number" && Number.isFinite(b.length) ? b.length : 0,
      ...(typeof b.notes === "string" && b.notes ? { notes: b.notes } : {}),
      bindPose: {
        x:
          typeof rawPose.x === "number" && Number.isFinite(rawPose.x)
            ? rawPose.x
            : DEFAULT_TRANSFORM.x,
        y:
          typeof rawPose.y === "number" && Number.isFinite(rawPose.y)
            ? rawPose.y
            : DEFAULT_TRANSFORM.y,
        rot:
          typeof rawPose.rot === "number" && Number.isFinite(rawPose.rot)
            ? rawPose.rot
            : DEFAULT_TRANSFORM.rot,
        sx:
          typeof rawPose.sx === "number" && Number.isFinite(rawPose.sx)
            ? rawPose.sx
            : DEFAULT_TRANSFORM.sx,
        sy:
          typeof rawPose.sy === "number" && Number.isFinite(rawPose.sy)
            ? rawPose.sy
            : DEFAULT_TRANSFORM.sy,
      },
    });
  }

  const slots: SlotSpec[] = [];
  if (args.slots !== undefined) {
    if (!Array.isArray(args.slots)) {
      return toolError("slots must be an array when provided.");
    }
    for (const rawSlot of args.slots) {
      if (!rawSlot || typeof rawSlot !== "object" || Array.isArray(rawSlot)) {
        return toolError("Each item in slots must be an object.");
      }
      const s = rawSlot as Record<string, unknown>;
      const slotId = typeof s.id === "string" ? s.id.trim() : "";
      const boneId = typeof s.boneId === "string" ? s.boneId.trim() : "";
      const partId = typeof s.partId === "string" ? s.partId.trim() : "";
      if (!slotId || !boneId || !partId) {
        return toolError(
          "Each slot must include non-empty id, boneId, and partId.",
        );
      }
      slots.push({
        id: slotId,
        boneId,
        partId,
        zOrder:
          typeof s.zOrder === "number" && Number.isFinite(s.zOrder)
            ? s.zOrder
            : 0,
        visible: typeof s.visible === "boolean" ? s.visible : true,
        ...(Array.isArray(s.tags)
          ? { tags: s.tags.filter((t): t is string => typeof t === "string") }
          : {}),
      });
    }
  }

  const warnings: string[] = [];
  const inlinePartAssets: Array<{
    partId: string;
    bytes: Uint8Array;
    contentType: string;
  }> = [];
  const parts: Record<string, PartSpec> = {};
  if (args.parts !== undefined) {
    if (
      !args.parts ||
      typeof args.parts !== "object" ||
      Array.isArray(args.parts)
    ) {
      return toolError("parts must be an object map when provided.");
    }
    for (const [key, rawPart] of Object.entries(
      args.parts as Record<string, unknown>,
    )) {
      if (!rawPart || typeof rawPart !== "object" || Array.isArray(rawPart)) {
        return toolError(`Part "${key}" must be an object.`);
      }
      const p = rawPart as Record<string, unknown>;
      const partId =
        typeof p.id === "string" && p.id.trim() ? p.id.trim() : key;
      const hasR2Key = typeof p.r2Key === "string" && p.r2Key.trim().length > 0;
      let partSrc: string | undefined =
        typeof p.src === "string" ? p.src : undefined;
      if (!hasR2Key && typeof p.src === "string") {
        const inlineAsset = parseInlinePartImageSrc(p.src);
        if (inlineAsset) {
          partSrc = undefined;
          if ("error" in inlineAsset) {
            warnings.push(`Part "${key}" inline src skipped: ${inlineAsset.error}`);
          } else {
            inlinePartAssets.push({
              partId: key,
              bytes: inlineAsset.bytes,
              contentType: inlineAsset.contentType,
            });
          }
        }
      }
      parts[key] = {
        id: partId,
        name:
          typeof p.name === "string" && p.name.trim() ? p.name.trim() : partId,
        ...(typeof p.file === "string" ? { file: p.file } : {}),
        ...(partSrc !== undefined ? { src: partSrc } : {}),
        ...(typeof p.r2Key === "string" ? { r2Key: p.r2Key } : {}),
        ...(typeof p.kind === "string" ? { kind: p.kind } : {}),
        w: typeof p.w === "number" && Number.isFinite(p.w) ? p.w : 64,
        h: typeof p.h === "number" && Number.isFinite(p.h) ? p.h : 64,
        ...(typeof p.color === "string" ? { color: p.color } : {}),
        pivotX:
          typeof p.pivotX === "number" && Number.isFinite(p.pivotX)
            ? p.pivotX
            : 0.5,
        pivotY:
          typeof p.pivotY === "number" && Number.isFinite(p.pivotY)
            ? p.pivotY
            : 0.5,
        meshCols:
          typeof p.meshCols === "number" && Number.isFinite(p.meshCols)
            ? p.meshCols
            : 4,
        meshRows:
          typeof p.meshRows === "number" && Number.isFinite(p.meshRows)
            ? p.meshRows
            : 4,
      };
    }
  }

  const boneMap = new Map(bones.map((b) => [b.id, b]));
  const animations: Record<string, AnimationSpec> = {};
  if (args.animations !== undefined) {
    if (!isPlainObject(args.animations)) {
      return toolError(
        `animations must be an object map when provided. ${GUIDE_HINT}`,
      );
    }
    for (const [animName, rawAnim] of Object.entries(args.animations)) {
      if (!animName.trim()) {
        return toolError(
          `Animation names in animations must be non-empty strings. ${GUIDE_HINT}`,
        );
      }
      const validated = validateAndNormalizeAnimationInput(
        animName,
        rawAnim,
        boneMap,
      );
      if ("error" in validated) {
        return toolError(validated.error);
      }
      if (
        isPlaceholderAnimationName(animName) &&
        isEmptyAnimationContent(validated.animation)
      ) {
        warnings.push(
          `Skipped empty placeholder animation "${animName}". Omit animations when registering a character rig; animation tools create target animations automatically.`,
        );
        continue;
      }
      animations[animName] = validated.animation;
    }
  }

  const slotIds = new Set(slots.map((s) => s.id));
  const partKeys = new Set(Object.keys(parts));
  for (const part of Object.values(parts)) {
    partKeys.add(part.id);
  }

  for (const bone of bones) {
    if (bone.parentId === bone.id) {
      warnings.push(`Bone "${bone.id}" references itself as parentId.`);
    } else if (bone.parentId && !boneMap.has(bone.parentId)) {
      warnings.push(
        `Bone "${bone.id}" references missing parentId "${bone.parentId}".`,
      );
    }
  }

  for (const slot of slots) {
    if (!boneMap.has(slot.boneId)) {
      warnings.push(
        `Slot "${slot.id}" references missing boneId "${slot.boneId}".`,
      );
    }
    if (!partKeys.has(slot.partId)) {
      warnings.push(
        `Slot "${slot.id}" references missing partId "${slot.partId}".`,
      );
    }
  }

  for (const [key, part] of Object.entries(parts)) {
    if (part.pivotX < 0 || part.pivotX > 1) {
      warnings.push(
        `Part "${key}" has pivotX=${part.pivotX} outside [0.0, 1.0] (normalized 0.0-1.0, not pixels).`,
      );
    }
    if (part.pivotY < 0 || part.pivotY > 1) {
      warnings.push(
        `Part "${key}" has pivotY=${part.pivotY} outside [0.0, 1.0] (normalized 0.0-1.0, not pixels).`,
      );
    }
  }

  for (const [animName, anim] of Object.entries(animations)) {
    for (const boneId of Object.keys(anim.boneTracks)) {
      if (!boneMap.has(boneId)) {
        warnings.push(
          `Animation "${animName}" boneTracks references missing boneId "${boneId}".`,
        );
      }
    }
    for (const slotId of Object.keys(anim.meshTracks)) {
      if (!slotIds.has(slotId)) {
        warnings.push(
          `Animation "${animName}" meshTracks references missing slotId "${slotId}".`,
        );
      }
    }
    for (const slotId of Object.keys(anim.slotOrderTracks)) {
      if (!slotIds.has(slotId)) {
        warnings.push(
          `Animation "${animName}" slotOrderTracks references missing slotId "${slotId}".`,
        );
      }
    }
    for (const box of anim.boxes) {
      if (!boneMap.has(box.boneId)) {
        warnings.push(
          `Animation "${animName}" box "${box.id}" references missing boneId "${box.boneId}".`,
        );
      }
    }
  }

  const facing: FacingDirection = args.facing === "left" ? "left" : "right";
  const fps =
    typeof args.fps === "number" && Number.isFinite(args.fps) && args.fps > 0
      ? args.fps
      : 60;

  const spec: CharacterSpec = {
    id,
    name,
    ...(typeof args.projectId === "string" && args.projectId.trim()
      ? { projectId: args.projectId.trim() }
      : {}),
    ...(typeof args.archetypeHint === "string" && args.archetypeHint.trim()
      ? { archetypeHint: args.archetypeHint.trim() }
      : {}),
    ...(typeof args.notes === "string" ? { notes: args.notes } : {}),
    fps,
    facing,
    bones,
    slots,
    parts,
    animations,
  };

  let saved = await upsertCharacter(env, spec);
  if (inlinePartAssets.length > 0) {
    const maxBytes = resolveMaxMcpAssetBytes(env);
    const updatedAt = new Date().toISOString();
    for (const asset of inlinePartAssets) {
      try {
        const attached = await attachPartAsset(env, {
          characterId: saved.id,
          partId: asset.partId,
          body: asset.bytes,
          contentType: asset.contentType,
          maxBytes,
        });
        await notifySyncHub(env, {
          type: "asset.updated",
          assetKey: attached.r2Key,
          updatedAt,
          source: "ai",
        });
      } catch (err) {
        if (err instanceof StorageError) {
          warnings.push(
            `Part "${asset.partId}" inline asset upload skipped: ${err.message}`,
          );
        } else {
          throw err;
        }
      }
    }
    const refreshed = await getCharacter(env, saved.id);
    if (refreshed) {
      saved = refreshed;
    }
  }
  await notifySyncHub(env, {
    type: "character.updated",
    characterId: saved.id,
    updatedAt: new Date().toISOString(),
    source: "ai",
  });
  const animationNames = Object.keys(saved.animations ?? {});
  const partCount = Object.keys(saved.parts ?? {}).length;
  const warningText =
    warnings.length > 0
      ? ` Warnings (${warnings.length}): ${warnings.join(" ")}`
      : "";

  return toolSuccess(
    `Upserted character "${saved.name}" (${saved.id}): ${saved.bones.length} bone(s), ${saved.slots.length} slot(s), ${partCount} part(s), ${animationNames.length} animation(s).${warningText}`,
    {
      characterId: saved.id,
      name: saved.name,
      projectId: saved.projectId,
      boneCount: saved.bones.length,
      slotCount: saved.slots.length,
      partCount,
      animationNames,
      warnings,
    },
  );
}

async function handleGetCharacterRig(
  env: Env,
  args: Record<string, unknown>,
): Promise<McpToolResult> {
  const characterId = String(args.characterId ?? "");
  if (!characterId) {
    return toolError("characterId is required.");
  }

  const char = await getCharacter(env, characterId);
  if (!char) {
    return toolError(`Character not found: ${characterId}`);
  }

  const partsMeta = Object.fromEntries(
    Object.entries(char.parts ?? {}).map(([id, p]) => [
      id,
      {
        id: p.id,
        name: p.name,
        ...(p.file ? { file: p.file } : {}),
        ...(p.r2Key ? { r2Key: p.r2Key } : {}),
        ...(p.kind ? { kind: p.kind } : {}),
        w: p.w,
        h: p.h,
        pivotX: p.pivotX,
        pivotY: p.pivotY,
        meshCols: p.meshCols,
        meshRows: p.meshRows,
      },
    ]),
  );

  const rig = {
    id: char.id,
    name: char.name,
    ...(char.archetypeHint ? { archetypeHint: char.archetypeHint } : {}),
    ...(char.notes ? { notes: char.notes } : {}),
    fps: char.fps,
    facing: char.facing,
    bones: char.bones,
    slots: char.slots,
    parts: partsMeta,
    animationNames: Object.keys(char.animations ?? {}),
  };

  return toolSuccess(
    `Loaded rig for ${char.name} (${char.id}): ${char.bones.length} bone(s), ${char.slots.length} slot(s), ${Object.keys(partsMeta).length} part(s).`,
    rig,
  );
}

async function handleGetAnimation(
  env: Env,
  args: Record<string, unknown>,
): Promise<McpToolResult> {
  const characterId = String(args.characterId ?? "");
  const animationName = String(args.animationName ?? "");
  if (!characterId || !animationName) {
    return toolError("characterId and animationName are required.");
  }

  const anim = await getAnimation(env, characterId, animationName);
  if (!anim) {
    return toolError(`Animation not found: ${characterId}/${animationName}`);
  }

  const phases = anim.phases ?? [];
  const boneTracks = anim.boneTracks ?? {};
  const meshTracks = anim.meshTracks ?? {};
  const slotOrderTracks = anim.slotOrderTracks ?? {};
  const boxes = anim.boxes ?? [];
  const events = anim.events ?? [];

  const payload = {
    characterId,
    animationName,
    durationFrames: anim.durationFrames,
    loop: anim.loop,
    phases,
    boneTracks,
    meshTracks,
    slotOrderTracks,
    boxes,
    events,
  };

  return toolSuccess(
    `Loaded animation ${characterId}/${animationName}: ${anim.durationFrames}F, loop=${anim.loop}, ${phases.length} phase(s), ${Object.keys(boneTracks).length} bone track(s), ${Object.keys(meshTracks).length} mesh track(s), ${boxes.length} box(es), ${events.length} event(s).`,
    payload,
  );
}

async function handleCreateSnapshot(
  env: Env,
  args: Record<string, unknown>,
): Promise<McpToolResult> {
  const characterId = String(args.characterId ?? "");
  const animationName = String(args.animationName ?? "");
  const source = args.source === "human" ? "human" : "ai";
  const note = typeof args.note === "string" ? args.note : undefined;

  if (!characterId || !animationName) {
    return toolError("characterId and animationName are required.");
  }

  try {
    const res = await createSnapshot(
      env,
      characterId,
      animationName,
      source,
      note,
    );
    return toolSuccess(
      `Created ${source} snapshot ${res.revisionId} for ${characterId}/${animationName}.`,
      {
        characterId,
        animationName,
        revisionId: res.revisionId,
        r2SnapshotKey: res.r2SnapshotKey,
        createdAt: res.createdAt,
      },
    );
  } catch (err) {
    return toolError(err instanceof Error ? err.message : String(err));
  }
}

interface UpsertBoneKeyframeInput {
  boneId: string;
  frame: number;
  x?: number;
  y?: number;
  rot?: number;
  sx?: number;
  sy?: number;
  ease?: EaseType;
}

async function handleUpsertBoneKeyframes(
  env: Env,
  args: Record<string, unknown>,
): Promise<McpToolResult> {
  const characterId = String(args.characterId ?? "");
  const animationName = String(args.animationName ?? "");
  const keyframes = Array.isArray(args.keyframes)
    ? (args.keyframes as UpsertBoneKeyframeInput[])
    : [];

  if (!characterId || !animationName) {
    return toolError("characterId and animationName are required.");
  }

  const char = await getCharacter(env, characterId);
  if (!char) {
    return toolError(`Character not found: ${characterId}`);
  }

  const anim: AnimationSpec =
    (await getAnimation(env, characterId, animationName)) ??
    createEmptyAnimation();

  const boneMap = new Map(char.bones.map((b) => [b.id, b]));
  const boneTracks: Record<string, BoneKeyframe[]> = {
    ...(anim.boneTracks ?? {}),
  };
  const warnings: string[] = [];
  let updatedCount = 0;
  let skippedCount = 0;

  for (const input of keyframes) {
    const bone = boneMap.get(input.boneId);
    if (!bone) {
      warnings.push(
        `Bone "${input.boneId}" does not exist on character "${characterId}"; skipped frame ${input.frame}.`,
      );
      skippedCount++;
      continue;
    }

    const track = [...(boneTracks[input.boneId] ?? [])];
    const existingIdx = track.findIndex((k) => k.frame === input.frame);
    const base =
      existingIdx >= 0
        ? track[existingIdx]
        : (bone.bindPose ?? DEFAULT_TRANSFORM);

    const nextKey: BoneKeyframe = {
      frame: input.frame,
      x: input.x ?? base.x,
      y: input.y ?? base.y,
      rot: input.rot ?? base.rot,
      sx: input.sx ?? base.sx,
      sy: input.sy ?? base.sy,
      ...(input.ease !== undefined
        ? { ease: input.ease }
        : existingIdx >= 0 && track[existingIdx].ease !== undefined
          ? { ease: track[existingIdx].ease }
          : {}),
      _aiEdited: true,
    };

    if (existingIdx >= 0) {
      track[existingIdx] = nextKey;
    } else {
      track.push(nextKey);
    }
    track.sort((a, b) => a.frame - b.frame);
    boneTracks[input.boneId] = track;
    updatedCount++;
  }

  const nextAnim: AnimationSpec = { ...anim, boneTracks };
  await putAnimation(env, characterId, animationName, nextAnim);
  await notifySyncHub(env, {
    type: "animation.updated",
    characterId,
    animationName,
    updatedAt: new Date().toISOString(),
    source: "ai",
  });

  const warningText =
    warnings.length > 0
      ? ` Warnings (${warnings.length}): ${warnings.join(" ")}`
      : "";
  return toolSuccess(
    `Upserted ${updatedCount} bone keyframe(s) in ${characterId}/${animationName} (_aiEdited=true, skipped=${skippedCount}).${warningText}`,
    {
      characterId,
      animationName,
      updatedCount,
      skippedCount,
      warnings,
      boneTracks: nextAnim.boneTracks,
    },
  );
}

interface UpsertMeshKeyframeInput {
  slotId: string;
  frame: number;
  ease?: EaseType;
  offsets: MeshVertexOffset[];
}

async function handleUpsertMeshKeyframes(
  env: Env,
  args: Record<string, unknown>,
): Promise<McpToolResult> {
  const characterId = String(args.characterId ?? "");
  const animationName = String(args.animationName ?? "");
  const keyframes = Array.isArray(args.keyframes)
    ? (args.keyframes as UpsertMeshKeyframeInput[])
    : [];

  if (!characterId || !animationName) {
    return toolError("characterId and animationName are required.");
  }

  const char = await getCharacter(env, characterId);
  if (!char) {
    return toolError(`Character not found: ${characterId}`);
  }

  const anim: AnimationSpec =
    (await getAnimation(env, characterId, animationName)) ??
    createEmptyAnimation();

  const slotIds = new Set(char.slots.map((s) => s.id));
  const meshTracks = { ...(anim.meshTracks ?? {}) };
  const warnings: string[] = [];
  let updatedCount = 0;
  let skippedCount = 0;

  for (const input of keyframes) {
    if (!slotIds.has(input.slotId)) {
      warnings.push(
        `Slot "${input.slotId}" does not exist on character "${characterId}"; skipped frame ${input.frame}.`,
      );
      skippedCount++;
      continue;
    }

    meshTracks[input.slotId] = upsertMeshKeyframeOffsets(
      meshTracks[input.slotId] ?? [],
      input.frame,
      input.offsets ?? [],
      { ease: input.ease, aiEdited: true },
    );
    updatedCount++;
  }

  const nextAnim: AnimationSpec = { ...anim, meshTracks };
  await putAnimation(env, characterId, animationName, nextAnim);
  await notifySyncHub(env, {
    type: "animation.updated",
    characterId,
    animationName,
    updatedAt: new Date().toISOString(),
    source: "ai",
  });

  const warningText =
    warnings.length > 0
      ? ` Warnings (${warnings.length}): ${warnings.join(" ")}`
      : "";
  return toolSuccess(
    `Upserted ${updatedCount} mesh keyframe(s) in ${characterId}/${animationName} (_aiEdited=true, skipped=${skippedCount}).${warningText}`,
    {
      characterId,
      animationName,
      updatedCount,
      skippedCount,
      warnings,
      meshTracks: nextAnim.meshTracks,
    },
  );
}

interface HitboxInput {
  id?: string;
  boneId: string;
  startFrame: number;
  endFrame: number;
  x: number;
  y: number;
  w: number;
  h: number;
  payload?: Record<string, unknown>;
}

async function handleSetAttackWindow(
  env: Env,
  args: Record<string, unknown>,
): Promise<McpToolResult> {
  const characterId = String(args.characterId ?? "");
  const animationName = String(args.animationName ?? "");
  if (!characterId || !animationName) {
    return toolError("characterId and animationName are required.");
  }

  const char = await getCharacter(env, characterId);
  if (!char) {
    return toolError(`Character not found: ${characterId}`);
  }

  const anim: AnimationSpec =
    (await getAnimation(env, characterId, animationName)) ??
    createEmptyAnimation();

  const boneIds = new Set(char.bones.map((b) => b.id));
  const warnings: string[] = [];

  const durationFrames =
    typeof args.durationFrames === "number"
      ? args.durationFrames
      : anim.durationFrames;
  const loop = typeof args.loop === "boolean" ? args.loop : anim.loop;
  const phases: PhaseRange[] = Array.isArray(args.phases)
    ? (args.phases as PhaseRange[]).map((p) => ({ ...p }))
    : [...(anim.phases ?? [])];

  let boxes: CollisionBoxTrack[] = (anim.boxes ?? []).map((b) => ({
    ...b,
    keys: (b.keys ?? []).map((k) => ({ ...k })),
  }));

  if (args.hitbox && typeof args.hitbox === "object") {
    const hb = args.hitbox as HitboxInput;
    if (!boneIds.has(hb.boneId)) {
      warnings.push(
        `Hitbox bone "${hb.boneId}" does not exist on character "${characterId}"; skipped hitbox update.`,
      );
    } else {
      const boxId = hb.id || "hitbox_main";
      const keys: BoxKeyframe[] = [];
      if (hb.startFrame > 0) {
        keys.push({
          frame: 0,
          active: false,
          x: hb.x,
          y: hb.y,
          w: hb.w,
          h: hb.h,
        });
      }
      keys.push({
        frame: hb.startFrame,
        active: true,
        x: hb.x,
        y: hb.y,
        w: hb.w,
        h: hb.h,
      });
      keys.push({
        frame: hb.endFrame + 1,
        active: false,
        x: hb.x,
        y: hb.y,
        w: hb.w,
        h: hb.h,
      });

      const nextBox: CollisionBoxTrack = {
        id: boxId,
        type: "hitbox",
        boneId: hb.boneId,
        ...(hb.payload ? { payload: hb.payload } : {}),
        keys,
      };

      const idx = boxes.findIndex((b) => b.id === boxId);
      if (idx >= 0) {
        boxes[idx] = nextBox;
      } else {
        boxes.push(nextBox);
      }
    }
  }

  let events: MotionEvent[] = (anim.events ?? []).map((e) => ({ ...e }));
  if (Array.isArray(args.events)) {
    const incoming = (args.events as MotionEvent[]).map((e) => ({ ...e }));
    if (args.replaceEvents === true) {
      events = incoming;
    } else {
      for (const ev of incoming) {
        const idx = events.findIndex(
          (existing) =>
            existing.frame === ev.frame && existing.name === ev.name,
        );
        if (idx >= 0) {
          events[idx] = ev;
        } else {
          events.push(ev);
        }
      }
    }
    events.sort((a, b) => a.frame - b.frame);
  }

  const nextAnim: AnimationSpec = {
    ...anim,
    durationFrames,
    loop,
    phases,
    boxes,
    events,
  };
  await putAnimation(env, characterId, animationName, nextAnim);
  await notifySyncHub(env, {
    type: "animation.updated",
    characterId,
    animationName,
    updatedAt: new Date().toISOString(),
    source: "ai",
  });

  const warningText =
    warnings.length > 0
      ? ` Warnings (${warnings.length}): ${warnings.join(" ")}`
      : "";
  return toolSuccess(
    `Updated attack window on ${characterId}/${animationName}: ${phases.length} phase(s), ${boxes.length} box(es), ${events.length} event(s).${warningText}`,
    {
      characterId,
      animationName,
      durationFrames: nextAnim.durationFrames,
      loop: nextAnim.loop,
      phases: nextAnim.phases,
      boxes: nextAnim.boxes,
      events: nextAnim.events,
      warnings,
    },
  );
}

async function handleListRevisions(
  env: Env,
  args: Record<string, unknown>,
): Promise<McpToolResult> {
  const characterId = String(args.characterId ?? "");
  const animationName = String(args.animationName ?? "");
  if (!characterId || !animationName) {
    return toolError("characterId and animationName are required.");
  }

  const rawLimit = typeof args.limit === "number" ? args.limit : 20;
  const limit = Number.isFinite(rawLimit)
    ? Math.max(1, Math.min(100, Math.floor(rawLimit)))
    : 20;

  const allRevisions = await listRevisions(env, characterId, animationName);
  const revisions = allRevisions.slice(0, limit).map((r) => ({
    id: r.id,
    source: r.source,
    ...(r.note ? { note: r.note } : {}),
    createdAt: r.createdAt,
  }));

  const preview =
    revisions
      .map(
        (r) =>
          `${r.id} [${r.source}] ${r.createdAt}${r.note ? ` "${r.note}"` : ""}`,
      )
      .join("; ") || "none";

  return toolSuccess(
    `Listed ${revisions.length} revision(s) for ${characterId}/${animationName}: ${preview}.`,
    {
      characterId,
      animationName,
      totalCount: allRevisions.length,
      revisions,
    },
  );
}

async function handleGetMotionDiff(
  env: Env,
  args: Record<string, unknown>,
): Promise<McpToolResult> {
  const characterId = String(args.characterId ?? "");
  const animationName = String(args.animationName ?? "");
  const baseRevisionId =
    typeof args.baseRevisionId === "string" && args.baseRevisionId.trim()
      ? args.baseRevisionId.trim()
      : undefined;
  const targetRevisionId =
    typeof args.targetRevisionId === "string" && args.targetRevisionId.trim()
      ? args.targetRevisionId.trim()
      : undefined;

  if (!characterId || !animationName) {
    return toolError("characterId and animationName are required.");
  }

  let targetAnim: AnimationSpec;
  let targetRig: CharacterRigSnapshot | undefined;
  let targetMeta: Record<string, unknown>;
  let targetLabel: string;

  if (targetRevisionId) {
    const loadedTarget = await getRevision(env, targetRevisionId);
    if (!loadedTarget) {
      return toolError(`Target revision not found: ${targetRevisionId}`);
    }
    if (
      loadedTarget.record.characterId !== characterId ||
      loadedTarget.record.animationName !== animationName
    ) {
      return toolError(
        `Target revision ${targetRevisionId} belongs to ${loadedTarget.record.characterId}/${loadedTarget.record.animationName}, not ${characterId}/${animationName}.`,
      );
    }
    targetAnim = loadedTarget.animation;
    targetRig = loadedTarget.rig;
    targetMeta = {
      kind: "revision",
      id: loadedTarget.record.id,
      source: loadedTarget.record.source,
      ...(loadedTarget.record.note ? { note: loadedTarget.record.note } : {}),
      createdAt: loadedTarget.record.createdAt,
    };
    targetLabel = `${loadedTarget.record.source}:${loadedTarget.record.id}`;
  } else {
    const current = await getAnimation(env, characterId, animationName);
    if (!current) {
      return toolError(`Animation not found: ${characterId}/${animationName}`);
    }
    targetAnim = current;
    targetMeta = { kind: "current" };
    targetLabel = "current";
  }

  const allRevisions = await listRevisions(env, characterId, animationName);
  let chosenBaseId = baseRevisionId;

  if (!chosenBaseId) {
    const candidates = targetRevisionId
      ? allRevisions.filter((r) => r.id !== targetRevisionId)
      : allRevisions;
    const aiRev = candidates.find((r) => r.source === "ai");
    const fallbackRev = candidates[0];
    chosenBaseId = aiRev?.id ?? fallbackRev?.id;
  }

  if (!chosenBaseId) {
    return toolError(
      `No baseline revision found for ${characterId}/${animationName}. Create a snapshot first using create_snapshot.`,
    );
  }

  const loadedBase = await getRevision(env, chosenBaseId);
  if (!loadedBase) {
    return toolError(`Base revision not found: ${chosenBaseId}`);
  }
  if (
    loadedBase.record.characterId !== characterId ||
    loadedBase.record.animationName !== animationName
  ) {
    return toolError(
      `Base revision ${chosenBaseId} belongs to ${loadedBase.record.characterId}/${loadedBase.record.animationName}, not ${characterId}/${animationName}.`,
    );
  }

  const baseMeta = {
    kind: "revision",
    id: loadedBase.record.id,
    source: loadedBase.record.source,
    ...(loadedBase.record.note ? { note: loadedBase.record.note } : {}),
    createdAt: loadedBase.record.createdAt,
  };
  const baseLabel = `${loadedBase.record.source}:${loadedBase.record.id}`;

  if (!targetRevisionId && loadedBase.rig) {
    const currentChar = await getCharacter(env, characterId);
    if (currentChar) {
      targetRig = {
        bones: currentChar.bones,
        slots: currentChar.slots,
        parts: currentChar.parts,
        facing: currentChar.facing,
        fps: currentChar.fps,
      };
    }
  }

  const diff = diffAnimations(loadedBase.animation, targetAnim);
  const rigDiff =
    loadedBase.rig && targetRig
      ? diffCharacterRigs(loadedBase.rig, targetRig)
      : undefined;
  const hasChanges = diff.hasChanges || Boolean(rigDiff?.hasChanges);

  const humanNotes = allRevisions
    .filter((r) => r.source === "human" && Boolean(r.note))
    .slice(0, 5)
    .map((r) => ({
      id: r.id,
      note: r.note as string,
      createdAt: r.createdAt,
    }));

  let summary = formatAnimationDiffSummary(diff, {
    characterId,
    animationName,
    baseLabel,
    targetLabel,
  });

  if (rigDiff?.hasChanges) {
    if (!diff.hasChanges) {
      summary = summary.replace(/\n\nNo changes detected\.$/, "");
    }
    summary = `${summary}\n\n${formatRigDiffMarkdown(rigDiff)}`;
  }

  if (humanNotes.length > 0) {
    const notesBlock = humanNotes
      .map((n) => `- [${n.createdAt}] (${n.id}): ${n.note}`)
      .join("\n");
    summary = `${summary}\n\n## Recent Human Notes\n${notesBlock}`;
  }

  const diffPayload = {
    characterId,
    animationName,
    base: baseMeta,
    target: targetMeta,
    hasChanges,
    diff,
    ...(rigDiff ? { rigDiff } : {}),
    humanNotes,
  };
  return toolSuccess(
    summary,
    {
      ...diffPayload,
      summary,
    },
    { contentData: diffPayload },
  );
}

async function handleGetExportPayload(
  env: Env,
  args: Record<string, unknown>,
): Promise<McpToolResult> {
  const characterId = String(args.characterId ?? "");
  const animationName = String(args.animationName ?? "");
  if (!characterId || !animationName) {
    return toolError("characterId and animationName are required.");
  }

  const character = await getCharacter(env, characterId);
  if (!character) {
    return toolError(`Character not found: ${characterId}`);
  }

  const animation =
    character.animations?.[animationName] ??
    (await getAnimation(env, characterId, animationName));
  if (!animation) {
    return toolError(`Animation not found: ${characterId}/${animationName}`);
  }

  const payload = buildExportPayload(character, animationName, animation);
  const summary = buildMotionSummary(character, animationName, animation);

  return toolSuccess(
    summary,
    {
      payload,
      summary,
    },
    { contentData: { payload } },
  );
}

function decodeBase64ToBytes(raw: string): Uint8Array | null {
  const compact = raw.replace(/\s+/g, "");
  if (!compact) return null;
  try {
    const binary = atob(compact);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

async function handleUploadPartAsset(
  env: Env,
  args: Record<string, unknown>,
): Promise<McpToolResult> {
  const characterId =
    typeof args.characterId === "string" ? args.characterId.trim() : "";
  const partId = typeof args.partId === "string" ? args.partId.trim() : "";
  if (!characterId || !partId) {
    return toolError("characterId and partId are required.");
  }

  if (args.svg !== undefined && typeof args.svg !== "string") {
    return toolError("svg must be a string.");
  }
  if (args.dataBase64 !== undefined && typeof args.dataBase64 !== "string") {
    return toolError("dataBase64 must be a string.");
  }

  const hasSvg = typeof args.svg === "string" && args.svg.trim().length > 0;
  const hasBase64 =
    typeof args.dataBase64 === "string" && args.dataBase64.trim().length > 0;

  if (
    (args.svg !== undefined && args.dataBase64 !== undefined) ||
    (hasSvg && hasBase64)
  ) {
    return toolError("Provide either 'svg' or 'dataBase64', not both.");
  }
  if (!hasSvg && !hasBase64) {
    return toolError(
      "Either 'svg' or 'dataBase64' must be provided as a non-empty string.",
    );
  }

  const maxBytes = resolveMaxMcpAssetBytes(env);
  let bytes: Uint8Array;
  let contentType =
    typeof args.contentType === "string" && args.contentType.trim()
      ? args.contentType.trim()
      : undefined;

  if (hasSvg) {
    bytes = new TextEncoder().encode(args.svg as string);
    contentType = "image/svg+xml";
  } else {
    const trimmed = (args.dataBase64 as string).trim();
    const dataUriMatch = trimmed.match(/^data:([^;,]+);base64,([\s\S]+)$/i);
    let base64Payload = trimmed;
    if (dataUriMatch) {
      if (!contentType) {
        contentType = dataUriMatch[1].trim();
      }
      base64Payload = dataUriMatch[2];
    }
    const decoded = decodeBase64ToBytes(base64Payload);
    if (!decoded) {
      return toolError("Invalid base64 image payload.");
    }
    bytes = decoded;
  }

  if (bytes.byteLength > maxBytes) {
    return toolError(
      `Asset size (${bytes.byteLength} bytes) exceeds MCP lightweight upload limit (${maxBytes} bytes). Compress/resize the image, use SVG, or upload via HTTP POST /api/characters/${characterId}/parts/${partId}/asset or the Web UI instead.`,
    );
  }

  const filename =
    typeof args.filename === "string" && args.filename.trim()
      ? args.filename.trim()
      : undefined;
  const w =
    typeof args.w === "number" && Number.isFinite(args.w) && args.w > 0
      ? args.w
      : undefined;
  const h =
    typeof args.h === "number" && Number.isFinite(args.h) && args.h > 0
      ? args.h
      : undefined;

  let result;
  try {
    result = await attachPartAsset(env, {
      characterId,
      partId,
      body: bytes,
      contentType,
      filename,
      w,
      h,
      maxBytes,
    });
  } catch (err) {
    if (err instanceof StorageError) {
      return toolError(err.message);
    }
    throw err;
  }

  const updatedAt = new Date().toISOString();
  await notifySyncHub(env, {
    type: "asset.updated",
    assetKey: result.r2Key,
    updatedAt,
    source: "ai",
  });
  await notifySyncHub(env, {
    type: "character.updated",
    characterId: result.characterId,
    updatedAt,
    source: "ai",
  });

  return toolSuccess(
    `Attached ${result.contentType} (${result.size} bytes) to part "${result.partId}" of character "${result.characterId}" (${result.r2Key}).`,
    {
      characterId: result.characterId,
      partId: result.partId,
      r2Key: result.r2Key,
      contentType: result.contentType,
      size: result.size,
      maxMcpAssetBytes: maxBytes,
      part: result.part,
    },
  );
}

async function handleGetImageCreationGuide(
  env: Env,
  args: Record<string, unknown>,
): Promise<McpToolResult> {
  if (args.characterId !== undefined && typeof args.characterId !== "string") {
    return toolError("characterId must be a string.");
  }
  if (args.partId !== undefined && typeof args.partId !== "string") {
    return toolError("partId must be a string.");
  }
  if (args.artStyle !== undefined && typeof args.artStyle !== "string") {
    return toolError("artStyle must be a string.");
  }

  const characterId =
    typeof args.characterId === "string" ? args.characterId.trim() : "";
  const partId = typeof args.partId === "string" ? args.partId.trim() : "";
  const artStyle =
    typeof args.artStyle === "string" ? args.artStyle.trim() : undefined;

  if (args.partId !== undefined && !characterId) {
    return toolError("partId requires characterId.");
  }

  let character: CharacterSpec | undefined;
  if (characterId) {
    const loaded = await getCharacter(env, characterId);
    if (!loaded) {
      return toolError(`Character not found: ${characterId}`);
    }
    character = loaded;
    if (args.partId !== undefined && (!partId || !character.parts[partId])) {
      return toolError(
        `Part not found: ${partId || "(empty)"} in character ${characterId}`,
      );
    }
  }

  try {
    const guide = buildPartImageGuideData({
      maxMcpAssetBytes: resolveMaxMcpAssetBytes(env),
      maxD1AssetBytes: MAX_D1_ASSET_BYTES,
      artStyle,
      character,
      partId: partId || undefined,
    });
    return toolSuccess(
      guide.markdown,
      guide as unknown as Record<string, unknown>,
      { omitJsonContent: true },
    );
  } catch (err) {
    if (err instanceof ImageGuideError) {
      return toolError(err.message);
    }
    throw err;
  }
}

async function handleGetMotionCraftGuide(
  env: Env,
  args: Record<string, unknown>,
): Promise<McpToolResult> {
  if (args.characterId !== undefined && typeof args.characterId !== "string") {
    return toolError("characterId must be a string.");
  }
  if (args.animationName !== undefined && typeof args.animationName !== "string") {
    return toolError("animationName must be a string.");
  }
  if (args.feedback !== undefined && typeof args.feedback !== "string") {
    return toolError("feedback must be a string.");
  }

  const characterId =
    typeof args.characterId === "string" ? args.characterId.trim() : "";
  const animationName =
    typeof args.animationName === "string" ? args.animationName.trim() : "";
  const feedback =
    typeof args.feedback === "string" ? args.feedback.trim() : undefined;

  let character: CharacterSpec | undefined;
  if (characterId) {
    const loaded = await getCharacter(env, characterId);
    if (!loaded) {
      return toolError(`Character not found: ${characterId}`);
    }
    character = loaded;
  }

  let animation: AnimationSpec | undefined;
  if (character && animationName) {
    animation =
      (await getAnimation(env, character.id, animationName)) ??
      character.animations?.[animationName];
  }

  const guide = buildMotionCraftGuideData({
    character,
    animationName: animationName || undefined,
    animation,
    feedback: feedback || undefined,
  });

  return toolSuccess(
    guide.markdown,
    guide as unknown as Record<string, unknown>,
    { omitJsonContent: true },
  );
}

async function dispatchToolCall(
  env: Env,
  name: string,
  args: Record<string, unknown>,
): Promise<McpToolResult> {
  switch (name) {
    case "list_characters":
      return handleListCharacters(env);
    case "get_schema_guide":
      return handleGetSchemaGuide();
    case "get_image_creation_guide":
      return handleGetImageCreationGuide(env, args);
    case "get_motion_craft_guide":
      return handleGetMotionCraftGuide(env, args);
    case "upsert_character":
      return handleUpsertCharacter(env, args);
    case "get_character_rig":
      return handleGetCharacterRig(env, args);
    case "get_animation":
      return handleGetAnimation(env, args);
    case "create_snapshot":
      return handleCreateSnapshot(env, args);
    case "upsert_bone_keyframes":
      return handleUpsertBoneKeyframes(env, args);
    case "upsert_mesh_keyframes":
      return handleUpsertMeshKeyframes(env, args);
    case "set_attack_window":
      return handleSetAttackWindow(env, args);
    case "list_revisions":
      return handleListRevisions(env, args);
    case "get_motion_diff":
      return handleGetMotionDiff(env, args);
    case "get_export_payload":
      return handleGetExportPayload(env, args);
    case "upload_part_asset":
      return handleUploadPartAsset(env, args);
    default:
      return toolError(`Unknown MCP tool: ${name}`);
  }
}

const MCP_RESOURCES = [
  {
    uri: PART_IMAGE_GUIDE_URI,
    name: "Part Image Creation Guide",
    description:
      "Style-agnostic technical guidelines, asset limits, and reusable English/Japanese prompt templates for creating 2D motion editor character part images.",
    mimeType: "text/markdown",
  },
  {
    uri: MOTION_CRAFT_GUIDE_URI,
    name: "Motion Craft & Feedback Guide",
    description:
      "2-stage natural 2D motion design workflow, easing/anticipation/overshoot/overlap principles, feedback-to-keyframe translation recipes, and visual critique rubric.",
    mimeType: "text/markdown",
  },
] as const;

const MCP_RESOURCE_TEMPLATES = [
  {
    uriTemplate: CHARACTER_IMAGE_GUIDE_URI_TEMPLATE,
    name: "Character Part Image Guide",
    description:
      "Character-specific part image creation guide including rig dimensions, normalized pivots, mesh grid settings, attached bones/slots, and suggested prompts.",
    mimeType: "text/markdown",
  },
] as const;

const MCP_PROMPTS = [
  {
    name: "create_part_image_prompt",
    description:
      "Generate style-agnostic instructions and image-generation prompt(s) for creating 2D motion editor part image(s), optionally tailored to a character and part.",
    arguments: [
      {
        name: "characterId",
        description:
          "Optional character ID to include rig, pivot, and bone/slot context.",
        required: false,
      },
      {
        name: "partId",
        description:
          "Optional part ID within the character (requires characterId).",
        required: false,
      },
      {
        name: "artStyle",
        description:
          "Optional art style / taste description (unconstrained when omitted).",
        required: false,
      },
    ],
  },
  {
    name: "plan_character_part_assets",
    description:
      "Plan part image creation, style consistency, rig alignment, and upload workflow across all parts of a character.",
    arguments: [
      {
        name: "characterId",
        description: "Target character ID.",
        required: true,
      },
      {
        name: "artStyle",
        description:
          "Optional art style / taste description (unconstrained when omitted).",
        required: false,
      },
    ],
  },
  {
    name: "design_natural_motion",
    description:
      "Design and author a natural 2D animation using a 2-stage workflow (verbal phase/root/grounding design -> parent-local absolute keyframes with easing, anticipation, overshoot, and overlap/lag).",
    arguments: [
      {
        name: "characterId",
        description: "Target character ID.",
        required: true,
      },
      {
        name: "motionGoal",
        description: "What motion to create and how it should feel (e.g. heavy overhead slash, snappy idle breath).",
        required: true,
      },
      {
        name: "animationName",
        description: "Optional target animation name.",
        required: false,
      },
      {
        name: "styleNotes",
        description: "Optional timing, weight, or style notes.",
        required: false,
      },
    ],
  },
  {
    name: "refine_motion_from_feedback",
    description:
      "Diagnose and refine an existing animation from user feedback, video, or contact sheet using the 4-criteria visual rubric and feedback-to-keyframe recipes.",
    arguments: [
      {
        name: "characterId",
        description: "Target character ID.",
        required: true,
      },
      {
        name: "animationName",
        description: "Target animation name to refine.",
        required: true,
      },
      {
        name: "feedback",
        description: "User feedback or visual critique observations (Japanese or English).",
        required: true,
      },
    ],
  },
] as const;

export async function handleMcpRequest(
  request: Request,
  env: Env,
  corsHeaders: HeadersInit = {},
): Promise<Response> {
  let body: JsonRpcRequest;
  try {
    body = (await request.json()) as JsonRpcRequest;
  } catch {
    return jsonRpcError(null, -32700, "Parse error: invalid JSON", corsHeaders);
  }

  const id = body.id ?? null;
  const method = body.method;
  const params = body.params ?? {};

  if (!method) {
    return jsonRpcError(id, -32600, "Invalid Request: missing method", corsHeaders);
  }

  if (method === "notifications/initialized" || method.startsWith("notifications/")) {
    if (body.id === undefined || body.id === null) {
      return new Response(null, { status: 202, headers: corsHeaders });
    }
    return jsonRpcSuccess(id, {}, corsHeaders);
  }

  if (method === "initialize") {
    const protocolVersion =
      typeof params.protocolVersion === "string"
        ? params.protocolVersion
        : "2024-11-05";
    return jsonRpcSuccess(
      id,
      {
        protocolVersion,
        capabilities: {
          tools: {},
          resources: {},
          prompts: {},
        },
        serverInfo: {
          name: "tool-2d-motion-editor-mcp",
          version: "0.1.0",
        },
        instructions: MCP_INSTRUCTIONS,
      },
      corsHeaders,
    );
  }

  if (method === "ping") {
    return jsonRpcSuccess(id, {}, corsHeaders);
  }

  if (method === "tools/list") {
    return jsonRpcSuccess(id, { tools: MCP_TOOLS }, corsHeaders);
  }

  if (method === "tools/call") {
    const toolName = typeof params.name === "string" ? params.name : "";
    if (!toolName) {
      return jsonRpcError(id, -32602, "Invalid params: missing tool name", corsHeaders);
    }
    const args =
      params.arguments && typeof params.arguments === "object"
        ? (params.arguments as Record<string, unknown>)
        : {};
    const result = await dispatchToolCall(env, toolName, args);
    return jsonRpcSuccess(id, result, corsHeaders);
  }

  if (method === "resources/list") {
    return jsonRpcSuccess(id, { resources: MCP_RESOURCES }, corsHeaders);
  }

  if (method === "resources/templates/list") {
    return jsonRpcSuccess(
      id,
      { resourceTemplates: MCP_RESOURCE_TEMPLATES },
      corsHeaders,
    );
  }

  if (method === "resources/read") {
    const uri = typeof params.uri === "string" ? params.uri.trim() : "";
    if (!uri) {
      return jsonRpcError(id, -32602, "Invalid params: missing resource uri", corsHeaders);
    }

    if (uri === PART_IMAGE_GUIDE_URI) {
      const guide = buildPartImageGuideData({
        maxMcpAssetBytes: resolveMaxMcpAssetBytes(env),
        maxD1AssetBytes: MAX_D1_ASSET_BYTES,
      });
      return jsonRpcSuccess(
        id,
        {
          contents: [
            {
              uri,
              mimeType: "text/markdown",
              text: guide.markdown,
            },
          ],
        },
        corsHeaders,
      );
    }

    if (uri === MOTION_CRAFT_GUIDE_URI) {
      const guide = buildMotionCraftGuideData();
      return jsonRpcSuccess(
        id,
        {
          contents: [
            {
              uri,
              mimeType: "text/markdown",
              text: guide.markdown,
            },
          ],
        },
        corsHeaders,
      );
    }

    const charMatch = /^motion-editor:\/\/characters\/([^/]+)\/image-guide$/.exec(
      uri,
    );
    if (charMatch) {
      let characterId: string;
      try {
        characterId = decodeURIComponent(charMatch[1]);
      } catch {
        return jsonRpcError(id, -32002, `Resource not found: ${uri}`, corsHeaders);
      }
      const character = await getCharacter(env, characterId);
      if (!character) {
        return jsonRpcError(
          id,
          -32002,
          `Resource not found: character "${characterId}" does not exist`,
          corsHeaders,
        );
      }
      const guide = buildPartImageGuideData({
        maxMcpAssetBytes: resolveMaxMcpAssetBytes(env),
        maxD1AssetBytes: MAX_D1_ASSET_BYTES,
        character,
      });
      return jsonRpcSuccess(
        id,
        {
          contents: [
            {
              uri,
              mimeType: "text/markdown",
              text: guide.markdown,
            },
          ],
        },
        corsHeaders,
      );
    }

    return jsonRpcError(id, -32002, `Resource not found: ${uri}`, corsHeaders);
  }

  if (method === "prompts/list") {
    return jsonRpcSuccess(id, { prompts: MCP_PROMPTS }, corsHeaders);
  }

  if (method === "prompts/get") {
    const promptName = typeof params.name === "string" ? params.name : "";
    if (!promptName) {
      return jsonRpcError(id, -32602, "Invalid params: missing prompt name", corsHeaders);
    }
    const promptArgs = isPlainObject(params.arguments) ? params.arguments : {};

    if (
      promptArgs.characterId !== undefined &&
      typeof promptArgs.characterId !== "string"
    ) {
      return jsonRpcError(
        id,
        -32602,
        "Invalid params: characterId must be a string",
        corsHeaders,
      );
    }
    if (promptArgs.partId !== undefined && typeof promptArgs.partId !== "string") {
      return jsonRpcError(
        id,
        -32602,
        "Invalid params: partId must be a string",
        corsHeaders,
      );
    }
    if (
      promptArgs.artStyle !== undefined &&
      typeof promptArgs.artStyle !== "string"
    ) {
      return jsonRpcError(
        id,
        -32602,
        "Invalid params: artStyle must be a string",
        corsHeaders,
      );
    }
    if (
      promptArgs.animationName !== undefined &&
      typeof promptArgs.animationName !== "string"
    ) {
      return jsonRpcError(
        id,
        -32602,
        "Invalid params: animationName must be a string",
        corsHeaders,
      );
    }
    if (
      promptArgs.motionGoal !== undefined &&
      typeof promptArgs.motionGoal !== "string"
    ) {
      return jsonRpcError(
        id,
        -32602,
        "Invalid params: motionGoal must be a string",
        corsHeaders,
      );
    }
    if (
      promptArgs.styleNotes !== undefined &&
      typeof promptArgs.styleNotes !== "string"
    ) {
      return jsonRpcError(
        id,
        -32602,
        "Invalid params: styleNotes must be a string",
        corsHeaders,
      );
    }
    if (
      promptArgs.feedback !== undefined &&
      typeof promptArgs.feedback !== "string"
    ) {
      return jsonRpcError(
        id,
        -32602,
        "Invalid params: feedback must be a string",
        corsHeaders,
      );
    }

    const characterId =
      typeof promptArgs.characterId === "string"
        ? promptArgs.characterId.trim()
        : "";
    const partId =
      typeof promptArgs.partId === "string" ? promptArgs.partId.trim() : "";
    const artStyle =
      typeof promptArgs.artStyle === "string"
        ? promptArgs.artStyle.trim()
        : undefined;
    const animationName =
      typeof promptArgs.animationName === "string"
        ? promptArgs.animationName.trim()
        : "";
    const motionGoal =
      typeof promptArgs.motionGoal === "string"
        ? promptArgs.motionGoal.trim()
        : "";
    const styleNotes =
      typeof promptArgs.styleNotes === "string"
        ? promptArgs.styleNotes.trim()
        : undefined;
    const feedback =
      typeof promptArgs.feedback === "string"
        ? promptArgs.feedback.trim()
        : "";

    if (promptName === "create_part_image_prompt") {
      if (promptArgs.partId !== undefined && !characterId) {
        return jsonRpcError(
          id,
          -32602,
          "Invalid params: partId requires characterId",
          corsHeaders,
        );
      }

      let character: CharacterSpec | undefined;
      if (characterId) {
        const loaded = await getCharacter(env, characterId);
        if (!loaded) {
          return jsonRpcError(
            id,
            -32602,
            `Invalid params: Character not found: ${characterId}`,
            corsHeaders,
          );
        }
        character = loaded;
        if (promptArgs.partId !== undefined && (!partId || !character.parts[partId])) {
          return jsonRpcError(
            id,
            -32602,
            `Invalid params: Part not found: ${partId || "(empty)"} in character ${characterId}`,
            corsHeaders,
          );
        }
      }

      const text = buildCreatePartImagePromptText({
        maxMcpAssetBytes: resolveMaxMcpAssetBytes(env),
        maxD1AssetBytes: MAX_D1_ASSET_BYTES,
        artStyle,
        character,
        partId: partId || undefined,
      });

      return jsonRpcSuccess(
        id,
        {
          description:
            "Style-agnostic 2D motion editor part image creation prompt",
          messages: [
            {
              role: "user",
              content: { type: "text", text },
            },
          ],
        },
        corsHeaders,
      );
    }

    if (promptName === "plan_character_part_assets") {
      if (!characterId) {
        return jsonRpcError(
          id,
          -32602,
          "Invalid params: characterId is required",
          corsHeaders,
        );
      }
      const character = await getCharacter(env, characterId);
      if (!character) {
        return jsonRpcError(
          id,
          -32602,
          `Invalid params: Character not found: ${characterId}`,
          corsHeaders,
        );
      }

      const text = buildPlanCharacterPartAssetsPromptText({
        maxMcpAssetBytes: resolveMaxMcpAssetBytes(env),
        maxD1AssetBytes: MAX_D1_ASSET_BYTES,
        character,
        artStyle,
      });

      return jsonRpcSuccess(
        id,
        {
          description: `Part asset creation plan for ${character.name}`,
          messages: [
            {
              role: "user",
              content: { type: "text", text },
            },
          ],
        },
        corsHeaders,
      );
    }

    if (promptName === "design_natural_motion") {
      if (!characterId) {
        return jsonRpcError(
          id,
          -32602,
          "Invalid params: characterId is required",
          corsHeaders,
        );
      }
      if (!motionGoal) {
        return jsonRpcError(
          id,
          -32602,
          "Invalid params: motionGoal is required",
          corsHeaders,
        );
      }
      const character = await getCharacter(env, characterId);
      if (!character) {
        return jsonRpcError(
          id,
          -32602,
          `Invalid params: Character not found: ${characterId}`,
          corsHeaders,
        );
      }

      const text = buildDesignNaturalMotionPromptText({
        character,
        animationName: animationName || undefined,
        motionGoal,
        styleNotes: styleNotes || undefined,
      });

      return jsonRpcSuccess(
        id,
        {
          description: `Natural 2D motion design workflow for ${character.name}`,
          messages: [
            {
              role: "user",
              content: { type: "text", text },
            },
          ],
        },
        corsHeaders,
      );
    }

    if (promptName === "refine_motion_from_feedback") {
      if (!characterId) {
        return jsonRpcError(
          id,
          -32602,
          "Invalid params: characterId is required",
          corsHeaders,
        );
      }
      if (!animationName) {
        return jsonRpcError(
          id,
          -32602,
          "Invalid params: animationName is required",
          corsHeaders,
        );
      }
      if (!feedback) {
        return jsonRpcError(
          id,
          -32602,
          "Invalid params: feedback is required",
          corsHeaders,
        );
      }
      const character = await getCharacter(env, characterId);
      if (!character) {
        return jsonRpcError(
          id,
          -32602,
          `Invalid params: Character not found: ${characterId}`,
          corsHeaders,
        );
      }
      const animation =
        (await getAnimation(env, characterId, animationName)) ??
        character.animations?.[animationName] ??
        null;

      const text = buildRefineMotionFeedbackPromptText({
        character,
        animationName,
        animation,
        feedback,
      });

      return jsonRpcSuccess(
        id,
        {
          description: `Refine ${character.name}/${animationName} from feedback`,
          messages: [
            {
              role: "user",
              content: { type: "text", text },
            },
          ],
        },
        corsHeaders,
      );
    }

    return jsonRpcError(id, -32602, `Prompt not found: ${promptName}`, corsHeaders);
  }

  return jsonRpcError(id, -32601, `Method not found: ${method}`, corsHeaders);
}
