import { createEmptyAnimation, type CharacterSpec, type SyncChangeEvent } from "@motion-editor/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createDefaultCharacters } from "../presets";
import {
  applyRemoteCharacter,
  applyRemoteCharacterDeleted,
  clearCharacterDirty,
  clearHistory,
  clearPendingRemoteUpdate,
  getAllPendingRemoteUpdates,
  getChar,
  getPendingRemoteUpdate,
  getState,
  hasAnyDirtyCharacters,
  isCharacterDirty,
  markCharacterDirty,
  pushHistory,
  redo,
  setActiveAnimation,
  setActiveCharacter,
  setPendingRemoteUpdate,
  subscribe,
  undo,
  type StoreEvent,
} from "../store";
import {
  USER_ACTIVITY_IDLE_MS,
  isUserCurrentlyInteracting,
  recordUserActivity,
  resetUserActivityState,
  setPointerDownState,
  type DocumentLike,
} from "../userActivity";

function makeCharacter(
  id: string,
  name: string,
  options?: {
    animNames?: string[];
    durationFrames?: number;
    boneIds?: string[];
    slotIds?: string[];
    boxIds?: string[];
  },
): CharacterSpec {
  const animNames = options?.animNames ?? ["idle", "slash"];
  const durationFrames = options?.durationFrames ?? 30;
  const boneIds = options?.boneIds ?? ["root", "torso", "arm"];
  const slotIds = options?.slotIds ?? ["slot_body", "slot_arm"];
  const boxIds = options?.boxIds ?? ["box_hit"];

  const animations: CharacterSpec["animations"] = {};
  for (const animName of animNames) {
    const anim = createEmptyAnimation(durationFrames, false);
    anim.boxes = boxIds.map((boxId) => ({
      id: boxId,
      type: "hitbox",
      boneId: boneIds[0],
      keys: [{ frame: 0, active: true, x: 0, y: 0, w: 32, h: 32 }],
    }));
    animations[animName] = anim;
  }

  return {
    id,
    name,
    fps: 60,
    facing: "right",
    parts: {},
    bones: boneIds.map((boneId, idx) => ({
      id: boneId,
      role: idx === 0 ? "root" : "limb",
      parentId: idx === 0 ? null : boneIds[0],
      length: idx === 0 ? 0 : 30,
      bindPose: { x: 0, y: 0, rot: 0, sx: 1, sy: 1 },
    })),
    slots: slotIds.map((slotId, idx) => ({
      id: slotId,
      boneId: boneIds[0],
      partId: `part_${idx}`,
      zOrder: idx * 10,
      visible: true,
    })),
    animations,
  };
}

function resetStoreWith(chars: CharacterSpec[]): void {
  const state = getState();
  state.characters = chars;
  state.dirtyCharIds.clear();
  state.pendingRemoteUpdates.clear();
  clearHistory();
  setActiveCharacter(chars[0].id);
}

