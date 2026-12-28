import type {
  LiveAssistantStatus,
  LiveDeveloperConnection,
  LiveDeveloperRoute,
} from "@nestor/contracts";
import { Check } from "lucide-react";
import { useState, type FormEvent, useCallback, useEffect } from "react";
import {
  ItemGroup,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@renderer/components/ui/item";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { Problem, useAttempt, failureText } from "../shared/attempt";
import {
  DeveloperRouteChoice,
  DEVELOPER_TOOLS,
} from "./developer-route-choice";
import { SettingsSection, type SaveSettings } from "../shared/setting-fields";
import { DeveloperTasks } from "./developer-tasks";
import { MakerIcon } from "../models/maker-icon";
import { useLiveValue } from "../state/live-store";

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
  const afterCall = (status.practice ?? status.answer).local;
  const used = [
    live,
    afterCall,
    ...Object.values(status.overrides ?? {}).map((route) => route.local),
  ];
  return (
    <SettingsSection
      title="Developer connections"
      detail="Live answers shows which tool Nestor uses. Press Test to check that it answers."
    >
      <Problem text={problem} />
      {connections ? (
        <>
          <ItemGroup aria-label="Developer connections" className="pb-4">
            {connections.map((connection) => (
              <DeveloperRow
                key={JSON.stringify([
                  connection.tool,
                  connection.ready,
                  tested(connection, used),
                  connection.detail,
                ])}
                connection={connection}
                test={tested(connection, used)}
                live={live?.tool === connection.tool}
                save={save}
                busy={busy}
                read={read}
              />
            ))}
          </ItemGroup>
          <DeveloperRouteChoice
            stage="live"
            label="Live answers"
            hint="For prep chat and calls. Codex and Claude Code start a new process per question, which can delay answers."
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
          <DeveloperTasks
            status={status}
            connections={connections}
            save={save}
          />
        </>
      ) : null}
    </SettingsSection>
  );
}

interface RowProps {
  live: boolean;
  save: SaveSettings;
  connection: LiveDeveloperConnection;
  /** What a test asks; null when it has no model to ask. */
  test: LiveDeveloperRoute | null;
  busy: boolean;
  read: () => Promise<void>;
}

/** One short question, and how long the answer took. */
function useTest(route: LiveDeveloperRoute | null) {
  const { attempt, problem } = useAttempt();
  const [testing, setTesting] = useState(false);
  const [seconds, setSeconds] = useState<string>();
  const run = async () => {
    if (!route) return;
    setTesting(true);
    setSeconds(undefined);
    const started = performance.now();
    const worked = await attempt(() =>
      window.nestor.liveAssistant.testDeveloperRoute(route),
    );
    if (worked) setSeconds(((performance.now() - started) / 1000).toFixed(1));
    setTesting(false);
  };
  return { run, testing, seconds, problem };
}

function State({ connection }: Pick<RowProps, "connection">) {
  const { ready, detail, command } = connection;
  return (
    <ItemDescription role="status" className="line-clamp-none">
      {ready ? (
        <Check
          aria-hidden
          className="mr-1 inline size-3.5 align-text-bottom text-positive"
        />
      ) : null}
      {detail}
      {command ? (
        <code className="mt-1 block font-mono text-xs text-foreground select-text [overflow-wrap:anywhere]">
          {command}
        </code>
      ) : null}
    </ItemDescription>
  );
}

function LiveChoice({
  live,
  save,
  route,
}: Pick<RowProps, "live" | "save"> & { route: LiveDeveloperRoute | null }) {
  if (live)
    return <span className="text-xs text-foreground-soft">Live answers</span>;
  if (!route) return null;
  return (
    <Button
      type="button"
      variant="soft"
      size="compact"
      onClick={() => void save({ developer: { live: route } })}
    >
      Use for live answers
    </Button>
  );
}

