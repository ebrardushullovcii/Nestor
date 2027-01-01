import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { JobFinderLeaveConfirmation } from "./job-finder-unsaved-changes-dialog";
import { JobFinderUnsavedChangesDialog } from "./job-finder-unsaved-changes-dialog";
import {
  hasOpenJobFinderOverlays,
  subscribeToJobFinderOverlays,
} from "@renderer/features/job-finder/shared/navigation/job-finder-overlay-ownership";

/**
 * Renderer side of the app-owned window-close handshake.
 *
 * Ownership stays renderer-owned: the Job Finder page controller mirrors its
 * composed leave confirmation here whenever dirty Profile/setup/Resume Studio
 * state or a save-in-flight/failed state changes. Main caches only the
 * boolean so a native close can be paused; this component answers each typed
 * close request by either proceeding immediately (nothing unsaved) or showing
 * the same branded unsaved-changes dialog used for route navigation. It never
 * touches Electron primitives beyond the typed preload bridge.
 */

let mirroredConfirmation: JobFinderLeaveConfirmation | null = null;
/** Saves what the mirrored confirmation protects; null when it cannot. */
let mirroredSave: (() => Promise<boolean>) | null = null;

/** Saves a pending edit now; resolves false when the save failed. */
type PendingCloseSave = () => Promise<boolean>;

/**
 * Edits that save themselves shortly after typing (Resume Studio) and have
 * not saved yet. A close waits for them to save instead of asking.
 */
const pendingCloseSaves = new Map<symbol, PendingCloseSave>();

/** What main was last told. */
let sentBlocked = false;
/**
 * A close request is being decided (saving, waiting behind an overlay, or
 * asking). Protection stays on for all of it: a save that fails, or a
 * screen that briefly reports nothing unsaved mid-save, must never let a
 * quit go through before the person answers.
 */
let closeDecisionHeld = false;
/**
 * Close guards mounted now. With none, nothing can answer a close request,
 * so main is never told to hold one (another module, such as Live
 * Assistant, is showing).
 */
let guardsMounted = 0;

function syncCloseGuardState(): void {
  const blocked =
    guardsMounted > 0 &&
    (closeDecisionHeld ||
      mirroredConfirmation !== null ||
      pendingCloseSaves.size > 0);
  if (blocked === sentBlocked) {
    return;
  }
  sentBlocked = blocked;

  try {
    void window.nestor.window.setCloseGuardState({ blocked });
  } catch {
    // Renderer tests run without the preload bridge; protection state is
    // meaningless there because no native window can close.
  }
}

/**
 * Registers (or with `null` clears) an edit that saves itself and is not
 * saved yet, so closing the window saves it first.
 */
export function setPendingCloseSave(
  key: symbol,
  save: PendingCloseSave | null,
): void {
  if (save) pendingCloseSaves.set(key, save);
  else pendingCloseSaves.delete(key);
  syncCloseGuardState();
}

/**
 * Forgets every registration and what main was told. Tests only: edits left
 * unsaved outlive the screen that made them, so module state carries over
 * from one test to the next.
 */
export function resetJobFinderWindowCloseGuardForTests(): void {
  mirroredConfirmation = null;
  mirroredSave = null;
  pendingCloseSaves.clear();
  closeDecisionHeld = false;
  sentBlocked = false;
}

/** Saves every pending edit; true when all of them saved. */
async function savePendingEdits(): Promise<boolean> {
  const results = await Promise.all(
    [...pendingCloseSaves.values()].map((save) => save().catch(() => false)),
  );
  return results.every(Boolean);
}

const LATEST_EDITS_NOT_SAVED = "Your latest resume edits could not be saved";
const CLOSE_DESCRIPTION =
  "Save your changes before Nestor closes, or discard them.";

export function getJobFinderWindowCloseConfirmation(): JobFinderLeaveConfirmation | null {
  return mirroredConfirmation;
}

/**
 * Mirror the latest composed leave confirmation to the main process. Only a
 * blocked/not-blocked transition crosses IPC; main never receives draft or
 * editor content, just the boolean it needs to pause a native close. `save`
 * saves what the confirmation protects, for the close dialog's Save.
 */
export function applyJobFinderWindowCloseGuard(
  confirmation: JobFinderLeaveConfirmation | null,
  save: (() => Promise<boolean>) | null = null,
): void {
  mirroredConfirmation = confirmation;
  mirroredSave = confirmation ? save : null;
  syncCloseGuardState();
}

/**
 * The close dialog's Save: every pending edit, then what the mirrored
 * confirmation protects. True when everything saved. The close stays held
 * (and protected) throughout; a failed save leaves it parked and asking.
 */
async function saveEverythingBeforeClose(): Promise<boolean> {
  if (!(await savePendingEdits())) return false;
  const save = mirroredSave;
  if (mirroredConfirmation && !save) return false;
  return save ? await save().catch(() => false) : true;
}

/** What the close dialog lists; unsaved edits add their own line. */
function closeConfirmation(
  unsavedEdits: boolean,
): JobFinderLeaveConfirmation | null {
  const mirrored = getJobFinderWindowCloseConfirmation();
  return unsavedEdits
    ? {
        title: "Close Nestor?",
        description: CLOSE_DESCRIPTION,
        reasons: [...(mirrored?.reasons ?? []), LATEST_EDITS_NOT_SAVED],
      }
    : mirrored;
}

/**
 * At most one close decision is outstanding at a time. While another owned
 * overlay (route blocker, resume-studio action dialog, shell menus) holds the
 * LIFO stack, a blocked close request waits as `deferred` instead of stacking
 * a second branded dialog over an active one; the promotion effect re-runs
 * once the stack settles.
 */
