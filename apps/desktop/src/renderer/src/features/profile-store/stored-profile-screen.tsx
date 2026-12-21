import { useEffect, useMemo, useState, useRef, useCallback } from "react";
import { FormSectionsSkeleton } from "@renderer/features/job-finder/components/route-skeleton";
import {
  Navigate,
  useLocation,
  useNavigate,
  useSearchParams,
} from "react-router-dom";
import {
  type JobSite,
  type JobSitePage,
  type ProfileRecord,
  type ProfileRecordCollection,
  type CandidateProfile,
  type JobSearchPreferences,
  type ProfileEditBatch,
} from "@nestor/contracts";
import { ProfileScreen } from "@renderer/features/job-finder/screens/profile-screen";
import { Input } from "@renderer/components/ui/input";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { LockedScreenLayout } from "@renderer/features/job-finder/components/locked-screen-layout";
import { PageHeaderStack } from "@renderer/features/job-finder/components/page-header";
import { siteSetupNeedsAttention } from "@renderer/features/job-finder/components/profile/profile-site-account-card";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { ListReadError } from "@renderer/features/job-lists";
import { ScreenReadWarning } from "./screen-read-warning";
import { useStoredSettings } from "./use-stored-settings";
import {
  useStoredProfile,
  useProfileRecordPage,
  useProfileExperienceRecords,
  useProfileProjectChoices,
} from "./use-stored-profile";
import { formatProofBankExperienceOptions } from "@renderer/features/job-finder/lib/profile-editor";
import { editorProfile, profileEdits } from "./profile-edits";
import { RecoveredProfileDraft } from "./recovered-profile-draft";
import { getDefaultProfileRoute } from "@renderer/features/job-finder/lib/job-finder-utils";
import {
  describeBulkSiteCheck,
  useProfileWorkflow,
  type BulkSiteCheckTarget,
} from "./use-profile-workflow";
import { ProfileLeaveGuard } from "./profile-leave-guard";
import { resumeGuidedSetup } from "./guided-setup";

const IMPORT_GUARD =
  "Save this step before importing or refreshing from a resume.";

interface EnabledSitesSummary {
  loading: boolean;
  total: number;
  unguided: readonly BulkSiteCheckTarget[];
  blocked: readonly Pick<JobSite, "id" | "label" | "health">[];
  unreachable: readonly Pick<JobSite, "id" | "label" | "health">[];
}

const EMPTY_ENABLED_SITES: EnabledSitesSummary = {
  loading: false,
  total: 0,
  unguided: [],
  blocked: [],
  unreachable: [],
};

/** Reads all enabled job sites (paged) while Profile › Job sites is open. */
function useEnabledSitesSummary(active: boolean): EnabledSitesSummary {
  const [summary, setSummary] =
    useState<EnabledSitesSummary>(EMPTY_ENABLED_SITES);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!active) return undefined;
    let live = true;
    setSummary((current) => ({ ...current, loading: true }));
    void (async () => {
      try {
        const rows: JobSite[] = [];
        let cursor: string | null = null;
        for (;;) {
          const page: JobSitePage = await window.nestor.jobs.run("list_sites", {
            text: "",
            filter: "enabled",
            limit: 100,
            cursor,
          });
          rows.push(...page.rows);
          if (!page.nextCursor || page.rows.length === 0) break;
          cursor = page.nextCursor;
        }
        if (!live) return;
        const enabled = rows.filter((site) => site.enabled);
        const unguided = enabled
          .filter((site) => site.instructionStatus !== "validated")
          .map((site) => ({ id: String(site.id), label: site.label }));
        // A site search can't use and a site whose account setup waits on
        // something both need attention, as their list rows say.
        const blocked = enabled
          .filter(
            (site) =>
              site.health === "blocked" ||
              site.health === "needs_sign_in" ||
              site.health === "failed" ||
              siteSetupNeedsAttention(site.siteProfile, site),
          )
          .map((site) => ({
            id: site.id,
            label: site.label,
            health: site.health,
          }));
        const unreachable = blocked.filter((site) => site.health === "failed");
        setSummary({
          loading: false,
          total: enabled.length,
          unguided,
          blocked,
          unreachable,
        });
      } catch {
        if (live) setSummary((current) => ({ ...current, loading: false }));
      }
    })();
    return () => {
      live = false;
    };
  }, [active, revision]);

  useEffect(() => {
    if (!active) return undefined;
    return window.nestor.jobs.onChange((change) => {
      if (
        change.cause === "sites" ||
        change.cause === "profile" ||
        change.cause === "profile_activity"
      ) {
        setRevision((value) => value + 1);
      }
    });
  }, [active]);

  return summary;
}

