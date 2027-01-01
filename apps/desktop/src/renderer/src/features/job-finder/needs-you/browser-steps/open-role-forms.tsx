import type { NeedsYouDetails } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import type { ToastInput } from "@renderer/components/ui/toast";
import { openPreparedApplication } from "../../application-detail/actions/open-application";

export function OpenRoleForms({
  pageRoles,
  busy,
  act,
  showToast,
}: {
  pageRoles: NeedsYouDetails["applications"];
  busy: boolean;
  act: (action: () => Promise<void>) => Promise<void>;
  showToast: (toast: ToastInput) => void;
}) {
  return (
    <>
      {" "}
      {pageRoles.map((application) => (
        <Button
          key={application.id}
          variant="soft"
          disabled={busy}
          onClick={() =>
            void act(async () => {
              if (!(await openPreparedApplication(application.id, showToast)))
                throw new Error(
                  "The form could not be opened. Try opening it again from Applications.",
                );
            })
          }
        >
          Open application
        </Button>
      ))}
    </>
  );
}
