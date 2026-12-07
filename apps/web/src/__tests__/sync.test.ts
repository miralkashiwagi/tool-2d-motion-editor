import { createEmptyAnimation, type CharacterSpec, type SyncChangeEvent } from "@motion-editor/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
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

  it("applyRemoteCharacter() adds new character when not present", () => {
    const newRemote = makeCharacter("char_c", "Hero C");
    applyRemoteCharacter(newRemote);

    const state = getState();
    expect(state.characters.some((c) => c.id === "char_c")).toBe(true);
    expect(isCharacterDirty("char_c")).toBe(false);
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
