import type { LiveDeveloperConnection } from "@nestor/contracts";
import { useState, type FormEvent } from "react";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { Problem, useAttempt } from "../shell/attempt";
import { useLiveValue } from "../state/live-store";

/** Where the proxy listens on this computer, and its key. A saved key is never shown. */
export function ProxyForm(props: {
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
