import { dailyWorkStopped } from "../lifecycle/scheduler-state";
import { startOfLocalDayMs } from "../cycle/scheduler-slots";
import type { DailyRunStore, JobStore } from "@nestor/db/job-store";
import type {
  SchedulerLifeState,
  SchedulerOperations,
  DailyRunSchedulerDeps,
  ActiveRun,
} from "../lifecycle/scheduler-state";
import {
  type ApplicationStore,
  readFitCompanyApplicationHistory,
} from "@nestor/db/applications";
import type { AiAccessWatch } from "../../shared/ai-access-watch";
import {
  type ApplicationApplyMode,
  type JobFinderSettings,
  AiBehaviorPreferenceSchema,
  DEFAULT_APPLICATION_APPLY_MODE,
  type JobDetail,
  type FitCompanyApplicationHistory,
  normalizeEmployerKey,
} from "@nestor/contracts";
import { isFactuallyStaleDailyCandidate } from "./candidate-freshness";

export type WavePhasePorts = {
  dailyRunStore: DailyRunStore;
  now: () => number;
  life: SchedulerLifeState;
  waitWhilePaused: SchedulerOperations["waitWhilePaused"];
  readSettings: SchedulerOperations["readSettings"];
  store: JobStore;
  setPhase: SchedulerOperations["setPhase"];
  deps: DailyRunSchedulerDeps;
  eligibleJobs: SchedulerOperations["eligibleJobs"];
  isBlockedPreGateDecision: SchedulerOperations["isBlockedPreGateDecision"];
  refreshCycleApplicationCounters: SchedulerOperations["refreshCycleApplicationCounters"];
  emitState: SchedulerOperations["emitState"];
  waitForCondition: SchedulerOperations["waitForCondition"];
  applications: ApplicationStore;
  aiAccess: AiAccessWatch;
  countActiveApplications: SchedulerOperations["countActiveApplications"];
};

export type WaveFitState = {
  syncedRevision: string | undefined;
  refreshedStale: Set<number>;
  refreshedStaleRevision: string | undefined;
};

export type WaveSlots = (cap: number, mode: ApplicationApplyMode) => number;

type WaveCandidates = ReturnType<SchedulerOperations["eligibleJobs"]>;

export function dailyFitsNeedRefresh(
  { store, dailyRunStore }: Pick<WavePhasePorts, "store" | "dailyRunStore">,
  fits: WaveFitState,
) {
  return (
    fits.syncedRevision !== store.fitRevision() ||
    dailyRunStore.hasPendingFits()
  );
}

type WaveSelectionInput = {
  candidates: WaveCandidates;
  settings: JobFinderSettings;
  remainingSlots: WaveSlots;
  fits: WaveFitState;
  handled: Set<number>;
};

function selectWaveCandidates(
  ports: Pick<
    WavePhasePorts,
    | "dailyRunStore"
    | "now"
    | "isBlockedPreGateDecision"
    | "refreshCycleApplicationCounters"
    | "emitState"
  >,
  run: ActiveRun,
  { candidates, settings, remainingSlots }: WaveSelectionInput,
) {
  const {
    dailyRunStore,
    now,
    isBlockedPreGateDecision,
    refreshCycleApplicationCounters,
    emitState,
  } = ports;
  let cursor = 0;
  const employerWeeklyLimit = AiBehaviorPreferenceSchema.parse(
    settings.aiBehavior ?? {},
  ).applying.maxApplicationsPerEmployerPerWeek;
  const schedule = dailyRunStore.readSchedule();
  const cap = schedule.dailySendCap;

  const preGate = dailyRunStore.createCyclePreGate({
    nowMs: now(),
    employerWeeklyLimit,
    queuedThisCycle: [...run.cycleJobIds],
  });

  const waveBudget =
    cap === null
      ? Number.POSITIVE_INFINITY
      : remainingSlots(
          cap,
          settings.applicationAutomationMode ?? DEFAULT_APPLICATION_APPLY_MODE,
        );

  if (waveBudget <= 0) {
    // Daily send cap is already reached: classify deferred candidates without
    // shortlisting them or writing wasted resumes.
    while (cursor < candidates.length) {
      const candidate = candidates[cursor++]!;
      if (candidate.refreshOnly) continue;
      const decision = preGate.evaluate(candidate, false);
      if (isBlockedPreGateDecision(decision)) {
        run.skippedBlockedEmployersCount += 1;
      } else if (decision === "allow") {
        run.skippedCapCount += 1;
      }
    }
    refreshCycleApplicationCounters(run);
    emitState();
    return null;
  }

  const selected: number[] = [];
  // A posting can close or fail verification before it ever enters Apply.
  // Reconsider siblings held for those reservations after this wave.
  const waitingForQueue = new Set<number>();
  let blocked = 0;
  while (cursor < candidates.length && selected.length < waveBudget) {
    const candidate = candidates[cursor++]!;
    const decision = preGate.evaluate(candidate, true);
    if (decision === "allow") {
      selected.push(candidate.id);
    } else if (decision === "employer_reserved") {
      waitingForQueue.add(candidate.id);
    } else if (!candidate.refreshOnly && isBlockedPreGateDecision(decision)) {
      blocked++;
    }
  }

  // Only a prospective wave counts as viewed. Never promote the rest
  // of the catalog or commit pacing reservations against earlier fits.
  return { selected, blocked, cursor, waitingForQueue };
}

