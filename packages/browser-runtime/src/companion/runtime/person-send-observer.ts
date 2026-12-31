import type { RawApplyPage } from "@nestor/contracts";

import { personSubmissionObserverSource } from "../../sending/person-submission-observer";
import type { CompanionTab } from "../companion-tab";
import { isSameFormSiteOrigin } from "../../requests/page-press/form-site";

/**
 * The person's own press of a held form's send in their paired browser.
 *
 * When the companion extension supports `personSend.watch`, the semantic
 * observer runs in the extension's isolated world across all frames (and
 * newly committed post-takeover frames) and pushes the press timestamp
 * synchronously in capture phase before fast full-page POST navigations can
 * unload the document. As a backward-compatible fallback, the same observer
 * also runs in Nestor's CDP isolated world (including newly attached OOPIF
 * sessions) and is read only on same-site form writes. Neither path calls
 * `Runtime.enable` or polls while the person is idle.
 */
export interface PersonSendWatch {
  tab: CompanionTab;
  off: () => void;
  /** The latest press seen during this hold, ISO time. */
  pressedAt: string | null;
  /** Origin reported with the press, used only if the tab address cannot be read. */
  pressedOrigin: string | null;
  /** The press already handed to the application service. */
  reported: string | null;
  reading: Promise<void> | null;
  again: boolean;
  /** Whether the extension push watch is currently armed on this tab. */
  extWatching: boolean;
  /** CDP sessions whose new documents already get the observer. */
  sessions: Set<string>;
}

/** Nestor's isolated world; the page's own scripts never share it. */
const PERSON_SEND_WORLD = "nestor_isolated";

/** A fresh guard per hold or document, so only a press from now counts. */
const PERSON_SEND_OBSERVER = `window.__nestorPrepareOnlyMutationGuardV1={finalActionAllowed:true};${personSubmissionObserverSource()}`;

const READ_PERSON_SEND = `function(){const at=window.__nestorPrepareOnlyMutationGuardV1?.sendPressedAt;return typeof at==="number"?at:null}`;

const FORM_REQUEST_TYPES = new Set(["XHR", "Fetch", "Document", "Other"]);

/** A request a form's send makes: a write to the sending document's own site. */
export function isFormWrite(params: Record<string, unknown>): boolean {
  if (!FORM_REQUEST_TYPES.has(String(params.type))) return false;
  const request = params.request as
    | { url?: unknown; method?: unknown }
    | undefined;
  const method = typeof request?.method === "string" ? request.method : "";
  if (!method || ["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase()))
    return false;
  const url = URL.parse(typeof request?.url === "string" ? request.url : "");
  const from = URL.parse(
    typeof params.documentURL === "string" ? params.documentURL : "",
  );
  if (!url || !["https:", "http:"].includes(url.protocol)) return false;
  // A form-post navigation has no earlier document of its own to compare.
  return (
    params.type === "Document" ||
    !from ||
    isSameFormSiteOrigin(url, from.origin)
  );
}

/** The latest press the observer recorded in any frame of the tab. */
export async function readPersonSendPress(
  tab: CompanionTab,
): Promise<string | null> {
  let latest = 0;
  for (const world of await tab.refreshFrames()) {
    const at = await tab
      .call<number | null>(world, READ_PERSON_SEND)
      .catch(() => null);
    if (typeof at === "number" && at > latest) latest = at;
  }
  return latest ? new Date(latest).toISOString() : null;
}

/** Install the observer in every frame (or one newly attached OOPIF session) now and in each later document. */
export async function installPersonSendObserver(
  watch: PersonSendWatch,
  onlySessionId?: string,
) {
  const worlds = await watch.tab.refreshFrames();
  const targetWorlds =
    onlySessionId === undefined
      ? worlds
      : worlds.filter((world) => world.sessionId === onlySessionId);
  const sessionIds =
    onlySessionId === undefined
      ? new Set(targetWorlds.map((world) => world.sessionId))
      : new Set<string | undefined>([onlySessionId]);
  for (const sessionId of sessionIds) {
    const id = sessionId ?? "";
    if (watch.sessions.has(id)) continue;
    watch.sessions.add(id);
    await watch.tab
      .send(
        "Page.addScriptToEvaluateOnNewDocument",
        { source: PERSON_SEND_OBSERVER, worldName: PERSON_SEND_WORLD },
        sessionId,
      )
      .catch(() => watch.sessions.delete(id));
  }
  await Promise.all(
    targetWorlds.map((world) =>
      watch.tab
        .call(world, `function(){${PERSON_SEND_OBSERVER}}`)
        .catch(() => undefined),
    ),
  );
}

export function isUnknownExtensionMethodError(error: unknown): boolean {
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    (error as { code?: unknown }).code === "unknown_method"
  )
    return true;
  const message = error instanceof Error ? error.message : String(error);
  return /\bunknown method\b/iu.test(message);
}

/** What the application service needs when the page itself cannot be read. */
export function pressedPage(url: string, pressedAt: string): RawApplyPage {
  return {
    url,
    title: null,
    bodyText: "",
    headings: [],
    controls: [],
    actions: [],
    links: [],
    clickables: [],
    openedTabs: [],
    validationErrors: [],
    stepLabel: null,
    loading: true,
    sendPressedAt: pressedAt,
  };
}
