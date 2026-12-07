import {
  computeWorldBones,
  EASINGS,
  evalBoxesAtFrame,
  evalEventsAtFrame,
  sampleMeshTrack,
  sampleSlotZOrder,
  type BoneSpec,
  type BoxKeyframe,
  type CharacterSpec,
  type CollisionBoxTrack,
  type EaseType,
} from "@motion-editor/shared";
import { patchHtml } from "./dom-patch";
import {
  getAnim,
  getChar,
  getPartImage,
  getState,
  isBoneAiEdited,
  isSlotAiEdited,
  notify,
  pushHistory,
  resizePartMeshGrid,
  upsertBoneKeyAtFrame,
  upsertBoxKeyAtFrame,
  upsertMeshVertexAtFrame,
  upsertSlotOrderKeyAtFrame,
} from "./store";

interface InspectorDom {
  charArchetypeBadge: HTMLElement;
  boneListEl: HTMLElement;
  slotListEl: HTMLElement;
  showAllSlotsBtn: HTMLButtonElement;
  inspectorBodyEl: HTMLElement;
}

interface TreeBoneNode {
  bone: BoneSpec;
  depth: number;
}

let dom: InspectorDom | null = null;

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderEyeSvg(visible: boolean): string {
  if (visible) {
    return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z"/><circle cx="12" cy="12" r="3"/></svg>`;
  }
  return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.94 10.94 0 0 1 12 19c-7 0-11-7-11-7a21.77 21.77 0 0 1 5.06-5.94"/><path d="M9.9 4.24A10.94 10.94 0 0 1 12 4c7 0 11 7 11 7a21.8 21.8 0 0 1-3.17 4.27"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/><line x1="2" y1="2" x2="22" y2="22"/></svg>`;
}

function buildBoneTreeOrder(bones: BoneSpec[]): TreeBoneNode[] {
  const byId = new Map<string, BoneSpec>(bones.map((b) => [b.id, b]));
  const childrenMap = new Map<string | null, BoneSpec[]>();

  for (const b of bones) {
    const parentKey =
      b.parentId && b.parentId !== b.id && byId.has(b.parentId)
        ? b.parentId
        : null;
    const list = childrenMap.get(parentKey) ?? [];
    list.push(b);
    childrenMap.set(parentKey, list);
  }

  const ordered: TreeBoneNode[] = [];
  const visited = new Set<string>();

  const walk = (parentId: string | null, depth: number) => {
    const children = childrenMap.get(parentId) ?? [];
    for (const child of children) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      ordered.push({ bone: child, depth });
      walk(child.id, depth + 1);
    }
  };

  walk(null, 0);

  for (const b of bones) {
    if (!visited.has(b.id)) {
      visited.add(b.id);
      ordered.push({ bone: b, depth: 0 });
    }
  }

  return ordered;
}

function collectDescendants(ch: CharacterSpec, rootId: string): Set<string> {
  const result = new Set<string>([rootId]);
  let added = true;
  while (added) {
    added = false;
    for (const b of ch.bones) {
      if (b.parentId && result.has(b.parentId) && !result.has(b.id)) {
        result.add(b.id);
        added = true;
      }
    }
  }
  return result;
}