/** One tool: whether it can answer, and the one thing to do when it can't. */
function DeveloperRow({ connection, test, busy, read, live, save }: RowProps) {
  const { tool, ready } = connection;
  const [editing, setEditing] = useState(false);
  const { run, testing, seconds, problem } = useTest(test);
  const { name, maker } = DEVELOPER_TOOLS[tool];
  return (
    <Item role="listitem" variant="list" size="flush">
      <ItemMedia>
        <MakerIcon maker={maker} className="size-5" />
      </ItemMedia>
      <ItemContent className="min-w-32">
        <ItemTitle>{name}</ItemTitle>
        <State connection={connection} />
      </ItemContent>
      <ItemActions className="ms-auto flex-wrap justify-end">
        {tool === "proxy" ? (
          <Button
            type="button"
            variant="soft"
            size="compact"
            aria-expanded={editing}
            onClick={() => setEditing(!editing)}
          >
            {editing ? "Cancel" : ready ? "Change" : "Set up"}
          </Button>
        ) : null}
        <LiveChoice
          live={live && ready}
          save={save}
          route={ready ? test : null}
        />
        {ready ? (
          <Button
            type="button"
            variant="soft"
            size="compact"
            pending={testing}
            disabled={!test}
            onClick={() => void run()}
          >
            Test
          </Button>
        ) : (
          <Button
            type="button"
            variant="soft"
            size="compact"
            pending={busy}
            onClick={() => void read()}
          >
            Check again
          </Button>
        )}
      </ItemActions>
      {editing ? (
        <ProxyForm
          connection={connection}
          done={() => {
            setEditing(false);
            void read();
          }}
        />
      ) : null}
      {testing || seconds ? (
        <p role="status" className="basis-full text-xs text-muted-foreground">
          {testing
            ? "Asking it a short question…"
            : `It answered in ${seconds} s.`}
        </p>
      ) : null}
      {problem ? (
        <div className="basis-full">
          <Problem text={problem} />
        </div>
      ) : null}
    </Item>
  );
}

/** Where the proxy listens on this computer, and its key. A saved key is never shown. */
function ProxyForm(props: {
  connection: LiveDeveloperConnection;
  done: () => void;
}) {
  const saved = useLiveValue((view) => view.settings.developer.proxyUrl);
  const { ready, detail, hasKey } = props.connection;
  const [url, setUrl] = useState(saved ?? (ready ? detail : ""));
  const [key, setKey] = useState("");
  const { attempt, problem } = useAttempt();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void attempt(() =>
      window.nestor.liveAssistant.connectProxy({
        url: url.trim(),
        ...(key.trim() ? { key: key.trim() } : {}),
      }),
    ).then((worked) => worked && props.done());
  };
  return (
    <form
      onSubmit={submit}
      className="flex basis-full flex-wrap items-end gap-2"
    >
      <label className="grid min-w-0 flex-1 basis-56 gap-1 text-sm">
        Address on this computer
        <Input
          autoFocus
          spellCheck={false}
          placeholder="http://127.0.0.1:8317/v1"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
        />
      </label>
      <label className="grid min-w-0 flex-1 basis-48 gap-1 text-sm">
        Key
        <Input
          type="password"
          autoComplete="off"
          placeholder={hasKey ? "Leave empty to keep the saved one" : ""}
          value={key}
          onChange={(event) => setKey(event.target.value)}
        />
      </label>
      <Button
        type="submit"
        size="field"
        disabled={!url.trim() || (!hasKey && !key.trim())}
      >
        Save
      </Button>
      {problem ? (
        <div className="basis-full">
          <Problem text={problem} />
        </div>
      ) : null}
    </form>
  );
}

type Connections = readonly LiveDeveloperConnection[] | null;
/** As last read, so opening the settings again shows them at once. */
let last: Connections | undefined;

/** What each tool can do now; looked at again when the window is back in front, from a terminal. */
function useDeveloperConnections() {
  const [connections, setConnections] = useState(last);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const read = useCallback(async () => {
    setBusy(true);
    try {
      last = await window.nestor.liveAssistant.developerConnections();
      setConnections(last);
      setProblem("");
    } catch (reason) {
      setProblem(failureText(reason));
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => {
    const again = () => void read();
    again();
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, [read]);
  return { connections, problem, busy, read };
}