function refreshSelectedWaveFits(
  {
    store,
    now,
    dailyRunStore,
  }: Pick<WavePhasePorts, "store" | "now" | "dailyRunStore">,
  fits: WaveFitState,
  selected: number[],
) {
  if (store.requestDeferredFits(selected).length) return true;
  if (fits.syncedRevision !== fits.refreshedStaleRevision) {
    fits.refreshedStale.clear();
    fits.refreshedStaleRevision = fits.syncedRevision;
  }
  const prospectiveFound = selected
    .filter((id) => !fits.refreshedStale.has(id))
    .map((id) => store.getJob(id))
    .filter((job): job is JobDetail =>
      Boolean(
        job && job.stage === "found" && !job.fitStale && job.fitScore !== null,
      ),
    );
  if (prospectiveFound.length) {
    const fitContextKey = dailyRunStore.fitContextFingerprint();
    const assessmentDate = new Date(now()).toISOString().slice(0, 10);
    const companyHistory = fitContextKey
      ? readFitCompanyApplicationHistory(
          store,
          prospectiveFound.map((job) => job.company),
        )
      : new Map<string, FitCompanyApplicationHistory>();
    const staleSelectedIds = prospectiveFound
      .filter((job) =>
        isFactuallyStaleDailyCandidate(
          job,
          fitContextKey,
          companyHistory.get(normalizeEmployerKey(job.company)),
          assessmentDate,
        ),
      )
      .map((job) => job.id);
    if (staleSelectedIds.length) {
      for (const id of staleSelectedIds) fits.refreshedStale.add(id);
      if (dailyRunStore.requestStaleFits(staleSelectedIds).length) return true;
    }
  }
  if (
    fits.syncedRevision !== store.fitRevision() ||
    dailyRunStore.hasPendingFits()
  ) {
    return true;
  }
  return false;
}

function commitWaveSelection(
  {
    refreshCycleApplicationCounters,
    emitState,
  }: Pick<WavePhasePorts, "refreshCycleApplicationCounters" | "emitState">,
  run: ActiveRun,
  { candidates, handled }: Pick<WaveSelectionInput, "candidates" | "handled">,
  selection: NonNullable<ReturnType<typeof selectWaveCandidates>>,
) {
  const { blocked, cursor, selected, waitingForQueue } = selection;
  run.skippedBlockedEmployersCount += blocked;
  for (let i = 0; i < cursor; i++) {
    const id = candidates[i]!.id;
    if (!waitingForQueue.has(id)) handled.add(id);
  }

  if (selected.length === 0) {
    refreshCycleApplicationCounters(run);
    emitState();
    return false;
  }
  return true;
}

export function createWaveSlots(
  { dailyRunStore, now }: Pick<WavePhasePorts, "dailyRunStore" | "now">,
  run: ActiveRun,
): WaveSlots {
  // A failed, closed or paused preparation is not a filled form. Count only
  // durable forms in this cycle, together with actual sends across the day.
  // Re-reading also picks up a confirmation while another wave was writing.
  return (cap: number, mode: ApplicationApplyMode) => {
    const { confirmed, inFlight } = dailyRunStore.sendUsageSince(
      startOfLocalDayMs(now()),
      mode === "autonomous_submit" ? [] : [...run.cycleJobIds],
    );
    return Math.max(0, cap - confirmed - inFlight);
  };
}
export function shortlistNextWave(
  ports: WavePhasePorts,
  run: ActiveRun,
  {
    settings,
    searchId,
    handled,
    fits,
    remainingSlots,
  }: {
    settings: JobFinderSettings;
    searchId: string | null;
    handled: Set<number>;
    fits: WaveFitState;
    remainingSlots: WaveSlots;
  },
) {
  const {
    dailyRunStore,
    life,
    setPhase,
    eligibleJobs,
    refreshCycleApplicationCounters,
    emitState,
  } = ports;
  if (run.phaseBeforePause !== "shortlisting") setPhase(run, "shortlisting");
  if (dailyWorkStopped(run, life)) return null;
  const candidates = eligibleJobs(settings, searchId).filter(
    ({ id }) => !handled.has(id),
  );
  if (!candidates.length) return "stop";
  const candidatesSelected = selectWaveCandidates(ports, run, {
    candidates,
    settings,
    remainingSlots,
    fits,
    handled,
  });
  if (!candidatesSelected) return "stop";
  if (refreshSelectedWaveFits(ports, fits, candidatesSelected.selected))
    return "retry";
  if (
    !commitWaveSelection(
      ports,
      run,
      { candidates, handled },
      candidatesSelected,
    )
  )
    return "stop";

  // 2. Auto-shortlist only the unblocked, cap-bounded wave so blocked/paced
  //    or over-cap siblings never trigger wasted resume writing.
  if (dailyWorkStopped(run, life)) return null;
  const waveIds = dailyRunStore.shortlistWave(
    run.cycleId,
    candidatesSelected.selected,
  );
  run.shortlistedCount += waveIds.length;
  refreshCycleApplicationCounters(run);
  emitState();

  if (dailyWorkStopped(run, life)) return null;
  return waveIds;
}
