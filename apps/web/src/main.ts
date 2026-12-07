import "./styles.css";
import {
  createAnimationSnapshot,
  deleteAnimationRemote,
  deleteCharacterRemote,
  fetchCharacter,
  fetchCharactersResult,
  fetchHealth,
  getConnectionConfig,
  saveAnimation,
  saveCharacter,
  setConnectionConfig,
  uploadPartAsset,
} from "./api";
import { patchHtml } from "./dom-patch";
import { initExporter, openExportDialog, openImportDialog } from "./exporter";
import { initInspector, renderInspector, renderLists } from "./inspector";
import {
  canRedo,
  canUndo,
  clearHistory,
  copySelectedKeys,
  deleteSelectedKey,
  getAnim,
  getChar,
  getState,
  notify,
  nudgeSelectedKeys,
  pasteCopiedKeys,
  pushHistory,
  redo,
  removeAnimation,
  removeCharacter,
  saveToLocalStorage,
  setActiveAnimation,
  setActiveCharacter,
  setPartImage,
  setPausedAtFrame,
  setSyncState,
  stop,
  subscribe,
  togglePlay,
  undo,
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
const deleteCharBtn = requireEl<HTMLButtonElement>("deleteCharBtn");
const animationSelect = requireEl<HTMLSelectElement>("animationSelect");
const deleteAnimBtn = requireEl<HTMLButtonElement>("deleteAnimBtn");
const addAnimBtn = requireEl<HTMLButtonElement>("addAnimBtn");
const importZipBtn = requireEl<HTMLButtonElement>("importZipBtn");
const zipFileInput = requireEl<HTMLInputElement>("zipFileInput");
const exportJsonBtn = requireEl<HTMLButtonElement>("exportJsonBtn");
const importJsonBtn = requireEl<HTMLButtonElement>("importJsonBtn");
const saveBtn = requireEl<HTMLButtonElement>("saveBtn");
const snapshotBtn = requireEl<HTMLButtonElement>("snapshotBtn");
const workerStatusBadge = requireEl<HTMLElement>("workerStatusBadge");
const connectionSettingsBtn = requireEl<HTMLButtonElement>("connectionSettingsBtn");

const charArchetypeBadge = requireEl<HTMLElement>("charArchetypeBadge");
const addBoneBtn = requireEl<HTMLButtonElement>("addBoneBtn");
const boneListEl = requireEl<HTMLElement>("boneList");
const addPartFileBtn = requireEl<HTMLButtonElement>("addPartFileBtn");
const partFileInput = requireEl<HTMLInputElement>("partFileInput");
const showAllSlotsBtn = requireEl<HTMLButtonElement>("showAllSlotsBtn");
const slotListEl = requireEl<HTMLElement>("slotList");

const toolSelectBtn = requireEl<HTMLButtonElement>("toolSelectBtn");
const toolMeshBtn = requireEl<HTMLButtonElement>("toolMeshBtn");
const toolBoxBtn = requireEl<HTMLButtonElement>("toolBoxBtn");
const undoBtn = requireEl<HTMLButtonElement>("undoBtn");
const redoBtn = requireEl<HTMLButtonElement>("redoBtn");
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
const timelineScrubberBar = requireEl<HTMLElement>("timelineScrubberBar");
const timelineScrubber = requireEl<HTMLInputElement>("timelineScrubber");
const scrubberFrameLabel = requireEl<HTMLElement>("scrubberFrameLabel");
const scrubberDurationLabel = requireEl<HTMLElement>("scrubberDurationLabel");
const timelineRuler = requireEl<HTMLElement>("timelineRuler");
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

const connectionDialog = requireEl<HTMLDialogElement>("connectionDialog");
const closeConnectionDialogBtn = requireEl<HTMLButtonElement>("closeConnectionDialogBtn");
const cancelConnectionBtn = requireEl<HTMLButtonElement>("cancelConnectionBtn");
const connectionForm = requireEl<HTMLFormElement>("connectionForm");
const connApiBaseInput = requireEl<HTMLInputElement>("connApiBaseInput");
const connTokenInput = requireEl<HTMLInputElement>("connTokenInput");
const connAuthHint = requireEl<HTMLElement>("connAuthHint");

const snapshotDialog = requireEl<HTMLDialogElement>("snapshotDialog");
const closeSnapshotDialogBtn = requireEl<HTMLButtonElement>("closeSnapshotDialogBtn");
const cancelSnapshotBtn = requireEl<HTMLButtonElement>("cancelSnapshotBtn");
const snapshotForm = requireEl<HTMLFormElement>("snapshotForm");
const snapshotTargetInfo = requireEl<HTMLElement>("snapshotTargetInfo");
const snapshotNoteInput = requireEl<HTMLInputElement>("snapshotNoteInput");

const toastBanner = requireEl<HTMLElement>("toastBanner");
let toastTimer: number | undefined;

function showToast(message: string, isError = false): void {
  toastBanner.textContent = message;
  toastBanner.classList.toggle("error", isError);
  toastBanner.hidden = false;
  if (toastTimer !== undefined) {
    window.clearTimeout(toastTimer);
  }
  toastTimer = window.setTimeout(() => {
    toastBanner.hidden = true;
  }, 4500);
}

function syncSelectors(): void {
  const state = getState();
  const ch = getChar();
  const anim = getAnim(ch);

  patchHtml(
    characterSelect,
    state.characters
      .map(
        (c) =>
          `<option value="${escapeHtml(c.id)}" ${c.id === ch.id ? "selected" : ""}>${escapeHtml(c.name)}</option>`,
      )
      .join(""),
  );

  const animNames = Object.keys(ch.animations ?? {});
  patchHtml(
    animationSelect,
    animNames
      .map(
        (name) =>
          `<option value="${escapeHtml(name)}" ${anim && name === state.activeAnimName ? "selected" : ""}>${escapeHtml(name)}</option>`,
      )
      .join(""),
  );

  toolSelectBtn.classList.toggle("active", state.toolMode === "bone");
  toolMeshBtn.classList.toggle("active", state.toolMode === "mesh");
  toolBoxBtn.classList.toggle("active", state.toolMode === "box");
  const selectedSlot = ch.slots.find((s) => s.id === state.selectedSlotId) ?? null;
  const selectedPart = selectedSlot ? ch.parts[selectedSlot.partId] : undefined;
  if (selectedPart) {
    const cols = Math.max(2, selectedPart.meshCols || 4);
    const rows = Math.max(2, selectedPart.meshRows || 4);
    toolMeshBtn.textContent = `メッシュ頂点（${cols}×${rows}）`;
  } else {
    toolMeshBtn.textContent = "メッシュ頂点";
  }
  onionSkinChk.checked = state.showOnionSkin;
  showBonesChk.checked = state.showBones;
  showBoxesChk.checked = state.showBoxes;
  undoBtn.disabled = !canUndo();
  redoBtn.disabled = !canRedo();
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
  const health = await fetchHealth(2500);
  if (!health) {
    setSyncState(false, "local", "ローカルモード");
    return;
  }

  const charsRes = await fetchCharactersResult();
  if (!charsRes.ok) {
    if (charsRes.status === 401) {
      setSyncState(
        true,
        "error",
        "認証が必要です（接続設定からトークンを入力）",
      );
    } else {
      setSyncState(true, "error", charsRes.error ?? "Worker エラー");
    }
    return;
  }

  setSyncState(true, "synced", "Worker接続中");
  const remoteSummaries = charsRes.data ?? [];
  if (remoteSummaries.length === 0) {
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
    clearHistory();
    saveToLocalStorage();
    notify("full");
  }
}

async function syncCurrentToWorker(): Promise<{
  ok: boolean;
  savedLocal: boolean;
  offline: boolean;
  status?: number;
  error?: string;
}> {
  const savedLocal = saveToLocalStorage();
  const state = getState();
  const ch = getChar();
  const anim = getAnim(ch);

  if (!state.workerOnline) {
    return { ok: false, savedLocal, offline: true };
  }

  setSyncState(true, "syncing", "Worker へ保存中...");
  const charRes = await saveCharacter(ch);
  if (!charRes.ok) {
    const msg =
      charRes.status === 401
        ? "認証が必要です（接続設定からトークンを入力）"
        : "Worker 同期エラー";
    setSyncState(true, "error", msg);
    return {
      ok: false,
      savedLocal,
      offline: false,
      status: charRes.status,
      error: charRes.error,
    };
  }

  if (anim) {
    const animRes = await saveAnimation(ch.id, state.activeAnimName, anim);
    if (!animRes.ok) {
      const msg =
        animRes.status === 401
          ? "認証が必要です（接続設定からトークンを入力）"
          : "Worker 同期エラー";
      setSyncState(true, "error", msg);
      return {
        ok: false,
        savedLocal,
        offline: false,
        status: animRes.status,
        error: animRes.error,
      };
    }
  }

  setSyncState(true, "synced", "Worker 同期済み");
  return { ok: true, savedLocal, offline: false };
}

async function handleSave(): Promise<void> {
  const res = await syncCurrentToWorker();
  if (res.offline) {
    showToast(
      res.savedLocal
        ? "ブラウザの localStorage に保存しました（ローカルモード）。"
        : "localStorage への保存に失敗しました。",
      !res.savedLocal,
    );
    return;
  }

  if (res.ok) {
    showToast("ローカル保存および Worker への同期が完了しました。");
  } else {
    showToast(
      `ローカル保存は完了しましたが、Worker 同期に失敗しました: ${res.error ?? "unknown error"}`,
      true,
    );
  }
}

function openConnectionDialog(): void {
  const cfg = getConnectionConfig();
  connApiBaseInput.value = cfg.apiBaseUrl;
  connTokenInput.value = cfg.authToken;
  connAuthHint.textContent = cfg.authToken
    ? "Bearer トークン設定済み（変更する場合は新しい値を入力してください）。"
    : "API_AUTH_TOKEN が有効な Worker に接続する場合は Bearer トークンを入力してください。";
  connectionDialog.showModal();
}

function openSnapshotDialog(): void {
  const state = getState();
  const ch = getChar();
  const anim = getAnim(ch);
  if (!anim) {
    showToast("スナップショット対象のアニメーションがありません。", true);
    return;
  }
  if (!state.workerOnline) {
    showToast(
      "Worker に接続されていないためスナップショットを作成できません（接続設定を確認してください）。",
      true,
    );
    return;
  }
  snapshotTargetInfo.textContent = `対象: ${ch.name} (${ch.id}) / ${state.activeAnimName}`;
  snapshotNoteInput.value = "";
  snapshotDialog.showModal();
}

async function handleCreateHumanSnapshot(note: string): Promise<void> {
  const syncRes = await syncCurrentToWorker();
  if (!syncRes.ok) {
    showToast(
      `保存に失敗したためスナップショットを作成できませんでした: ${syncRes.error ?? "offline"}`,
      true,
    );
    return;
  }

  const state = getState();
  const ch = getChar();
  setSyncState(true, "syncing", "スナップショット作成中...");
  const snapRes = await createAnimationSnapshot(
    ch.id,
    state.activeAnimName,
    "human",
    note,
  );
  if (!snapRes.ok || !snapRes.data) {
    const msg =
      snapRes.status === 401
        ? "認証が必要です（接続設定からトークンを入力）"
        : "スナップショット作成エラー";
    setSyncState(true, "error", msg);
    showToast(
      `スナップショット作成に失敗しました: ${snapRes.error ?? "unknown error"}`,
      true,
    );
    return;
  }

  setSyncState(true, "synced", "AI用スナップショット作成済み");
  showToast(
    `AI用スナップショットを作成しました (${snapRes.data.revisionId.slice(0, 8)})`,
  );
}

initViewport(stageCanvas, viewportHudBadge);
initInspector({
  charArchetypeBadge,
  boneListEl,
  slotListEl,
  showAllSlotsBtn,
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
  timelineRuler,
  timelineScrubberBar,
  timelineScrubber,
  scrubberFrameLabel,
  scrubberDurationLabel,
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

async function deleteOnWorkerIfOnline(
  deleteFn: () => Promise<{ ok: boolean; status?: number; error?: string }>,
): Promise<boolean> {
  if (!getState().workerOnline) return true;
  setSyncState(true, "syncing", "Worker から削除中...");
  const res = await deleteFn();
  if (!res.ok && res.status !== 404) {
    const msg =
      res.status === 401
        ? "認証が必要です（接続設定からトークンを入力）"
        : "Worker 削除エラー";
    setSyncState(true, "error", msg);
    showToast(
      `サーバーからの削除に失敗しました: ${res.error ?? "unknown error"}`,
      true,
    );
    return false;
  }
  setSyncState(true, "synced", "Worker 同期済み");
  return true;
}

deleteCharBtn.addEventListener("click", () => {
  void (async () => {
    const ch = getChar();
    const confirmed = window.confirm(
      `キャラクター「${ch.name}」(${ch.id}) を削除しますか？\n\nツール（エディタ／サーバー）側のデータのみ削除されます。ゲーム側のファイルには影響しません。`,
    );
    if (!confirmed) return;

    const ok = await deleteOnWorkerIfOnline(() => deleteCharacterRemote(ch.id));
    if (!ok) return;

    removeCharacter(ch.id);
    void loadCharacterImagesFromWorker(getChar());
    showToast(`キャラクター「${ch.name}」をツールから削除しました。`);
  })();
});

deleteAnimBtn.addEventListener("click", () => {
  void (async () => {
    const state = getState();
    const ch = getChar();
    const animName = state.activeAnimName;
    if (!getAnim(ch)) return;

    const confirmed = window.confirm(
      `アニメーション「${animName}」（キャラ: ${ch.name}）を削除しますか？\n\nツール（エディタ／サーバー）側のデータのみ削除されます。ゲーム側のファイルには影響しません。`,
    );
    if (!confirmed) return;

    const ok = await deleteOnWorkerIfOnline(() =>
      deleteAnimationRemote(ch.id, animName),
    );
    if (!ok) return;

    removeAnimation(ch.id, animName);
    showToast(`アニメーション「${animName}」をツールから削除しました。`);
  })();
});

addAnimBtn.addEventListener("click", () => {
  const name = window.prompt("新規アニメーション名（例: dash_attack）:", "dash_attack");
  if (!name) return;
  const trimmed = name.trim();
  if (!trimmed) return;
  const ch = getChar();
  pushHistory();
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
snapshotBtn.addEventListener("click", openSnapshotDialog);
connectionSettingsBtn.addEventListener("click", openConnectionDialog);
workerStatusBadge.addEventListener("click", openConnectionDialog);
workerStatusBadge.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    openConnectionDialog();
  }
});

closeConnectionDialogBtn.addEventListener("click", () => connectionDialog.close());
cancelConnectionBtn.addEventListener("click", () => connectionDialog.close());
connectionForm.addEventListener("submit", (e) => {
  e.preventDefault();
  setConnectionConfig({
    apiBaseUrl: connApiBaseInput.value,
    authToken: connTokenInput.value,
  });
  connectionDialog.close();
  setSyncState(false, "syncing", "再接続中...");
  void checkWorkerConnection().then(() => {
    const st = getState();
    if (st.workerOnline && st.syncStatus === "synced") {
      showToast("Worker へ接続しました。");
    } else if (st.syncStatus === "error") {
      showToast(st.syncMessage, true);
    } else {
      showToast("Worker に接続できませんでした（ローカルモード）。", true);
    }
  });
});

closeSnapshotDialogBtn.addEventListener("click", () => snapshotDialog.close());
cancelSnapshotBtn.addEventListener("click", () => snapshotDialog.close());
snapshotForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const note = snapshotNoteInput.value;
  snapshotDialog.close();
  void handleCreateHumanSnapshot(note);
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
  pushHistory();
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
    pushHistory();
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

toolBoxBtn.addEventListener("click", () => {
  const state = getState();
  state.toolMode = "box";
  state.showBoxes = true;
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
  pushHistory();
  ch.facing = ch.facing === "left" ? "right" : "left";
  notify("full");
});

undoBtn.addEventListener("click", () => {
  undo();
});

redoBtn.addEventListener("click", () => {
  redo();
});

window.addEventListener("keydown", (e: KeyboardEvent) => {
  const target = e.target;
  if (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  ) {
    return;
  }
  if (document.querySelector("dialog[open]")) {
    return;
  }
  if ((e.ctrlKey || e.metaKey) && !e.altKey) {
    const key = e.key.toLowerCase();
    if (key === "z" && !e.shiftKey) {
      e.preventDefault();
      undo();
      return;
    } else if ((key === "y" && !e.shiftKey) || (key === "z" && e.shiftKey)) {
      e.preventDefault();
      redo();
      return;
    } else if (key === "c" && !e.shiftKey) {
      if (getState().selectedKeys.length > 0) {
        e.preventDefault();
        copySelectedKeys();
      }
      return;
    } else if (key === "v" && !e.shiftKey) {
      if (pasteCopiedKeys()) {
        e.preventDefault();
      }
      return;
    }
  }

  if (
    (e.key === "Delete" || e.key === "Backspace") &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.altKey &&
    !e.shiftKey
  ) {
    if (getState().selectedKeys.length > 0) {
      e.preventDefault();
      deleteSelectedKey();
    }
    return;
  }

  if (
    (e.key === "ArrowLeft" || e.key === "ArrowRight") &&
    !e.ctrlKey &&
    !e.metaKey
  ) {
    const step = (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 5 : 1);
    if (e.altKey) {
      if (getState().selectedKeys.length > 0) {
        e.preventDefault();
        nudgeSelectedKeys(step);
      }
      return;
    }
    e.preventDefault();
    setPausedAtFrame(getState().frame + step);
    return;
  }

  if ((e.key === " " || e.code === "Space") && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault();
    togglePlay();
  }
});

resetViewBtn.addEventListener("click", () => {
  const state = getState();
  state.pan = { x: 0, y: 0 };
  state.zoom = 1.15;
  notify("viewport");
});

renderAll();
void checkWorkerConnection();
