import { memo } from "react";
import { useNavigate } from "react-router-dom";
import { WorkspaceHeader } from "@renderer/components/workspace/workspace-header";
import type { DesktopPlatform } from "@renderer/components/workspace/platform";

export const LiveAssistantHeader = memo(function LiveAssistantHeader({
  platform,
}: {
  platform: DesktopPlatform;
}) {
  const navigate = useNavigate();
  return (
    <WorkspaceHeader
      activeModule="live-assistant"
      platform={platform}
      onSelectModule={(module) => {
        if (module === "job-finder") void navigate("/job-finder/home");
      }}
    />
  );
});
