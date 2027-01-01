import type {
  AgentLoopMessage,
  SupersededRewrite,
} from "@nestor/agent-runtime";

interface WrittenView<Meta = undefined> {
  id: string;
  text: string;
  /** A view this one is written against, which stays whole while it is newest. */
  baseId: string | null;
  url: string | null;
  title: string | null;
  meta: Meta;
}

export interface SupersededViewDescriptor<Meta = undefined> {
  id: string;
  baseId: string | null;
  url: string | null;
  title: string | null;
  meta: Meta;
}

export interface ViewLedgerOptions<Meta = undefined> {
  /** A newer text view cannot replace text that exists only in the pixels. */
  keepImageEvidence?: boolean;
  /** Custom lossless receipt for a superseded view. Defaults to the one-line receipt. */
  formatSuperseded?: (
    view: SupersededViewDescriptor<Meta>,
    latest: SupersededViewDescriptor<Meta>,
  ) => string;
}

/**
 * The page views a browser agent has written into its conversation.
 *
 * The newest view (and the full view it is written against) is the page as
 * it is. Every earlier view is the page as it was before the model acted
 * again; it is superseded and can be folded to a compact lossless receipt.
 * The agent loop decides when to fold and keeps each folded message readable
 * word for word, so the model's action history and every fact stay available.
 */
export function createViewLedger<Meta = undefined>(
  ledgerOptions: ViewLedgerOptions<Meta> = {},
) {
  const views = new Map<string, WrittenView<Meta>>();
  // Views that may still be whole in the conversation, oldest first.
  const pending: string[] = [];
  let latestId: string | null = null;
  let sequence = 0;

  return {
    /** Records a view as written; returns its text unchanged. */
    write(
      text: string,
      page: { url: string | null; title: string | null } | null,
      options: { id?: string; baseId?: string | null; meta?: Meta } = {},
    ): string {
      const id = options.id ?? `view_${++sequence}`;
      views.set(id, {
        id,
        text,
        baseId: options.baseId ?? null,
        url: page?.url ?? null,
        title: page?.title ?? null,
        meta: options.meta as Meta,
      });
      pending.push(id);
      latestId = id;
      return text;
    },
    /** A view written again after compaction can be folded again later. */
    rewrite(id: string): void {
      if (views.has(id) && !pending.includes(id)) pending.push(id);
    },
    supersededContent(
      messages: readonly AgentLoopMessage[],
    ): SupersededRewrite[] {
      const latest = latestId ? views.get(latestId) : undefined;
      if (!latest) return [];
      const live = new Set([latest.id, latest.baseId]);
      // Where each live view is now. A page that looked the same earlier
      // has the same text; that earlier copy folds, this one never does.
      const kept = new Map<string, number>();
      for (const id of live) {
        const text = id ? views.get(id)?.text : undefined;
        if (!text) continue;
        messages.forEach((message, index) => {
          if (message.role !== "system" && message.content.includes(text))
            kept.set(text, index);
        });
      }
      // A view that never reached the conversation (a run's final output)
      // replaces nothing.
      if (!kept.has(latest.text)) return [];
      const rewrites = new Map<number, string>();
      for (const id of [...pending]) {
        const view = views.get(id)!;
        if (live.has(view.id) || !view.text) continue;
        let found = false;
        messages.forEach((message, index) => {
          if (message.role === "system") return;
          const content = rewrites.get(index) ?? message.content;
          if (!content.includes(view.text) || kept.get(view.text) === index)
            return;
          found = true;
          const replacement = ledgerOptions.formatSuperseded
            ? ledgerOptions.formatSuperseded(view, latest)
            : `[Page view ${view.id}: ${view.url ?? "no address"}${view.title ? ` ("${view.title}")` : ""}, since replaced by ${latest.id}.]`;
          rewrites.set(index, content.split(view.text).join(replacement));
        });
        // Folded or archived already; nothing left to look for.
        if (!found) pending.splice(pending.indexOf(id), 1);
      }
      // On single-posting reads, screenshots can be successive pieces of the
      // same document. Leave those to ordinary context archiving.
      let newest = -1;
      messages.forEach((message, index) => {
        if (
          message.role !== "system" &&
          (rewrites.get(index) ?? message.content).includes(latest.text)
        )
          newest = index;
      });
      const screenshots = new Set<number>();
      messages.forEach((message, index) => {
        if (
          !ledgerOptions.keepImageEvidence &&
          index < newest &&
          message.role === "tool" &&
          message.images?.length
        ) {
          screenshots.add(index);
          rewrites.set(
            index,
            `${rewrites.get(index) ?? message.content}\n[Screenshot folded: later page view ${latest.id} replaced this page.]`,
          );
        }
      });
      return [...rewrites].map(([index, content]) => ({
        index,
        content,
        ...(screenshots.has(index) ? { dropImages: true } : {}),
      }));
    },
  };
}