export function renderLists(): void {
  if (!dom) return;
  const state = getState();
  const ch = getChar();
  const anim = getAnim(ch);

  dom.charArchetypeBadge.textContent = ch.archetypeHint || "custom";

  const treeNodes = buildBoneTreeOrder(ch.bones);
  patchHtml(
    dom.boneListEl,
    treeNodes
      .map(({ bone, depth }) => {
        const sel = bone.id === state.selectedBoneId ? "selected" : "";
        const aiEdited = isBoneAiEdited(anim, bone.id);
        const indentPx = depth * 12;
        const prefix = depth > 0 ? `<span class="bone-branch">└</span>` : "";
        return `<div class="list-item ${sel}" data-bone-id="${escapeHtml(bone.id)}" style="padding-left:${7 + indentPx}px">
        <span class="list-item-main">
          ${prefix}<b>${escapeHtml(bone.id)}</b>
          <span class="badge">${escapeHtml(bone.role || "-")}</span>
        </span>
        ${aiEdited ? `<span class="ai-badge" title="外部AIによる編集キーあり">AI編集</span>` : ""}
      </div>`;
      })
      .join(""),
  );

  const sortedSlots = [...ch.slots].sort((a, b) => {
    const za = anim ? sampleSlotZOrder(anim, a, state.frame) : a.zOrder;
    const zb = anim ? sampleSlotZOrder(anim, b, state.frame) : b.zOrder;
    return za - zb;
  });

  dom.showAllSlotsBtn.disabled = !ch.slots.some((s) => s.visible === false);

  patchHtml(
    dom.slotListEl,
    sortedSlots
      .map((s) => {
        const part = ch.parts[s.partId];
        const sel = s.id === state.selectedSlotId ? "selected" : "";
        const isVisible = s.visible !== false;
        const hiddenClass = isVisible ? "" : "is-hidden";
        const hasImg = Boolean(getPartImage(ch.id, s.partId));
        const zNow = anim ? Math.round(sampleSlotZOrder(anim, s, state.frame)) : s.zOrder;
        const aiEdited = isSlotAiEdited(anim, s.id);
        return `<div class="list-item ${sel} ${hiddenClass}" data-slot-id="${escapeHtml(s.id)}">
        <span class="list-item-main">
          <button
            type="button"
            class="slot-vis-btn ${hiddenClass}"
            data-vis-slot-id="${escapeHtml(s.id)}"
            aria-label="${isVisible ? "パーツを非表示にする" : "パーツを表示する"}"
            title="${isVisible ? "クリックで非表示" : "クリックで表示"}"
          >${renderEyeSvg(isVisible)}</button>
          <b>${escapeHtml(part ? part.name : s.partId)}</b>
          <span class="badge">z:${zNow}</span>
        </span>
        <span class="header-group" style="gap:4px">
          ${aiEdited ? `<span class="ai-badge">AI</span>` : ""}
          <span class="badge">${hasImg ? `IMG | ${escapeHtml(s.boneId)}` : escapeHtml(s.boneId)}</span>
        </span>
      </div>`;
      })
      .join(""),
  );
}

function getBoxKeyAtFrame(
  keys: BoxKeyframe[] | undefined,
  frame: number,
): BoxKeyframe {
  const sorted = [...(keys ?? [])].sort((a, b) => a.frame - b.frame);
  let cur: BoxKeyframe | undefined;
  for (const k of sorted) {
    if (k.frame <= frame) cur = k;
  }
  return cur ?? sorted[0] ?? { frame, active: false, x: 0, y: 0, w: 48, h: 48 };
}

