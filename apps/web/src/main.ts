import "./styles.css";
import {
  fetchCharacter,
  fetchCharacters,
  fetchHealth,
  saveAnimation,
  saveCharacter,
  uploadPartAsset,
} from "./api";
import { initExporter, openExportDialog, openImportDialog } from "./exporter";
import { initInspector, renderInspector, renderLists } from "./inspector";
import {
  getAnim,
  getChar,
  getState,
  notify,
  saveToLocalStorage,
  setActiveAnimation,
  setActiveCharacter,
  setPartImage,
  setSyncState,
  stop,
  subscribe,
  type StoreEvent,
} from "./store";
import { initTimeline, renderTimeline, syncPlaybackUI } from "./timeline";
import { initViewport, renderViewport } from "./viewport";
import { importCharacterZip, loadCharacterImagesFromWorker } from "./zipClient";

function requireEl<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Required DOM element not found: #${id}`);
  }
  return el as T;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const characterSelect = requireEl<HTMLSelectElement>("characterSelect");
const animationSelect = requireEl<HTMLSelectElement>("animationSelect");
const addAnimBtn = requireEl<HTMLButtonElement>("addAnimBtn");
const importZipBtn = requireEl<HTMLButtonElement>("importZipBtn");
const zipFileInput = requireEl<HTMLInputElement>("zipFileInput");
const exportJsonBtn = requireEl<HTMLButtonElement>("exportJsonBtn");
const importJsonBtn = requireEl<HTMLButtonElement>("importJsonBtn");
const saveBtn = requireEl<HTMLButtonElement>("saveBtn");
const workerStatusBadge = requireEl<HTMLElement>("workerStatusBadge");

const charArchetypeBadge = requireEl<HTMLElement>("charArchetypeBadge");
const addBoneBtn = requireEl<HTMLButtonElement>("addBoneBtn");
const boneListEl = requireEl<HTMLElement>("boneList");
const addPartFileBtn = requireEl<HTMLButtonElement>("addPartFileBtn");
const partFileInput = requireEl<HTMLInputElement>("partFileInput");
const slotListEl = requireEl<HTMLElement>("slotList");

const toolSelectBtn = requireEl<HTMLButtonElement>("toolSelectBtn");
const toolMeshBtn = requireEl<HTMLButtonElement>("toolMeshBtn");
const onionSkinChk = requireEl<HTMLInputElement>("onionSkinChk");
const showBonesChk = requireEl<HTMLInputElement>("showBonesChk");
const showBoxesChk = requireEl<HTMLInputElement>("showBoxesChk");
const flipFacingBtn = requireEl<HTMLButtonElement>("flipFacingBtn");
const resetViewBtn = requireEl<HTMLButtonElement>("resetViewBtn");
const viewportHudBadge = requireEl<HTMLElement>("viewportHudBadge");
const stageCanvas = requireEl<HTMLCanvasElement>("stageCanvas");

const frameInfoBadge = requireEl<HTMLElement>("frameInfoBadge");
const inspectorBodyEl = requireEl<HTMLElement>("inspectorBody");

const playBtn = requireEl<HTMLButtonElement>("playBtn");
const stopBtn = requireEl<HTMLButtonElement>("stopBtn");
const prevFrameBtn = requireEl<HTMLButtonElement>("prevFrameBtn");
const nextFrameBtn = requireEl<HTMLButtonElement>("nextFrameBtn");
const loopChk = requireEl<HTMLInputElement>("loopChk");
const fpsInput = requireEl<HTMLInputElement>("fpsInput");
const durationInput = requireEl<HTMLInputElement>("durationInput");
const playbackStateBadge = requireEl<HTMLElement>("playbackStateBadge");
const setKeyBtn = requireEl<HTMLButtonElement>("setKeyBtn");
const delKeyBtn = requireEl<HTMLButtonElement>("delKeyBtn");
const phasesBar = requireEl<HTMLElement>("phasesBar");
const tracksContainer = requireEl<HTMLElement>("tracksContainer");
const playheadLine = requireEl<HTMLElement>("playheadLine");

