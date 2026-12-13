import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import type { DesktopBrowserAttention, NeedsYouTask } from "@nestor/contracts";
import type { EmbeddedBrowser } from "../browser/embedded-browser";

type Source = NonNullable<NeedsYouTask["source"]>;
type Check = "checking" | "sign_in" | "unconfirmed" | "stopped";

function attention(id: number, source: Source, check?: Check): DesktopBrowserAttention {
  const checking = check === "checking";
  const detail = {
    checking: "You can switch tabs or minimize the browser. Nestor will finish checking access and reading listings.",
    sign_in: "This site still needs you to sign in. Finish here, then check again.",
    unconfirmed: "Nestor couldn’t confirm access. Your page is still open. You can check again.",
    stopped: "The check stopped. Your page is still open. You can check again.",
  };
  return {
    kind: "sign_in",
    handoff: { id, source: true, ...(checking ? { checkingSourceId: source.id } : {}) },
    title: `${checking ? "Checking" : "Sign in to continue:"} ${source.label}`.slice(0, 160),
    detail: check ? detail[check] : "Finish signing in here, then let Nestor check this site.",
  };
}

/** Search parks a page before the runner has written its Needs you task. */
export function createSourceHandoffs(input: {
  browser: Pick<
    EmbeddedBrowser,
    | "reopenParkedTab"
    | "closeParkedTab"
    | "isTabParked"
    | "requestAttention"
    | "sourceHandoffTab"
    | "noteSourceAccess"
  >;
  task(id: number): NeedsYouTask | null;
}) {
  const { browser } = input;
  const tasks = new Map<number, { source: Source; notice: DesktopBrowserAttention }>();
  // Search aborts its signal on Stop and on normal completion. Only pages
  // without a durable ticket still belong to the search at that point.
  const pending = new WeakMap<AbortSignal, Map<number, string>>();
  const remember = (signal: AbortSignal, sourceId: number, tabId: string) => {
    if (signal.aborted) {
      browser.closeParkedTab(tabId);
      return;
    }
    const pages = pending.get(signal) ?? new Map<number, string>();
    if (!pending.has(signal)) {
      pending.set(signal, pages);
      signal.addEventListener(
        "abort",
        () => {
          for (const id of pages.values()) browser.closeParkedTab(id);
          pending.delete(signal);
        },
        { once: true },
      );
    }
    const previous = pages.get(sourceId);
    if (previous && previous !== tabId) browser.closeParkedTab(previous);
    pages.set(sourceId, tabId);
  };
  const reconcile = () => {
    for (const [id, held] of tasks) {
      const source = input.task(id)?.source;
      if (source?.id === held.source.id && source.url === held.source.url) continue;
      tasks.delete(id);
      const tabId = browser.sourceHandoffTab(id);
      if (tabId) browser.closeParkedTab(tabId);
    }
  };
  return {
    reconcile,
    onSourceCheck(this: void, sourceId: number, sourceUrl: string, signal: AbortSignal) {
      if (signal.aborted) return;
      for (const [id, task] of tasks) {
        const { source } = task;
        if (source.id !== sourceId || source.url !== sourceUrl) continue;
        const update = (notice: DesktopBrowserAttention) => {
          task.notice = notice;
          const tabId = browser.sourceHandoffTab(id);
          if (tabId) browser.requestAttention(notice, tabId);
        };
        const pendingNotice = attention(id, source, "checking");
        update(pendingNotice);
        const finish = (result: Exclude<Check, "checking"> | "resolved") => {
          signal.removeEventListener("abort", stop);
          // A successful commit has already retired this tab. Only Search
          // knows whether it actually read the site or someone closed a task.
          if (task.notice !== pendingNotice) return;
          if (result === "resolved") {
            browser.noteSourceAccess(source.label);
            return;
          }
          // A newer check, address change or resolved task owns the UI now.
          if (tasks.get(id) !== task) return;
          update(attention(id, source, result));
        };
        const stop = () => finish("stopped");
        signal.addEventListener("abort", stop, { once: true });
        return finish;
      }
    },
    forSearch(runtime: BrowserSessionRuntime): BrowserSessionRuntime {
      if (!runtime.runAgentDiscovery) return runtime;
      return {
        ...runtime,
        async runAgentDiscovery(source, options) {
          const result = await runtime.runAgentDiscovery!(source, options);
          const metadata = result.agentMetadata;
          const tabId = metadata?.parkedTab?.tabId;
          const ids = options.searchRequest?.sourceIds;
          if (
            metadata?.accessBlockerReason === "auth_required" &&
            tabId &&
            options.signal &&
            ids?.length === 1
          )
            remember(options.signal, Number(ids[0]), tabId);
          return result;
        },
      };
    },
    onSourceAccessRequested(
      this: void,
      sourceId: number,
      taskId: number | null,
      signal: AbortSignal,
      sourceUrl: string,
    ) {
      const pages = pending.get(signal);
      const tabId = pages?.get(sourceId);
      if (!pages || !tabId) return;
      pages.delete(sourceId);
      if (!browser.isTabParked(tabId)) return;
      reconcile();
      const source = taskId === null ? null : input.task(taskId)?.source;
      if (
        taskId === null ||
        source?.id !== sourceId ||
        source.url !== sourceUrl
      ) {
        browser.closeParkedTab(tabId);
        return;
      }
      // A retry can hit the same wall while the person is still signing in.
      // Keep their live document, including any redirects and typed input.
      const held = browser.sourceHandoffTab(taskId);
      if (held && held !== tabId) {
        browser.closeParkedTab(tabId);
        return;
      }
      const notice = attention(taskId, source);
      tasks.set(taskId, { source, notice });
      browser.requestAttention(notice, tabId);
    },
    open(task: NeedsYouTask): boolean {
      if (!task.source) return false;
      reconcile();
      // The task may have closed or the site changed while the browser loaded.
      const source = input.task(task.id)?.source;
      if (source?.id !== task.source.id || source.url !== task.source.url)
        return false;
      const held = tasks.get(task.id) ?? { source, notice: attention(task.id, source) };
      browser.reopenParkedTab(
        source.url,
        browser.sourceHandoffTab(task.id) ??
          `source-handoff-${task.id}-${source.id}`,
        held.notice,
      );
      tasks.set(task.id, held);
      return true;
    },
  };
}
