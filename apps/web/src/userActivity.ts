import { getState, hasAnyDirtyCharacters } from "./store";

export const USER_ACTIVITY_IDLE_MS = 30_000;

export interface UserActivityState {
  lastActivityAt: number | null;
  pointerDown: boolean;
}

export interface DocumentLike {
  querySelector(selectors: string): Element | null;
  activeElement: Element | null;
}

export interface InteractingCheckContext {
  pointerDown: boolean;
  lastActivityAt: number | null;
  now: number;
  playing: boolean;
  hasDirtyCharacters: boolean;
  hasOpenDialog: boolean;
  hasFocusedInput: boolean;
}

const activityState: UserActivityState = {
  lastActivityAt: null,
  pointerDown: false,
};

let stopTracking: (() => void) | null = null;

export function isEditableElement(el: Element | null | undefined): boolean {
  if (!el) return false;
  const tagName = el.tagName?.toUpperCase();
  if (tagName === "INPUT" || tagName === "TEXTAREA" || tagName === "SELECT") {
    return true;
  }
  return Boolean((el as { isContentEditable?: boolean }).isContentEditable);
}

export function evaluateUserInteracting(ctx: InteractingCheckContext): boolean {
  if (ctx.pointerDown) return true;
  if (
    ctx.lastActivityAt !== null &&
    ctx.now - ctx.lastActivityAt < USER_ACTIVITY_IDLE_MS
  ) {
    return true;
  }
  if (ctx.playing) return true;
  if (ctx.hasDirtyCharacters) return true;
  if (ctx.hasOpenDialog) return true;
  if (ctx.hasFocusedInput) return true;
  return false;
}

export function resetUserActivityState(): void {
  activityState.lastActivityAt = null;
  activityState.pointerDown = false;
}

export function recordUserActivity(now: number = Date.now()): void {
  activityState.lastActivityAt = now;
}

export function setPointerDownState(
  down: boolean,
  now: number = Date.now(),
): void {
  activityState.pointerDown = down;
  if (down) {
    activityState.lastActivityAt = now;
  }
}

export function isUserCurrentlyInteracting(
  now: number = Date.now(),
  doc: DocumentLike | null | undefined =
    typeof document !== "undefined" ? document : null,
): boolean {
  const hasOpenDialog = doc ? doc.querySelector("dialog[open]") !== null : false;
  const hasFocusedInput = doc ? isEditableElement(doc.activeElement) : false;

  return evaluateUserInteracting({
    pointerDown: activityState.pointerDown,
    lastActivityAt: activityState.lastActivityAt,
    now,
    playing: getState().playing,
    hasDirtyCharacters: hasAnyDirtyCharacters(),
    hasOpenDialog,
    hasFocusedInput,
  });
}

export function initUserActivityTracking(): () => void {
  if (stopTracking) {
    return stopTracking;
  }
  if (typeof window === "undefined" || typeof document === "undefined") {
    return () => {};
  }

  const onPointerDown = (): void => {
    setPointerDownState(true);
  };
  const onPointerRelease = (): void => {
    setPointerDownState(false);
  };
  const onActivity = (): void => {
    recordUserActivity();
  };

  const captureOpts: AddEventListenerOptions = { capture: true, passive: true };

  window.addEventListener("pointerdown", onPointerDown, captureOpts);
  window.addEventListener("pointerup", onPointerRelease, captureOpts);
  window.addEventListener("pointercancel", onPointerRelease, captureOpts);
  window.addEventListener("blur", onPointerRelease);
  window.addEventListener("keydown", onActivity, captureOpts);
  window.addEventListener("wheel", onActivity, captureOpts);
  document.addEventListener("input", onActivity, captureOpts);
  document.addEventListener("change", onActivity, captureOpts);

  stopTracking = () => {
    window.removeEventListener("pointerdown", onPointerDown, captureOpts);
    window.removeEventListener("pointerup", onPointerRelease, captureOpts);
    window.removeEventListener("pointercancel", onPointerRelease, captureOpts);
    window.removeEventListener("blur", onPointerRelease);
    window.removeEventListener("keydown", onActivity, captureOpts);
    window.removeEventListener("wheel", onActivity, captureOpts);
    document.removeEventListener("input", onActivity, captureOpts);
    document.removeEventListener("change", onActivity, captureOpts);
    stopTracking = null;
  };

  return stopTracking;
}
