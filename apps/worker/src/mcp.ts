import {
  buildExportPayload,
  buildMotionSummary,
  createEmptyAnimation,
  DEFAULT_TRANSFORM,
  diffAnimations,
  diffCharacterRigs,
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
  type SlotSpec,
} from "@motion-editor/shared";
import {
  attachPartAsset,
  createSnapshot,
  getAnimation,
  getCharacter,
  getRevision,
  listCharacters,
  listRevisions,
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
    name: "upsert_character",
    description:
      "Register a new character with its rig (bones, slots, parts, optional animations) from game data, or update an existing character's rig. When updating an existing character, omitting animations preserves existing animations stored on the server.",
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
              id: { type: "string" },
              role: { type: "string" },
              parentId: { type: ["string", "null"] },
              length: { type: "number" },
              notes: { type: "string" },
              bindPose: {
                type: "object",
                properties: {
                  x: { type: "number" },
                  y: { type: "number" },
                  rot: { type: "number" },
                  sx: { type: "number" },
                  sy: { type: "number" },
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
              id: { type: "string" },
              boneId: { type: "string" },
              partId: { type: "string" },
              zOrder: { type: "number" },
              visible: { type: "boolean" },
              tags: { type: "array", items: { type: "string" } },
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
              id: { type: "string" },
              name: { type: "string" },
              file: { type: "string" },
              src: { type: "string" },
              r2Key: { type: "string" },
              kind: { type: "string" },
              w: { type: "number" },
              h: { type: "number" },
              color: { type: "string" },
              pivotX: { type: "number" },
              pivotY: { type: "number" },
              meshCols: { type: "number" },
              meshRows: { type: "number" },
            },
            additionalProperties: false,
          },
        },
        animations: {
          type: "object",
          description:
            "Optional object map of AnimationSpec. If omitted on update, existing animations are preserved.",
          additionalProperties: { type: "object" },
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
      "Add or update bone keyframes with _aiEdited=true. Non-existent boneIds are skipped with warnings.",
    inputSchema: {
      type: "object",
      properties: {
        characterId: { type: "string" },
        animationName: { type: "string" },
        keyframes: {
          type: "array",
          items: {
            type: "object",
            properties: {
              boneId: { type: "string" },
              frame: { type: "number" },
              x: { type: "number" },
              y: { type: "number" },
              rot: { type: "number" },
              sx: { type: "number" },
              sy: { type: "number" },
              ease: {
                type: "string",
                enum: [
                  "linear",
                  "stepped",
                  "cubic-in",
                  "cubic-out",
                  "cubic-in-out",
                ],
              },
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
      "Add or update grid mesh vertex offsets (c, r, dx, dy) for slots with _aiEdited=true. Non-existent slotIds are skipped with warnings.",
    inputSchema: {
      type: "object",
      properties: {
        characterId: { type: "string" },
        animationName: { type: "string" },
        keyframes: {
          type: "array",
          items: {
            type: "object",
            properties: {
              slotId: { type: "string" },
              frame: { type: "number" },
              ease: {
                type: "string",
                enum: [
                  "linear",
                  "stepped",
                  "cubic-in",
                  "cubic-out",
                  "cubic-in-out",
                ],
              },
              offsets: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    c: { type: "number" },
                    r: { type: "number" },
                    dx: { type: "number" },
                    dy: { type: "number" },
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
      "Configure attack phases (anticipation/active/recovery), active hitbox range with payload metadata, and motion events in one call.",
    inputSchema: {
      type: "object",
      properties: {
        characterId: { type: "string" },
        animationName: { type: "string" },
        durationFrames: { type: "number" },
        loop: { type: "boolean" },
        phases: {
          type: "array",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              label: { type: "string" },
              startFrame: { type: "number" },
              endFrame: { type: "number" },
              color: { type: "string" },
            },
            required: ["name", "startFrame", "endFrame"],
            additionalProperties: false,
          },
        },
        hitbox: {
          type: "object",
          properties: {
            id: { type: "string" },
            boneId: { type: "string" },
            startFrame: { type: "number" },
            endFrame: { type: "number" },
            x: { type: "number" },
            y: { type: "number" },
            w: { type: "number" },
            h: { type: "number" },
            payload: { type: "object" },
          },
          required: ["boneId", "startFrame", "endFrame", "x", "y", "w", "h"],
          additionalProperties: false,
        },
        events: {
          type: "array",
          items: {
            type: "object",
            properties: {
              frame: { type: "number" },
              name: { type: "string" },
              params: { type: "object" },
            },
            required: ["frame", "name"],
            additionalProperties: false,
          },
        },
        replaceEvents: { type: "boolean" },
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
): McpToolResult {
  return {
    content: [{ type: "text", text: summary }],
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
  for (const rawBone of args.bones) {
    if (!rawBone || typeof rawBone !== "object" || Array.isArray(rawBone)) {
      return toolError("Each item in bones must be an object.");
    }
    const b = rawBone as Record<string, unknown>;
    const boneId = typeof b.id === "string" ? b.id.trim() : "";
    if (!boneId) {
      return toolError("Each bone must include a non-empty string id.");
    }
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
      parts[key] = {
        id: partId,
        name:
          typeof p.name === "string" && p.name.trim() ? p.name.trim() : partId,
        ...(typeof p.file === "string" ? { file: p.file } : {}),
        ...(typeof p.src === "string" ? { src: p.src } : {}),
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

  let animations: Record<string, AnimationSpec> = {};
  if (args.animations !== undefined) {
    if (
      !args.animations ||
      typeof args.animations !== "object" ||
      Array.isArray(args.animations)
    ) {
      return toolError("animations must be an object map when provided.");
    }
    animations = args.animations as Record<string, AnimationSpec>;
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

  const saved = await upsertCharacter(env, spec);
  await notifySyncHub(env, {
    type: "character.updated",
    characterId: saved.id,
    updatedAt: new Date().toISOString(),
    source: "ai",
  });
  const animationNames = Object.keys(saved.animations ?? {});
  const partCount = Object.keys(saved.parts ?? {}).length;

  return toolSuccess(
    `Upserted character "${saved.name}" (${saved.id}): ${saved.bones.length} bone(s), ${saved.slots.length} slot(s), ${partCount} part(s), ${animationNames.length} animation(s).`,
    {
      characterId: saved.id,
      name: saved.name,
      projectId: saved.projectId,
      boneCount: saved.bones.length,
      slotCount: saved.slots.length,
      partCount,
      animationNames,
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

  return toolSuccess(summary, {
    characterId,
    animationName,
    base: baseMeta,
    target: targetMeta,
    hasChanges,
    diff,
    ...(rigDiff ? { rigDiff } : {}),
    summary,
    humanNotes,
  });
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

  return toolSuccess(summary, {
    payload,
    summary,
  });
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

async function dispatchToolCall(
  env: Env,
  name: string,
  args: Record<string, unknown>,
): Promise<McpToolResult> {
  switch (name) {
    case "list_characters":
      return handleListCharacters(env);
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
        },
        serverInfo: {
          name: "tool-2d-motion-editor-mcp",
          version: "0.1.0",
        },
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

  return jsonRpcError(id, -32601, `Method not found: ${method}`, corsHeaders);
}
