import type {
  LiveDeveloperConnection,
  LiveDeveloperRoute,
} from "@nestor/contracts";
import { Check } from "lucide-react";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@renderer/components/ui/item";
import { MakerIcon } from "../models/maker-icon";
import { Problem, useAttempt } from "../shell/attempt";
import { DEVELOPER_TOOLS } from "./developer-tools";
import { ProxyForm } from "./proxy-form";

interface RowProps {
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
      {ready ? "Ready · " + detail : detail}
      {command ? (
        <code className="mt-1 block font-mono text-xs text-foreground select-text [overflow-wrap:anywhere]">
          {command}
        </code>
      ) : null}
    </ItemDescription>
  );
}

/** One tool: whether it can answer, and the one thing to do when it can't. */
export function DeveloperRow({ connection, test, busy, read }: RowProps) {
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
