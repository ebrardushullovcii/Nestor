import { useState } from "react";
import { useToast } from "@renderer/components/ui/toast";
import { useSetStatus, useSetArchived } from "./tracker-status-actions";
import { useTrackerChangeToast } from "./tracker-change-toast";
import { applicationTrackerCommand } from "../actions/application-detail-commands";

export function useApplicationTrackerActions() {
  const { showToast } = useToast();
  const setStatus = useSetStatus();
  const setArchived = useSetArchived();
  const showChange = useTrackerChangeToast();
  const [archiving, setArchiving] = useState(false);
  const [markingNoReply, setMarkingNoReply] = useState(false);
  const { run } = applicationTrackerCommand({ showChange, showToast });
  const archive = (jobId: number, archived: boolean) => {
    setArchiving(true);
    void setArchived({ ids: [jobId] }, archived).finally(() =>
      setArchiving(false),
    );
  };
  const markNoReply = (jobId: number) => {
    setMarkingNoReply(true);
    void setStatus({ ids: [jobId] }, "no_reply").finally(() =>
      setMarkingNoReply(false),
    );
  };
  return {
    archiving,
    archive,
    markingNoReply,
    markNoReply,
    setStatus,
    run,
    showChange,
  };
}
