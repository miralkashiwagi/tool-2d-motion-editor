/**
 * Deep-clone plain JSON-compatible state snapshots so mutations after
 * capture or restore never pollute stored undo/redo history entries.
 */
export function cloneSnapshot<T>(value: T): T {
  if (typeof globalThis.structuredClone === "function") {
    try {
      return globalThis.structuredClone(value);
    } catch {
      return JSON.parse(JSON.stringify(value)) as T;
    }
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Pure, DOM-independent Undo/Redo stack storing deep-cloned snapshots.
 */
export class HistoryStack<T> {
  private readonly maxSize: number;
  private undoStack: T[] = [];
  private redoStack: T[] = [];

  constructor(maxSize = 100) {
    this.maxSize = Math.max(0, Math.floor(maxSize));
  }

  push(beforeSnapshot: T): void {
    this.redoStack.length = 0;
    if (this.maxSize === 0) return;

    this.undoStack.push(cloneSnapshot(beforeSnapshot));
    while (this.undoStack.length > this.maxSize) {
      this.undoStack.shift();
    }
  }

  undo(currentSnapshot: T): T | null {
    if (this.undoStack.length === 0) return null;
    const prev = this.undoStack.pop()!;
    this.redoStack.push(cloneSnapshot(currentSnapshot));
    return cloneSnapshot(prev);
  }

  redo(currentSnapshot: T): T | null {
    if (this.redoStack.length === 0) return null;
    const next = this.redoStack.pop()!;
    if (this.maxSize > 0) {
      this.undoStack.push(cloneSnapshot(currentSnapshot));
      while (this.undoStack.length > this.maxSize) {
        this.undoStack.shift();
      }
    }
    return cloneSnapshot(next);
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  clear(): void {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
  }
}
