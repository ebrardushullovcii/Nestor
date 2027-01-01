import { HintTip } from "@renderer/components/ui/tooltip";

import { useEffect, useRef, useState } from "react";
import {
  type AiApplyingBehavior,
  type CoverLetterPreference,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Field, FieldLabel } from "@renderer/components/ui/field";
import { Input } from "@renderer/components/ui/input";

import type { useAiBehaviorSliceSave } from "../ai/settings-ai-behavior-draft";

const WEEKLY_EMPLOYER_LIMIT_MIN = 1;
const WEEKLY_EMPLOYER_LIMIT_MAX = 100;
const WEEKLY_EMPLOYER_LIMIT_ERROR =
  "Enter a whole number between 1 and 100, or leave blank for Unlimited.";

function parseWeeklyEmployerLimit(
  raw: string,
): { ok: true; value: number | null } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };
  if (!/^\d+$/u.test(trimmed)) {
    return { ok: false, error: WEEKLY_EMPLOYER_LIMIT_ERROR };
  }
  const parsed = Number(trimmed);
  if (
    !Number.isSafeInteger(parsed) ||
    parsed < WEEKLY_EMPLOYER_LIMIT_MIN ||
    parsed > WEEKLY_EMPLOYER_LIMIT_MAX
  ) {
    return { ok: false, error: WEEKLY_EMPLOYER_LIMIT_ERROR };
  }
  return { ok: true, value: parsed };
}

function formatWeeklyEmployerLimit(value: number | null): string {
  return value === null ? "" : String(value);
}

export type ApplyingWritingSlice = {
  applying: AiApplyingBehavior;
  coverLetter: CoverLetterPreference;
};
type ApplyingSave = ReturnType<
  typeof useAiBehaviorSliceSave<ApplyingWritingSlice>
>;

export function useEmployerPacingDraft(initialLimit: number | null) {
  const [pacingInput, setPacingInput] = useState<{
    text: string;
    error: string | null;
  }>(() => ({
    text: formatWeeklyEmployerLimit(initialLimit),
    error: null,
  }));
  const revertingInvalidPacingRef = useRef(false);
  return { pacingInput, setPacingInput, revertingInvalidPacingRef };
}

export function useEmployerPacingField({
  draftLimit,
  pacingDraft,
  editApplying,
  cancelPendingTextSave,
  sendTypedText,
}: {
  draftLimit: number | null;
  pacingDraft: ReturnType<typeof useEmployerPacingDraft>;
  editApplying: (
    next: (current: AiApplyingBehavior) => Partial<AiApplyingBehavior>,
    when?: "now" | "after_typing",
  ) => void;
  cancelPendingTextSave: ApplyingSave["cancelPendingTextSave"];
  sendTypedText: ApplyingSave["sendTypedText"];
}) {
  const { pacingInput, setPacingInput, revertingInvalidPacingRef } =
    pacingDraft;
  const prevDraftLimitRef = useRef(draftLimit);
  useEffect(() => {
    if (draftLimit === prevDraftLimitRef.current) return;
    prevDraftLimitRef.current = draftLimit;
    if (revertingInvalidPacingRef.current) {
      revertingInvalidPacingRef.current = false;
      return;
    }
    setPacingInput((current) => {
      const parsed = parseWeeklyEmployerLimit(current.text);
      if (parsed.ok && parsed.value === draftLimit && !current.error) {
        return current;
      }
      return {
        text: formatWeeklyEmployerLimit(draftLimit),
        error: null,
      };
    });
  }, [draftLimit]);

  function blur() {
    if (pacingInput.error) return;
    const parsed = parseWeeklyEmployerLimit(pacingInput.text);
    if (parsed.ok) {
      const normalized = formatWeeklyEmployerLimit(parsed.value);
      if (normalized !== pacingInput.text) {
        setPacingInput({ text: normalized, error: null });
      }
      void sendTypedText();
    }
  }
  function change(raw: string) {
    const parsed = parseWeeklyEmployerLimit(raw);
    if (parsed.ok) {
      setPacingInput({ text: raw, error: null });
      editApplying(
        () => ({ maxApplicationsPerEmployerPerWeek: parsed.value }),
        "after_typing",
      );
      return;
    }
    setPacingInput({ text: raw, error: parsed.error });
    cancelPendingTextSave((current, committed) => {
      if (
        current.applying.maxApplicationsPerEmployerPerWeek ===
        committed.applying.maxApplicationsPerEmployerPerWeek
      ) {
        return current;
      }
      revertingInvalidPacingRef.current = true;
      return {
        ...current,
        applying: {
          ...current.applying,
          maxApplicationsPerEmployerPerWeek:
            committed.applying.maxApplicationsPerEmployerPerWeek,
        },
      };
    });
  }
  function setLimit(value: number | null) {
    setPacingInput({ text: formatWeeklyEmployerLimit(value), error: null });
    editApplying(() => ({ maxApplicationsPerEmployerPerWeek: value }));
  }
  return { pacingInput, draftLimit, blur, change, setLimit };
}

export function SettingsEmployerPacing({
  field,
  ids,
}: {
  field: ReturnType<typeof useEmployerPacingField>;
  ids: { pacingId: string; pacingHelpId: string; pacingErrorId: string };
}) {
  const { pacingId, pacingHelpId, pacingErrorId } = ids;
  const { pacingInput, draftLimit, blur, change, setLimit } = field;
  return (
    <Field data-testid="settings-employer-pacing">
      <FieldLabel htmlFor={pacingId}>
        Max applications per employer (7 days)
      </FieldLabel>
      <div className="flex flex-wrap items-center gap-2">
        <HintTip content="Batch Apply (Apply to all and Daily run) sends at most this many applications to one employer in any 7 days. Individual Apply is never blocked. Blank means no limit.">
          <Input
            aria-describedby={
              pacingInput.error
                ? `${pacingErrorId} ${pacingHelpId}`
                : pacingHelpId
            }
            aria-invalid={Boolean(pacingInput.error)}
            className="w-36"
            id={pacingId}
            inputMode="numeric"
            onBlur={blur}
            onChange={(event) => change(event.target.value)}
            placeholder="Unlimited"
            type="text"
            value={pacingInput.text}
          />
        </HintTip>
        {draftLimit !== null || Boolean(pacingInput.error) ? (
          <Button
            onClick={() => setLimit(null)}
            size="field"
            type="button"
            variant="soft"
          >
            Unlimited
          </Button>
        ) : (
          <Button
            onClick={() => setLimit(3)}
            size="field"
            type="button"
            variant="soft"
          >
            Use default (3)
          </Button>
        )}
      </div>
      {pacingInput.error ? (
        <p
          className="text-(length:--text-small) leading-5 text-destructive"
          data-testid="settings-employer-pacing-error"
          id={pacingErrorId}
          role="alert"
        >
          {pacingInput.error}
        </p>
      ) : null}
      <p
        className="text-(length:--text-small) leading-5 text-muted-foreground"
        id={pacingHelpId}
      >
        Limits how many applications Apply queues or sends to the same employer
        in a rolling 7-day window (1–100). Leave blank or choose Unlimited for
        no limit.
      </p>
    </Field>
  );
}
