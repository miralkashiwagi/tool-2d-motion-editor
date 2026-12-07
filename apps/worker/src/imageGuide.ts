import type { CharacterSpec, PartSpec, TransformTRS } from "@motion-editor/shared";

export const PART_IMAGE_GUIDE_URI =
  "motion-editor://guides/part-image-creation";
export const CHARACTER_IMAGE_GUIDE_URI_TEMPLATE =
  "motion-editor://characters/{characterId}/image-guide";

export const SUPPORTED_IMAGE_MIME_TYPES = [
  "image/png",
  "image/webp",
  "image/jpeg",
  "image/gif",
  "image/svg+xml",
] as const;

export const RECOMMENDED_TRANSPARENT_MIME_TYPES = [
  "image/png",
  "image/webp",
  "image/svg+xml",
] as const;

export class ImageGuideError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImageGuideError";
  }
}

export interface PartImageGuideOptions {
  maxMcpAssetBytes: number;
  maxD1AssetBytes: number;
  artStyle?: string;
  character?: CharacterSpec;
  partId?: string;
}

export interface CharacterPartSlotBrief {
  slotId: string;
  boneId: string;
  zOrder: number;
  tags?: string[];
}

export interface CharacterPartBoneBrief {
  id: string;
  role: string;
  parentId: string | null;
  length: number;
  bindPose: TransformTRS;
  notes?: string;
}

export interface CharacterPartImageBrief {
  id: string;
  name: string;
  w: number;
  h: number;
  pivotX: number;
  pivotY: number;
  meshCols: number;
  meshRows: number;
  kind?: string;
  hasAsset: boolean;
  slots: CharacterPartSlotBrief[];
  bones: CharacterPartBoneBrief[];
  rigHints: string[];
  suggestedPrompt: {
    english: string;
    japanese: string;
    negativeOrAvoid: string[];
  };
}

export interface CharacterImageBrief {
  characterId: string;
  name: string;
  facing: CharacterSpec["facing"];
  archetypeHint?: string;
  notes?: string;
  artStyle?: string;
  targetPartId?: string;
  parts: CharacterPartImageBrief[];
}

export interface PartImageGuideData {
  guideUri: string;
  characterGuideUriTemplate: string;
  stylePolicy: {
    artStyleConstrained: false;
    artStyle: string | null;
    summary: string;
    consistencyRules: string[];
  };
  technicalGuidelines: {
    partIsolation: string;
    viewpointAndBackground: string;
    orientationAndBindPose: string;
    pivotAndJointOverlap: string;
    meshDeformationMargin: string;
    drawOrderAndLighting: string;
  };
  assetLimits: {
    supportedMimeTypes: string[];
    recommendedFormats: string[];
    maxMcpAssetBytes: number;
    maxD1AssetBytes: number;
    mcpUploadTool: string;
    httpUploadEndpoint: string;
    note: string;
  };
  promptTemplates: {
    artStylePlaceholder: "{artStyle}";
    fallbackStyleDirective: {
      english: string;
      japanese: string;
    };
    english: {
      template: string;
      renderedExample: string;
      negativeOrAvoid: string[];
    };
    japanese: {
      template: string;
      renderedExample: string;
      negativeOrAvoid: string[];
    };
  };
  characterBrief?: CharacterImageBrief;
  markdown: string;
}

function formatBytesShort(bytes: number): string {
  if (bytes % 1024 === 0) {
    return `${bytes} bytes (${bytes / 1024}KB)`;
  }
  return `${bytes} bytes (~${Math.round(bytes / 1024)}KB)`;
}

function describePivotPlacement(pivotX: number, pivotY: number): string {
  const horiz =
    pivotX <= 0.25 ? "left edge" : pivotX >= 0.75 ? "right edge" : "horizontal center/interior";
  const vert =
    pivotY <= 0.25 ? "top edge" : pivotY >= 0.75 ? "bottom edge" : "vertical center/interior";
  return `pivot (${pivotX}, ${pivotY}) normalized from top-left (${horiz}, ${vert})`;
}

