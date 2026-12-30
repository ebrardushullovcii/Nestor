import type { PatchProfileInput } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { useToast } from "@renderer/components/ui/toast";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { ProfileSectionHeader } from "../../shared/profile-section-header";
import { EmployerAnswersSection, useEmployerAnswers } from "./employer-answers";
import { ProfileApplicationFacts } from "./profile-application-facts";
import { ProfileSavedAnswers } from "./profile-saved-answers";
import { ProfileStandingFacts } from "./profile-standing-facts";
import { describeError } from "../task/task-answer-copy";
import {
  PAGE,
  STANDING,
  useProfileFacts,
  useSavedAnswers,
} from "./use-profile-answers";
import { runTriage, useUndoableAction } from "../workbench/use-triage";

/** The full saved-answer manager (bulk forget, add), in Needs you's list. */
const SAVED_ANSWERS_ROUTE = `/job-finder/actions?view=list&needs=${encodeURIComponent(JSON.stringify({ tab: "saved" }))}`;

/** Every answer kept to one site that matches the filter, past any page. */
async function siteScopedIds(text: string): Promise<number[]> {
  const ids: number[] = [];
  let after = 0;
  for (;;) {
    const page = await window.nestor.needsYou.run("list_form_answers", {
      text,
      after,
      limit: PAGE,
      siteScoped: true,
    });
    ids.push(...page.rows.map((row) => row.id));
    if (page.nextCursor === null) return ids;
    after = page.nextCursor;
  }
}

/**
 * Profile › Answers: the facts every application form reuses. What the
 * person answers in Needs you for every site lands here, and a site-only
 * answer can be used everywhere in one click (with Undo).
 */
export function ProfileAnswersTab() {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const facts = useProfileFacts();
  const [text, setText] = useState("");
  const saved = useSavedAnswers(text);
  const employer = useEmployerAnswers(text);
  const undoable = useUndoableAction(saved.refresh);
  const [openId, setOpenId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [newFact, setNewFact] = useState("");

  const patch = async (input: PatchProfileInput): Promise<boolean> => {
    try {
      await window.nestor.jobs.run("patch_profile", input);
      await facts.refresh();
      showToast({ title: "Saved to Profile.", tone: "success" });
      return true;
    } catch (reason) {
      showToast({ title: describeError(reason), tone: "warning" });
      return false;
    }
  };
  const fields = facts.overview?.fields;
  const standing = facts.overview?.lists[STANDING] ?? [];
  const promote = (ids: number[] | "all") => {
    setBusy(true);
    void undoable(
      async () =>
        runTriage("promote_form_answers", {
          ids: ids === "all" ? await siteScopedIds(text) : ids,
        }),
      (result) =>
        `Using ${result.promoted === 1 ? "this answer" : `${result.promoted.toLocaleString()} answers`} on every site.${result.queued ? ` ${result.queued.toLocaleString()} ${result.queued === 1 ? "application queued" : "applications queued"}.` : ""}`,
    ).finally(() => setBusy(false));
  };

  return (
    <div className="grid gap-8" data-profile-answers>
      <ProfileSectionHeader
        action={
          <Button
            onClick={() => void navigate(SAVED_ANSWERS_ROUTE)}
            size="sm"
            variant="soft"
          >
            Manage all saved answers
          </Button>
        }
        description="Answered once, used on every application form. Answers you give in Needs you for every site land here."
        title="Answers"
      />

      <ProfileApplicationFacts facts={facts} fields={fields} patch={patch} />

      <ProfileStandingFacts
        standing={standing}
        patch={patch}
        newFact={newFact}
        fields={fields}
        setNewFact={setNewFact}
      />

      <ProfileSavedAnswers
        saved={saved}
        busy={busy}
        promote={promote}
        setText={setText}
        text={text}
        employer={employer}
        openId={openId}
        setOpenId={setOpenId}
        showToast={showToast}
      />

      <EmployerAnswersSection answers={employer} filtered={!!text} />
    </div>
  );
}
