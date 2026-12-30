import type { useNavigate } from "react-router-dom";

import { Button } from "@renderer/components/ui/button";

import { PageHeader } from "../shared/page-header";
import { AskAssistantButton } from "../shared/ask-assistant-button";

import { markGuidedSetupAutoOpenSpent } from "./guided-setup-auto-open";

import { AiConnectionStatus } from "../shared/ai-connection-status";
import { JOB_FINDER_SETTINGS_AI_HREF } from "../shared/job-finder-route-hrefs";

import type { ReactNode } from "react";

export function ProfileSetupHeader({
  isPristineSetup,
  starterQuestion,
  navigate,
  children,
}: {
  isPristineSetup: boolean;
  starterQuestion: string | null;
  navigate: ReturnType<typeof useNavigate>;
  children: ReactNode;
}) {
  return (
    <>
      <PageHeader
        actions={
          // First run opens guided setup directly, so setup owns the way
          // back out of it.
          <div className="flex flex-wrap items-center gap-2">
            <AskAssistantButton prompt={starterQuestion ?? undefined} />
            <Button
              onClick={() => {
                markGuidedSetupAutoOpenSpent();
                void navigate("/job-finder");
              }}
              size="sm"
              type="button"
              variant="ghost"
            >
              Back to Home
            </Button>
          </div>
        }
        title="Guided setup"
        description={
          // The import card under the title already says what setup
          // does with a resume; this line said it first, again.
          isPristineSetup
            ? "Your profile is what Job Finder searches and applies with."
            : "Work through each step; you can return to any step later."
        }
      />

      <AiConnectionStatus
        onOpenSettings={() => void navigate(JOB_FINDER_SETTINGS_AI_HREF)}
        surface="setup"
      />

      {children}
    </>
  );
}

export function SetupBackgroundConflict({
  message,
  onDiscard,
}: {
  message: string;
  onDiscard: () => void;
}) {
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 rounded-(--radius-field) border border-(--surface-panel-border) border-l-2 border-l-(--warning-border) bg-(--surface-panel) px-4 py-3 text-sm leading-6 text-foreground"
      role="status"
    >
      <span className="flex min-w-0 items-center gap-2">
        <span
          aria-hidden="true"
          className="size-1.5 shrink-0 rounded-full bg-(--warning-text)"
        />
        <span>{message}</span>
      </span>
      <Button
        onClick={onDiscard}
        size="compact"
        type="button"
        variant="outline"
      >
        Discard my edits and reload
      </Button>
    </div>
  );
}