function buildPartRigHints(
  character: CharacterSpec,
  part: PartSpec,
  slots: CharacterPartSlotBrief[],
  bones: CharacterPartBoneBrief[],
): string[] {
  const hints: string[] = [];
  const hasAsset = Boolean(part.r2Key || part.src);

  hints.push(
    `Canvas target ${part.w}x${part.h} px, facing "${character.facing}" (+x forward in character space).`,
  );
  hints.push(
    `Joint pivot & overlap ("のりしろ"): ${describePivotPlacement(part.pivotX, part.pivotY)}. Extend and round the joint end slightly past the pivot so rotation leaves no gaps.`,
  );

  if (bones.length > 0) {
    for (const bone of bones) {
      const noteText = bone.notes ? ` (${bone.notes})` : "";
      hints.push(
        `Attached bone "${bone.id}" [role=${bone.role}, parent=${bone.parentId ?? "none"}, length=${bone.length}, bindPose=(x=${bone.bindPose.x}, y=${bone.bindPose.y}, rot=${bone.bindPose.rot} deg)]${noteText}. Remember rot=0 points along +Y (upward); draw the part in neutral bind pose.`,
      );
    }
  } else {
    hints.push(
      "No slot currently attaches this part to a bone; verify slot/bone assignment before finalizing orientation.",
    );
  }

  if (part.meshCols > 1 || part.meshRows > 1) {
    hints.push(
      `Mesh grid ${part.meshCols}x${part.meshRows}: draw the silhouette straight/neutral and leave transparent padding around outer edges to prevent clipping during mesh vertex deformation.`,
    );
  }

  if (slots.length > 0) {
    const zDesc = slots
      .map(
        (s) =>
          `${s.slotId} (zOrder=${s.zOrder}${s.tags?.length ? `, tags=[${s.tags.join(", ")}]` : ""})`,
      )
      .join(", ");
    hints.push(
      `Draw order slots: ${zDesc}. Avoid baked cast/ground shadows; keep line weight and lighting consistent with the rest of the character (optionally slightly muted for far-side low-zOrder parts if fitting the chosen style).`,
    );
  }

  hints.push(
    hasAsset
      ? "Asset status: an image asset is already attached (r2Key/src present)."
      : "Asset status: missing uploaded asset. Upload via upload_part_asset (within MCP byte limit) or POST /api/characters/{characterId}/parts/{partId}/asset.",
  );

  return hints;
}

