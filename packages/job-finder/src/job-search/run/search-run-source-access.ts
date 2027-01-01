import { getRejectedModelRequest } from "@nestor/ai-providers";
import { type SourceInventory } from "@nestor/contracts";
import { errorMessage } from "../discovery/search-concurrency";
import type {
  FitAccessEffects,
  RunnerSession,
  RunnerStores,
  RunSourceProgress,
  SearchExecutionCounters,
} from "./search-runner-context";
import { type SourceWork } from "./source-work";

import type { JobSearchRunnerDeps } from "../discovery/job-search-runner-contracts";

export function createSourceAccess(
  input: {
    deps: Pick<JobSearchRunnerDeps, "onSourceAccessRequested">;
    signal: AbortSignal;
    stores: Pick<RunnerStores, "siteRows" | "access">;
  },
  session: Pick<RunnerSession, "siteDirty">,
  progress: Pick<RunSourceProgress, "current" | "write">,
  counters: Pick<SearchExecutionCounters, "providerAccessError">,
) {
  const {
    deps,
    signal,
    stores: { siteRows, access },
  } = input;
  const { current, write } = progress;
  const needsAccess = (
    source: SourceWork,
    message: string,
    blockedBy?: SourceInventory["blockedBy"],
    parkedHandoff = false,
  ) => {
    if (!current(source)) return;
    const signInRequired = blockedBy === "sign_in";
    const securityCheck = blockedBy === "security_check";
    const verificationHandoff = securityCheck && parkedHandoff;
    const id = Number(source.target.id);
    if (signInRequired || verificationHandoff) {
      source.row.state = "needs_you";
      const taskId = access.request(
        id,
        message,
        verificationHandoff ? "captcha" : "sign_in",
      );
      deps.onSourceAccessRequested?.(
        id,
        taskId,
        signal,
        source.target.startingUrl,
      );
    } else {
      source.row.state = source.row.cards ? "partial" : "failed";
      source.failure = message;
      if (!source.notes.length) source.notes = [message];
    }
    source.row.message = message;
    siteRows.record(
      id,
      {
        health: signInRequired
          ? "needs_sign_in"
          : securityCheck
            ? "blocked"
            : "failed",
        signInState: signInRequired ? "required" : "unknown",
        lastSearchedAt: new Date().toISOString(),
        lane: source.row.lane ?? "browser",
      },
      false,
    );
    source.healthRecorded = true;
    session.siteDirty = true;
    write(source);
  };
  const failedSource = (source: SourceWork, message: string) => {
    if (!current(source)) return;
    source.row.state = "failed";
    source.row.message = message;
    source.notes = [
      message,
      ...source.notes.filter((note) => note !== message),
    ];
    siteRows.record(
      Number(source.target.id),
      {
        health: "failed",
        signInState: "unknown",
        lastSearchedAt: new Date().toISOString(),
        lane: source.row.lane ?? "browser",
      },
      false,
    );
    source.healthRecorded = true;
    session.siteDirty = true;
    write(source);
  };

  function createFailureHandler(
    effects: Pick<FitAccessEffects, "parkRejectedRequest" | "noteFitFailure">,
  ) {
    const { parkRejectedRequest, noteFitFailure } = effects;
    /**
     * An attempt on the site ended on an error. A resume tries it again; what
     * earlier attempts found stays, with this failure added.
     */
    const attemptFailed = (source: SourceWork, error: unknown) => {
      if (!current(source)) return;
      if (getRejectedModelRequest(error)) {
        parkRejectedRequest();
        return;
      }
      const accessMessage = noteFitFailure(error);
      if (accessMessage) counters.providerAccessError ??= accessMessage;
      source.failure = accessMessage ?? errorMessage(error);
      if (source.row.cards) {
        source.row.state = "partial";
        const failed = `The last attempt to read this site failed: ${source.failure}`;
        source.notes = source.notesRead ? [...source.notes, failed] : [failed];
        write(source);
      } else
        failedSource(source, `This site could not be read: ${source.failure}`);
    };

    return attemptFailed;
  }
  return { needsAccess, failedSource, createFailureHandler };
}
