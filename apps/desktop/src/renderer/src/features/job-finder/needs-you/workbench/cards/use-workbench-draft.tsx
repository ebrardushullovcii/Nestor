import type { ProfileAnswerTarget, WorkbenchDraft } from "@nestor/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { describeError } from "../../task/task-answer-copy";

/** The card is keyed by task ID. Persist the text and its destination together
 * without confirming either. Save answer waits for outstanding edits. */
export function useWorkbenchDraft(
  id: number,
  initial?: WorkbenchDraft,
  taskIds?: number[],
) {
  const [value, setValue] = useState(initial?.answer ?? "");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(Boolean(initial?.answer));
  const revision = useRef(initial?.revision ?? 0);
  const edit = useRef<Omit<WorkbenchDraft, "revision"> | null>(null);
  const writing = useRef<Promise<void> | null>(null);
  const committing = useRef(false);
  const delay = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = useCallback(async () => {
    if (delay.current) clearTimeout(delay.current);
    delay.current = null;
    if (writing.current) return writing.current;
    if (!edit.current) return;
    const write = async () => {
      try {
        while (edit.current) {
          const pending = edit.current;
          const result = await window.nestor.needsYou.run("save_need_draft", {
            id,
            ...pending,
            revision: revision.current,
          });
          if (!result.saved)
            throw new Error(
              "This answer changed elsewhere. Reopen Needs you to review the latest draft.",
            );
          revision.current = result.revision;
          if (pending === edit.current) {
            edit.current = null;
            setSaved(!!pending.answer.trim());
            setError(null);
          }
        }
      } catch (reason) {
        setError(describeError(reason));
        throw reason;
      }
    };
    writing.current = write().finally(() => {
      writing.current = null;
    });
    return writing.current;
  }, [id]);
  const persist = useCallback(() => {
    void flush().catch(() => undefined);
  }, [flush]);
  useEffect(() => {
    window.addEventListener("pagehide", persist);
    return () => {
      window.removeEventListener("pagehide", persist);
      persist();
    };
  }, [persist]);

  function change(
    answer: string,
    remember: boolean,
    applicationIds: number[],
    profileTarget: ProfileAnswerTarget | null,
  ) {
    if (committing.current) return;
    setValue(answer);
    if (!answer && !value && !edit.current && !saved) return;
    edit.current = {
      answer,
      remember,
      workbench: {
        applicationIds,
        profileTarget,
        ...(taskIds ? { taskIds } : {}),
      },
    };
    setSaved(false);
    if (delay.current) clearTimeout(delay.current);
    delay.current = setTimeout(persist, 300);
  }

  async function commit(write: (revision: number) => Promise<boolean>) {
    if (committing.current) return;
    committing.current = true;
    setSaving(true);
    try {
      await flush();
      if (await write(revision.current)) {
        revision.current = 0;
        setValue("");
        setSaved(false);
        return true;
      }
    } catch (reason) {
      setError(describeError(reason));
    } finally {
      committing.current = false;
      setSaving(false);
    }
    return false;
  }

  const status = error ? (
    <p className="text-sm text-destructive" role="alert">
      Draft could not be saved. {error}{" "}
      <button className="underline" type="button" onClick={persist}>
        Retry
      </button>
    </p>
  ) : saved && value ? (
    <p
      className="text-(length:--text-small) text-foreground-soft"
      data-workbench-draft
    >
      Draft saved. Review and save your answer to continue.
    </p>
  ) : null;
  async function flushRevision() {
    await flush();
    return revision.current;
  }
  return {
    value,
    change,
    commit,
    persist,
    status,
    saving,
    flushRevision,
    saved: saved && !error && !!value,
  };
}
