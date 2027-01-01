import {
  ELIGIBILITY_CONFLICT_ALWAYS_APPLY_ANSWER,
  ELIGIBILITY_CONFLICT_SKIP_ANSWER,
} from "@nestor/contracts";
import { createPreferencesStore } from "../../../profile/preferences-store";
import { invalidateEmployerFits } from "../../../fit/employer-fits";
import { waitsOnItem } from "../../cards/card-queries";
import type {
  GroupAnswerContext,
  GroupAnswerRun,
} from "./group-answer-context";
export function answerEligibilityGroup(
  context: Pick<
    GroupAnswerContext,
    "openLinks" | "deps" | "sql" | "store" | "eligibilityChoices"
  >,
  run: GroupAnswerRun,
) {
  const { openLinks, deps, sql, store, eligibilityChoices } = context;
  const { lead, value, entry, answer, batch, result } = run;
  const live = openLinks([lead.id]).filter(waitsOnItem);
  const waitingIds = [...new Set(live.map((link) => link.application_id))];
  const primaryAppId = value.applicationIds?.[0] ?? waitingIds[0];
  if (!primaryAppId || !waitingIds.includes(primaryAppId)) {
    throw new Error("This application is no longer waiting for confirmation.");
  }
  entry.capture("applications", { id: primaryAppId });
  entry.capture("needs_you", { id: lead.id });
  entry.capture("needs_you_drafts", { task_id: lead.id });
  if (answer === ELIGIBILITY_CONFLICT_SKIP_ANSWER) {
    const now = Date.now();
    const appMeta = sql(
      `SELECT j.company FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.id = ?`,
    ).get(primaryAppId) as { company: string } | undefined;
    const requirement =
      deps.toTask(lead).askReason?.eligibilityConflict?.requirement;
    const skipDetail = [
      "You skipped this job. Nestor didn’t send an application.",
      ...(requirement ? [requirement] : []),
    ].join(" ");
    entry.captureWhere("application_needs_you", "application_id = ?", [
      primaryAppId,
    ]);
    sql(
      `UPDATE applications
             SET state = 'stopped', disposition = 'skipped', error = ?,
                 updated_at = ?, answer_recheck_at = NULL
             WHERE id = ? AND state = 'needs_you'`,
    ).run(skipDetail, now, primaryAppId);
    sql("DELETE FROM application_needs_you WHERE application_id = ?").run(
      primaryAppId,
    );
    sql("UPDATE needs_you SET resolved_at = ?, answer = ? WHERE id = ?").run(
      now,
      answer,
      lead.id,
    );
    sql("DELETE FROM needs_you_drafts WHERE task_id = ?").run(lead.id);
    if (appMeta?.company) invalidateEmployerFits(store, appMeta.company);
    run.resolved = 1;
    deps.changed();
    return {
      ...result(),
      undoId: batch ? null : entry.finish("eligibility_confirm"),
    };
  }

  if (answer === ELIGIBILITY_CONFLICT_ALWAYS_APPLY_ANSWER) {
    // Use the set displayed on the button. A later arrival must not
    // silently enlarge it, and work already handled stays handled.
    const displayed = value.applicationIds && new Set(value.applicationIds);
    const picks = eligibilityChoices()(lead.id).filter(
      (row) => !displayed || displayed.has(row.applicationId),
    );
    if (!picks.some((row) => row.applicationId === primaryAppId)) {
      throw new Error(
        "This application is no longer waiting for confirmation.",
      );
    }
    const hasSettingsRow = Boolean(
      sql("SELECT 1 FROM profile_settings WHERE id = 1").get(),
    );
    if (!hasSettingsRow) {
      // Seed full new-profile defaults (including browserPermissions,
      // salaryDisclosure and defaultPreApprovedDeclarations) before
      // patching eligibilityConflictBehavior so an initial store never
      // ends up with NULL columns or an empty declarations list.
      createPreferencesStore(store);
    }
    entry.capture("profile_settings", { id: 1 });
    sql(
      `UPDATE profile_settings
             SET ai_behavior_applying_eligibility_conflict_behavior = 'always_apply'
             WHERE id = 1`,
    ).run();
    for (const pick of picks) {
      const task = pick.taskId === lead.id ? lead : deps.get(pick.taskId);
      if (!task) continue;
      entry.capture("applications", { id: pick.applicationId });
      entry.capture("needs_you", { id: pick.taskId });
      entry.capture("needs_you_drafts", { task_id: pick.taskId });
      sql(
        "UPDATE applications SET eligibility_conflict_confirmed = 1 WHERE id = ?",
      ).run(pick.applicationId);
      run.queued += deps.resolve(task, answer);
      run.resolved++;
    }
    store.notify({
      cause: "settings",
      stages: [],
      ids: [],
      searchId: null,
    });
    deps.changed();
    return {
      ...result(),
      undoId: batch ? null : entry.finish("eligibility_confirm"),
    };
  }

  // Apply anyway (this job): belongs strictly to this application.
  sql(
    "UPDATE applications SET eligibility_conflict_confirmed = 1 WHERE id = ?",
  ).run(primaryAppId);
  run.queued += deps.resolve(lead, answer);
  run.resolved = 1;
  deps.changed();
  return {
    ...result(),
    undoId: batch ? null : entry.finish("eligibility_confirm"),
  };
}
