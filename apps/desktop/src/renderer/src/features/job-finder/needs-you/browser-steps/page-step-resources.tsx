import { Disclosure } from "@renderer/components/ui/disclosure";
import type { Dispatch, SetStateAction } from "react";
import { OwnBrowserFinish } from "./own-browser-finish";
import type { useWaitingApplication } from "../list/detail/use-waiting-application";

export function PageStepResources({
  showResources,
  setShowResources,
  record,
  disabled,
  openPage,
}: {
  showResources: boolean;
  setShowResources: Dispatch<SetStateAction<boolean>>;
  record: ReturnType<typeof useWaitingApplication>;
  disabled: boolean;
  openPage: (inNestor?: boolean) => Promise<void>;
}) {
  return (
    <Disclosure
      className="pl-7"
      summary="Answer sheet and resume"
      open={showResources}
      onOpenChange={setShowResources}
    >
      {showResources ? (
        record === null ? (
          <p role="alert" className="text-sm text-foreground-soft">
            Couldn’t load the answers and files. Close and reopen this section
            to try again.
          </p>
        ) : (
          <OwnBrowserFinish
            resourcesOnly
            disabled={disabled}
            record={record}
            onOpen={(browser) => void openPage(browser === "nestor")}
            onSettle={null}
          />
        )
      ) : null}
    </Disclosure>
  );
}