function buildPartSuggestedPrompt(
  character: CharacterSpec,
  part: PartSpec,
  slots: CharacterPartSlotBrief[],
  bones: CharacterPartBoneBrief[],
  artStyle?: string,
): CharacterPartImageBrief["suggestedPrompt"] {
  const styleEn = artStyle
    ? artStyle
    : "the user's or target game's chosen art style (art style unconstrained; match the other parts of this character)";
  const styleJa = artStyle
    ? artStyle
    : "ユーザー・対象ゲームで指定されたアートスタイル（画風は限定しない。同一キャラクターの他パーツと統一）";

  const roleContext =
    bones.length > 0
      ? bones
          .map((b) => `${b.role}${b.notes ? ` (${b.notes})` : ""}`)
          .join(", ")
      : part.kind ?? "character part";

  const charContextEn = [
    character.name,
    character.archetypeHint ? `archetype: ${character.archetypeHint}` : "",
    character.notes ? `notes: ${character.notes}` : "",
  ]
    .filter(Boolean)
    .join(", ");

  const meshNoteEn =
    part.meshCols > 1 || part.meshRows > 1
      ? `Leave generous transparent margin around edges for ${part.meshCols}x${part.meshRows} grid mesh deformation.`
      : "Leave clean transparent padding so edges are never clipped.";

  const meshNoteJa =
    part.meshCols > 1 || part.meshRows > 1
      ? `${part.meshCols}x${part.meshRows}メッシュ変形のため、周囲に十分な透明余白を確保し見切れさせないこと。`
      : "画像端で見切れないよう周囲に透明余白を確保すること。";

  const zOrders = slots.map((s) => s.zOrder).join(", ");
  const zOrderEn = zOrders ? ` Slot zOrder: ${zOrders}.` : "";
  const zOrderJa = zOrders ? ` スロットzOrder: ${zOrders}。` : "";

  const english = [
    `Single isolated 2D game character part illustration for "${part.name}" (partId: "${part.id}", role: ${roleContext}) of character "${charContextEn}".`,
    `Art style: ${styleEn}.`,
    `Side-view 2D orthographic projection with zero perspective distortion, facing ${character.facing}, neutral unbent bind pose, ${part.w}x${part.h} proportion.${zOrderEn}`,
    `Transparent background (PNG/WebP/SVG; if alpha is unsupported, use a flat solid chroma-key color unused in the part and strip it before upload).`,
    `Extend and round the joint attachment area slightly past normalized pivot (${part.pivotX}, ${part.pivotY}) from top-left ("joint overlap / norishiro") so rotation shows no seams.`,
    meshNoteEn,
    `No cast shadows, no ground shadow, no other parts.`,
  ].join(" ");

  const japanese = [
    `2Dモーションエディタ用の単体パーツ画像: 「${part.name}」（partId: "${part.id}"、役割: ${roleContext}、キャラクター: ${charContextEn}）。`,
    `アートスタイル: ${styleJa}。`,
    `真横からの2D正射影（パースなし）、${character.facing}向き、アクションポーズを取らせないニュートラルなバインドポーズ、比率 ${part.w}x${part.h}。${zOrderJa}`,
    `背景は完全透過（PNG/WebP/SVG推奨。透過出力できない生成ツールを使う場合はパーツ未使用色の単色クロマキー背景で生成し、アップロード前に透過処理すること）。`,
    `左上基準の正規化ピボット (${part.pivotX}, ${part.pivotY}) を少し超えて丸く伸ばした関節の「のりしろ」を設け、回転時に隙間が出ないようにする。`,
    meshNoteJa,
    `接地影・他パーツからの落とし影・他パーツの混入は描かない。`,
  ].join(" ");

  const negativeOrAvoid = [
    "ground, floor, cast shadow, drop shadow (地面・床・接地影・落とし影)",
    "multiple parts or full-body sprite sheet in one image (1画像への複数パーツ混在)",
    "perspective camera tilt, 3/4 view, foreshortening (パース・斜め視点・あおり/俯瞰)",
    "cropped or cut-off silhouette edges (画像端の見切れ)",
    "pre-bent action pose instead of neutral bind pose (アクションポーズがついた状態)",
  ];

  return {
    english,
    japanese,
    negativeOrAvoid,
  };
}