export function renderInspector(): void {
  if (!dom) return;
  const state = getState();
  const ch = getChar();
  const anim = getAnim(ch);
  const body = dom.inspectorBodyEl;

  if (!anim) {
    patchHtml(
      body,
      `<div class="hint">アニメーションがありません。「+ 新規アニメ」から作成してください。</div>`,
    );
    return;
  }

  const bone =
    ch.bones.find((b) => b.id === state.selectedBoneId) ?? ch.bones[0] ?? null;
  const { world } = computeWorldBones(ch, anim, state.frame);
  const wBone = bone ? world.get(bone.id) : undefined;
  const slot =
    ch.slots.find((s) => s.id === state.selectedSlotId) ?? ch.slots[0] ?? null;
  const part = slot ? ch.parts[slot.partId] : undefined;
  const meshCols = Math.max(2, part?.meshCols || 4);
  const meshRows = Math.max(2, part?.meshRows || 4);

  if (state.selectedMeshVertex.c >= meshCols) {
    state.selectedMeshVertex.c = meshCols - 1;
  }
  if (state.selectedMeshVertex.r >= meshRows) {
    state.selectedMeshVertex.r = meshRows - 1;
  }

  const meshOffsets = slot
    ? sampleMeshTrack(anim.meshTracks?.[slot.id], state.frame, meshCols, meshRows)
    : [];
  const curMeshPt = meshOffsets.find(
    (m) =>
      m.c === state.selectedMeshVertex.c && m.r === state.selectedMeshVertex.r,
  ) ?? { dx: 0, dy: 0 };

  const activeBoxes = evalBoxesAtFrame(anim, state.frame);
  const firedEvents = evalEventsAtFrame(anim, state.frame);
  const descendants = bone ? collectDescendants(ch, bone.id) : new Set<string>();
  const zOrderNow = slot ? sampleSlotZOrder(anim, slot, state.frame) : 0;

  patchHtml(
    body,
    `
    <div class="section">
      <div class="section-title">
        <span>選択ボーン (${bone ? escapeHtml(bone.id) : "-"}) @ ${state.frame}F</span>
        ${bone && isBoneAiEdited(anim, bone.id) ? `<span class="ai-badge">AI編集</span>` : ""}
      </div>
      ${
        bone && wBone
          ? `
        <div class="row-2">
          <label class="field-label">Role（自由文字列）
            <input type="text" id="boneRoleInput" value="${escapeHtml(bone.role || "")}" />
          </label>
          <label class="field-label">親ボーン
            <select id="boneParentSelect">
              <option value="">(なし / root)</option>
              ${ch.bones
                .filter((x) => !descendants.has(x.id))
                .map(
                  (x) =>
                    `<option value="${escapeHtml(x.id)}" ${bone.parentId === x.id ? "selected" : ""}>${escapeHtml(x.id)}</option>`,
                )
                .join("")}
            </select>
          </label>
        </div>
        <div class="row-3">
          <label class="field-label">X <input type="number" step="1" id="keyXInput" value="${Math.round(wBone.local.x)}" /></label>
          <label class="field-label">Y <input type="number" step="1" id="keyYInput" value="${Math.round(wBone.local.y)}" /></label>
          <label class="field-label">Rot(deg) <input type="number" step="1" id="keyRotInput" value="${Math.round(wBone.local.rot)}" /></label>
        </div>
        <div class="row-3">
          <label class="field-label">Scale X <input type="number" step="0.05" id="keySxInput" value="${Number(wBone.local.sx ?? 1).toFixed(2)}" /></label>
          <label class="field-label">Scale Y <input type="number" step="0.05" id="keySyInput" value="${Number(wBone.local.sy ?? 1).toFixed(2)}" /></label>
          <label class="field-label">Ease
            <select id="keyEaseSelect">
              ${EASINGS.map((ease) => `<option value="${ease}" ${(wBone.local.ease ?? "linear") === ease ? "selected" : ""}>${ease}</option>`).join("")}
            </select>
          </label>
        </div>
        <div class="header-group">
          <button id="applyBoneKeyBtn" class="primary">このフレームに反映</button>
          ${bone.id !== "root" ? `<button id="delBoneBtn" class="danger">ボーン削除</button>` : ""}
        </div>
      `
          : `<div class="hint">ボーンが選択されていません。</div>`
      }
    </div>

    <div class="section">
      <div class="section-title">
        <span>スロット＆${meshCols}×${meshRows}格子メッシュ (${slot ? escapeHtml(slot.id) : "-"})</span>
        ${slot && isSlotAiEdited(anim, slot.id) ? `<span class="ai-badge">AI編集</span>` : ""}
      </div>
      ${
        slot
          ? `
        <div class="row-2">
          <label class="field-label">割り当てボーン
            <select id="slotBoneSelect">
              ${ch.bones
                .map(
                  (b) =>
                    `<option value="${escapeHtml(b.id)}" ${slot.boneId === b.id ? "selected" : ""}>${escapeHtml(b.id)}</option>`,
                )
                .join("")}
            </select>
          </label>
          <label class="field-label">zOrder（現在: ${Math.round(zOrderNow)}）
            <input type="number" step="1" id="slotZInput" value="${Math.round(zOrderNow)}" />
          </label>
        </div>
        <div class="row-2">
          <label class="field-label">メッシュ分割 Cols (2-32)
            <input type="number" min="2" max="32" id="meshColsInput" value="${meshCols}" />
          </label>
          <label class="field-label">メッシュ分割 Rows (2-32)
            <input type="number" min="2" max="32" id="meshRowsInput" value="${meshRows}" />
          </label>
        </div>
        <div class="row-3">
          <label class="field-label">頂点 Col (0-${meshCols - 1})
            <input type="number" min="0" max="${meshCols - 1}" id="meshColInput" value="${state.selectedMeshVertex.c}" />
          </label>
          <label class="field-label">頂点 Row (0-${meshRows - 1})
            <input type="number" min="0" max="${meshRows - 1}" id="meshRowInput" value="${state.selectedMeshVertex.r}" />
          </label>
          <label class="field-label">表示
            <button type="button" id="toggleSlotVisBtn" class="vis-toggle-btn ${slot.visible !== false ? "" : "is-hidden"}">${renderEyeSvg(slot.visible !== false)}<span>${slot.visible !== false ? "表示中" : "非表示"}</span></button>
          </label>
        </div>
        <div class="row-2">
          <label class="field-label">頂点 dx <input type="number" step="1" id="meshDxInput" value="${Math.round(curMeshPt.dx)}" /></label>
          <label class="field-label">頂点 dy <input type="number" step="1" id="meshDyInput" value="${Math.round(curMeshPt.dy)}" /></label>
        </div>
        <div class="header-group">
          <button id="applyMeshKeyBtn" class="primary">メッシュキー打刻</button>
          <button id="applySlotOrderKeyBtn">zOrderキー打刻</button>
          <button id="delSlotBtn" class="danger">スロット削除</button>
        </div>
      `
          : `<div class="hint">スロットが選択されていません。</div>`
      }
    </div>

    <div class="section">
      <div class="section-title">
        <span>当たり判定・イベント</span>
        <span class="header-group" style="gap:4px">
          <button id="addHitboxBtn" class="mini-btn">+ Hit</button>
          <button id="addHurtboxBtn" class="mini-btn">+ Hurt</button>
          <button id="addEventBtn" class="mini-btn">+ Ev</button>
        </span>
      </div>
      <div class="hint" style="margin-bottom:6px;">
        現在フレーム有効判定: <b>${activeBoxes.length}</b> 件 / 発火イベント: <b>${firedEvents.length}</b> 件
        ${firedEvents.map((ev) => `<span class="badge">${escapeHtml(ev.name)}</span>`).join(" ")}
      </div>

      ${(anim.boxes ?? [])
        .map((b, idx) => {
          const k = getBoxKeyAtFrame(b.keys, state.frame);
          const payloadStr = b.payload ? JSON.stringify(b.payload) : "{}";
          const isSelected = b.id === state.selectedBoxId;
          return `<div class="box-card${isSelected ? " selected" : ""}" data-box-id="${escapeHtml(b.id)}" data-box-idx="${idx}">
            <div class="card-head">
              <span><b>${escapeHtml(b.id)}</b> <span class="badge">${escapeHtml(b.type)}</span></span>
              <span class="header-group" style="gap:6px">
                <label class="inline"><input type="checkbox" class="box-active-chk" data-box-idx="${idx}" ${k.active ? "checked" : ""} /> 有効</label>
                <button class="danger mini-btn del-box-btn" data-box-idx="${idx}" title="判定削除">✕</button>
              </span>
            </div>
            <div class="row-2" style="margin-bottom:2px">
              <label class="field-label">追従ボーン
                <select class="box-bone-select" data-box-idx="${idx}">
                  ${ch.bones
                    .map(
                      (bn) =>
                        `<option value="${escapeHtml(bn.id)}" ${b.boneId === bn.id ? "selected" : ""}>${escapeHtml(bn.id)}</option>`,
                    )
                    .join("")}
                </select>
              </label>
              <label class="field-label">Payload (JSON)
                <input type="text" class="box-payload" data-box-idx="${idx}" value="${escapeHtml(payloadStr)}" />
              </label>
            </div>
            <div class="row-3" style="margin-bottom:0">
              <label class="field-label">X <input type="number" class="box-x" data-box-idx="${idx}" value="${Math.round(k.x ?? 0)}" /></label>
              <label class="field-label">Y <input type="number" class="box-y" data-box-idx="${idx}" value="${Math.round(k.y ?? 0)}" /></label>
              <label class="field-label">W <input type="number" class="box-w" data-box-idx="${idx}" value="${Math.round(k.w ?? 40)}" /></label>
            </div>
            <div class="row-2" style="margin-bottom:0">
              <label class="field-label">H <input type="number" class="box-h" data-box-idx="${idx}" value="${Math.round(k.h ?? 40)}" /></label>
            </div>
          </div>`;
        })
        .join("")}

      ${(anim.events ?? [])
        .map((ev, idx) => {
          const paramsStr = ev.params ? JSON.stringify(ev.params) : "{}";
          return `<div class="event-card" data-ev-idx="${idx}">
            <div class="card-head">
              <span><b>${ev.frame}F</b> : ${escapeHtml(ev.name)}</span>
              <button class="danger mini-btn del-ev-btn" data-ev-idx="${idx}">削除</button>
            </div>
            <div class="row-3" style="margin-bottom:0">
              <label class="field-label">Frame <input type="number" min="0" class="ev-frame" data-ev-idx="${idx}" value="${ev.frame}" /></label>
              <label class="field-label">Name <input type="text" class="ev-name" data-ev-idx="${idx}" value="${escapeHtml(ev.name)}" /></label>
              <label class="field-label">Params (JSON) <input type="text" class="ev-params" data-ev-idx="${idx}" value="${escapeHtml(paramsStr)}" /></label>
            </div>
          </div>`;
        })
        .join("")}
    </div>
  `,
  );
}

