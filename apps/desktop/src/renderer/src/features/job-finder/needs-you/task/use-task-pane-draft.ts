import type {
  CandidateAssetKind,
  NeedsYouDetails,
  WorkbenchDraft,
} from "@nestor/contracts";
import { changesApplicationStatus } from "@nestor/contracts";
import type { Dispatch, RefObject, SetStateAction } from "react";
import { useEffect, useId, useRef, useState } from "react";
import type { AnswerReceipt } from "../progress/answer-receipt";
import { describeError } from "./task-answer-copy";
import { useClearBrowserReconnectError } from "../browser-steps/use-companion-reconnect-clear";

export function useTaskPaneDraft({
  props,
  id,
}: {
  props: {
    id: number;
    forApplicationId?: number | null;
    pendingProgress?: boolean;
    onPrepared?: ((available: boolean) => void) | undefined;
    onEditing: (editing: boolean) => void;
    onResolved: (id: number, message: string, answer?: AnswerReceipt) => void;
    onMissing?: (id: number) => void;
    onPark?: (id: number, parked: boolean) => Promise<boolean>;
  };
  id: number;
}) {
  const onMissing = useRef(props.onMissing);
  onMissing.current = props.onPrepared ? undefined : props.onMissing;
  const [details, setDetails] = useState<NeedsYouDetails | null>(null);
  const [loaded, setLoaded] = useState(false);
  const rememberHint = useId();
  const [allSitesCountry, setAllSitesCountry] = useState<string | null>(null);
  const [draft, setDraft] = useState<WorkbenchDraft>({
    answer: "",
    remember: false,
    revision: 0,
  });
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // A stale browser-reconnect error clears once the pinned browser is back.
  useClearBrowserReconnectError(error, setError);
  useClearBrowserReconnectError(status, setStatus);
  const [fileKind, setFileKind] = useState<CandidateAssetKind>("other");
  const [roleId, setRoleId] = useState<number | null>(null);
  const latest = useRef(draft);
  const unsaved = useRef(false);
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saves = useRef(Promise.resolve());
  const live = useRef(true);
  const conflict = useRef(false);
  // The commit itself can notify this pane that its question has gone.
  // Keep the submitted draft visible while the next editor is prepared.
  const answering = useRef(false);
  const [answered, setAnswered] = useState(false);

  useEffect(() => {
    live.current = true;
    void window.nestor.needsYou
      .run("get_need", { id })
      .then((value) => {
        if (!live.current) return;
        if (!value) onMissing.current?.(id);
        setDetails(value);
        setFileKind(value?.task.askReason?.selectedDocument?.kind ?? "other");
        const restored = value?.draft ?? {
          answer: "",
          remember: false,
          revision: 0,
        };
        latest.current = restored;
        const savedIds = value?.draft?.workbench?.applicationIds;
        setRoleId(
          savedIds?.length === 1
            ? savedIds[0]!
            : (props.forApplicationId ??
                (value?.applications.length === 1
                  ? value.applications[0]!.id
                  : null)),
        );
        setDraft(restored);
        setLoaded(true);
      })
      .catch((reason) => {
        if (live.current) {
          setError(describeError(reason));
          setLoaded(true);
        }
      });
    return () => {
      live.current = false;
    };
  }, [id, props.forApplicationId]);

  // Access steps and a question's native format can change while it is open.
  // Refresh the question metadata, retaining the editor's own unsaved draft.
  const accessTask = details?.task.kind !== "question" && !!details;
  useEffect(() => {
    if (!loaded) return;
    let live = true;
    const unsubscribe = window.nestor.jobs.onChange((change) => {
      if (!changesApplicationStatus(change) || answering.current) return;
      void window.nestor.needsYou
        .run("get_need", { id })
        .then((value) => {
          if (live && !answering.current)
            setDetails((previous) =>
              !accessTask && previous && value
                ? {
                    ...previous,
                    task: value.task,
                    applications: value.applications,
                  }
                : value,
            );
        })
        .catch(() => undefined);
    });
    return () => {
      live = false;
      unsubscribe();
    };
  }, [id, accessTask, loaded]);
  return {
    details,
    setDetails,
    loaded,
    rememberHint,
    allSitesCountry,
    setAllSitesCountry,
    draft,
    setDraft,
    error,
    setError,
    status,
    setStatus,
    busy,
    setBusy,
    fileKind,
    setFileKind,
    roleId,
    setRoleId,
    latest,
    unsaved,
    pending,
    saves,
    live,
    conflict,
    answering,
    answered,
    setAnswered,
  };
}

export function useTaskDraftSaving({
  pending,
  saves,
  conflict,
  latest,
  id,
  unsaved,
  live,
  setError,
  setDraft,
  onEditing,
}: {
  pending: RefObject<NodeJS.Timeout | null>;
  saves: RefObject<Promise<void>>;
  conflict: RefObject<boolean>;
  latest: RefObject<WorkbenchDraft>;
  id: number;
  unsaved: RefObject<boolean>;
  live: RefObject<boolean>;
  setError: Dispatch<SetStateAction<string | null>>;
  setDraft: Dispatch<SetStateAction<WorkbenchDraft>>;
  onEditing: (editing: boolean) => void;
}) {
  function saveDraft() {
    if (pending.current) clearTimeout(pending.current);
    pending.current = null;
    const attempt = saves.current.then(async () => {
      if (conflict.current)
        throw new Error("Reopen this question to read the saved draft.");
      const value = latest.current;
      const result = await window.nestor.needsYou.run("save_need_draft", {
        id,
        ...value,
      });
      if (!result.saved) {
        conflict.current = true;
        throw new Error(
          "This answer changed in another window. Reopen the question to read the saved draft.",
        );
      }
      if (latest.current === value) unsaved.current = false;
      latest.current = { ...latest.current, revision: result.revision };
    });
    saves.current = attempt.catch((reason) => {
      if (live.current) setError(describeError(reason));
    });
    return attempt;
  }
  const saveRef = useRef(saveDraft);
  saveRef.current = saveDraft;
  useEffect(() => {
    const flush = () => {
      if (pending.current) void saveRef.current().catch(() => undefined);
    };
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, []);

  function edit(value: Partial<WorkbenchDraft>) {
    unsaved.current = true;
    latest.current = { ...latest.current, ...value };
    setDraft(latest.current);
    onEditing(true);
    if (pending.current) clearTimeout(pending.current);
    pending.current = setTimeout(
      () => void saveDraft().catch(() => undefined),
      350,
    );
  }
  return { saveDraft, edit };
}