export function buildPartImageGuideData(
  options: PartImageGuideOptions,
): PartImageGuideData {
  const { maxMcpAssetBytes, maxD1AssetBytes, character, partId } = options;
  const artStyle = options.artStyle?.trim() || undefined;

  if (partId !== undefined && !character) {
    throw new ImageGuideError("partId requires character.");
  }
  if (partId !== undefined && character && !character.parts[partId]) {
    throw new ImageGuideError(
      `Part not found: ${partId} in character ${character.id}`,
    );
  }

  const stylePolicy: PartImageGuideData["stylePolicy"] = {
    artStyleConstrained: false,
    artStyle: artStyle ?? null,
    summary:
      "Art style / taste is intentionally UNCONSTRAINED. Pixel art, anime/cel-shaded, painterly, flat vector, watercolor, chibi, or semi-realistic styles are all equally valid—match the user's or target game's direction while keeping all parts of the same character visually consistent.",
    consistencyRules: [
      "Do NOT force a fixed illustration taste when the user has not specified one; ask or follow the project/target game direction.",
      "Keep line weight, shading technique, color palette, light direction, and level of detail consistent across every part of the same character.",
      "Apply rig/technical requirements (isolation, orthographic side view, transparent background, neutral bind pose, joint overlap, margins) regardless of the chosen art style.",
    ],
  };

  const technicalGuidelines: PartImageGuideData["technicalGuidelines"] = {
    partIsolation:
      "Draw each part as its own isolated image matching a single PartSpec / bone / slot—never combine multiple parts or a full-body character sheet into one image.",
    viewpointAndBackground:
      "Use a side-view 2D orthographic camera (no perspective distortion or 3/4 tilt) on a transparent background (PNG, WebP, or SVG). If an image generator cannot output alpha transparency, generate on a flat solid chroma-key background using a color absent from the part, then remove the background before uploading.",
    orientationAndBindPose:
      'Match the character\'s `facing` direction (default `"right"`, +x forward). At `rot=0`, bones point along +Y (upward). Draw each part in a neutral, unbent bind pose rather than pre-bent into an action pose.',
    pivotAndJointOverlap:
      '`pivotX` and `pivotY` are normalized `0.0..1.0` coordinates from the image top-left (`0=left..1=right`, `0=top..1=bottom`). Extend and round joint ends slightly past the pivot ("のりしろ" / joint overlap margin) so rotating parts never reveal hollow gaps.',
    meshDeformationMargin:
      "Parts using grid mesh deformation (`meshCols` x `meshRows`, such as wings, tails, tentacles, capes, or slimes) should be drawn straight/neutral with generous transparent padding around outer edges so vertex offsets do not clip or tear.",
    drawOrderAndLighting:
      "Do NOT bake ground shadows or cast shadows from other parts onto part images. Keep lighting and line weight uniform across parts (optionally slightly darker/muted for far-side low-`zOrder` parts if appropriate for the chosen art style).",
  };

  const assetLimits: PartImageGuideData["assetLimits"] = {
    supportedMimeTypes: [...SUPPORTED_IMAGE_MIME_TYPES],
    recommendedFormats: [...RECOMMENDED_TRANSPARENT_MIME_TYPES],
    maxMcpAssetBytes,
    maxD1AssetBytes,
    mcpUploadTool: "upload_part_asset",
    httpUploadEndpoint: "/api/characters/{characterId}/parts/{partId}/asset",
    note: `upload_part_asset enforces maxMcpAssetBytes (${formatBytesShort(maxMcpAssetBytes)}, configurable via MAX_MCP_ASSET_BYTES, capped at D1 limit ${formatBytesShort(maxD1AssetBytes)}). Upload larger images up to ${formatBytesShort(maxD1AssetBytes)} via HTTP POST /api/characters/{characterId}/parts/{partId}/asset or the Web UI.`,
  };

  const fallbackStyleDirective = {
    english:
      "matching the user's or target game's chosen art style (no fixed style imposed; keep consistent across all character parts)",
    japanese:
      "ユーザーまたは対象ゲームの指定アートスタイルに合わせる（画風は限定せず、同一キャラクターの全パーツで統一感を保つ）",
  };

  const effectiveStyleEn = artStyle ?? `{artStyle} (${fallbackStyleDirective.english})`;
  const effectiveStyleJa = artStyle ?? `{artStyle}（${fallbackStyleDirective.japanese}）`;

  const englishTemplate =
    "Single isolated 2D game character part: {partDescription}, art style: {artStyle}, side-view 2D orthographic projection (no perspective), facing {facing}, neutral unbent bind pose, transparent background (or flat solid chroma-key color unused in the part if alpha unsupported), rounded joint overlap margin extending slightly past pivot, transparent edge padding for mesh deformation, no cast shadows, no ground shadow.";

  const japaneseTemplate =
    "2Dモーションエディタ用の単体パーツ画像: {partDescription}、アートスタイル: {artStyle}、真横からの2D正射影（パースなし）、{facing}向き、ニュートラルなバインドポーズ、透過背景（透過非対応時はパーツ未使用色の単色クロマキー背景）、ピボットを少し超えて丸く伸ばした関節ののりしろ、メッシュ変形用の周囲透明余白、接地影・落とし影なし。";

  const englishNegative = [
    "ground, floor, cast shadow, drop shadow",
    "multiple parts mixed in one image or full-body sprite sheet",
    "perspective camera tilt, 3/4 view, foreshortening",
    "cropped or cut-off edges",
    "pre-bent action pose instead of neutral bind pose",
    "background scenery, text, watermarks",
  ];

  const japaneseNegative = [
    "地面・床・接地影・他パーツからの落とし影",
    "1枚の画像に複数パーツや全身立ち絵を混在させること",
    "パース・斜め視点・あおり・俯瞰",
    "画像端での見切れ",
    "アクションポーズがついた状態（ニュートラルなバインドポーズで描く）",
    "背景・文字・透かし",
  ];

  const promptTemplates: PartImageGuideData["promptTemplates"] = {
    artStylePlaceholder: "{artStyle}",
    fallbackStyleDirective,
    english: {
      template: englishTemplate,
      renderedExample: englishTemplate
        .replace("{partDescription}", "character wing part (140x100)")
        .replace("{artStyle}", effectiveStyleEn)
        .replace("{facing}", character?.facing ?? "right"),
      negativeOrAvoid: englishNegative,
    },
    japanese: {
      template: japaneseTemplate,
      renderedExample: japaneseTemplate
        .replace("{partDescription}", "キャラクターの翼パーツ (140x100)")
        .replace("{artStyle}", effectiveStyleJa)
        .replace("{facing}", character?.facing ?? "right"),
      negativeOrAvoid: japaneseNegative,
    },
  };

  let characterBrief: CharacterImageBrief | undefined;
  if (character) {
    const boneById = new Map(character.bones.map((b) => [b.id, b]));
    const targetParts: PartSpec[] = partId
      ? [character.parts[partId]]
      : Object.values(character.parts);

    const partBriefs: CharacterPartImageBrief[] = targetParts.map((part) => {
      const slots: CharacterPartSlotBrief[] = character.slots
        .filter((s) => s.partId === part.id)
        .map((s) => ({
          slotId: s.id,
          boneId: s.boneId,
          zOrder: s.zOrder,
          ...(s.tags?.length ? { tags: [...s.tags] } : {}),
        }));

      const seenBones = new Set<string>();
      const bones: CharacterPartBoneBrief[] = [];
      for (const s of slots) {
        if (seenBones.has(s.boneId)) continue;
        seenBones.add(s.boneId);
        const bone = boneById.get(s.boneId);
        if (bone) {
          bones.push({
            id: bone.id,
            role: bone.role,
            parentId: bone.parentId,
            length: bone.length,
            bindPose: { ...bone.bindPose },
            ...(bone.notes ? { notes: bone.notes } : {}),
          });
        }
      }

      return {
        id: part.id,
        name: part.name,
        w: part.w,
        h: part.h,
        pivotX: part.pivotX,
        pivotY: part.pivotY,
        meshCols: part.meshCols,
        meshRows: part.meshRows,
        ...(part.kind ? { kind: part.kind } : {}),
        hasAsset: Boolean(part.r2Key || part.src),
        slots,
        bones,
        rigHints: buildPartRigHints(character, part, slots, bones),
        suggestedPrompt: buildPartSuggestedPrompt(
          character,
          part,
          slots,
          bones,
          artStyle,
        ),
      };
    });

    characterBrief = {
      characterId: character.id,
      name: character.name,
      facing: character.facing,
      ...(character.archetypeHint
        ? { archetypeHint: character.archetypeHint }
        : {}),
      ...(character.notes ? { notes: character.notes } : {}),
      ...(artStyle ? { artStyle } : {}),
      ...(partId ? { targetPartId: partId } : {}),
      parts: partBriefs,
    };
  }

  const mdLines: string[] = [
    "# tool-2d-motion-editor Part Image Creation Guide",
    "",
    "## Art Style Policy (Unconstrained)",
    `- ${stylePolicy.summary}`,
    ...(artStyle
      ? [`- **Requested art style**: \`${artStyle}\``]
      : [
          "- **Requested art style**: *(not specified — follow the user's or target game's art style without imposing a fixed taste)*",
        ]),
    ...stylePolicy.consistencyRules.map((rule) => `- ${rule}`),
    "",
    "## Technical Guidelines",
    `- **Part isolation**: ${technicalGuidelines.partIsolation}`,
    `- **Viewpoint & background**: ${technicalGuidelines.viewpointAndBackground}`,
    `- **Orientation & neutral bind pose**: ${technicalGuidelines.orientationAndBindPose}`,
    `- **Pivot & joint overlap ("のりしろ")**: ${technicalGuidelines.pivotAndJointOverlap}`,
    `- **Mesh deformation margin (\`meshCols\` x \`meshRows\`)**: ${technicalGuidelines.meshDeformationMargin}`,
    `- **Draw order (\`zOrder\`) & lighting**: ${technicalGuidelines.drawOrderAndLighting}`,
    "",
    "## Asset Formats & Size Limits",
    `- **Supported MIME types**: ${assetLimits.supportedMimeTypes.map((m) => `\`${m}\``).join(", ")} (recommend PNG, WebP, or SVG for alpha transparency)`,
    `- **MCP \`upload_part_asset\` limit**: ${formatBytesShort(maxMcpAssetBytes)} (configurable via \`MAX_MCP_ASSET_BYTES\`)`,
    `- **Maximum D1 asset limit**: ${formatBytesShort(maxD1AssetBytes)}`,
    `- **Larger assets**: Upload images exceeding \`maxMcpAssetBytes\` (up to ${formatBytesShort(maxD1AssetBytes)}) via HTTP \`POST /api/characters/{characterId}/parts/{partId}/asset\` or the Web UI.`,
    "",
    "## Reusable Prompt Templates",
    "When `{artStyle}` is omitted, instruct the generator/artist to match the user's or target game's direction rather than imposing a fixed style.",
    "",
    "### English Template",
    "```text",
    promptTemplates.english.template,
    "```",
    "**Avoid / Negative:**",
    ...promptTemplates.english.negativeOrAvoid.map((item) => `- ${item}`),
    "",
    "### Japanese Template (日本語テンプレート)",
    "```text",
    promptTemplates.japanese.template,
    "```",
    "**避けるべき要素 (Negative / Avoid):**",
    ...promptTemplates.japanese.negativeOrAvoid.map((item) => `- ${item}`),
  ];

  if (characterBrief) {
    mdLines.push(
      "",
      `## Character Brief: ${characterBrief.name} (\`${characterBrief.characterId}\`)`,
      `- **Facing**: \`${characterBrief.facing}\` (+x forward)`,
      ...(characterBrief.archetypeHint
        ? [`- **Archetype hint**: \`${characterBrief.archetypeHint}\``]
        : []),
      ...(characterBrief.notes ? [`- **Notes**: ${characterBrief.notes}`] : []),
      ...(characterBrief.artStyle
        ? [`- **Art style**: \`${characterBrief.artStyle}\``]
        : []),
      "",
    );

    if (characterBrief.parts.length === 0) {
      mdLines.push("*(No parts defined on this character yet.)*");
    } else {
      for (const p of characterBrief.parts) {
        mdLines.push(
          `### Part: ${p.name} (\`${p.id}\`)`,
          `- **Dimensions**: ${p.w}x${p.h} px | **Pivot**: (${p.pivotX}, ${p.pivotY}) | **Mesh**: ${p.meshCols}x${p.meshRows} | **Has asset**: ${p.hasAsset ? "yes" : "no"}`,
          ...p.rigHints.map((hint) => `- ${hint}`),
          "- **Suggested English prompt**:",
          `  > ${p.suggestedPrompt.english}`,
          "- **Suggested Japanese prompt**:",
          `  > ${p.suggestedPrompt.japanese}`,
          "",
        );
      }
    }
  }

  return {
    guideUri: PART_IMAGE_GUIDE_URI,
    characterGuideUriTemplate: CHARACTER_IMAGE_GUIDE_URI_TEMPLATE,
    stylePolicy,
    technicalGuidelines,
    assetLimits,
    promptTemplates,
    ...(characterBrief ? { characterBrief } : {}),
    markdown: mdLines.join("\n"),
  };
}