const ioDialog = requireEl<HTMLDialogElement>("ioDialog");
const ioDialogTitle = requireEl<HTMLElement>("ioDialogTitle");
const ioExtraArea = requireEl<HTMLElement>("ioExtraArea");
const summaryArea = requireEl<HTMLTextAreaElement>("summaryArea");
const jsonExportArea = requireEl<HTMLTextAreaElement>("jsonExportArea");
const ioSingleLabel = requireEl<HTMLElement>("ioSingleLabel");
const ioTextarea = requireEl<HTMLTextAreaElement>("ioTextarea");
const copySummaryBtn = requireEl<HTMLButtonElement>("copySummaryBtn");
const copyJsonBtn = requireEl<HTMLButtonElement>("copyJsonBtn");
const downloadJsonBtn = requireEl<HTMLButtonElement>("downloadJsonBtn");
const applyImportBtn = requireEl<HTMLButtonElement>("applyImportBtn");
const closeIoDialogBtn = requireEl<HTMLButtonElement>("closeIoDialogBtn");

function syncSelectors(): void {
  const state = getState();
  const ch = getChar();
  const anim = getAnim(ch);

  characterSelect.innerHTML = state.characters
    .map(
      (c) =>
        `<option value="${escapeHtml(c.id)}" ${c.id === ch.id ? "selected" : ""}>${escapeHtml(c.name)}</option>`,
    )
    .join("");

  const animNames = Object.keys(ch.animations ?? {});
  animationSelect.innerHTML = animNames
    .map(
      (name) =>
        `<option value="${escapeHtml(name)}" ${anim && name === state.activeAnimName ? "selected" : ""}>${escapeHtml(name)}</option>`,
    )
    .join("");

  toolSelectBtn.classList.toggle("active", state.toolMode === "bone");
  toolMeshBtn.classList.toggle("active", state.toolMode === "mesh");
  onionSkinChk.checked = state.showOnionSkin;
  showBonesChk.checked = state.showBones;
  showBoxesChk.checked = state.showBoxes;
}

function syncWorkerBadge(): void {
  const state = getState();
  workerStatusBadge.textContent = state.syncMessage;
  workerStatusBadge.classList.remove("online", "offline", "syncing", "error");
  if (!state.workerOnline) {
    workerStatusBadge.classList.add("offline");
  } else if (state.syncStatus === "syncing") {
    workerStatusBadge.classList.add("syncing");
  } else if (state.syncStatus === "error") {
    workerStatusBadge.classList.add("error");
  } else {
    workerStatusBadge.classList.add("online");
  }
}

function renderAll(): void {
  syncSelectors();
  syncWorkerBadge();
  renderLists();
  renderInspector();
  renderTimeline();
  renderViewport();
}

function handleStoreEvent(event: StoreEvent): void {
  if (event === "full") {
    renderAll();
  } else if (event === "playback") {
    syncPlaybackUI();
    renderViewport();
  } else if (event === "viewport") {
    renderViewport();
  } else if (event === "sync") {
    syncWorkerBadge();
  }
}

async function checkWorkerConnection(): Promise<void> {
  const health = await fetchHealth(2000);
  if (!health) {
    setSyncState(false, "local", "ローカルモード");
    return;
  }

  setSyncState(true, "synced", "Worker接続中");
  const remoteSummaries = await fetchCharacters();
  if (!remoteSummaries || remoteSummaries.length === 0) {
    return;
  }

  const state = getState();
  let updated = false;
  for (const summary of remoteSummaries) {
    const remoteChar = await fetchCharacter(summary.id);
    if (!remoteChar) continue;
    const idx = state.characters.findIndex((c) => c.id === remoteChar.id);
    if (idx >= 0) {
      state.characters[idx] = remoteChar;
    } else {
      state.characters.push(remoteChar);
    }
    updated = true;
    void loadCharacterImagesFromWorker(remoteChar);
  }

  if (updated) {
    saveToLocalStorage();
    notify("full");
  }
}

