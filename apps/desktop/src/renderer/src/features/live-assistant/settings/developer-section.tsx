import type {
  LiveAssistantStatus,
  LiveDeveloperConnection,
  LiveDeveloperRoute,
} from "@nestor/contracts";
import { ItemGroup } from "@renderer/components/ui/item";
import { Problem } from "../shell/attempt";
import { DeveloperRouteChoice } from "./developer-route-choice";
import { DeveloperRow } from "./developer-row";
import { SettingsSection, type SaveSettings } from "./setting-fields";
import { useDeveloperConnections } from "./use-developer-connections";

interface SectionProps {
  status: LiveAssistantStatus;
  save: SaveSettings;
}

/** The model a test asks: the one in use through that tool, else its first. */
function tested(
  { tool, models }: LiveDeveloperConnection,
  used: readonly (LiveDeveloperRoute | undefined)[],
): LiveDeveloperRoute | null {
  const current = used.find((route) => route?.tool === tool);
  if (current) return current;
  const first = models[0]?.model;
  return first ? { tool, model: first, reasoningEffort: "low" } : null;
}

/**
 * Development builds only: the tools a developer is signed in to answer
 * instead of a provider with a key. Nothing shows until it is switched on.
 */
export function DeveloperSection({ status, save }: SectionProps) {
  const { connections, problem, busy, read } = useDeveloperConnections();
  if (!connections && !problem) return null;
  const live = status.answer.local;
  const afterCall = (status.overrides?.summary ?? status.answer).local;
  return (
    <SettingsSection
      title="Developer connections"
      detail="Use a tool you are signed in to on this computer instead of an API key. Only in development builds, for your own use."
    >
      <Problem text={problem} />
      {connections ? (
        <>
          <ItemGroup aria-label="Developer connections" className="pb-4">
            {connections.map((connection) => (
              <DeveloperRow
                key={connection.tool}
                connection={connection}
                test={tested(connection, [live, afterCall])}
                busy={busy}
                read={read}
              />
            ))}
          </ItemGroup>
          <DeveloperRouteChoice
            stage="live"
            label="Live answers"
            hint="Answers during a call and the prep chat. Claude Code and Codex start anew for every question and need about 1 to 6 seconds before the first words, so they suit the work after a call better."
            route={live}
            connections={connections}
            save={save}
          />
          <DeveloperRouteChoice
            stage="afterCall"
            label="After the call"
            hint="The summary, the review of your answers, practice and the follow-up email."
            route={afterCall}
            connections={connections}
            save={save}
          />
        </>
      ) : null}
    </SettingsSection>
  );
}