export function buildCreatePartImagePromptText(
  options: PartImageGuideOptions,
): string {
  const guide = buildPartImageGuideData(options);
  const styleLine = guide.stylePolicy.artStyle
    ? `Use the specified art style: "${guide.stylePolicy.artStyle}".`
    : "Do NOT force a fixed art style—ask for or match the user's / target game's chosen art style while keeping all parts of the character visually consistent.";

  const lines: string[] = [
    "Create or refine 2D character part image(s) for tool-2d-motion-editor following these rules:",
    "",
    `1. Style policy: ${styleLine}`,
    `2. Part isolation: ${guide.technicalGuidelines.partIsolation}`,
    `3. Viewpoint & background: ${guide.technicalGuidelines.viewpointAndBackground}`,
    `4. Orientation & neutral bind pose: ${guide.technicalGuidelines.orientationAndBindPose}`,
    `5. Pivot & joint overlap ("のりしろ"): ${guide.technicalGuidelines.pivotAndJointOverlap}`,
    `6. Mesh deformation margin: ${guide.technicalGuidelines.meshDeformationMargin}`,
    `7. Draw order & lighting: ${guide.technicalGuidelines.drawOrderAndLighting}`,
    `8. Upload limits: ${guide.assetLimits.note}`,
  ];

  if (guide.characterBrief) {
    lines.push(
      "",
      `Target character: ${guide.characterBrief.name} (${guide.characterBrief.characterId}), facing="${guide.characterBrief.facing}"${guide.characterBrief.archetypeHint ? `, archetype="${guide.characterBrief.archetypeHint}"` : ""}.`,
    );
    for (const part of guide.characterBrief.parts) {
      lines.push(
        "",
        `Part "${part.id}" (${part.name}): ${part.w}x${part.h}, pivot=(${part.pivotX}, ${part.pivotY}), mesh=${part.meshCols}x${part.meshRows}, hasAsset=${part.hasAsset}`,
        ...part.rigHints.map((h) => `- ${h}`),
        `Suggested English prompt: ${part.suggestedPrompt.english}`,
        `Suggested Japanese prompt: ${part.suggestedPrompt.japanese}`,
      );
    }
  } else {
    lines.push(
      "",
      "English prompt template:",
      guide.promptTemplates.english.template,
      "",
      "Japanese prompt template:",
      guide.promptTemplates.japanese.template,
      "",
      `Avoid / Negative: ${guide.promptTemplates.english.negativeOrAvoid.join("; ")}`,
    );
  }

  return lines.join("\n");
}