async function handleSave(): Promise<void> {
  const savedLocal = saveToLocalStorage();
  const state = getState();
  const ch = getChar();
  const anim = getAnim(ch);

  if (!state.workerOnline) {
    window.alert(
      savedLocal
        ? "ブラウザの localStorage に保存しました（オフライン／ローカルモード）。"
        : "localStorage への保存に失敗しました。",
    );
    return;
  }

  setSyncState(true, "syncing", "Worker へ保存中...");
  const charRes = await saveCharacter(ch);
  let animOk = true;
  let animErr = "";

  if (charRes.ok && anim) {
    const animRes = await saveAnimation(ch.id, state.activeAnimName, anim);
    if (!animRes.ok) {
      animOk = false;
      animErr = animRes.error ?? "animation save error";
    }
  }

  if (charRes.ok && animOk) {
    setSyncState(true, "synced", "Worker 同期済み");
    window.alert("ローカル保存および Worker への同期が完了しました。");
  } else {
    setSyncState(true, "error", "Worker 同期エラー");
    window.alert(
      `ローカル保存は完了しましたが、Worker 同期に失敗しました: ${charRes.error || animErr}`,
    );
  }
}

initViewport(stageCanvas, viewportHudBadge);
initInspector({
  charArchetypeBadge,
  boneListEl,
  slotListEl,
  inspectorBodyEl,
});
initTimeline({
  playBtn,
  stopBtn,
  prevFrameBtn,
  nextFrameBtn,
  loopChk,
  fpsInput,
  durationInput,
  playbackStateBadge,
  frameInfoBadge,
  setKeyBtn,
  delKeyBtn,
  phasesBar,
  tracksContainer,
  playheadLine,
});
initExporter({
  dialog: ioDialog,
  titleEl: ioDialogTitle,
  extraAreaEl: ioExtraArea,
  summaryAreaEl: summaryArea,
  jsonExportAreaEl: jsonExportArea,
  singleLabelEl: ioSingleLabel,
  ioTextareaEl: ioTextarea,
  copySummaryBtn,
  copyJsonBtn,
  downloadJsonBtn,
  applyImportBtn,
  closeBtn: closeIoDialogBtn,
});

subscribe(handleStoreEvent);

characterSelect.addEventListener("change", () => {
  setActiveCharacter(characterSelect.value);
  void loadCharacterImagesFromWorker(getChar());
});

animationSelect.addEventListener("change", () => {
  setActiveAnimation(animationSelect.value);
});

addAnimBtn.addEventListener("click", () => {
  const name = window.prompt("新規アニメーション名（例: dash_attack）:", "dash_attack");
  if (!name) return;
  const trimmed = name.trim();
  if (!trimmed) return;
  const ch = getChar();
  ch.animations = ch.animations ?? {};
  ch.animations[trimmed] = {
    durationFrames: 36,
    loop: false,
    phases: [
      { name: "anticipation", label: "溜め", startFrame: 0, endFrame: 10, color: "#7c3aed" },
      { name: "active", label: "発生", startFrame: 11, endFrame: 18, color: "#dc2626" },
      { name: "recovery", label: "硬直", startFrame: 19, endFrame: 36, color: "#2563eb" },
    ],
    boneTracks: {},
    meshTracks: {},
    slotOrderTracks: {},
    boxes: [],
    events: [],
  };
  getState().activeAnimName = trimmed;
  stop();
  saveToLocalStorage();
});

importZipBtn.addEventListener("click", () => {
  zipFileInput.value = "";
  zipFileInput.click();
});

