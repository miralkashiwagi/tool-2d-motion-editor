import {
  buildExportPayload,
  buildMotionSummary,
  normalizeAnimation,
  type AnimationSpec,
  type CharacterSpec,
} from "@motion-editor/shared";
import {
  getAnim,
  getChar,
  getState,
  notify,
  pushHistory,
  saveToLocalStorage,
  stop,
  upsertCharacter,
} from "./store";

interface ExporterDom {
  dialog: HTMLDialogElement;
  titleEl: HTMLElement;
  extraAreaEl: HTMLElement;
  summaryAreaEl: HTMLTextAreaElement;
  jsonExportAreaEl: HTMLTextAreaElement;
  singleLabelEl: HTMLElement;
  ioTextareaEl: HTMLTextAreaElement;
  copySummaryBtn: HTMLButtonElement;
  copyJsonBtn: HTMLButtonElement;
  downloadJsonBtn: HTMLButtonElement;
  applyImportBtn: HTMLButtonElement;
  closeBtn: HTMLButtonElement;
}

interface ParsedImportJson {
  character?: CharacterSpec;
  characters?: CharacterSpec[];
  animationName?: string;
  animation?: AnimationSpec;
  durationFrames?: number;
  boneTracks?: AnimationSpec["boneTracks"];
  meshTracks?: AnimationSpec["meshTracks"];
  slotOrderTracks?: AnimationSpec["slotOrderTracks"];
  boxes?: AnimationSpec["boxes"];
  events?: AnimationSpec["events"];
  id?: string;
  bones?: CharacterSpec["bones"];
  animations?: CharacterSpec["animations"];
}

let dom: ExporterDom | null = null;

function isCharacterSpecLike(obj: ParsedImportJson): obj is CharacterSpec {
  return (
    typeof obj.id === "string" &&
    Array.isArray(obj.bones) &&
    typeof obj.animations === "object" &&
    obj.animations !== null
  );
}

function normalizeAnimationsMap(
  animations?: Record<string, AnimationSpec>,
): Record<string, AnimationSpec> {
  const normalized: Record<string, AnimationSpec> = {};
  for (const [animName, anim] of Object.entries(animations ?? {})) {
    normalized[animName] = normalizeAnimation(anim);
  }
  return normalized;
}

export function openExportDialog(): void {
  if (!dom) return;
  const ch = getChar();
  const state = getState();
  const anim = getAnim(ch);
  if (!anim) {
    window.alert("エクスポート対象のアニメーションがありません。");
    return;
  }

  const payload = buildExportPayload(ch, state.activeAnimName, anim);
  const jsonStr = JSON.stringify(payload, null, 2);
  const summaryStr = buildMotionSummary(ch, state.activeAnimName, anim);

  dom.titleEl.textContent = "JSON ＋ 組み込みAI向け要約 出力";
  dom.extraAreaEl.style.display = "grid";
  dom.summaryAreaEl.value = summaryStr;
  dom.jsonExportAreaEl.value = jsonStr;
  dom.singleLabelEl.style.display = "none";
  dom.copySummaryBtn.style.display = "inline-block";
  dom.copyJsonBtn.style.display = "inline-block";
  dom.downloadJsonBtn.style.display = "inline-block";
  dom.applyImportBtn.style.display = "none";
  dom.dialog.showModal();
}

export function openImportDialog(): void {
  if (!dom) return;
  dom.titleEl.textContent = "外部AI / 編集済みJSON インポート";
  dom.extraAreaEl.style.display = "none";
  dom.singleLabelEl.style.display = "flex";
  dom.ioTextareaEl.value = "";
  dom.copySummaryBtn.style.display = "none";
  dom.copyJsonBtn.style.display = "none";
  dom.downloadJsonBtn.style.display = "none";
  dom.applyImportBtn.style.display = "inline-block";
  dom.dialog.showModal();
}

function applyImportedJson(): void {
  if (!dom) return;
  try {
    const raw = dom.ioTextareaEl.value.trim();
    if (!raw) throw new Error("JSONテキストが空です。");
    const parsed = JSON.parse(raw) as ParsedImportJson;
    const state = getState();
    const ch = getChar();

    if (Array.isArray(parsed.characters) && parsed.characters.length > 0) {
      pushHistory();
      state.characters = parsed.characters.map((incomingChar) => ({
        ...incomingChar,
        animations: normalizeAnimationsMap(incomingChar.animations),
      }));
      const first = state.characters[0];
      state.activeCharId = first.id;
      const firstAnim = Object.keys(first.animations ?? {})[0] ?? "default";
      state.activeAnimName = firstAnim;
      state.selectedBoneId = first.bones?.[1]?.id ?? first.bones?.[0]?.id ?? null;
      state.selectedSlotId = first.slots?.[0]?.id ?? null;
    } else if (parsed.character && isCharacterSpecLike(parsed.character)) {
      const incoming = {
        ...parsed.character,
        animations: normalizeAnimationsMap(parsed.character.animations),
      };
      if (parsed.animation && parsed.animationName) {
        incoming.animations[parsed.animationName] = normalizeAnimation(
          parsed.animation,
        );
      }
      upsertCharacter(incoming, parsed.animationName, { recordHistory: true });
    } else if (isCharacterSpecLike(parsed)) {
      const incoming = {
        ...parsed,
        animations: normalizeAnimationsMap(parsed.animations),
      };
      upsertCharacter(incoming, undefined, { recordHistory: true });
    } else if (parsed.animation && parsed.animationName) {
      pushHistory();
      ch.animations = ch.animations ?? {};
      ch.animations[parsed.animationName] = normalizeAnimation(
        parsed.animation,
      );
      state.activeAnimName = parsed.animationName;
    } else if (
      parsed.durationFrames !== undefined ||
      parsed.boneTracks ||
      parsed.meshTracks ||
      parsed.slotOrderTracks ||
      parsed.boxes ||
      parsed.events
    ) {
      const current = getAnim(ch);
      pushHistory();
      ch.animations = ch.animations ?? {};
      ch.animations[state.activeAnimName] = {
        durationFrames: parsed.durationFrames ?? current?.durationFrames ?? 36,
        loop: current?.loop ?? false,
        phases: current?.phases ?? [],
        boneTracks: parsed.boneTracks ?? current?.boneTracks ?? {},
        meshTracks: parsed.meshTracks ?? current?.meshTracks ?? {},
        slotOrderTracks:
          parsed.slotOrderTracks ?? current?.slotOrderTracks ?? {},
        boxes: parsed.boxes ?? current?.boxes ?? [],
        events: parsed.events ?? current?.events ?? [],
      };
    } else {
      throw new Error(
        "認識できないJSON構造です（animation / character / characters のいずれかが必要です）。",
      );
    }

    stop();
    saveToLocalStorage();
    dom.dialog.close();
    notify("full");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    window.alert(`JSON読み込みエラー: ${msg}`);
  }
}

export function initExporter(elements: ExporterDom): void {
  dom = elements;

  dom.copySummaryBtn.addEventListener("click", () => {
    void navigator.clipboard?.writeText(elements.summaryAreaEl.value);
  });

  dom.copyJsonBtn.addEventListener("click", () => {
    void navigator.clipboard?.writeText(elements.jsonExportAreaEl.value);
  });

  dom.downloadJsonBtn.addEventListener("click", () => {
    const ch = getChar();
    const state = getState();
    const blob = new Blob([elements.jsonExportAreaEl.value], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${ch.id}_${state.activeAnimName}.json`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  dom.applyImportBtn.addEventListener("click", applyImportedJson);
  dom.closeBtn.addEventListener("click", () => elements.dialog.close());
}