export function buildPlanCharacterPartAssetsPromptText(options: {
  maxMcpAssetBytes: number;
  maxD1AssetBytes: number;
  character: CharacterSpec;
  artStyle?: string;
}): string {
  const guide = buildPartImageGuideData(options);
  const brief = guide.characterBrief!;
  const missingCount = brief.parts.filter((p) => !p.hasAsset).length;

  const lines: string[] = [
    `Plan the part image asset creation and upload workflow for character "${brief.name}" (${brief.characterId}).`,
    "",
    `Character metadata: facing="${brief.facing}", parts=${brief.parts.length} (${missingCount} missing assets)${brief.archetypeHint ? `, archetypeHint="${brief.archetypeHint}"` : ""}${brief.notes ? `, notes="${brief.notes}"` : ""}.`,
    brief.artStyle
      ? `Target art style: "${brief.artStyle}" (keep all parts visually consistent in line weight, shading, palette, and lighting).`
      : "Target art style: UNCONSTRAINED—confirm or match the user's / target game's art style without imposing one, and keep all parts visually consistent.",
    "",
    "Technical checklist for every part:",
    `- ${guide.technicalGuidelines.partIsolation}`,
    `- ${guide.technicalGuidelines.viewpointAndBackground}`,
    `- ${guide.technicalGuidelines.orientationAndBindPose}`,
    `- ${guide.technicalGuidelines.pivotAndJointOverlap}`,
    `- ${guide.technicalGuidelines.meshDeformationMargin}`,
    `- ${guide.technicalGuidelines.drawOrderAndLighting}`,
    "",
    `Upload rules: ${guide.assetLimits.note}`,
    "",
    "Parts breakdown:",
  ];

  for (const part of brief.parts) {
    const slotDesc =
      part.slots.length > 0
        ? part.slots
            .map((s) => `${s.slotId}->bone:${s.boneId}(z=${s.zOrder})`)
            .join(", ")
        : "unattached";
    lines.push(
      `- ${part.id} ("${part.name}"): ${part.w}x${part.h}, pivot=(${part.pivotX}, ${part.pivotY}), mesh=${part.meshCols}x${part.meshRows}, hasAsset=${part.hasAsset}, slots=[${slotDesc}]`,
      `  English prompt: ${part.suggestedPrompt.english}`,
      `  Japanese prompt: ${part.suggestedPrompt.japanese}`,
    );
  }

  return lines.join("\n");
}