function getInspectorContext() {
  const state = getState();
  const ch = getChar();
  const anim = getAnim(ch);
  const bone =
    ch.bones.find((b) => b.id === state.selectedBoneId) ?? ch.bones[0] ?? null;
  const slot =
    ch.slots.find((s) => s.id === state.selectedSlotId) ?? ch.slots[0] ?? null;
  const part = slot ? ch.parts[slot.partId] : undefined;
  const meshCols = Math.max(2, part?.meshCols || 4);
  const meshRows = Math.max(2, part?.meshRows || 4);
  return { state, ch, anim, bone, slot, meshCols, meshRows };
}

function handleInspectorBodyClick(e: MouseEvent): void {
  if (!dom) return;
  const body = dom.inspectorBodyEl;
  const target = e.target as Element | null;
  if (!target) return;

  const { state, ch, anim, bone, slot, meshCols, meshRows } = getInspectorContext();
  if (!anim) return;

  const btn = target.closest<HTMLButtonElement>("button");
  if (btn && body.contains(btn)) {
    switch (btn.id) {
      case "applyBoneKeyBtn": {
        if (!bone) return;
        const x = Number(body.querySelector<HTMLInputElement>("#keyXInput")?.value ?? 0);
        const y = Number(body.querySelector<HTMLInputElement>("#keyYInput")?.value ?? 0);
        const rot = Number(body.querySelector<HTMLInputElement>("#keyRotInput")?.value ?? 0);
        const sx = Number(body.querySelector<HTMLInputElement>("#keySxInput")?.value ?? 1);
        const sy = Number(body.querySelector<HTMLInputElement>("#keySyInput")?.value ?? 1);
        const ease = (body.querySelector<HTMLSelectElement>("#keyEaseSelect")?.value ?? "linear") as EaseType;

        pushHistory();
        upsertBoneKeyAtFrame(anim, bone.id, state.frame, { x, y, rot, sx, sy, ease });
        notify("full");
        return;
      }
      case "delBoneBtn": {
        if (!bone) return;
        pushHistory();
        ch.bones = ch.bones.filter((x) => x.id !== bone.id);
        for (const b of ch.bones) {
          if (b.parentId === bone.id) {
            b.parentId = bone.parentId ?? (ch.bones.some((r) => r.id === "root") ? "root" : null);
          }
        }
        state.selectedBoneId = ch.bones[0]?.id ?? null;
        notify("full");
        return;
      }
      case "applySlotOrderKeyBtn": {
        if (!slot) return;
        const z = Number(body.querySelector<HTMLInputElement>("#slotZInput")?.value ?? slot.zOrder);
        pushHistory();
        upsertSlotOrderKeyAtFrame(anim, slot.id, state.frame, z, "stepped", false);
        notify("full");
        return;
      }
      case "toggleSlotVisBtn": {
        if (!slot) return;
        pushHistory();
        slot.visible = slot.visible === false;
        notify("full");
        return;
      }
      case "applyMeshKeyBtn": {
        if (!slot) return;
        const dx = Number(body.querySelector<HTMLInputElement>("#meshDxInput")?.value ?? 0);
        const dy = Number(body.querySelector<HTMLInputElement>("#meshDyInput")?.value ?? 0);
        pushHistory();
        upsertMeshVertexAtFrame(
          anim,
          slot.id,
          state.frame,
          state.selectedMeshVertex.c,
          state.selectedMeshVertex.r,
          dx,
          dy,
          meshCols,
          meshRows,
        );
        notify("full");
        return;
      }
      case "delSlotBtn": {
        if (!slot) return;
        pushHistory();
        ch.slots = ch.slots.filter((x) => x.id !== slot.id);
        state.selectedSlotId = ch.slots[0]?.id ?? null;
        notify("full");
        return;
      }
      case "addHitboxBtn": {
        pushHistory();
        anim.boxes = anim.boxes ?? [];
        const newBox: CollisionBoxTrack = {
          id: `hit_${anim.boxes.length + 1}`,
          type: "hitbox",
          boneId: bone?.id ?? ch.bones[0]?.id ?? "root",
          payload: { damage: 20, knockbackX: 200, knockbackY: 80, hitstopFrames: 3 },
          keys: [{ frame: state.frame, active: true, x: 20, y: 30, w: 50, h: 50 }],
        };
        anim.boxes.push(newBox);
        state.selectedBoxId = newBox.id;
        notify("full");
        return;
      }
      case "addHurtboxBtn": {
        pushHistory();
        anim.boxes = anim.boxes ?? [];
        const newBox: CollisionBoxTrack = {
          id: `hurt_${anim.boxes.length + 1}`,
          type: "hurtbox",
          boneId: bone?.id ?? ch.bones[0]?.id ?? "root",
          keys: [{ frame: state.frame, active: true, x: 0, y: 20, w: 60, h: 80 }],
        };
        anim.boxes.push(newBox);
        state.selectedBoxId = newBox.id;
        notify("full");
        return;
      }
      case "addEventBtn": {
        pushHistory();
        anim.events = anim.events ?? [];
        anim.events.push({
          frame: state.frame,
          name: "spawn_vfx",
          params: { vfx: "spark" },
        });
        notify("full");
        return;
      }
    }

    if (btn.classList.contains("del-box-btn")) {
      const idx = Number(btn.dataset.boxIdx);
      if (!anim.boxes || idx < 0 || idx >= anim.boxes.length) return;
      pushHistory();
      const [removed] = anim.boxes.splice(idx, 1);
      if (removed && state.selectedBoxId === removed.id) {
        state.selectedBoxId = null;
      }
      notify("full");
      return;
    }

    if (btn.classList.contains("del-ev-btn")) {
      const idx = Number(btn.dataset.evIdx);
      if (!anim.events || idx < 0 || idx >= anim.events.length) return;
      pushHistory();
      anim.events.splice(idx, 1);
      notify("full");
      return;
    }
  }

  const card = target.closest<HTMLElement>(".box-card");
  if (card && body.contains(card)) {
    if (target.closest(".del-box-btn")) return;
    const idx = Number(card.dataset.boxIdx);
    const box = anim.boxes?.[idx];
    if (!box) return;
    if (state.selectedBoxId === box.id) return;
    state.selectedBoxId = box.id;
    if (target.closest("input, select, textarea, button, label")) {
      body.querySelectorAll<HTMLElement>(".box-card").forEach((c) => {
        c.classList.toggle("selected", c === card);
      });
      notify("viewport");
    } else {
      notify("full");
    }
  }
}

