import {
  describeBrowserJobFailure,
  describeFailure,
} from "../shared/notices/describe-failure";
import { useState } from "react";

import {
  type AddBrowserJobResult,
  type DesktopBrowserState,
} from "@nestor/contracts";

import type { BrowserBridge } from "./browser-peek-types";

export function useBrowserJobCapture(
  bridge: BrowserBridge | undefined,
  setMenuOpen: (open: boolean) => void,
  setMessage: (message: string | null) => void,
) {
  const [addingJob, setAddingJob] = useState(false);
  const [savedJob, setSavedJob] = useState<AddBrowserJobResult | null>(null);
  const [shortlisting, setShortlisting] = useState(false);
  const addJob = async (activeTabId: DesktopBrowserState["activeTabId"]) => {
    if (!bridge || !activeTabId || addingJob) return;
    setMenuOpen(false);
    setAddingJob(true);
    setMessage(null);
    setSavedJob(null);
    try {
      const saved = await bridge.addCurrentJob({ tabId: activeTabId });
      setSavedJob(saved);
      setMessage(
        `Saved ${saved.title}${saved.company ? ` at ${saved.company}` : ""}.${saved.warning ? ` ${saved.warning}` : ""}`,
      );
    } catch (error) {
      setMessage(describeBrowserJobFailure(error));
    } finally {
      setAddingJob(false);
    }
  };
  const shortlistSavedJob = async () => {
    if (!savedJob || shortlisting) return;
    setShortlisting(true);
    try {
      await window.nestor.jobs.run("move_jobs", {
        selection: { ids: [Number(savedJob.jobId)] },
        to: "shortlisted",
      });
      setMessage(
        `${savedJob.title}${savedJob.company ? ` at ${savedJob.company}` : ""} added to Shortlisted.`,
      );
      setSavedJob(null);
    } catch (error) {
      setSavedJob(null);
      setMessage(
        describeFailure(error, {
          unknownSentence: "Could not shortlist this job. Try again.",
        }).userMessage,
      );
    } finally {
      setShortlisting(false);
    }
  };
  return {
    addingJob,
    savedJob,
    setSavedJob,
    shortlisting,
    addJob,
    shortlistSavedJob,
  };
}
