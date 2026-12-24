import type { LiveAssistantStatus, LiveModelTask } from "@nestor/contracts";
import { useState } from "react";
import { Alert, AlertDescription } from "@renderer/components/ui/alert";
import { Button } from "@renderer/components/ui/button";
import { AddKey } from "../models/provider-dialog";
import { failureText } from "../shell/attempt";

/** A failed test is an error; missing setup is a calm notice (C2). */
function TestNotice(props: {
  problem: string;
  missing: string | null;
  canAddKey: boolean;
}) {
  const { problem, missing } = props;
  if (!problem && !missing) return null;
  return (
    <Alert variant={problem ? "destructive" : "warning"} size="compact">
      <AlertDescription className="gap-x-3">
        {problem || missing}
        {!problem && props.canAddKey ? <AddKey>Add a key</AddKey> : null}
      </AlertDescription>
    </Alert>
  );
}

/** Tries the chosen model, or says what it still needs. */
export function ModelTest({
  task,
  route,
  model,
  canAddKey = false,
}: {
  task: LiveModelTask;
  /** False for a custom provider: Job Finder's settings hold its key. */
  canAddKey?: boolean;
  route: LiveAssistantStatus["answer"];
  model: string;
}) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState("");
  const [problem, setProblem] = useState("");
  const vision = task === "vision";
  async function check() {
    setBusy(true);
    setProblem("");
    setResult("");
    try {
      const { latencyMs, firstTextMs } =
        await window.nestor.liveAssistant.testModel(task);
      const label = vision ? "Image read correctly" : "Connected";
      const first =
        firstTextMs === null ? "" : ` · First text in ${firstTextMs} ms`;
      setResult(`${label}${first} · ${latencyMs} ms total`);
    } catch (error) {
      setProblem(failureText(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="grid gap-2 border-t border-(--surface-panel-border) pt-4">
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          size="sm"
          variant="outline"
          pending={busy}
          disabled={busy}
          onClick={() => void check()}
        >
          {vision ? "Test image support" : "Test connection"}
        </Button>
        <span role="status" className="text-sm">
          {busy
            ? "Testing…"
            : result || (route.ready ? "Not tested yet" : null)}
        </span>
      </div>
      {route.ready ? (
        <p className="text-xs text-muted-foreground">
          Tests <strong>{model}</strong> with{" "}
          {vision ? "a generated color chart" : "a short prompt"}. Your provider
          may charge for this request.
        </p>
      ) : null}
      <TestNotice
        problem={problem}
        missing={result ? null : route.detail}
        canAddKey={canAddKey}
      />
    </div>
  );
}
