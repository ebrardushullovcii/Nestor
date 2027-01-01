import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { useClearBrowserReconnectError } from "../browser-steps/use-companion-reconnect-clear";
import {
  workThrough,
  type SiteCheck,
  type WorkItem,
} from "../../shared/notices/work-through";

/**
 * A job site search could not read until the person finishes a sign-in or
 * security check. Several sign-in sources on one host share this pane;
 * security checks stay per source.
 */
export function SourceNeedPane({
  site,
  host,
  check,
  prompt,
}: {
  site: WorkItem;
  host: string;
  check: SiteCheck | undefined;
  prompt?: string | undefined;
}) {
  const [message, setMessage] = useState<string | null>(null);
  // A stale browser-reconnect error clears once the pinned browser is back.
  useClearBrowserReconnectError(message, setMessage);
  const isCaptcha = site.siteKind === "captcha";
  return (
    <div className="grid gap-4">
      <h2 className="font-medium">
        {isCaptcha ? `Verify ${site.label}` : `Sign in to ${site.label}`}
      </h2>
      <p className="text-sm text-foreground-soft">
        {isCaptcha ? (
          <>
            A security check blocked search on {host}. Finish the check, then
            check it. This item closes when the site is readable.
          </>
        ) : (
          <>
            Search couldn&apos;t read {host}
            {site.sources.length > 1
              ? ` (${site.sources.length.toLocaleString()} sign-ins)`
              : ""}
            . Sign in once, then check it. This item closes when the site is
            readable.
          </>
        )}
      </p>
      {isCaptcha && prompt?.trim() ? (
        <p className="whitespace-pre-wrap break-words text-sm text-foreground-soft [overflow-wrap:anywhere]">
          {prompt.trim()}
        </p>
      ) : null}
      <Button
        disabled={check === "checking"}
        onClick={() => {
          setMessage(null);
          void window.nestor.needsYou
            .run("open_need", { id: site.taskIds[0] ?? site.id })
            .catch((error: unknown) =>
              setMessage(
                error instanceof Error
                  ? error.message
                  : "Could not open this site.",
              ),
            );
        }}
      >
        {isCaptcha ? "Open to verify" : "Open to sign in"}
      </Button>
      <Button
        variant="soft"
        disabled={check === "checking"}
        onClick={() => {
          setMessage(null);
          workThrough.check(site);
        }}
      >
        {check === "checking"
          ? "Checking…"
          : isCaptcha
            ? "I've finished the check, retry"
            : "I've signed in, check it"}
      </Button>
      {message || check === "still" ? (
        <p role="status" className="text-sm text-foreground-soft">
          {message ??
            (isCaptcha
              ? "Still can't read it. Open it, finish the security check, then check again."
              : "Still can't read it. Open it, finish signing in, then check again.")}
        </p>
      ) : null}
    </div>
  );
}
