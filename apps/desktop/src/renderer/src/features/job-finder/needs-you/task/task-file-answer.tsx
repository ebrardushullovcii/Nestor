import type {
  CandidateAssetKind,
  NeedsYouDetails,
  NeedsYouTask,
  WorkbenchDraft,
} from "@nestor/contracts";
import {
  isUploadRepairPrompt,
  UPLOAD_ATTACHED_ANSWER,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import type { ToastInput } from "@renderer/components/ui/toast";
import type { Dispatch, SetStateAction } from "react";
import { OpenRoleForms } from "../browser-steps/open-role-forms";
import type { taskAnswerScope } from "./task-answer";

type TaskFileAnswerProps = {
  task: NeedsYouTask;
  pageRoles: NeedsYouDetails["applications"];
  busy: boolean;
  act: (action: () => Promise<void>) => Promise<void>;
  showToast: (toast: ToastInput) => void;
  needsRole: boolean;
  edit: (value: Partial<WorkbenchDraft>) => void;
  details: NeedsYouDetails;
  roleDraft: ReturnType<typeof taskAnswerScope>["roleDraft"];
  answer: () => Promise<void>;
  draft: WorkbenchDraft;
  fileKind: CandidateAssetKind;
  setFileKind: Dispatch<SetStateAction<CandidateAssetKind>>;
  role: NeedsYouDetails["applications"][number] | undefined;
};

export function TaskFileAnswer({
  task,
  pageRoles,
  busy,
  act,
  showToast,
  needsRole,
  edit,
  details,
  roleDraft,
  answer,
  draft,
  fileKind,
  setFileKind,
  role,
}: TaskFileAnswerProps) {
  return (
    <div className="grid gap-3 [&>button]:justify-self-start">
      {task.askReason?.selectedDocument ? (
        <p className="text-sm text-foreground-soft">
          Attempted{" "}
          {task.askReason.selectedDocument.kind === "resume"
            ? "resume/CV"
            : "document"}
          : {task.askReason.selectedDocument.label} (
          {task.askReason.selectedDocument.fileName})
        </p>
      ) : null}
      <p className="text-sm text-foreground-soft">
        Choose a file here or open the application to attach it on the site.
        Your other answers are kept.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <OpenRoleForms {...{ pageRoles, busy, act, showToast }} />
        {isUploadRepairPrompt(task.prompt) ? (
          <Button
            variant="soft"
            disabled={busy || needsRole}
            onClick={() =>
              void act(async () => {
                // The site's word was wrong or stale: the person
                // sees the file on the page and says so.
                edit({
                  answer: UPLOAD_ATTACHED_ANSWER,
                  remember: false,
                  ...(details.applications.length > 1 ? roleDraft : {}),
                });
                await answer();
              })
            }
          >
            It's attached on the site
          </Button>
        ) : null}
      </div>
      {!draft.answer ? (
        <div className="flex flex-wrap items-end gap-2">
          <label className="grid flex-auto gap-2 text-sm">
            File type
            <select
              disabled={busy}
              value={fileKind}
              onChange={(event) =>
                setFileKind(event.target.value as CandidateAssetKind)
              }
              className="h-10 min-w-0 rounded-(--radius-field) border border-(--field-border) bg-(--field) px-3 text-sm"
            >
              {(
                [
                  ["other", "Other document"],
                  ["resume", "Resume / CV"],
                  ["cover_letter", "Cover letter"],
                  ["work_sample", "Work sample"],
                  ["portfolio", "Portfolio"],
                  ["certificate", "Certificate"],
                  ["transcript", "Transcript"],
                  ["image", "Image"],
                ] as const
              ).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <Button
            disabled={busy || needsRole}
            size="field"
            onClick={() =>
              void act(async () => {
                if (!role) return;
                const result =
                  await window.nestor.jobFinder.importCandidateAsset({
                    kind: fileKind,
                    consentScope: "job_application_attachment",
                    forJob: {
                      jobId: String(role.jobId),
                      title: role.title,
                      company: role.company,
                    },
                  });
                if (result.status === "imported")
                  edit({
                    ...roleDraft,
                    answer: `Use ${result.asset.originalName} (saved file ${result.asset.id}).`,
                  });
              })
            }
          >
            Choose a file
          </Button>
        </div>
      ) : null}
      {draft.answer ? (
        <div className="flex flex-wrap gap-2 text-sm">
          <p className="min-w-0 break-words">
            {draft.answer.replace(/ \(saved file .*\)\.$/u, "")}
          </p>
          <button
            type="button"
            className="underline"
            disabled={busy}
            onClick={() =>
              edit({
                answer: "",
                remember: false,
                workbench: {
                  applicationIds: [],
                  profileTarget: null,
                },
              })
            }
          >
            Clear selection
          </button>
        </div>
      ) : null}
    </div>
  );
}
