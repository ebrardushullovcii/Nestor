import type { LiveSessionRecord } from "@nestor/contracts";
import { useEffect, useState } from "react";
import { Textarea } from "@renderer/components/ui/textarea";
import { CopyMessage } from "../answering/copy-message";
import { AiAction } from "../shell/ai-action";

/** The follow-up email: written on request, edited here, kept with the call. */
export function FollowUp({ record }: { record: LiveSessionRecord }) {
  const { session, followUp = "" } = record;
  const [text, edit] = useState(followUp);
  const [busy, pending] = useState(false);
  const [error, fail] = useState("");
  useEffect(() => edit(followUp), [followUp]);
  const bridge = window.nestor.liveAssistant;
  async function draft() {
    pending(true);
    fail("");
    try {
      edit(await bridge.draftEmail(session.id));
    } catch (reason) {
      fail(
        reason instanceof Error
          ? reason.message
          : "Couldn’t write the email. Try again.",
      );
    } finally {
      pending(false);
    }
  }
  function save() {
    if (text === followUp) return;
    bridge
      .saveFollowUp({ sessionId: session.id, text })
      .catch(() => fail("Couldn’t save your changes. Copy them first."));
  }
  return (
    <section aria-label="Follow-up email" className="grid gap-2">
      <div className="flex min-h-8 items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Follow-up email</h3>
        {text ? <CopyMessage kind="reply" text={text} /> : null}
      </div>
      {text || followUp ? (
        <Textarea
          className="min-h-52 max-w-[75ch]"
          aria-label="Follow-up email"
          maxLength={16_000}
          value={text}
          onChange={(event) => edit(event.target.value)}
          onBlur={save}
        />
      ) : null}
      <AiAction
        label="Write a draft"
        again="Write it again"
        note="From what was said in the call. Saved here for you to edit and copy. Nestor never sends it."
        pending={busy}
        done={!!text}
        onClick={() => void draft()}
      />
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  );
}
