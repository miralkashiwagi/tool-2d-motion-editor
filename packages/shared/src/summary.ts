import type { AnimationSpec, CharacterSpec, ExportPayload } from "./types";

export function buildMotionSummary(
  character: CharacterSpec,
  animationName: string,
  animation: AnimationSpec,
): string {
  const bonesText =
    (character.bones ?? [])
      .map(
        (b) =>
          `- ${b.id} (role=${b.role || "-"}, parent=${b.parentId ?? "none"})`,
      )
      .join("\n") || "- (none)";

  const phasesText =
    (animation.phases ?? [])
      .map(
        (p) =>
          `- ${p.name}${p.label ? ` (${p.label})` : ""}: ${p.startFrame}F - ${p.endFrame}F`,
      )
      .join("\n") || "- (none)";

  const boxesText =
    (animation.boxes ?? [])
      .map((b) => {
        const activeFrames = [...(b.keys ?? [])]
          .sort((a, c) => a.frame - c.frame)
          .filter((k) => k.active)
          .map((k) => `${k.frame}F`);
        const hasPayload = b.payload && Object.keys(b.payload).length > 0;
        const payloadPart = hasPayload
          ? ` | payload: ${JSON.stringify(b.payload)}`
          : "";
        return `- [${b.type}] ${b.id} (bone: ${b.boneId}): active keys @ [${activeFrames.join(", ") || "none"}]${payloadPart}`;
      })
      .join("\n") || "- (none)";

  const eventsText =
    [...(animation.events ?? [])]
      .sort((a, b) => a.frame - b.frame)
      .map((ev) => {
        const paramsStr =
          ev.params && Object.keys(ev.params).length > 0
            ? ` ${JSON.stringify(ev.params)}`
            : "";
        return `- ${ev.frame}F: ${ev.name}${paramsStr}`;
      })
      .join("\n") || "- (none)";

  return [
    `# Motion Summary: ${character.name} (${character.id}) / ${animationName}`,
    `- Archetype Hint: ${character.archetypeHint || "custom"}`,
    `- FPS: ${character.fps || 60}`,
    `- Duration: ${animation.durationFrames}F`,
    `- Loop: ${animation.loop}`,
    `- Facing: ${character.facing || "right"}`,
    `- Notes: ${character.notes || "-"}`,
    "",
    "## Bones",
    bonesText,
    "",
    "## Phases",
    phasesText,
    "",
    "## Hit/Hurt Boxes",
    boxesText,
    "",
    "## Events",
    eventsText,
  ].join("\n");
}

export function buildExportPayload(
  character: CharacterSpec,
  animationName: string,
  animation: AnimationSpec,
): ExportPayload {
  return {
    format: "keshin-action-2d-v1",
    coordinateSystem: "y-up",
    angleUnit: "deg",
    character,
    animationName,
    animation,
  };
}