function handleInspectorBodyChange(e: Event): void {
  if (!dom) return;
  const body = dom.inspectorBodyEl;
  const target = e.target as HTMLElement | null;
  if (!target || !body.contains(target)) return;

  const { state, anim, bone, slot, meshCols, meshRows } = getInspectorContext();
  if (!anim) return;

  switch (target.id) {
    case "boneRoleInput": {
      if (!bone) return;
      pushHistory();
      bone.role = (target as HTMLInputElement).value.trim() || "custom";
      notify("full");
      return;
    }
    case "boneParentSelect": {
      if (!bone) return;
      pushHistory();
      const val = (target as HTMLSelectElement).value;
      bone.parentId = val || null;
      notify("full");
      return;
    }
    case "slotBoneSelect": {
      if (!slot) return;
      pushHistory();
      slot.boneId = (target as HTMLSelectElement).value;
      notify("full");
      return;
    }
    case "slotZInput": {
      if (!slot) return;
      pushHistory();
      slot.zOrder = Number((target as HTMLInputElement).value);
      notify("full");
      return;
    }
    case "meshColsInput":
    case "meshRowsInput": {
      if (!slot) return;
      const nextCols = Number(
        body.querySelector<HTMLInputElement>("#meshColsInput")?.value ?? meshCols,
      );
      const nextRows = Number(
        body.querySelector<HTMLInputElement>("#meshRowsInput")?.value ?? meshRows,
      );
      resizePartMeshGrid(slot.partId, nextCols, nextRows);
      return;
    }
    case "meshColInput": {
      if (!slot) return;
      const val = Number((target as HTMLInputElement).value);
      state.selectedMeshVertex.c = Math.max(0, Math.min(meshCols - 1, Math.round(val)));
      notify("full");
      return;
    }
    case "meshRowInput": {
      if (!slot) return;
      const val = Number((target as HTMLInputElement).value);
      state.selectedMeshVertex.r = Math.max(0, Math.min(meshRows - 1, Math.round(val)));
      notify("full");
      return;
    }
  }

  if (target.classList.contains("box-active-chk")) {
    const el = target as HTMLInputElement;
    const box = anim.boxes?.[Number(el.dataset.boxIdx)];
    if (!box) return;
    pushHistory();
    upsertBoxKeyAtFrame(box, state.frame, { active: el.checked });
    notify("full");
    return;
  }

  if (target.classList.contains("box-bone-select")) {
    const el = target as HTMLSelectElement;
    const box = anim.boxes?.[Number(el.dataset.boxIdx)];
    if (!box) return;
    pushHistory();
    box.boneId = el.value;
    notify("full");
    return;
  }

  if (target.classList.contains("box-payload")) {
    const el = target as HTMLInputElement;
    const box = anim.boxes?.[Number(el.dataset.boxIdx)];
    if (!box) return;
    try {
      const parsed = JSON.parse(el.value || "{}") as Record<string, unknown>;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        pushHistory();
        box.payload = parsed;
      }
    } catch {
      // Keep previous valid payload on invalid JSON input.
    }
    notify("full");
    return;
  }

  if (
    target.classList.contains("box-x") ||
    target.classList.contains("box-y") ||
    target.classList.contains("box-w") ||
    target.classList.contains("box-h")
  ) {
    const el = target as HTMLInputElement;
    const idx = Number(el.dataset.boxIdx);
    const box = anim.boxes?.[idx];
    const card = el.closest<HTMLElement>(".box-card");
    if (!box || !card) return;
    const x = Number(card.querySelector<HTMLInputElement>(".box-x")?.value ?? 0);
    const y = Number(card.querySelector<HTMLInputElement>(".box-y")?.value ?? 0);
    const w = Math.max(1, Number(card.querySelector<HTMLInputElement>(".box-w")?.value ?? 40));
    const h = Math.max(1, Number(card.querySelector<HTMLInputElement>(".box-h")?.value ?? 40));
    const active =
      card.querySelector<HTMLInputElement>(".box-active-chk")?.checked ?? true;
    pushHistory();
    upsertBoxKeyAtFrame(box, state.frame, { active, x, y, w, h });
    notify("full");
    return;
  }

  if (
    target.classList.contains("ev-frame") ||
    target.classList.contains("ev-name") ||
    target.classList.contains("ev-params")
  ) {
    const el = target as HTMLInputElement;
    const idx = Number(el.dataset.evIdx);
    const ev = anim.events?.[idx];
    const card = el.closest<HTMLElement>(".event-card");
    if (!ev || !card) return;
    pushHistory();
    ev.frame = Math.max(
      0,
      Math.round(Number(card.querySelector<HTMLInputElement>(".ev-frame")?.value ?? 0)),
    );
    ev.name =
      card.querySelector<HTMLInputElement>(".ev-name")?.value.trim() || "event";
    const paramsRaw =
      card.querySelector<HTMLInputElement>(".ev-params")?.value ?? "{}";
    try {
      const parsed = JSON.parse(paramsRaw) as Record<string, unknown>;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        ev.params = parsed;
      }
    } catch {
      // Keep previous valid params if JSON is invalid.
    }
    notify("full");
  }
}