describe("store sync & dirty tracking", () => {
  beforeEach(() => {
    resetStoreWith([
      makeCharacter("char_a", "Hero A"),
      makeCharacter("char_b", "Hero B"),
    ]);
  });

  it("marks active character dirty on pushHistory() and clears on clearCharacterDirty()", () => {
    const events: StoreEvent[] = [];
    const unsubscribe = subscribe((ev) => events.push(ev));

    try {
      expect(isCharacterDirty("char_a")).toBe(false);
      expect(hasAnyDirtyCharacters()).toBe(false);

      pushHistory();

      expect(isCharacterDirty("char_a")).toBe(true);
      expect(isCharacterDirty("char_b")).toBe(false);
      expect(hasAnyDirtyCharacters()).toBe(true);
      expect(events).toContain("sync");

      events.length = 0;
      clearCharacterDirty("char_a");

      expect(isCharacterDirty("char_a")).toBe(false);
      expect(hasAnyDirtyCharacters()).toBe(false);
      expect(events).toContain("sync");
    } finally {
      unsubscribe();
    }
  });

  it("preserves dirty state across undo() and redo()", () => {
    const ch = getChar();
    pushHistory();
    ch.name = "Hero A Modified";
    clearCharacterDirty("char_a", false);

    expect(undo()).toBe(true);
    expect(isCharacterDirty("char_a")).toBe(true);

    clearCharacterDirty("char_a", false);
    expect(redo()).toBe(true);
    expect(isCharacterDirty("char_a")).toBe(true);
  });

  it("applyRemoteCharacter() updates character, preserves selection & viewport, clamps frame, and clears dirty/pending", () => {
    const state = getState();
    setActiveCharacter("char_a");
    setActiveAnimation("slash");
    state.frame = 25;
    state.selectedBoneId = "arm";
    state.selectedSlotId = "slot_arm";
    state.selectedBoxId = "box_hit";
    state.playing = true;
    state.zoom = 2.0;
    state.pan = { x: 120, y: -45 };

    markCharacterDirty("char_a", false);
    setPendingRemoteUpdate("char_a", {
      type: "character.updated",
      characterId: "char_a",
      updatedAt: "2026-12-07T00:00:00.000Z",
      source: "ai",
    });

    // Update char_a remotely: slash shrinks to durationFrames=15 (max valid frame = 14)
    // and slot_arm / box_hit are removed while arm bone remains.
    const updatedRemote = makeCharacter("char_a", "Hero A Remote", {
      animNames: ["idle", "slash"],
      durationFrames: 15,
      boneIds: ["root", "torso", "arm"],
      slotIds: ["slot_body"],
      boxIds: ["box_other"],
    });

    applyRemoteCharacter(updatedRemote);

    expect(getChar().name).toBe("Hero A Remote");
    expect(state.activeAnimName).toBe("slash");
    expect(state.frame).toBe(14);
    expect(state.selectedBoneId).toBe("arm");
    expect(state.selectedSlotId).toBeNull();
    expect(state.selectedBoxId).toBeNull();
    expect(state.playing).toBe(true);
    expect(state.zoom).toBe(2.0);
    expect(state.pan).toEqual({ x: 120, y: -45 });
    expect(isCharacterDirty("char_a")).toBe(false);
    expect(getPendingRemoteUpdate("char_a")).toBeNull();

    // If activeAnimName is removed remotely, falls back to first available animation
    const withoutSlash = makeCharacter("char_a", "Hero A No Slash", {
      animNames: ["walk"],
      durationFrames: 10,
    });
    state.frame = 14;
    applyRemoteCharacter(withoutSlash);
    expect(state.activeAnimName).toBe("walk");
    expect(state.frame).toBe(9);
  });

  it("createDefaultCharacters() returns only enemy_wyvern_proto", () => {
    const defaults = createDefaultCharacters();
    expect(defaults).toHaveLength(1);
    expect(defaults[0].id).toBe("enemy_wyvern_proto");
  });

  it("applyRemoteCharacter() prepends new character to index 0 without activating by default", () => {
    const newRemote = makeCharacter("char_c", "Hero C");
    const result = applyRemoteCharacter(newRemote);

    const state = getState();
    expect(result).toEqual({ isNew: true, activated: false });
    expect(state.characters.map((c) => c.id)).toEqual([
      "char_c",
      "char_a",
      "char_b",
    ]);
    expect(state.activeCharId).toBe("char_a");
    expect(isCharacterDirty("char_c")).toBe(false);
  });

  it("applyRemoteCharacter() activates new character and resets frame/selection when activateIfNew is true", () => {
    const state = getState();
    state.frame = 18;
    state.playing = true;
    state.stopped = false;
    state.selectedBoneId = "arm";
    state.selectedSlotId = "slot_arm";
    state.selectedBoxId = "box_hit";

    const newRemote = makeCharacter("char_c", "Hero C", {
      animNames: ["roar", "dive"],
      boneIds: ["root_c", "wing_c"],
      slotIds: ["slot_wing_c", "slot_tail_c"],
    });
    const result = applyRemoteCharacter(newRemote, { activateIfNew: true });

    expect(result).toEqual({ isNew: true, activated: true });
    expect(state.characters[0].id).toBe("char_c");
    expect(state.activeCharId).toBe("char_c");
    expect(state.activeAnimName).toBe("roar");
    expect(state.frame).toBe(0);
    expect(state.playing).toBe(false);
    expect(state.stopped).toBe(true);
    expect(state.selectedBoneId).toBe("wing_c");
    expect(state.selectedSlotId).toBe("slot_wing_c");
    expect(state.selectedBoxId).toBeNull();
    expect(state.selectedKeys).toEqual([]);
  });

  it("applyRemoteCharacter() prepends new character without switching when activateIfNew is false", () => {
    const state = getState();
    state.frame = 7;

    const newRemote = makeCharacter("char_c", "Hero C");
    const result = applyRemoteCharacter(newRemote, { activateIfNew: false });

    expect(result).toEqual({ isNew: true, activated: false });
    expect(state.characters[0].id).toBe("char_c");
    expect(state.activeCharId).toBe("char_a");
    expect(state.frame).toBe(7);
  });

  it("applyRemoteCharacter() keeps active character and order when updating an existing character even if activateIfNew is true", () => {
    const state = getState();
    setActiveCharacter("char_a");
    const updatedRemote = makeCharacter("char_b", "Hero B Updated");

    const result = applyRemoteCharacter(updatedRemote, { activateIfNew: true });

    expect(result).toEqual({ isNew: false, activated: false });
    expect(state.characters.map((c) => c.id)).toEqual(["char_a", "char_b"]);
    expect(state.activeCharId).toBe("char_a");
    expect(state.characters[1].name).toBe("Hero B Updated");
  });

  it("setPendingRemoteUpdate() / clearPendingRemoteUpdate() track and emit sync events", () => {
    const listener = vi.fn<(event: StoreEvent) => void>();
    const unsubscribe = subscribe(listener);

    try {
      const event: SyncChangeEvent = {
        type: "animation.updated",
        characterId: "char_a",
        animationName: "slash",
        updatedAt: "2026-12-07T00:00:00.000Z",
        source: "ai",
      };

      setPendingRemoteUpdate("char_a", event);
      expect(getPendingRemoteUpdate("char_a")).toEqual(event);
      expect(getAllPendingRemoteUpdates()).toEqual([
        { characterId: "char_a", event },
      ]);
      expect(listener).toHaveBeenCalledWith("sync");

      listener.mockClear();
      clearPendingRemoteUpdate("char_a");
      expect(getPendingRemoteUpdate("char_a")).toBeNull();
      expect(getAllPendingRemoteUpdates()).toEqual([]);
      expect(listener).toHaveBeenCalledWith("sync");
    } finally {
      unsubscribe();
    }
  });

  it("applyRemoteCharacterDeleted() deletes target, clears state, and creates fallback when empty", () => {
    markCharacterDirty("char_b", false);
    setPendingRemoteUpdate("char_b", {
      type: "character.deleted",
      characterId: "char_b",
      updatedAt: "2026-12-07T00:00:00.000Z",
      source: "human",
    });

    expect(applyRemoteCharacterDeleted("char_b")).toBe(true);
    expect(getState().characters.map((c) => c.id)).toEqual(["char_a"]);
    expect(isCharacterDirty("char_b")).toBe(false);
    expect(getPendingRemoteUpdate("char_b")).toBeNull();
    expect(getState().activeCharId).toBe("char_a");

    // Delete the last remaining character -> fallback character created
    markCharacterDirty("char_a", false);
    expect(applyRemoteCharacterDeleted("char_a")).toBe(true);

    const state = getState();
    expect(state.characters.length).toBe(1);
    expect(state.characters[0].id).toBe("new_character");
    expect(state.activeCharId).toBe("new_character");
    expect(state.activeAnimName).toBe("idle");
    expect(isCharacterDirty("char_a")).toBe(false);

    // Deleting non-existent id returns false
    expect(applyRemoteCharacterDeleted("does_not_exist")).toBe(false);
  });
});