type HeldCloseRequest =
  | { kind: "idle" }
  | { kind: "saving"; requestId: string }
  | {
      kind: "deferred";
      requestId: string;
      /** Edits whose save failed; promotion still asks about them. */
      unsavedEdits: boolean;
    }
  | {
      kind: "parked";
      requestId: string;
      confirmation: JobFinderLeaveConfirmation;
    };

type CloseDecision = "proceed" | "cancel";

function sendCloseResolution(
  requestId: string,
  decision: CloseDecision,
): void {
  try {
    void window.nestor.window
      .resolveCloseRequest({ requestId, decision })
      .catch(() => {
        // The native window may already be gone; the main-process watchdog
        // owns the outcome of an undeliverable resolution.
      });
  } catch {
    // Bridge unavailable (tests) — nothing to resolve against.
  }
}

export function JobFinderWindowCloseGuard() {
  const [held, setHeld] = useState<HeldCloseRequest>({ kind: "idle" });
  // Synchronous mirror of `held`: handlers fire before React commits, so
  // double clicks and racing requests must read the freshest state.
  const heldRef = useRef<HeldCloseRequest>(held);
  const transitionHeld = useCallback((next: HeldCloseRequest) => {
    heldRef.current = next;
    setHeld(next);
    closeDecisionHeld = next.kind !== "idle";
    // Holding protects at once; releasing waits until the resolution sent
    // right after this has reached main.
    if (closeDecisionHeld) syncCloseGuardState();
    else queueMicrotask(syncCloseGuardState);
  }, []);

  // Reactive signal from the shared LIFO overlay ownership stack.
  const overlaysOpen = useSyncExternalStore(
    subscribeToJobFinderOverlays,
    hasOpenJobFinderOverlays,
    hasOpenJobFinderOverlays,
  );

  useEffect(() => {
    let unsubscribe: (() => void) | null = null;
    // An unmounted guard must not decide, hold, or answer a close.
    let active = true;

    try {
      unsubscribe = window.nestor.window.onCloseRequest((request) => {
        if (heldRef.current.kind !== "idle") {
          // Main keeps one close request outstanding; a duplicate must never
          // overwrite the held decision or resolve twice.
          return;
        }

        // Answer from the latest mirrored guard state: clean sessions close
        // immediately; dirty ones wait for the dialog below.
        const decide = (unsavedEdits: boolean) => {
          const confirmation = closeConfirmation(unsavedEdits);

          if (!confirmation) {
            transitionHeld({ kind: "idle" });
            sendCloseResolution(request.requestId, "proceed");
            return;
          }

          transitionHeld(
            hasOpenJobFinderOverlays()
              ? {
                  kind: "deferred",
                  requestId: request.requestId,
                  unsavedEdits,
                }
              : {
                  kind: "parked",
                  requestId: request.requestId,
                  confirmation,
                },
          );
        };

        if (pendingCloseSaves.size === 0) {
          decide(false);
          return;
        }

        // Edits typed a moment ago save first; only a failed save asks.
        transitionHeld({ kind: "saving", requestId: request.requestId });
        void savePendingEdits().then((saved) => {
          if (active) decide(!saved);
        });
      });
    } catch {
      // Bridge unavailable (tests) — no native window can request a close.
    }

    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [transitionHeld]);

  useEffect(() => {
    if (held.kind !== "deferred" || overlaysOpen) {
      return;
    }

    // Re-evaluate after the active overlay settles: the racing decision may
    // have been saved while this request waited. Edits whose save failed
    // before the overlay still ask; nothing else reports them.
    const confirmation = closeConfirmation(held.unsavedEdits);

    if (!confirmation) {
      transitionHeld({ kind: "idle" });
      sendCloseResolution(held.requestId, "proceed");
      return;
    }

    transitionHeld({
      kind: "parked",
      requestId: held.requestId,
      confirmation,
    });
  }, [held, overlaysOpen, transitionHeld]);

  // Main holds a close only while a guard is here to answer it. Leaving
  // this page releases any unanswered handshake and the protection, so main
  // never waits on a responder that no longer exists.
  useEffect(() => {
    guardsMounted += 1;
    syncCloseGuardState();
    return () => {
      guardsMounted -= 1;
      const outstanding = heldRef.current;
      if (outstanding.kind !== "idle") {
        sendCloseResolution(outstanding.requestId, "cancel");
        closeDecisionHeld = false;
      }
      syncCloseGuardState();
    };
  }, []);

  const resolveParked = useCallback(
    (decision: CloseDecision) => {
      const outstanding = heldRef.current;

      if (outstanding.kind !== "parked") {
        return;
      }

      // Clearing before resolving keeps a second click, a late Escape, or a
      // duplicated request from resolving the same id twice.
      transitionHeld({ kind: "idle" });
      sendCloseResolution(outstanding.requestId, decision);
    },
    [transitionHeld],
  );

  if (held.kind !== "parked") {
    return null;
  }

  return (
    <JobFinderUnsavedChangesDialog
      confirmation={{
        title: "Close Nestor?",
        description: CLOSE_DESCRIPTION,
        reasons: held.confirmation.reasons,
      }}
      leaving="window"
      onLeaveWithoutSaving={() => resolveParked("proceed")}
      onSave={async () => {
        const saved = await saveEverythingBeforeClose();
        if (saved) resolveParked("proceed");
        return saved;
      }}
      onStay={() => resolveParked("cancel")}
    />
  );
}
