import type { NeedsYouDetails, WorkbenchDraft } from "@nestor/contracts";
import { STEP_PRESSED_ANSWER } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import type { ToastInput } from "@renderer/components/ui/toast";
import { OpenRoleForms } from "./open-role-forms";
import type { taskAnswerScope } from "../task/task-answer";

export function ConfirmPageStep({
  pageRoles,
  busy,
  act,
  showToast,
  needsRole,
  edit,
  details,
  roleDraft,
  answer,
}: {
  pageRoles: NeedsYouDetails["applications"];
  busy: boolean;
  act: (action: () => Promise<void>) => Promise<void>;
  showToast: (toast: ToastInput) => void;
  needsRole: boolean;
  edit: (value: Partial<WorkbenchDraft>) => void;
  details: NeedsYouDetails;
  roleDraft: ReturnType<typeof taskAnswerScope>["roleDraft"];
  answer: () => Promise<void>;
}) {
  return (
    <div className="grid gap-3 [&>button]:justify-self-start">
      <p className="max-w-prose text-sm text-foreground-soft">
        Open the application and check where the form is now. If the step is
        still waiting, complete it there. Then return here to continue.
      </p>
      <OpenRoleForms {...{ pageRoles, busy, act, showToast }} />
      <Button
        disabled={busy || needsRole}
        onClick={() =>
          void act(async () => {
            edit({
              answer: STEP_PRESSED_ANSWER,
              remember: false,
              ...(details.applications.length > 1 ? roleDraft : {}),
            });
            await answer();
          })
        }
      >
        I pressed it, continue
      </Button>
    </div>
  );
}