export function initInspector(elements: InspectorDom): void {
  dom = elements;

  dom.boneListEl.addEventListener("click", (e) => {
    const item = (e.target as Element | null)?.closest<HTMLElement>("[data-bone-id]");
    if (!item || !dom?.boneListEl.contains(item)) return;
    getState().selectedBoneId = item.dataset.boneId ?? null;
    notify("full");
  });

  dom.slotListEl.addEventListener("click", (e) => {
    const target = e.target as Element | null;
    const visBtn = target?.closest<HTMLButtonElement>(".slot-vis-btn");
    if (visBtn && dom?.slotListEl.contains(visBtn)) {
      e.stopPropagation();
      const ch = getChar();
      const slotId = visBtn.dataset.visSlotId;
      const slot = ch.slots.find((x) => x.id === slotId);
      if (!slot) return;
      pushHistory();
      slot.visible = slot.visible === false;
      notify("full");
      return;
    }

    const item = target?.closest<HTMLElement>("[data-slot-id]");
    if (!item || !dom?.slotListEl.contains(item)) return;
    const state = getState();
    const ch = getChar();
    state.selectedSlotId = item.dataset.slotId ?? null;
    const slot = ch.slots.find((x) => x.id === state.selectedSlotId);
    if (slot) state.selectedBoneId = slot.boneId;
    notify("full");
  });

  dom.inspectorBodyEl.addEventListener("click", handleInspectorBodyClick);
  dom.inspectorBodyEl.addEventListener("change", handleInspectorBodyChange);

  dom.showAllSlotsBtn.addEventListener("click", () => {
    const ch = getChar();
    if (!ch.slots.some((s) => s.visible === false)) return;
    pushHistory();
    for (const s of ch.slots) {
      if (s.visible === false) {
        s.visible = true;
      }
    }
    notify("full");
  });
}