zipFileInput.addEventListener("change", async () => {
  const file = zipFileInput.files?.[0];
  if (!file) return;
  try {
    const result = await importCharacterZip(file);
    const syncNote = result.syncedToWorker ? " / Worker同期済み" : "";
    const warnNote =
      result.warnings.length > 0
        ? `\n\n警告:\n- ${result.warnings.join("\n- ")}`
        : "";
    window.alert(
      `ZIPインポート完了: ${result.character.name}（画像パーツ ${result.loadedCount} 件 / アニメ ${result.animCount} 件${syncNote}）${warnNote}`,
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    window.alert(`ZIPインポートエラー: ${msg}`);
  }
});

exportJsonBtn.addEventListener("click", openExportDialog);
importJsonBtn.addEventListener("click", openImportDialog);
saveBtn.addEventListener("click", () => {
  void handleSave();
});

addBoneBtn.addEventListener("click", () => {
  const raw = window.prompt(
    "新規ボーンID（例: tail_1）:",
    `bone_${Date.now().toString().slice(-3)}`,
  );
  if (!raw) return;
  const id = raw.trim();
  if (!id) return;
  const ch = getChar();
  if (ch.bones.some((b) => b.id === id)) {
    window.alert(`ボーンID "${id}" は既に存在します。`);
    return;
  }
  const state = getState();
  ch.bones.push({
    id,
    role: "limb",
    parentId: state.selectedBoneId || "root",
    length: 40,
    notes: "",
    bindPose: { x: 0, y: 30, rot: 0, sx: 1, sy: 1 },
  });
  state.selectedBoneId = id;
  notify("full");
});

addPartFileBtn.addEventListener("click", () => {
  partFileInput.value = "";
  partFileInput.click();
});

partFileInput.addEventListener("change", () => {
  const file = partFileInput.files?.[0];
  if (!file) return;
  const ch = getChar();
  const state = getState();
  const safeName = file.name.replace(/[^a-zA-Z0-9_-]/g, "_");
  const partId = `part_${safeName}_${Date.now().toString().slice(-3)}`;
  const url = URL.createObjectURL(file);
  const img = new Image();

  img.onload = async () => {
    setPartImage(ch.id, partId, img);
    const maxDim = 200;
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    ch.parts[partId] = {
      id: partId,
      name: file.name,
      file: `parts/${file.name}`,
      kind: "image",
      w: Math.max(1, Math.round((img.naturalWidth || 80) * scale)),
      h: Math.max(1, Math.round((img.naturalHeight || 80) * scale)),
      color: "#60a5fa",
      pivotX: 0.5,
      pivotY: 0.5,
      meshCols: 4,
      meshRows: 4,
    };

    const slotId = `slot_${partId}`;
    const maxZ = ch.slots.reduce((m, s) => Math.max(m, s.zOrder), 0);
    ch.slots.push({
      id: slotId,
      boneId: state.selectedBoneId || ch.bones[0]?.id || "root",
      partId,
      zOrder: maxZ + 10,
      visible: true,
    });
    state.selectedSlotId = slotId;

    if (state.workerOnline) {
      const uploaded = await uploadPartAsset(ch.id, file, ch.projectId);
      if (uploaded.ok && uploaded.data) {
        ch.parts[partId].r2Key = uploaded.data.key;
      }
    }

    saveToLocalStorage();
    notify("full");
  };

  img.src = url;
});

toolSelectBtn.addEventListener("click", () => {
  getState().toolMode = "bone";
  notify("full");
});

toolMeshBtn.addEventListener("click", () => {
  getState().toolMode = "mesh";
  notify("full");
});

onionSkinChk.addEventListener("change", () => {
  getState().showOnionSkin = onionSkinChk.checked;
  notify("viewport");
});

showBonesChk.addEventListener("change", () => {
  getState().showBones = showBonesChk.checked;
  notify("viewport");
});

showBoxesChk.addEventListener("change", () => {
  getState().showBoxes = showBoxesChk.checked;
  notify("viewport");
});

flipFacingBtn.addEventListener("click", () => {
  const ch = getChar();
  ch.facing = ch.facing === "left" ? "right" : "left";
  notify("viewport");
});

resetViewBtn.addEventListener("click", () => {
  const state = getState();
  state.pan = { x: 0, y: 0 };
  state.zoom = 1.15;
  notify("viewport");
});

renderAll();
void checkWorkerConnection();