/** Reads are local to Profile; autosave commits only edited rows and fields. */
export function StoredProfileScreen() {
  const store = useStoredProfile(),
    settings = useStoredSettings(),
    [dirty, setDirty] = useState(false),
    [saved, setSaved] = useState<{
      upsert: ProfileRecord[];
      remove: { collection: ProfileRecordCollection; id: string }[];
    }>({ upsert: [], remove: [] }),
    [blockLeave, setBlockLeave] = useState(false),
    [params] = useSearchParams(),
    section = params.get("section") ?? "basics";
  const workflow = useProfileWorkflow({
      siteInstructions: section === "sources",
    }),
    setMessage = workflow.setMessage;
  const enabledSites = useEnabledSitesSummary(section === "sources");
  const navigate = useNavigate();
  const location = useLocation();
  const ownWrites = useRef(
    new Map<string, { before: unknown; after: unknown }>(),
  );
  // Once edits have landed and the form is clean, drop earlier own-write
  // expectations so a later conflicting edit is never silently masked.
  useEffect(() => {
    if (!dirty && !store.saving) ownWrites.current.clear();
  }, [dirty, store.saving]);
  const experiences = useProfileRecordPage(
      "experiences",
      section === "experience",
    ),
    education = useProfileRecordPage("education", section === "background"),
    certifications = useProfileRecordPage(
      "certifications",
      section === "background",
    ),
    links = useProfileRecordPage("links", section === "background"),
    projects = useProfileRecordPage("projects", section === "background"),
    languages = useProfileRecordPage(
      "spokenLanguages",
      section === "background",
    ),
    proof = useProfileRecordPage("proofBank", section === "background");
  const loadedExperienceRecords = useProfileExperienceRecords(
    section === "background",
  );
  const loadedProjectChoices = useProfileProjectChoices(
    section === "background",
  );
  const experienceOptions = useMemo(() => {
    const byId = new Map(
      loadedExperienceRecords.map((record) => [record.id, record]),
    );
    for (const row of saved.upsert) {
      if (row.collection !== "experiences") continue;
      if (row.record.isDraft) {
        byId.delete(row.record.id);
        continue;
      }
      byId.set(row.record.id, row.record);
    }
    for (const row of saved.remove) {
      if (row.collection === "experiences") byId.delete(row.id);
    }
    return formatProofBankExperienceOptions([...byId.values()]);
  }, [loadedExperienceRecords, saved]);
  const projectOptions = useMemo(() => {
    const byId = new Map(
      loadedProjectChoices.map((choice) => [choice.value, choice]),
    );
    for (const row of saved.upsert) {
      if (row.collection !== "projects") continue;
      const label = row.record.name.trim() || row.record.id;
      byId.set(row.record.id, { value: row.record.id, label });
    }
    for (const row of saved.remove) {
      if (row.collection === "projects") byId.delete(row.id);
    }
    return [...byId.values()];
  }, [loadedProjectChoices, saved]);
  const onDirtyChange = useCallback(
    (value: boolean, blockNavigation = false) => {
      setDirty(value);
      setBlockLeave(value && blockNavigation);
    },
    [],
  );
  const onDraftEdited = useCallback(() => {
    setMessage(null);
  }, [setMessage]);
  const leaveSave = useRef<(() => Promise<boolean>) | null>(null);
  const onLeaveSaveChange = useCallback(
    (save: (() => Promise<boolean>) | null) => {
      leaveSave.current = save;
    },
    [],
  );
  const saveBeforeLeaving = useCallback(
    () => leaveSave.current?.() ?? Promise.resolve(false),
    [],
  );
  const leaveDiscard = useRef<(() => void) | null>(null);
  const onLeaveDiscardChange = useCallback((discard: (() => void) | null) => {
    leaveDiscard.current = discard;
  }, []);
  const discardBeforeLeaving = useCallback(() => {
    leaveDiscard.current?.();
  }, []);
  const runAfterPendingEdits = async (runAction: () => Promise<unknown>) => {
    if (blockLeave) {
      setMessage(IMPORT_GUARD);
      return;
    }
    if (dirty || store.saving) {
      const ok = await saveBeforeLeaving();
      if (!ok) {
        setMessage(IMPORT_GUARD);
        return;
      }
    }
    await runAction();
  };
  function changePage(collection: ProfileRecordCollection, change: () => void) {
    setSaved((previous) => ({
      upsert: previous.upsert.filter((row) => row.collection !== collection),
      remove: previous.remove.filter((row) => row.collection !== collection),
    }));
    change();
  }
  const baseRecords = useMemo(
    () => ({
      experiences: experiences.rows,
      education: education.rows,
      certifications: certifications.rows,
      links: links.rows,
      projects: projects.rows,
      spokenLanguages: languages.rows,
      proofBank: proof.rows,
    }),
    [
      experiences.rows,
      education.rows,
      certifications.rows,
      links.rows,
      projects.rows,
      languages.rows,
      proof.rows,
    ],
  );
  const records = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(baseRecords).map(([kind, rows]) => {
          const byId = new Map(rows.map((row) => [row.record.id, row]));
          for (const row of saved.upsert)
            if (row.collection === kind) byId.set(row.record.id, row);
          for (const row of saved.remove)
            if (row.collection === kind) byId.delete(row.id);
          return [kind, [...byId.values()]];
        }),
      ) as typeof baseRecords,
    [baseRecords, saved],
  );
  const profile = useMemo(
    () => (store.overview ? editorProfile(store.overview, records) : null),
    [store.overview, records],
  );
  const keptDraft = useRef<{ key: string; id: string } | null>(null);
  const same = (a: unknown, b: unknown) =>
    JSON.stringify(a) === JSON.stringify(b);
  function prepareEdits(
    nextProfile: CandidateProfile,
    nextGoals: JobSearchPreferences,
    baseline?: { profile: CandidateProfile; goals: JobSearchPreferences },
  ) {
    const patch = profileEdits({
      overview: store.overview!,
      records,
      goals: store.goals!,
      nextProfile,
      nextGoals,
      ...(baseline
        ? { beforeProfile: baseline.profile, beforeGoals: baseline.goals }
        : {}),
    });
    for (const [scope, values] of [
      ["profile", patch.profile],
      ["goals", patch.goals],
    ] as const) {
      for (const [kind, expected] of [
        ["fields", values?.expected],
        ["lists", values?.expectedLists],
      ] as const) {
        if (!expected) continue;
        for (const key of Object.keys(expected)) {
          const previous = ownWrites.current.get(`${scope}.${kind}.${key}`);
          if (
            previous &&
            same((expected as Record<string, unknown>)[key], previous.before)
          )
            Object.assign(expected, { [key]: previous.after });
        }
      }
    }
    for (const row of patch.expectedRecords) {
      const previous = ownWrites.current.get(
        `record.${row.collection}.${row.id}`,
      );
      if (previous && same(row.value, previous.before))
        row.value = previous.after as typeof row.value;
    }
    if (patch.expectedWorkPermissions !== undefined) {
      const previous = ownWrites.current.get("profile.workPermissions");
      if (previous && same(patch.expectedWorkPermissions, previous.before))
        patch.expectedWorkPermissions =
          previous.after as typeof patch.expectedWorkPermissions;
    }
    return patch;
  }
  function draftFor(patch: ProfileEditBatch) {
    const key = JSON.stringify(patch);
    if (keptDraft.current?.key !== key)
      keptDraft.current = { key, id: crypto.randomUUID() };
    return { id: keptDraft.current.id, edits: patch };
  }
  const setupState = workflow.state?.profileSetupState;
  if (
    setupState &&
    getDefaultProfileRoute(setupState, {
      forceFullProfile:
        params.has("section") ||
        params.has("focus") ||
        (location.state as { forceFullProfile?: boolean } | null)
          ?.forceFullProfile === true,
    }) !== "/job-finder/profile"
  )
    return <Navigate replace to="/job-finder/profile/setup" />;
  if (!profile || !store.goals || !store.overview || !workflow.state)
    return (
      <LockedScreenLayout
        topContent={
          <PageHeaderStack
            title="Profile"
            description="Everything Job Finder knows about you. Edit any field or ask the assistant."
          />
        }
      >
        {(store.error ?? workflow.error) ? (
          <div className="grid place-items-center p-10">
            <ListReadError
              error={store.error ?? workflow.error ?? ""}
              kept={null}
              onRetry={() => {
                void store.refresh();
                void workflow.refresh();
              }}
              what="Your profile"
            />
          </div>
        ) : (
          <>
            <p className="sr-only" role="status">
              Loading your profile…
            </p>
            <FormSectionsSkeleton tabs={6} />
          </>
        )}
      </LockedScreenLayout>
    );
  const importPending =
    workflow.isPending("import") || workflow.state.resumeImportActive;
  const pages =
    section === "experience"
      ? [{ name: "Work history", page: experiences }]
      : section === "background"
        ? [
            { name: "Education", page: education },
            { name: "Certifications", page: certifications },
            { name: "Links", page: links },
            { name: "Projects", page: projects },
            { name: "Languages", page: languages },
            { name: "Proof", page: proof },
          ]
        : [];
  const bulkCheck = workflow.bulkSiteCheck;
  const blockedNames = enabledSites.blocked
    .slice(0, 3)
    .map((site) => site.label)
    .join(", ");
  const blockedMore =
    enabledSites.blocked.length > 3
      ? ` +${enabledSites.blocked.length - 3} more`
      : "";
  const unreachableNames = enabledSites.unreachable
    .slice(0, 3)
    .map((site) => site.label)
    .join(", ");
  const unreachableMore =
    enabledSites.unreachable.length > 3
      ? ` +${enabledSites.unreachable.length - 3} more`
      : "";
  const widespreadSiteOutage =
    enabledSites.total >= 10 &&
    enabledSites.unreachable.length / enabledSites.total >= 0.8;
  const bulkCheckTargets: readonly BulkSiteCheckTarget[] =
    enabledSites.unguided.length > 0
      ? enabledSites.unguided
      : widespreadSiteOutage
        ? enabledSites.unreachable.map((site) => ({
            id: String(site.id),
            label: site.label,
          }))
        : [];
  const bulkCheckActionLabel =
    enabledSites.unguided.length > 0
      ? `Check ${enabledSites.unguided.length} ${enabledSites.unguided.length === 1 ? "site" : "sites"}`
      : widespreadSiteOutage && enabledSites.unreachable.length > 0
        ? `Retry ${enabledSites.unreachable.length} ${enabledSites.unreachable.length === 1 ? "site" : "sites"}`
        : "All sites verified";
  const bulkCheckActionHint =
    enabledSites.unguided.length > 0
      ? widespreadSiteOutage
        ? `Verify search rules on ${enabledSites.unguided.length} enabled ${enabledSites.unguided.length === 1 ? "site" : "sites"} once your connection is back.`
        : "Verify search rules on enabled sites that don't have saved rules yet."
      : widespreadSiteOutage && enabledSites.unreachable.length > 0
        ? `Re-check ${enabledSites.unreachable.length} unreachable ${enabledSites.unreachable.length === 1 ? "site" : "sites"} once your connection is back.`
        : "All enabled sites already have verified search rules.";
  const otherAttentionCount = Math.max(
    0,
    enabledSites.blocked.length - enabledSites.unreachable.length,
  );
  const widespreadOutageHint = [
    `${enabledSites.unreachable.length} of ${enabledSites.total} enabled sites couldn't be reached (${unreachableNames}${unreachableMore}).`,
    otherAttentionCount > 0
      ? `${otherAttentionCount} other enabled ${otherAttentionCount === 1 ? "site needs" : "sites need"} sign-in or setup.`
      : null,
    enabledSites.unguided.length > 0
      ? `${enabledSites.unguided.length} enabled ${enabledSites.unguided.length === 1 ? "site needs" : "sites need"} search rules verified.`
      : "All enabled sites already have saved search rules.",
    "Use the Site filter below to view Needs attention or Unchecked sites.",
  ]
    .filter(Boolean)
    .join(" ");
  const bulkSiteCheckBar =
    section === "sources" && (enabledSites.total > 0 || bulkCheck) ? (
      <section
        aria-label="Bulk site check"
        className="mb-2.5 grid gap-1.5 rounded-(--radius-panel) border border-(--surface-panel-border) bg-(--surface-panel) px-3 py-1.5 text-(length:--text-small)"
        data-bulk-site-check
      >
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-foreground">
            {widespreadSiteOutage ? (
              <>
                <HintTip content={widespreadOutageHint}>
                  <span
                    className="inline-flex min-w-0 items-center gap-1.5 text-foreground"
                    tabIndex={0}
                  >
                    <span
                      aria-hidden="true"
                      className="size-1.5 shrink-0 rounded-full bg-(--warning-text)"
                    />
                    <span className="min-w-0 tabular-nums">
                      {`Couldn't reach ${enabledSites.unreachable.length} of ${enabledSites.total} sites — check your connection`}
                    </span>
                  </span>
                </HintTip>
                {enabledSites.unguided.length > 0 ? (
                  <>
                    <span aria-hidden="true" className="text-foreground-muted">
                      ·
                    </span>
                    <HintTip
                      content={`Enabled sites without verified search rules yet (${enabledSites.unguided.length} of ${enabledSites.total}). Click to filter to these ${enabledSites.unguided.length}.`}
                    >
                      <button
                        className="inline-flex min-h-6 max-w-full items-center truncate rounded-(--radius-small) text-foreground-soft underline decoration-foreground-muted/60 underline-offset-2 transition-colors hover:text-foreground hover:decoration-foreground focus-ring"
                        data-filter-unchecked-sites
                        onClick={() =>
                          void navigate(
                            "/job-finder/profile?section=sources&show=unchecked",
                          )
                        }
                        type="button"
                      >
                        {`${enabledSites.unguided.length} ${enabledSites.unguided.length === 1 ? "needs" : "need"} search rules verified`}
                      </button>
                    </HintTip>
                  </>
                ) : null}
              </>
            ) : (
              <>
                {enabledSites.unguided.length > 0 ? (
                  <>
                    {enabledSites.total > enabledSites.unguided.length ? (
                      <>
                        <span className="shrink-0 text-foreground-soft tabular-nums">
                          {`${enabledSites.total - enabledSites.unguided.length} verified`}
                        </span>
                        <span aria-hidden="true" className="text-foreground-muted">
                          ·
                        </span>
                      </>
                    ) : null}
                    <HintTip
                      content={`Enabled sites without verified search rules yet (${enabledSites.unguided.length} of ${enabledSites.total}). Rows showing Verified already have saved rules and aren't in this count. Click to filter to these ${enabledSites.unguided.length}.`}
                    >
                      <button
                        className="inline-flex min-h-6 max-w-full items-center truncate rounded-(--radius-small) text-foreground underline decoration-foreground-muted/60 underline-offset-2 transition-colors hover:decoration-foreground focus-ring"
                        data-filter-unchecked-sites
                        onClick={() =>
                          void navigate(
                            "/job-finder/profile?section=sources&show=unchecked",
                          )
                        }
                        type="button"
                      >
                        {enabledSites.total > enabledSites.unguided.length
                          ? `${enabledSites.unguided.length} need search rules verified`
                          : `${enabledSites.unguided.length} enabled ${enabledSites.unguided.length === 1 ? "site needs" : "sites need"} search rules verified`}
                      </button>
                    </HintTip>
                  </>
                ) : (
                  <HintTip content="Every enabled site has saved search rules.">
                    <span className="truncate" tabIndex={0}>
                      {`All ${enabledSites.total} enabled ${enabledSites.total === 1 ? "site" : "sites"} verified`}
                    </span>
                  </HintTip>
                )}
                {enabledSites.blocked.length > 0 ? (
                  <>
                    <span aria-hidden="true" className="text-foreground-muted">
                      ·
                    </span>
                    <HintTip
                      content={`Filter list to ${enabledSites.blocked.length} enabled ${enabledSites.blocked.length === 1 ? "site" : "sites"} needing attention (${blockedNames}${blockedMore}).`}
                    >
                      <button
                        className="inline-flex min-h-6 items-center rounded-(--radius-small) text-foreground-soft underline decoration-foreground-muted/60 underline-offset-2 transition-colors hover:text-foreground hover:decoration-foreground focus-ring"
                        data-filter-attention-sites
                        onClick={() =>
                          void navigate(
                            "/job-finder/profile?section=sources&show=needs_attention",
                          )
                        }
                        type="button"
                      >
                        {`${enabledSites.blocked.length} ${enabledSites.blocked.length === 1 ? "needs" : "need"} attention`}
                      </button>
                    </HintTip>
                  </>
                ) : null}
              </>
            )}
          </div>
          <div className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2">
            {bulkCheck?.running ? (
              <>
                <span
                  className="min-w-0 break-words text-xs text-foreground-soft tabular-nums"
                  role="status"
                >
                  {bulkCheck.stopping
                    ? `Stopping the check for ${bulkCheck.currentLabel ?? "this site"}…`
                    : `Checking ${Math.min(bulkCheck.completed + 1, bulkCheck.total)} of ${bulkCheck.total}: ${bulkCheck.currentLabel ?? "site"}${bulkCheck.currentMessage ? ` — ${bulkCheck.currentMessage}` : ""}`}
                </span>
                <Button
                  disabled={bulkCheck.stopping}
                  onClick={workflow.stopBulkSiteCheck}
                  size="toolbar"
                  variant="outline"
                >
                  Stop
                </Button>
              </>
            ) : (
              <HintTip content={bulkCheckActionHint}>
                <Button
                  disabled={
                    enabledSites.loading || bulkCheckTargets.length === 0
                  }
                  onClick={() =>
                    void workflow.checkEnabledSites(bulkCheckTargets)
                  }
                  size="toolbar"
                  variant="outline"
                >
                  {bulkCheckActionLabel}
                </Button>
              </HintTip>
            )}
          </div>
        </div>
        {bulkCheck && !bulkCheck.running ? (
          <>
            <p className="text-foreground-soft" role="status">
              {describeBulkSiteCheck(bulkCheck)}
            </p>
            {bulkCheck.results.length > 0 ? (
              <Disclosure summary="Site check details">
                <ul className="grid gap-1 text-xs text-foreground-soft">
                  {bulkCheck.results.map((result) => (
                    <li key={result.id}>
                      {result.label} · {result.outcome}
                      {result.message ? ` — ${result.message}` : ""}
                    </li>
                  ))}
                </ul>
              </Disclosure>
            ) : null}
          </>
        ) : null}
      </section>
    ) : null;
  const paging = (
    <>
      {bulkSiteCheckBar}
      {pages
        .filter(
          ({ page }) =>
            (store.overview!.counts[page.collection] ?? 0) > 25 ||
            page.text ||
            page.index > 0 ||
            page.error,
        )
        .map(({ name, page }) => (
          <nav
            key={name}
            aria-label={`${name} pages`}
            className="mb-3 flex flex-wrap items-center gap-3 text-sm"
          >
            <strong>{name}</strong>
            <Input
              aria-label={`Filter ${name.toLowerCase()}`}
              className="max-w-64"
              value={page.text}
              disabled={dirty}
              onChange={(event) =>
                changePage(page.collection, () =>
                  page.setText(event.target.value),
                )
              }
            />
            {page.error ? <span role="alert">{page.error}</span> : null}
            <Button
              size="toolbar"
              variant="ghost"
              disabled={dirty || page.loading || page.index === 0}
              onClick={() => changePage(page.collection, page.previous)}
            >
              Previous
            </Button>
            <span>
              {page.total ? page.index * 25 + 1 : 0}–
              {page.index * 25 + page.rows.length} of {page.total}
            </span>
            <Button
              size="toolbar"
              variant="ghost"
              disabled={dirty || page.loading || page.nextCursor === null}
              onClick={() => changePage(page.collection, page.next)}
            >
              Next
            </Button>
            {dirty ? <span>Saving your changes…</span> : null}
          </nav>
        ))}
    </>
  );
  return (
    <>
      <ScreenReadWarning
        onRetry={() => {
          void store.refresh();
          void settings.refresh();
        }}
        readError={store.readError ?? settings.readError}
        saveError={store.error ?? settings.error}
        what="Your profile"
      />
      <RecoveredProfileDraft onRestored={store.refresh} />
      <ProfileLeaveGuard
        dirty={blockLeave}
        onDiscard={discardBeforeLeaving}
        onSave={saveBeforeLeaving}
        saving={store.saving ? "Profile" : null}
      />
      <ProfileScreen
        onProfileSurfaceDraftEdited={onDraftEdited}
        actionState={{ message: workflow.message }}
        importError={workflow.importError}
        onDismissImportError={workflow.clearImportError}
        importResumeGuardMessage={blockLeave ? IMPORT_GUARD : null}
        onApplyProfileSetupReviewAction={(reviewItemId, action, options) =>
          void workflow.applyReviewAction(reviewItemId, action, options)
        }
        onAnalyzeProfileFromResume={() =>
          void runAfterPendingEdits(() => workflow.analyzeResume())
        }
        onApplyResumeTimelineRepairAction={workflow.applyTimelineRepair}
        onImportResume={() =>
          void runAfterPendingEdits(() => workflow.importResume())
        }
        onRetryInterruptedImport={() =>
          void runAfterPendingEdits(() =>
            workflow.importResume({ retryInterrupted: true }),
          )
        }
        onResumeProfileSetup={(step) =>
          void resumeGuidedSetup(workflow, navigate, location.pathname, step, {
            importPending,
          })
        }
        onRunSourceDebug={(targetId) => void workflow.checkSite(targetId)}
        onCheckSites={(targets) => void workflow.checkEnabledSites(targets)}
        isSiteCheckRunning={Boolean(workflow.bulkSiteCheck?.running)}
        onSaveSourceInstructionArtifact={(targetId, artifact) =>
          void workflow.saveSiteInstructions(targetId, artifact)
        }
        latestResumeImportReviewCandidates={
          workflow.state.latestResumeImportReviewCandidates
        }
        latestResumeImportRun={workflow.state.latestResumeImportRun}
        resumeImportProgress={workflow.importProgress}
        profileSetupState={workflow.state.profileSetupState}
        sourceInstructionArtifacts={workflow.siteInstructions}
        profile={profile}
        searchPreferences={store.goals}
        sourceInfo={store.overview}
        experienceOptions={experienceOptions}
        projectOptions={projectOptions}
        recordPaging={paging}
        recordSummary={store.overview}
        recordStatus={
          pages.some(({ page }) => page.loading || page.error) ? (
            <div role="status">
              {pages
                .filter(({ page }) => page.loading || page.error)
                .map(({ name, page }) => (
                  <p key={name}>
                    {page.error ?? `Loading ${name.toLowerCase()}…`}
                    {page.error ? (
                      <Button onClick={() => void page.refresh()}>
                        Try again
                      </Button>
                    ) : null}
                  </p>
                ))}
            </div>
          ) : null
        }
        pendingActions={{
          analyzeProfile: workflow.isPending("analyze"),
          importResume: importPending,
          profileCopilotBusy: false,
          profileMutation: store.saving,
          profileSetup: workflow.isPending("setup"),
          profileReviewItem: (id) => workflow.isPending(`review:${id}`),
          sourceDebug: (id) => workflow.isPending(`site:${id}`),
          sourceInstruction: (id) => workflow.isPending(`instruction:${id}`),
        }}
        onProfileSurfaceDirtyChange={onDirtyChange}
        onLeaveSaveChange={onLeaveSaveChange}
        onLeaveDiscardChange={onLeaveDiscardChange}
        onPreserveEdits={async (nextProfile, nextGoals, baseline) => {
          await window.nestor.jobs.run(
            "put_profile_draft",
            draftFor(prepareEdits(nextProfile, nextGoals, baseline)),
          );
        }}
        onDiscardEdits={async () => {
          if (keptDraft.current)
            await window.nestor.jobs.run("clear_profile_draft", {
              id: keptDraft.current.id,
            });
        }}
        onSaveAll={async (nextProfile, nextGoals, _section, baseline) => {
          const patch = prepareEdits(nextProfile, nextGoals, baseline);
          const draft = draftFor(patch);
          await window.nestor.jobs.run("put_profile_draft", draft);
          const ok = await store.save({ ...patch, draftId: draft.id });
          if (ok) {
            for (const [scope, values] of [
              ["profile", patch.profile],
              ["goals", patch.goals],
            ] as const)
              for (const [kind, changes, expected] of [
                ["fields", values?.fields, values?.expected],
                ["lists", values?.lists, values?.expectedLists],
              ] as const)
                for (const [key, value] of Object.entries(changes ?? {}))
                  ownWrites.current.set(`${scope}.${kind}.${key}`, {
                    before: expected?.[key as keyof typeof expected],
                    after: value,
                  });
            for (const row of patch.expectedRecords)
              ownWrites.current.set(`record.${row.collection}.${row.id}`, {
                before: row.value,
                after:
                  patch.upsert.find(
                    (value) =>
                      value.collection === row.collection &&
                      value.record.id === row.id,
                  ) ?? null,
              });
            if (patch.workPermissions !== undefined)
              ownWrites.current.set("profile.workPermissions", {
                before: patch.expectedWorkPermissions,
                after: patch.workPermissions,
              });
            const pageByCollection = {
              experiences,
              education,
              certifications,
              links,
              projects,
              spokenLanguages: languages,
              proofBank: proof,
            } satisfies Record<
              ProfileRecordCollection,
              ReturnType<typeof useProfileRecordPage>
            >;
            const touchedCollections = new Set<ProfileRecordCollection>([
              ...patch.upsert.map((row) => row.collection),
              ...patch.remove.map((row) => row.collection),
            ]);
            const refreshedByCollection = new Map<
              ProfileRecordCollection,
              Set<string>
            >();
            await Promise.all(
              [...touchedCollections].map(async (collection) => {
                const refreshed = await pageByCollection[collection].refresh();
                if (refreshed) {
                  refreshedByCollection.set(
                    collection,
                    new Set(refreshed.rows.map((row) => row.record.id)),
                  );
                }
              }),
            );
            setSaved((previous) => {
              const key = (row: {
                collection: ProfileRecordCollection;
                id?: string;
                record?: { id: string };
              }) => `${row.collection}:${row.id ?? row.record!.id}`;
              const changed = new Set(
                [...patch.upsert, ...patch.remove].map(key),
              );
              const remainingUpserts = patch.upsert.filter((row) => {
                const refreshedIds = refreshedByCollection.get(row.collection);
                return !refreshedIds || !refreshedIds.has(row.record.id);
              });
              const remainingRemoves = patch.remove.filter(
                (row) => !refreshedByCollection.has(row.collection),
              );
              return {
                upsert: [
                  ...previous.upsert.filter((row) => {
                    if (changed.has(key(row))) return false;
                    const refreshedIds = refreshedByCollection.get(
                      row.collection,
                    );
                    return !refreshedIds || !refreshedIds.has(row.record.id);
                  }),
                  ...remainingUpserts,
                ],
                remove: [
                  ...previous.remove.filter(
                    (row) =>
                      !changed.has(key(row)) &&
                      !refreshedByCollection.has(row.collection),
                  ),
                  ...remainingRemoves,
                ],
              };
            });
            setMessage("Profile saved.");
          }
          return ok;
        }}
      />
    </>
  );
}
