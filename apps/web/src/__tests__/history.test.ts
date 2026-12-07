import { describe, expect, it } from "vitest";
import { HistoryStack } from "../history";

interface SampleState {
  frame: number;
  nested: {
    items: Array<{ id: string; values: number[] }>;
  };
}

describe("HistoryStack", () => {
  it("supports push -> undo -> redo transitions", () => {
    const stack = new HistoryStack<{ count: number }>();
    let current = { count: 0 };

    stack.push(current);
    current = { count: 1 };

    stack.push(current);
    current = { count: 2 };

    expect(stack.canUndo()).toBe(true);
    expect(stack.canRedo()).toBe(false);

    const afterUndo1 = stack.undo(current);
    expect(afterUndo1).toEqual({ count: 1 });
    current = afterUndo1!;
    expect(stack.canUndo()).toBe(true);
    expect(stack.canRedo()).toBe(true);

    const afterUndo2 = stack.undo(current);
    expect(afterUndo2).toEqual({ count: 0 });
    current = afterUndo2!;
    expect(stack.canUndo()).toBe(false);
    expect(stack.canRedo()).toBe(true);

    const afterRedo1 = stack.redo(current);
    expect(afterRedo1).toEqual({ count: 1 });
    current = afterRedo1!;
    expect(stack.canUndo()).toBe(true);
    expect(stack.canRedo()).toBe(true);

    const afterRedo2 = stack.redo(current);
    expect(afterRedo2).toEqual({ count: 2 });
    expect(stack.canUndo()).toBe(true);
    expect(stack.canRedo()).toBe(false);
  });

  it("clears the redo stack when pushing after undo", () => {
    const stack = new HistoryStack<{ count: number }>();
    let current = { count: 0 };

    stack.push(current);
    current = { count: 1 };

    stack.push(current);
    current = { count: 2 };

    current = stack.undo(current)!;
    expect(current).toEqual({ count: 1 });
    expect(stack.canRedo()).toBe(true);

    stack.push(current);
    current = { count: 99 };

    expect(stack.canRedo()).toBe(false);
    expect(stack.redo(current)).toBeNull();
    expect(stack.undo(current)).toEqual({ count: 1 });
  });

  it("discards oldest entries when exceeding maxSize", () => {
    const stack = new HistoryStack<{ step: number }>(2);

    stack.push({ step: 0 });
    stack.push({ step: 1 });
    stack.push({ step: 2 });

    expect(stack.undo({ step: 3 })).toEqual({ step: 2 });
    expect(stack.undo({ step: 2 })).toEqual({ step: 1 });
    expect(stack.undo({ step: 1 })).toBeNull();
    expect(stack.canUndo()).toBe(false);
  });

  it("returns null on empty stack and reports canUndo/canRedo accurately", () => {
    const stack = new HistoryStack<{ value: string }>();

    expect(stack.canUndo()).toBe(false);
    expect(stack.canRedo()).toBe(false);
    expect(stack.undo({ value: "now" })).toBeNull();
    expect(stack.redo({ value: "now" })).toBeNull();

    stack.push({ value: "a" });
    expect(stack.canUndo()).toBe(true);
    expect(stack.canRedo()).toBe(false);

    stack.clear();
    expect(stack.canUndo()).toBe(false);
    expect(stack.canRedo()).toBe(false);
    expect(stack.undo({ value: "now" })).toBeNull();
  });

  it("deep-clones snapshots so external mutations do not corrupt history", () => {
    const stack = new HistoryStack<SampleState>();
    const state: SampleState = {
      frame: 0,
      nested: { items: [{ id: "a", values: [1, 2] }] },
    };

    stack.push(state);

    // Mutate original state after push
    state.frame = 10;
    state.nested.items[0].id = "mutated";
    state.nested.items[0].values.push(999);

    const restored = stack.undo(state);
    expect(restored).toEqual({
      frame: 0,
      nested: { items: [{ id: "a", values: [1, 2] }] },
    });

    // Mutate restored object and verify redo entry saved from `state` is unaffected
    restored!.nested.items[0].values.push(777);
    const redone = stack.redo(restored!);
    expect(redone).toEqual({
      frame: 10,
      nested: { items: [{ id: "mutated", values: [1, 2, 999] }] },
    });

    // Mutate redone object and verify undo entry saved from `restored` is unaffected
    redone!.nested.items[0].id = "after-redo";
    const undoneAgain = stack.undo(redone!);
    expect(undoneAgain).toEqual({
      frame: 0,
      nested: { items: [{ id: "a", values: [1, 2, 777] }] },
    });
  });
});