describe("user activity detection", () => {
  const idleDoc: DocumentLike = {
    querySelector: () => null,
    activeElement: null,
  };

  beforeEach(() => {
    resetStoreWith([makeCharacter("char_a", "Hero A")]);
    const state = getState();
    state.playing = false;
    state.stopped = true;
    resetUserActivityState();
  });

  it("returns false when no user interaction has occurred", () => {
    expect(isUserCurrentlyInteracting(1_000, idleDoc)).toBe(false);
  });

  it("returns true within idle window after activity and false once 30 seconds elapse", () => {
    expect(USER_ACTIVITY_IDLE_MS).toBe(30_000);
    recordUserActivity(10_000);
    expect(isUserCurrentlyInteracting(10_000, idleDoc)).toBe(true);
    expect(
      isUserCurrentlyInteracting(10_000 + USER_ACTIVITY_IDLE_MS - 1, idleDoc),
    ).toBe(true);
    expect(
      isUserCurrentlyInteracting(10_000 + USER_ACTIVITY_IDLE_MS, idleDoc),
    ).toBe(false);
  });

  it("returns true while pointer is down (dragging) and false after release past idle window", () => {
    setPointerDownState(true, 1_000);
    expect(isUserCurrentlyInteracting(50_000, idleDoc)).toBe(true);

    setPointerDownState(false, 50_000);
    expect(isUserCurrentlyInteracting(50_000, idleDoc)).toBe(false);
  });

  it("returns true when animation is playing", () => {
    getState().playing = true;
    expect(isUserCurrentlyInteracting(1_000, idleDoc)).toBe(true);
  });

  it("returns true when any character has unsaved dirty edits", () => {
    markCharacterDirty("char_a", false);
    expect(isUserCurrentlyInteracting(1_000, idleDoc)).toBe(true);
  });

  it("returns true when a modal dialog is open", () => {
    const dialogDoc: DocumentLike = {
      querySelector: (sel) => (sel === "dialog[open]" ? ({} as Element) : null),
      activeElement: null,
    };
    expect(isUserCurrentlyInteracting(1_000, dialogDoc)).toBe(true);
  });

  it("returns true when an input, textarea, select, or contentEditable element has focus", () => {
    for (const tagName of ["INPUT", "TEXTAREA", "SELECT"]) {
      const inputDoc: DocumentLike = {
        querySelector: () => null,
        activeElement: { tagName } as unknown as Element,
      };
      expect(isUserCurrentlyInteracting(1_000, inputDoc)).toBe(true);
    }

    const contentEditableDoc: DocumentLike = {
      querySelector: () => null,
      activeElement: {
        tagName: "DIV",
        isContentEditable: true,
      } as unknown as Element,
    };
    expect(isUserCurrentlyInteracting(1_000, contentEditableDoc)).toBe(true);
  });
});
