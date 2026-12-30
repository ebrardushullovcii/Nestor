import { useToast } from "@renderer/components/ui/toast";
import { HintTip } from "@renderer/components/ui/tooltip";
import {
  describeBrowserJobFailure,
  describeFailure,
} from "../shared/describe-failure";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronDown,
  Globe2,
  Import,
  KeyRound,
  LoaderCircle,
  Lock,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Play,
  Plus,
  RotateCw,
  Search,
  Square,
  X,
} from "lucide-react";
import {
  resolveBrowserAddress,
  type AddBrowserJobResult,
  type DesktopBrowserCommand,
  type DesktopBrowserImportCounts,
  type DesktopBrowserImportResult,
  type DesktopBrowserImportSource,
  type DesktopBrowserState,
} from "@nestor/contracts";
import {
  CONFIRM_STEP_DONE_ACTION,
  JOB_FINDER_BROWSER_LABEL,
  OPEN_JOB_FINDER_BROWSER_ACTION,
  REOPEN_JOB_FINDER_BROWSER_ACTION,
} from "../shared/job-finder-browser-handoff-copy";
import {
  subscribeToJobFinderOverlays,
  useJobFinderOverlayOwnership,
} from "../shared/job-finder-overlay-ownership";
import {
  currentWorkItem,
  useWorkThrough,
  workThrough,
} from "../shared/work-through";
import "./browser-peek.css";
import { useBrowserApplicationCheck } from "./browser-peek-application";
import { HEADER_ATTENTION_BADGE_STYLE } from "../shared/header-tool-count";
import { SiteIcon } from "../job-sites/site-icon";
import {
  BrowserPasswordOffer,
  BrowserPasswordPanel,
} from "./browser-passwords";

const GOOGLE_SIGN_IN_URL = "https://accounts.google.com/";

/**
 * The cookies an import left out, one line per reason, in the order that
 * matters to the person: what costs nothing first, then what may have been
 * a sign-in. Reasons with no cookies are not listed.
 */
export function importLeftOutLines(
  counts: DesktopBrowserImportCounts,
  browser: string,
): { count: number; text: string }[] {
  const lines: [number, string, string][] = [
    [
      counts.expired,
      "had already expired, so nothing is lost",
      "had already expired, so nothing is lost",
    ],
    [
      counts.partitioned,
      "was scoped to an embedded site or a separate browser context",
      "were scoped to an embedded site or a separate browser context",
    ],
    [
      counts.invalid,
      "has a site address Nestor’s browser can’t use",
      "have a site address Nestor’s browser can’t use",
    ],
    [
      counts.lockedToBrowser,
      `is locked to ${browser} by its encryption`,
      `are locked to ${browser} by its encryption`,
    ],
    [
      counts.unsupportedEncryption,
      "uses encryption Nestor can’t read",
      "use encryption Nestor can’t read",
    ],
    [counts.couldNotDecrypt, "couldn’t be unlocked", "couldn’t be unlocked"],
    [
      counts.googleCookies,
      "is a Google cookie kept in the other browser",
      "are Google cookies kept in the other browser",
    ],
    [
      counts.existingSessions ?? 0,
      "already existed in Nestor and was kept so your current sign-ins stay intact",
      "already existed in Nestor and were kept so your current sign-ins stay intact",
    ],
    [
      counts.refused,
      "was refused by Nestor’s browser",
      "were refused by Nestor’s browser",
    ],
  ];
  return lines
    .filter(([count]) => count > 0)
    .map(([count, one, many]) => ({ count, text: count === 1 ? one : many }));
}

function tabLabel(tab: DesktopBrowserState["tabs"][number]): string {
  return tab.checkingSite ? `Checking ${tab.checkingSite}` : tab.title;
}

/**
 * True when an unavailable profile's note points to browser/OS cookie locking
 * rather than an empty profile or a temporary read failure.
 */
function isLockedImportNote(note: string | null): boolean {
  return (
    note !== null &&
    /lock|app-bound|protects its cookies|encrypt/i.test(note)
  );
}

/** Shows selectable profiles before disabled ones while keeping relative order. */
function orderImportSources(
  sources: readonly DesktopBrowserImportSource[],
): DesktopBrowserImportSource[] {
  return [
    ...sources.filter((source) => source.supported),
    ...sources.filter((source) => !source.supported),
  ];
}

function importOutcomeHeading(
  status: DesktopBrowserImportResult["status"],
  cookieCount = 0,
  existingSessions = 0,
): string {
  if (status === "imported") {
    return cookieCount > 0 || existingSessions === 0
      ? "Import succeeded"
      : "Existing sign-ins kept";
  }
  if (status === "cancelled") return "Import cancelled";
  if (status === "unsupported") return "No cookies imported";
  return "Import didn’t finish";
}

function importOutcomeSummary(
  status: DesktopBrowserImportResult["status"],
  cookieCount = 0,
  siteCount = 0,
  existingSessions = 0,
): string | null {
  if (status !== "imported") return null;
  const parts: string[] = [];
  if (cookieCount > 0) {
    parts.push(
      `Copied ${cookieCount.toLocaleString()} ${cookieCount === 1 ? "cookie" : "cookies"} across ${siteCount.toLocaleString()} ${siteCount === 1 ? "site" : "sites"}`,
    );
  } else if (existingSessions > 0) {
    parts.push("0 new cookies needed");
  }
  if (existingSessions > 0) {
    parts.push(
      `${existingSessions.toLocaleString()} existing Nestor ${existingSessions === 1 ? "cookie" : "cookies"} kept`,
    );
  }
  return parts.length ? parts.join(" · ") : null;
}

function isCollapsedBrowserState(state: DesktopBrowserState): boolean {
  return state.presentation === "minimized" || state.phase === "closed";
}

function sameBrowserAttention(
  left: DesktopBrowserState["attention"],
  right: DesktopBrowserState["attention"],
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.kind === right.kind &&
    left.title === right.title &&
    left.detail === right.detail &&
    left.handoff?.id === right.handoff?.id &&
    left.handoff?.source === right.handoff?.source &&
    left.handoff?.applicationId === right.handoff?.applicationId &&
    left.handoff?.checkingSourceId === right.handoff?.checkingSourceId
  );
}

/**
 * When the browser peek sheet is collapsed/minimized, backstage tab title,
 * URL, or loading churn does not change the visible trigger button, badge,
 * open-tab count, or toast effects. Skip re-renders for pure backstage churn
 * while still updating immediately when badge state, tab count, notices, or
 * sheet visibility change.
 */
export function sameCollapsedBrowserState(
  left: DesktopBrowserState,
  right: DesktopBrowserState,
): boolean {
  if (
    left.phase !== right.phase ||
    left.presentation !== right.presentation ||
    left.activity !== right.activity ||
    left.automationPaused !== right.automationPaused ||
    left.activeTabId !== right.activeTabId ||
    left.unboundSendNotice?.id !== right.unboundSendNotice?.id ||
    left.sentNotice?.id !== right.sentNotice?.id ||
    left.sourceAccessNotice?.id !== right.sourceAccessNotice?.id ||
    !sameBrowserAttention(left.attention, right.attention)
  ) {
    return false;
  }
  if (left.tabs.length !== right.tabs.length) return false;
  for (let i = 0; i < left.tabs.length; i++) {
    const a = left.tabs[i]!;
    const b = right.tabs[i]!;
    if (
      a.id !== b.id ||
      (a.url !== "about:blank") !== (b.url !== "about:blank")
    ) {
      return false;
    }
  }
  return true;
}

const initialState: DesktopBrowserState = {
  revision: 0,
  phase: "closed",
  presentation: "minimized",
  tabs: [],
  activeTabId: null,
  activity: null,
  attention: null,
  automationPaused: false,
};

/** A compact window glyph: distinct from the globe used for pages and tabs. */
function BrowserGlyph({ size = 16 }: { size?: number }) {
  return (
    <svg
      aria-hidden="true"
      className="browser-glyph"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2.5" />
      <path d="M1.75 6.25h12.5" />
      <circle cx="4.4" cy="4.5" r="0.55" fill="currentColor" stroke="none" />
      <circle cx="6.4" cy="4.5" r="0.55" fill="currentColor" stroke="none" />
    </svg>
  );
}

function BrowserBrandMark({
  browser,
}: {
  browser: DesktopBrowserImportSource["browser"];
}) {
  const letter = {
    chrome: "C",
    chromium: "C",
    brave: "B",
    edge: "E",
    arc: "A",
    firefox: "F",
  }[browser];
  return (
    <span className={`browser-brand-mark is-${browser}`} aria-hidden="true">
      {letter}
    </span>
  );
}

/** The host a person recognises ("jobs.example.com"), or "" for odd URLs. */
function hostOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return "";
  }
}

export function BrowserPeek(props: {
  hasUnresolvedAttention?: boolean;
  onRecordSend?: () => void;
  /** Opens the selected job in Applications. */
  onOpenApplication?: (jobId: number) => void;
  onOpenNeed?: (taskId: number, applicationId: number) => void;
  /**
   * Width the expanded browser's toolbar keeps clear at its leading edge, for
   * the native macOS traffic lights that paint above every overlay. Undefined
   * on other platforms and in native fullscreen.
   */
  chromeInsetStart?: string | undefined;
  /** Current Job Finder route key; navigating yields an open peek sheet. */
  routeKey?: string | undefined;
}) {
  const bridge = window.nestor?.browser;
  const { showToast } = useToast();
  const lastSendNotice = useRef<string | null>(null);
  const lastSentNotice = useRef<string | null | undefined>(undefined);
  const lastSourceAccess = useRef<string | null | undefined>(undefined);
  const { walk } = useWorkThrough();
  const walkItem = walk && !walk.paused ? currentWorkItem(walk) : null;

  const [addingJob, setAddingJob] = useState(false);
  const [savedJob, setSavedJob] = useState<AddBrowserJobResult | null>(null);
  const [shortlisting, setShortlisting] = useState(false);
  const addJob = async () => {
    if (!bridge || !state.activeTabId || addingJob) return;
    setMenuOpen(false);
    setAddingJob(true);
    setMessage(null);
    setSavedJob(null);
    try {
      const saved = await bridge.addCurrentJob({ tabId: state.activeTabId });
      setSavedJob(saved);
      setMessage(
        `Saved ${saved.title}${saved.company ? ` at ${saved.company}` : ""}.${saved.warning ? ` ${saved.warning}` : ""}`,
      );
    } catch (error) {
      setMessage(describeBrowserJobFailure(error));
    } finally {
      setAddingJob(false);
    }
  };
  const shortlistSavedJob = async () => {
    if (!savedJob || shortlisting) return;
    setShortlisting(true);
    try {
      await window.nestor.jobs.run("move_jobs", {
        selection: { ids: [Number(savedJob.jobId)] },
        to: "shortlisted",
      });
      setMessage(
        `${savedJob.title}${savedJob.company ? ` at ${savedJob.company}` : ""} added to Shortlisted.`,
      );
      setSavedJob(null);
    } catch (error) {
      setSavedJob(null);
      setMessage(
        describeFailure(error, {
          unknownSentence: "Could not shortlist this job. Try again.",
        }).userMessage,
      );
    } finally {
      setShortlisting(false);
    }
  };
  const [state, setState] = useState(initialState);
  useEffect(() => {
    const notice = state.unboundSendNotice;
    if (!notice || lastSendNotice.current === notice.id) return;
    lastSendNotice.current = notice.id;
    showToast({
      id: "unbound-application-send",
      title: "This page is not linked to an application",
      description:
        "After the site confirms receipt, record which application you sent.",
      duration: 15_000,
      ...(props.onRecordSend
        ? {
            action: {
              label: "Record it in Applications",
              onClick: () => {
                void bridge?.command({ type: "minimize" });
                props.onRecordSend?.();
              },
            },
          }
        : {}),
    });
  }, [state.unboundSendNotice, showToast, props.onRecordSend, bridge]);
  // Main closes the sent form's tab and hides the peek when it was the last.
  useEffect(() => {
    if (state.revision === 0) return;
    const notice = state.sentNotice ?? null;
    // A notice already standing in the first state this window reads is old news.
    if (lastSentNotice.current === undefined) {
      lastSentNotice.current = notice?.id ?? null;
      return;
    }
    if (!notice || lastSentNotice.current === notice.id) return;
    lastSentNotice.current = notice.id;
    showToast({
      id: "application-sent",
      title: `Sent: ${notice.title}${notice.company ? ` at ${notice.company}` : ""}`,
      description: "Moved to Applied.",
      tone: "success",
      duration: 10_000,
      ...(props.onOpenApplication
        ? {
            action: {
              label: "Open in Applications",
              onClick: () => {
                void bridge?.command({ type: "minimize" });
                props.onOpenApplication?.(notice.jobId);
              },
            },
          }
        : {}),
    });
  }, [
    state.sentNotice,
    state.revision,
    showToast,
    props.onOpenApplication,
    bridge,
  ]);
  const [address, setAddress] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const handoff = state.attention?.handoff;
  const applicationCheck = useBrowserApplicationCheck(state);
  const application = applicationCheck.current;
  const signingIn =
    walkItem?.kind === "site" &&
    !application &&
    (!handoff || (handoff.source && walkItem.taskIds.includes(handoff.id)))
      ? walkItem
      : null;
  const checkKey = JSON.stringify([state.activeTabId, handoff?.id]);
  const [check, setCheck] = useState<{
    key: string;
    message: string | null;
  } | null>(null);
  const checkingNow =
    application?.pending ||
    handoff?.checkingSourceId !== undefined ||
    (check?.key === checkKey && !check.message);
  const checkMessage = check?.key === checkKey ? check.message : null;
  useEffect(() => {
    setCheck((current) => (current?.key === checkKey ? current : null));
  }, [checkKey]);
  const [menuOpen, setMenuOpen] = useState(false);
  const [passwordPanel, setPasswordPanel] = useState(false);
  // App chrome cannot paint above the native page view, so while a menu or
  // picker is open the page is hidden behind a still of itself (Arc-style).
  const [pageHidden, setPageHidden] = useState(false);
  const [snapshot, setSnapshot] = useState<string | null>(null);
  const [importPanel, setImportPanel] = useState<
    | null
    | { step: "loading" }
    | {
        step: "pick";
        sources: DesktopBrowserImportSource[];
        note: string | null;
      }
    | { step: "importing"; source: DesktopBrowserImportSource }
    | {
        step: "done";
        ok: boolean;
        status: DesktopBrowserImportResult["status"];
        message: string;
        googleSignInNotice?: string | undefined;
        source?: DesktopBrowserImportSource;
        browserLabel?: string;
        profileLabel?: string;
        cookieCount?: number;
        siteCount?: number;
        counts?: DesktopBrowserImportCounts | undefined;
        retryMode?: "source" | "list";
      }
  >(null);
  const [importSources, setImportSources] = useState<
    DesktopBrowserImportSource[] | null
  >(null);
  const [importSourcesError, setImportSourcesError] = useState(false);
  const viewportRef = useRef<HTMLDivElement>(null);
  const addressRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const active = state.tabs.find((tab) => tab.id === state.activeTabId);
  const shown = state.presentation !== "minimized" && state.phase !== "closed";
  // App toasts wait behind a modal. A person working in another tab
  // should see the result here without losing that tab's own controls.
  const [restored, setRestored] =
    useState<DesktopBrowserState["sourceAccessNotice"]>(null);
  useEffect(() => {
    if (state.revision === 0) return;
    const notice = state.sourceAccessNotice;
    const previous = lastSourceAccess.current;
    lastSourceAccess.current = notice?.id ?? null;
    if (notice && previous !== undefined && previous !== notice.id)
      setRestored(notice);
  }, [state.sourceAccessNotice, state.revision]);
  useEffect(() => {
    if (!restored) return;
    if (shown) {
      const timer = setTimeout(() => setRestored(null), 6000);
      return () => clearTimeout(timer);
    }
    showToast({
      id: "source-access-restored",
      title: `Nestor can read ${restored.site} again`,
      description: "Sign-in cleared from Needs you.",
      tone: "success",
    });
    setRestored(null);
  }, [restored, shown, showToast]);
  const busy = state.phase === "working";
  const needsYou =
    state.phase === "needs_you" &&
    (!!handoff || props.hasUnresolvedAttention !== false);
  const paused = state.automationPaused;
  const blank = !active || active.url === "about:blank";
  // A page's first load paints white until its content arrives. Until a tab
  // has finished loading its site once (or 4 s pass), the native page stays
  // hidden and the viewport shows the host and a page-shaped skeleton.
  const pageHost = active && !blank ? hostOf(active.url) : "";
  const loadKey = active ? `${active.id}|${pageHost}` : "";
  const loadedPages = useRef(new Set<string>());
  const [slowPage, setSlowPage] = useState<string | null>(null);
  if (active && !blank && !active.loading) loadedPages.current.add(loadKey);
  const firstLoad =
    !!active &&
    !blank &&
    active.loading &&
    !loadedPages.current.has(loadKey) &&
    slowPage !== loadKey;
  useEffect(() => {
    if (!firstLoad) return undefined;
    const timer = setTimeout(() => setSlowPage(loadKey), 4000);
    return () => clearTimeout(timer);
  }, [firstLoad, loadKey]);
  const overlayRequested = menuOpen || importPanel !== null || passwordPanel;
  const latestRevisionRef = useRef(0);
  const accept = useCallback((next: DesktopBrowserState) => {
    if (next.revision < latestRevisionRef.current) return;
    latestRevisionRef.current = next.revision;
    setState((current) => {
      if (next.revision < current.revision) return current;
      if (
        current.revision > 0 &&
        isCollapsedBrowserState(current) &&
        isCollapsedBrowserState(next) &&
        sameCollapsedBrowserState(current, next)
      ) {
        return current;
      }
      return next;
    });
  }, []);
  const command = useCallback(
    async (input: DesktopBrowserCommand) => {
      if (!bridge) return false;
      try {
        accept(await bridge.command(input));
        setMessage(null);
        setSavedJob(null);
        return true;
      } catch {
        setMessage(
          "The browser couldn’t complete that action. Try again or close and reopen it.",
        );
        return false;
      }
    },
    [bridge, accept],
  );
  const handoffOpenedUrlRef = useRef<{
    taskId: number;
    tabId: unknown;
    url: string;
  } | null>(null);
  useEffect(() => {
    if (!shown || !handoff || handoff.source) {
      handoffOpenedUrlRef.current = null;
      return;
    }
    const url = active?.url ?? "";
    if (!url || url === "about:blank") return;
    if (handoffOpenedUrlRef.current?.taskId !== handoff.id) {
      handoffOpenedUrlRef.current = {
        taskId: handoff.id,
        tabId: active?.id,
        url,
      };
    }
  }, [shown, handoff, active?.id, active?.url]);
  const minimize = useCallback(() => {
    const opened = handoffOpenedUrlRef.current;
    const navigated =
      Boolean(
        handoff &&
          !handoff.source &&
          !signingIn &&
          !checkingNow &&
          !application &&
          props.hasUnresolvedAttention !== false &&
          opened &&
          opened.taskId === handoff.id &&
          active?.id === opened.tabId &&
          active?.url &&
          active.url !== "about:blank" &&
          active.url !== opened.url,
      );
    const taskId = navigated ? handoff!.id : null;
    void (async () => {
      if (taskId !== null && paused) {
        await command({ type: "resume", preserveHeldTabs: true });
      }
      await command({ type: "minimize" });
      if (taskId !== null) {
        await window.nestor?.needsYou?.run("check_need", { id: taskId }).catch(() => undefined);
      }
    })();
  }, [
    command,
    handoff,
    signingIn,
    checkingNow,
    application,
    props.hasUnresolvedAttention,
    active?.id,
    active?.url,
    paused,
  ]);
  const { isTopmost } = useJobFinderOverlayOwnership({
    active: shown,
    close: minimize,
    modal: true,
  });

  useEffect(() => {
    if (!bridge) return;
    const unsubscribe = bridge.onStateChanged(accept);
    void bridge
      .getState()
      .then(accept)
      .catch(() => setMessage("Browser controls are unavailable."));
    const focus = bridge.onFocusAddress(() => {
      addressRef.current?.focus();
      addressRef.current?.select();
    });
    return () => {
      unsubscribe();
      focus();
    };
  }, [bridge, accept]);
  // An address sent with Enter stays in the bar, steady, until the page it
  // asked for reports its own address: the tab passes through a blank or
  // the old address first, and the bar used to blank for ~200 ms.
  const sentAddress = useRef<{ tabId: unknown; from: string } | null>(null);
  useEffect(() => {
    const next = active?.url === "about:blank" ? "" : (active?.url ?? "");
    const sent = sentAddress.current;
    // Enter on an empty browser opens a new tab, which is blank first: a
    // blank is never shown over the sent address, in that tab or the old.
    if (
      sent &&
      (next === "" || (sent.tabId === active?.id && next === sent.from))
    )
      return;
    sentAddress.current = null;
    setAddress(next);
  }, [active?.url, active?.id]);
  // The welcome screen names the browsers it can import cookies from.
  useEffect(() => {
    if (
      !bridge ||
      !shown ||
      !blank ||
      importSources !== null ||
      importSourcesError
    )
      return;
    let live = true;
    void bridge
      .listImportSources()
      .then((listed) => {
        if (live) {
          setImportSources(listed.sources);
          setImportSourcesError(false);
        }
      })
      .catch(() => {
        if (live) setImportSourcesError(true);
      });
    return () => {
      live = false;
    };
  }, [bridge, shown, blank, importSources, importSourcesError]);
  useLayoutEffect(() => {
    if (!bridge || !shown) return;
    const dialog = dialogRef.current;
    const viewport = viewportRef.current;
    if (!dialog || !viewport) return;
    const measure = () => {
      const rect = viewport.getBoundingClientRect();
      // The native view cannot follow the panel's opening transform.
      const animating = dialog
        .getAnimations?.()
        .some(
          (animation) => animation.pending || animation.playState === "running",
        );
      void bridge
        .setViewport({
          x: Math.max(0, rect.x),
          y: Math.max(0, rect.y),
          width: Math.max(0, rect.right - Math.max(0, rect.x)),
          height: Math.max(0, rect.bottom - Math.max(0, rect.y)),
          visible:
            isTopmost() && !animating && !blank && !pageHidden && !firstLoad,
        })
        .catch(() => undefined);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    if (dialog.parentElement) observer.observe(dialog.parentElement);
    dialog.addEventListener("animationend", measure);
    dialog.addEventListener("animationcancel", measure);
    const unsubscribe = subscribeToJobFinderOverlays(measure);
    window.addEventListener("resize", measure);
    const frame = requestAnimationFrame(measure);
    return () => {
      observer.disconnect();
      unsubscribe();
      cancelAnimationFrame(frame);
      dialog.removeEventListener("animationend", measure);
      dialog.removeEventListener("animationcancel", measure);
      window.removeEventListener("resize", measure);
      void bridge
        .setViewport({ x: 0, y: 0, width: 0, height: 0, visible: false })
        .catch(() => undefined);
    };
  }, [
    bridge,
    shown,
    blank,
    pageHidden,
    firstLoad,
    state.presentation,
    isTopmost,
  ]);
  useEffect(() => {
    if (!bridge || !shown) return;
    if (!overlayRequested) {
      setPageHidden(false);
      setSnapshot(null);
      return;
    }
    if (blank) {
      setPageHidden(true);
      return;
    }
    let cancelled = false;
    void bridge
      .captureActivePage()
      .then((still) => {
        if (cancelled) return;
        setSnapshot(still.dataUrl);
        setPageHidden(true);
      })
      .catch(() => {
        if (!cancelled) setPageHidden(true);
      });
    return () => {
      cancelled = true;
    };
  }, [bridge, shown, blank, overlayRequested]);
  const lastRouteKeyRef = useRef(props.routeKey);
  useEffect(() => {
    const previous = lastRouteKeyRef.current;
    lastRouteKeyRef.current = props.routeKey;
    if (
      previous !== undefined &&
      props.routeKey !== undefined &&
      previous !== props.routeKey &&
      shown
    ) {
      minimize();
    }
  }, [props.routeKey, shown, minimize]);

  useEffect(() => {
    if (!shown) return;
    const expanded = state.presentation === "expanded";
    const shellContent = !expanded
      ? document.querySelector<HTMLElement>("[data-job-finder-shell-content]")
      : null;
    const shellHeader = !expanded
      ? document.querySelector<HTMLElement>("[data-job-finder-shell-header]")
      : null;
    // In peek mode, keep the left-rail navigation interactive so clicking
    // Applications / Needs you / Find jobs navigates cleanly in one click.
    const targets: HTMLElement[] = shellContent
      ? [shellContent, ...(shellHeader ? [shellHeader] : [])]
      : (() => {
          const root = document.getElementById("root");
          return root ? [root] : [];
        })();
    const previousInert = targets.map((node) => [node, node.inert] as const);
    for (const node of targets) node.inert = true;
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || !isTopmost()) return;
      if (event.key === "Escape") {
        event.preventDefault();
        if (passwordPanel) setPasswordPanel(false);
        else if (importPanel) setImportPanel(null);
        else if (menuOpen) setMenuOpen(false);
        else minimize();
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "l") {
        event.preventDefault();
        addressRef.current?.focus();
        addressRef.current?.select();
      }
      if (event.key === "Tab") {
        const items = [
          ...(dialogRef.current?.querySelectorAll<HTMLElement>(
            "button:not(:disabled), input:not(:disabled), a[href]",
          ) ?? []),
        ].filter((item) => item.getClientRects().length > 0);
        const first = items[0];
        const last = items.at(-1);
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener("keydown", keydown);
    return () => {
      document.removeEventListener("keydown", keydown);
      for (const [node, wasInert] of previousInert) node.inert = wasInert;
      triggerRef.current?.focus();
    };
  }, [
    shown,
    state.presentation,
    blank,
    isTopmost,
    minimize,
    importPanel,
    menuOpen,
    passwordPanel,
  ]);
  // The address bar takes focus when the person opens an empty browser, not
  // whenever the page goes blank under them (a sent form's tab closing).
  const wasShown = useRef(false);
  useEffect(() => {
    if (!shown) {
      if (wasShown.current && signingIn) workThrough.pause();
      wasShown.current = false;
      return;
    }
    if (wasShown.current) return;
    wasShown.current = true;
    if (blank) addressRef.current?.focus();
  }, [shown, blank, signingIn]);
  useEffect(() => {
    if (!menuOpen) return;
    const close = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [menuOpen]);
  useEffect(() => {
    if (!shown) {
      setMenuOpen(false);
      setPasswordPanel(false);
      setImportPanel(null);
      setImportSourcesError(false);
    }
  }, [shown]);

  async function closeBrowser() {
    setMenuOpen(false);
    const hadOpenPages = state.tabs.some((tab) => tab.url !== "about:blank");
    const closed = await command({ type: "close" });
    if (!closed) return;
    showToast({
      id: "browser-closed",
      title: `${JOB_FINDER_BROWSER_LABEL} closed`,
      description: hadOpenPages
        ? "Tabs closed. Your sign-ins and saved passwords stay on this device. Use Hide next time to keep a form open."
        : "Your sign-ins and saved passwords stay on this device. Select Browser to return.",
      scope: "app",
      duration: 9_000,
      action: {
        label: REOPEN_JOB_FINDER_BROWSER_ACTION,
        onClick: () => void command({ type: "open" }),
      },
    });
  }

  async function openImportPicker() {
    if (!bridge) return;
    setMenuOpen(false);
    setPasswordPanel(false);
    setImportPanel({ step: "loading" });
    try {
      const listed = await bridge.listImportSources();
      setImportSources(listed.sources);
      setImportSourcesError(false);
      setImportPanel({
        step: "pick",
        sources: listed.sources,
        note: listed.note,
      });
    } catch {
      setImportPanel({
        step: "done",
        ok: false,
        status: "failed",
        message: "Installed browsers couldn’t be checked right now.",
        retryMode: "list",
      });
    }
  }
  async function importFrom(source: DesktopBrowserImportSource) {
    if (!bridge) return;
    setImportPanel({ step: "importing", source });
    try {
      const result = await bridge.importFromBrowser({ sourceId: source.id });
      setImportPanel({
        step: "done",
        ok: result.status === "imported",
        status: result.status,
        message: result.message,
        googleSignInNotice: result.googleSignInNotice,
        source,
        browserLabel: source.browserLabel,
        profileLabel: source.profileLabel,
        cookieCount: result.cookieCount,
        siteCount: result.siteCount,
        counts: result.counts,
        ...(result.status === "cancelled" || result.status === "failed"
          ? { retryMode: "source" as const }
          : {}),
      });
    } catch {
      setImportPanel({
        step: "done",
        ok: false,
        status: "failed",
        source,
        browserLabel: source.browserLabel,
        profileLabel: source.profileLabel,
        message:
          "The import couldn’t finish. Your existing sign-ins are still available.",
        retryMode: "source",
      });
    }
  }

  /** Opens Google's sign-in in a tab of the person's own, here. */
  async function signInToGoogleHere() {
    setImportPanel(null);
    if (!blank) await command({ type: "new_tab" });
    await command({ type: "navigate", url: GOOGLE_SIGN_IN_URL });
  }

  async function openSiteForSignIn() {
    setImportPanel(null);
    if (!blank) await command({ type: "new_tab" });
    requestAnimationFrame(() => addressRef.current?.focus());
  }

  function openSavedPasswordsFromImport() {
    setImportPanel(null);
    setPasswordPanel(true);
  }

  async function doneCheckNow() {
    if (checkingNow) return;
    setMessage(null);
    if (handoff?.applicationId && !handoff.source) {
      await applicationCheck.start(() =>
        command({ type: "resume", preserveHeldTabs: true }),
      );
      return;
    }
    const finish = (message: string) =>
      setCheck((current) =>
        current?.key === checkKey ? { key: checkKey, message } : current,
      );
    setCheck({ key: checkKey, message: null });
    try {
      const { needsYou: tasks } = window.nestor;
      let target = handoff;
      if (
        target &&
        paused &&
        !(await command({ type: "resume", preserveHeldTabs: true }))
      ) {
        finish("Nestor couldn’t resume. Try again.");
        return;
      }
      if (!target) {
        // Older browser notices have no task binding. Never check every form
        // on one host, or the only open task on an unrelated site.
        const kinds = ["sign_in", "captcha", "mfa", "other"] as const;
        const pages = await Promise.all(
          kinds.map((kind) => tasks.run("list_needs_you", { kind, limit: 50 })),
        );
        const origin = active && URL.parse(active.url)?.origin;
        const matches = pages
          .flatMap((page) => page.rows)
          .filter(
            (task) =>
              !task.blockedUrl &&
              task.kind !== "question" &&
              origin &&
              [task.pageUrl, task.source?.url, task.scope.siteOrigin].some(
                (url) => url && URL.parse(url)?.origin === origin,
              ),
          );
        const match = matches[0];
        if (
          !match ||
          matches.length !== 1 ||
          pages.some((page) => page.nextCursor)
        ) {
          finish(
            "Open the specific step from Needs you so Nestor can check the right page.",
          );
          return;
        }
        target = { id: match.id, source: !!match.source };
        if (!(await command({ type: "resume" }))) {
          finish("Nestor couldn’t resume. Try again.");
          return;
        }
      }
      // A bound application reclaims its own tab through checkAccess. The
      // browser-wide Resume command would also release unrelated held forms.
      const { id } = target;
      if (target.source) {
        const started = await tasks.run("retry_need", { id });
        // The IPC acknowledges queueing. The parked tab's notice follows
        // this site's actual result, even across tab changes and Stop.
        if (started && handoff?.source)
          setCheck((current) => (current?.key === checkKey ? null : current));
        else finish(started
          ? "Check requested. Follow its progress in Find jobs."
          : "This sign-in is no longer waiting.");
        return;
      }
      if (await tasks.run("check_need", { id })) {
        finish("Checked — waiting applications are continuing.");
        return;
      }
      const now = await tasks.run("get_need", { id });
      finish(
        !now
          ? "This step is no longer waiting."
          : now.checkPending ||
              now.applications.some(
                (app) => app.state === "running" || app.state === "queued",
              )
            ? "Nestor is checking this application. The step stays open until the site lets it continue."
            : "This step is still open. Finish it on the page, then check again.",
      );
    } catch (error) {
      finish(
        describeFailure(error, {
          unknownSentence: "Couldn’t check right now. Try again.",
        }).userMessage,
      );
    }
  }

  const status =
    state.phase === "closing"
      ? "Closing"
      : state.phase === "closed"
        ? "Closed"
        : state.phase === "pausing"
          ? "Pausing…"
          : busy
            ? // Every running step names itself in plain words ("Finding
              // jobs", "Preparing application"); "Agent" is an internal noun,
              // so the fallback says what is happening instead.
              (state.activity ?? "Working in this browser")
            : needsYou
              ? (state.attention?.title ?? "Needs you")
              : paused
                ? "You’re in control"
                : "Ready";
  const triggerState =
    state.phase === "closed" || state.phase === "closing"
      ? paused
        ? "paused"
        : "closed"
      : needsYou
        ? "needs-you"
        : busy
          ? "working"
          : paused
            ? "paused"
            : "open";
  // The dot means the browser wants a look: working, waiting on the person,
  // or theirs to drive. A browser that is only open and idle ("Ready") has
  // nothing to say, so it shows no mark (its name still says Ready).
  const quietTrigger = triggerState === "closed" || triggerState === "open";
  const importable = (importSources ?? []).filter((source) => source.supported);
  const importableBrowsers = [
    ...new Set(importable.map((source) => source.browserLabel)),
  ];
  const allWelcomeSourcesLocked =
    !!importSources?.length &&
    !importable.length &&
    importSources.every((source) => isLockedImportNote(source.note));
  const orderedPickSources =
    importPanel?.step === "pick"
      ? orderImportSources(importPanel.sources)
      : [];
  const pickSupportedSources =
    importPanel?.step === "pick"
      ? importPanel.sources.filter((source) => source.supported)
      : [];
  const pickUnsupportedSources =
    importPanel?.step === "pick"
      ? importPanel.sources.filter((source) => !source.supported)
      : [];
  const pickAllUnsupported =
    importPanel?.step === "pick" &&
    importPanel.sources.length > 0 &&
    pickSupportedSources.length === 0;
  const pickSomeUnsupported = pickUnsupportedSources.length > 0;
  const pickAllUnsupportedLocked =
    pickUnsupportedSources.length > 0 &&
    pickUnsupportedSources.every((source) => isLockedImportNote(source.note));
  const pickHasDirectPasswordImport =
    importPanel?.step === "pick" &&
    importPanel.sources.some((source) => source.passwordImport?.supported);
  const pickSupportedNote =
    pickSupportedSources.find((source) => source.note)?.note ?? null;
  const outcomeSummary =
    importPanel?.step === "done"
      ? importOutcomeSummary(
          importPanel.status,
          importPanel.cookieCount,
          importPanel.siteCount,
          importPanel.counts?.existingSessions,
        )
      : null;
  const openPageCount = state.tabs.filter(
    (tab) => tab.url !== "about:blank",
  ).length;
  const hiddenPagesNote =
    !shown && openPageCount > 0
      ? openPageCount === 1
        ? "1 open tab kept — click to return without losing your form"
        : `${openPageCount} open tabs kept — click to return without losing your forms`
      : null;
  // Page load / crash errors always stay visible even when Needs you has 0 items.
  const hasPageError = !blank && state.attention?.kind === "error";
  // During a walk through sign-ins its own bar says what to do next.
  const canCheckNeedsYou =
    !blank &&
    !signingIn &&
    !hasPageError &&
    (needsYou || (!!state.attention && props.hasUnresolvedAttention !== false));
  const progress = !addingJob && !message ? application : null;
  const notice = message ?? progress?.text ?? checkMessage;
  const showCheckButton =
    canCheckNeedsYou && (!application || application.retry);
  const openCheckedApplication = async () => {
    if (progress?.next && props.onOpenNeed) {
      if (await command({ type: "minimize" }))
        props.onOpenNeed(progress.next.id, progress.applicationId);
      return;
    }
    const jobId = progress?.jobId;
    if (jobId && (await command({ type: "minimize" }))) {
      props.onOpenApplication?.(jobId);
    }
  };
  const showNotice = addingJob || !!notice || canCheckNeedsYou || hasPageError;
  const isSecure = !!active?.url.startsWith("https://");
  const currentAddress = blank ? "" : (active?.url ?? "");
  const typing = address.trim() !== "" && address !== currentAddress;
  const typedResolution = typing ? resolveBrowserAddress(address) : null;
  const willSearch = typedResolution?.kind === "search";

  const browserTriggerHint =
    triggerState === "needs-you"
      ? state.attention?.title && state.attention?.detail
        ? `${JOB_FINDER_BROWSER_LABEL} needs you · ${state.attention.title} — ${state.attention.detail}`
        : state.attention?.title
          ? `${JOB_FINDER_BROWSER_LABEL} needs you · ${state.attention.title} — click to open and complete this step`
          : `${JOB_FINDER_BROWSER_LABEL} needs your attention — click to open and continue`
      : `${JOB_FINDER_BROWSER_LABEL} · ${status}${hiddenPagesNote ? ` · ${hiddenPagesNote}` : ""}`;

  return (
    <>
      <HintTip content={browserTriggerHint} side="bottom">
        <button
          ref={triggerRef}
          className={`browser-peek-trigger is-${triggerState}`}
          data-status-slot={quietTrigger ? "empty" : "filled"}
          type="button"
          disabled={!bridge}
          aria-label={`${OPEN_JOB_FINDER_BROWSER_ACTION} · ${status}${hiddenPagesNote ? ` · ${hiddenPagesNote}` : ""}`}
          onClick={() => void command({ type: "open" })}
        >
          <span className="browser-trigger-icon">
            <BrowserGlyph size={16} />
          </span>
          {/* Same collapse as Tasks and Needs you: below 1100px the toolbar has
              to fit beside the section nav, and this label was the one that
              never gave way, so the toolbar overflowed onto "More". */}
          <span className="browser-trigger-label hidden @min-[75rem]/shell-header:inline">
            Browser
          </span>
          {/* The status follows the label (the glyph, when the label folds
              away below 1200px), where the other tools put their counts, so it
              never covers the glyph. With its label and nothing to show, the
              slot's width comes back as even padding and the label stays
              centred. */}
          {/* The slot is always drawn at one width (empty when there is
              nothing to say), so closed ↔ ready ↔ working never moves the
              header's other tools sideways. */}
          <span
            className={`browser-trigger-badge${quietTrigger ? " is-empty" : ""}`}
            style={
              triggerState === "needs-you" ? HEADER_ATTENTION_BADGE_STYLE : undefined
            }
            aria-hidden="true"
            data-browser-trigger-slot
            data-browser-trigger-status={quietTrigger ? undefined : true}
          >
            {triggerState === "needs-you" ? "!" : ""}
          </span>
        </button>
      </HintTip>
      {shown &&
        createPortal(
          <div
            className="browser-peek-backdrop"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget && isTopmost())
                minimize();
            }}
          >
            <div
              ref={dialogRef}
              role="dialog"
              aria-modal="true"
              aria-label={JOB_FINDER_BROWSER_LABEL}
              className={`browser-peek ${state.presentation === "expanded" ? "is-expanded" : ""} ${busy ? "is-working" : ""} ${needsYou ? "is-needs-you" : ""}`}
              style={
                props.chromeInsetStart
                  ? ({
                      "--browser-chrome-inset-start": props.chromeInsetStart,
                    } as CSSProperties)
                  : undefined
              }
            >
              <div className="browser-toolbar">
                <div className="browser-nav">
                  <button
                    type="button"
                    aria-label="Go back"
                    disabled={!active?.canGoBack}
                    onClick={() => void command({ type: "back" })}
                  >
                    <ArrowLeft size={16} />
                  </button>
                  <button
                    type="button"
                    aria-label="Go forward"
                    disabled={!active?.canGoForward}
                    onClick={() => void command({ type: "forward" })}
                  >
                    <ArrowRight size={16} />
                  </button>
                  <button
                    type="button"
                    aria-label={
                      active?.loading ? "Stop loading" : "Reload page"
                    }
                    disabled={!active || blank}
                    onClick={() =>
                      void command({
                        type: active?.loading ? "stop" : "reload",
                      })
                    }
                  >
                    {active?.loading ? (
                      <Square size={12} />
                    ) : (
                      <RotateCw size={14} />
                    )}
                  </button>
                </div>
                <form
                  className={`browser-address ${busy ? "is-working" : ""} ${needsYou ? "is-needs-you" : ""}`}
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (!address.trim()) return;
                    sentAddress.current = {
                      tabId: active?.id,
                      from: currentAddress,
                    };
                    void command({ type: "navigate", url: address });
                    addressRef.current?.blur();
                  }}
                >
                  <span className="browser-address-lead" aria-hidden="true">
                    {willSearch ? (
                      <Search size={13} />
                    ) : busy ? (
                      <LoaderCircle size={13} className="browser-spin" />
                    ) : isSecure ? (
                      <Lock size={12} />
                    ) : (
                      <Globe2 size={13} />
                    )}
                  </span>
                  <input
                    ref={addressRef}
                    aria-label="Website address"
                    placeholder="Search or enter a website address"
                    value={address}
                    onChange={(event) => setAddress(event.target.value)}
                    onFocus={(event) => event.currentTarget.select()}
                    onKeyDown={(event) => {
                      // Escape restores the current address and leaves the
                      // bar, as in any browser; it must not hide the panel.
                      // An empty bar has nothing to restore, so Escape hides.
                      if (event.key !== "Escape") return;
                      if (address === "" && currentAddress === "") return;
                      event.preventDefault();
                      setAddress(currentAddress);
                      event.currentTarget.blur();
                    }}
                    autoComplete="off"
                    spellCheck={false}
                  />
                  {(busy ||
                    state.phase === "pausing" ||
                    (paused && !needsYou)) && (
                    <span className="browser-address-status" aria-live="polite">
                      <span className="browser-address-status-dot" />
                      {status}
                    </span>
                  )}
                  {typing && (
                    <button
                      type="submit"
                      className="browser-address-go"
                      aria-label={
                        willSearch ? "Search the web" : "Go to website"
                      }
                    >
                      {willSearch ? "Search" : "Go"}
                      <ArrowUpRight size={14} />
                    </button>
                  )}
                </form>
                <div className="browser-window-actions">
                  {paused && !needsYou && state.phase !== "pausing" && (
                    <button
                      type="button"
                      className="browser-resume"
                      title="Hand the page back to the agent and resume activity"
                      onClick={() => void command({ type: "resume" })}
                    >
                      <Play size={12} />
                      Resume agent
                    </button>
                  )}
                  <button
                    type="button"
                    title="Saved passwords"
                    aria-label="Saved passwords"
                    onClick={() => {
                      setMenuOpen(false);
                      setImportPanel(null);
                      setPasswordPanel((open) => !open);
                    }}
                  >
                    <KeyRound size={16} />
                  </button>
                  <div className="browser-menu" ref={menuRef}>
                    <button
                      type="button"
                      aria-label="More browser actions"
                      aria-expanded={menuOpen}
                      aria-haspopup="menu"
                      onClick={() => setMenuOpen((open) => !open)}
                    >
                      <MoreHorizontal size={17} />
                    </button>
                    {menuOpen && (
                      <div className="browser-menu-list" role="menu">
                        <button
                          type="button"
                          role="menuitem"
                          disabled={blank}
                          title="Reload this tab using the browser’s original identity. Unsaved entries in this tab may be lost."
                          onClick={() => {
                            setMenuOpen(false);
                            void command({ type: "retry_verification" });
                          }}
                        >
                          <RotateCw size={14} /> Retry site verification
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          disabled={blank}
                          title="If verification keeps repeating, open the displayed address in your usual browser and apply by hand. Sign-ins and verification do not transfer back to Nestor."
                          onClick={() => {
                            setMenuOpen(false);
                            void command({ type: "open_in_browser" }).then(
                              (opened) => {
                                if (opened)
                                  setMessage(
                                    "Continue in your usual browser and apply by hand. Its sign-in and verification do not transfer back to Nestor. Nestor cannot observe or continue work in that browser.",
                                  );
                              },
                            );
                          }}
                        >
                          <ArrowUpRight size={14} /> Open in my browser
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          disabled={blank || busy || addingJob}
                          onClick={() => void addJob()}
                        >
                          <Plus size={14} />{" "}
                          {addingJob ? "Adding job…" : "Add this job"}
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          disabled={state.tabs.length >= 8}
                          onClick={() => {
                            setMenuOpen(false);
                            void command({ type: "new_tab" });
                          }}
                        >
                          <Plus size={14} /> New tab
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setMenuOpen(false);
                            void command({ type: "close_finished_tabs" });
                          }}
                        >
                          <X size={14} /> Close finished tabs
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => void openImportPicker()}
                        >
                          <Import size={14} /> Import cookies from another
                          browser…
                        </button>
                        <span className="browser-menu-separator" />
                        <button
                          type="button"
                          role="menuitem"
                          className="is-danger"
                          onClick={() => void closeBrowser()}
                        >
                          <X size={14} /> Close browser
                        </button>
                        <span className="browser-menu-hint">
                          Closes tabs and unsaved forms and stops the agent.
                          Sign-ins and saved passwords stay on this device.
                          Use Hide to keep a form open.
                        </span>
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    title={
                      state.presentation === "expanded"
                        ? "Shrink to peek"
                        : "Fill the window"
                    }
                    aria-label={
                      state.presentation === "expanded"
                        ? "Shrink to peek"
                        : "Fill the window"
                    }
                    onClick={() =>
                      void command({
                        type: "expand",
                        expanded: state.presentation !== "expanded",
                      })
                    }
                  >
                    {state.presentation === "expanded" ? (
                      <Minimize2 size={15} />
                    ) : (
                      <Maximize2 size={15} />
                    )}
                  </button>
                  <button
                    type="button"
                    className="browser-hide"
                    title="Hide browser — keeps open tabs, forms, and agent activity. Return anytime from the Browser button at the top."
                    aria-label="Hide browser"
                    onClick={minimize}
                  >
                    <ChevronDown size={15} aria-hidden="true" />
                    <span>Hide</span>
                  </button>
                </div>
              </div>
              {state.tabs.length > 1 && (
                <div
                  className="browser-tabs"
                  role="tablist"
                  aria-label="Browser tabs"
                >
                  {state.tabs.map((tab) => (
                    <div
                      className={`browser-tab ${tab.id === active?.id ? "is-active" : ""}`}
                      key={tab.id}
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={tab.id === active?.id}
                        title={tab.title}
                        onClick={() =>
                          void command({ type: "select_tab", tabId: tab.id })
                        }
                      >
                        {/* The site's own icon (14px), or a readable
                            neutral globe, not an 11px grey dot. */}
                        {tab.loading || tab.checkingSite ? (
                          <LoaderCircle size={14} className="browser-spin" />
                        ) : (
                          <SiteIcon url={tab.url} />
                        )}
                        <span>{tabLabel(tab)}</span>
                      </button>
                      <button
                        type="button"
                        aria-label={`Close tab ${tabLabel(tab)}`}
                        onClick={() =>
                          void command({ type: "close_tab", tabId: tab.id })
                        }
                      >
                        <X size={11} />
                      </button>
                    </div>
                  ))}
                  <button
                    className="browser-add-tab"
                    type="button"
                    disabled={state.tabs.length >= 8}
                    aria-label="New browser tab"
                    onClick={() => void command({ type: "new_tab" })}
                  >
                    <Plus size={14} />
                  </button>
                </div>
              )}
              {restored && (
                <div className="browser-notice" role="status" data-browser-access-result>
                  <Check size={16} className="shrink-0 text-(--success-text)" />
                  <div className="browser-notice-text flex-1">
                    <strong>Nestor can read {restored.site} again</strong>.{" "}
                    <span>Sign-in cleared from Needs you.</span>
                  </div>
                  <button type="button" aria-label="Dismiss sign-in result" onClick={() => setRestored(null)}>
                    <X size={14} />
                  </button>
                </div>
              )}
              {signingIn && walk ? (
                <div
                  className="browser-notice is-walk"
                  role="status"
                  data-browser-walk
                >
                  <span className="browser-notice-text">
                    <strong>
                      {signingIn.siteKind === "captcha"
                        ? "Verifying"
                        : "Signing in"}
                    </strong>{" "}
                    · {signingIn.label} · {walk.index + 1} of{" "}
                    {walk.items.length}
                  </span>
                  <button
                    type="button"
                    className="browser-notice-action"
                    onClick={() => workThrough.doneWithSite()}
                  >
                    {walk.index + 1 < walk.items.length
                      ? "Done, next site"
                      : "Done"}
                  </button>
                  <button
                    type="button"
                    className="browser-notice-action"
                    onClick={() => workThrough.skip()}
                  >
                    Skip
                  </button>
                </div>
              ) : null}
              {showNotice && (
                <div
                  className={`browser-notice ${(showCheckButton || hasPageError) && !message ? "is-needs-you" : ""}`}
                  data-browser-application-check={progress?.applicationId}
                  role="status"
                >
                  <span className="browser-notice-text">
                    {progress ? (
                      <>
                        <strong>{progress.text}</strong> · {progress.title}
                      </>
                    ) : addingJob ? (
                      "Adding this job…"
                    ) : (
                      <>
                        {!message && state.attention && (
                          <strong>{state.attention.title}. </strong>
                        )}
                        {notice ??
                          state.attention?.detail ??
                          (canCheckNeedsYou
                            ? "Finished on this page? Let Nestor check and continue."
                            : null)}
                      </>
                    )}
                  </span>
                  {savedJob && !addingJob ? (
                    <button
                      type="button"
                      className="browser-notice-action"
                      disabled={shortlisting}
                      onClick={() => void shortlistSavedJob()}
                    >
                      {shortlisting ? "Shortlisting…" : "Shortlist"}
                    </button>
                  ) : null}
                  {progress?.jobId &&
                  !progress.pending &&
                  !progress.retry &&
                  (props.onOpenApplication ||
                    (progress.next && props.onOpenNeed)) ? (
                    <button
                      type="button"
                      className="browser-notice-action"
                      data-browser-open-application={
                        progress.next && props.onOpenNeed
                          ? undefined
                          : progress.jobId
                      }
                      data-browser-open-need={
                        props.onOpenNeed ? progress.next?.id : undefined
                      }
                      onClick={() => void openCheckedApplication()}
                    >
                      {progress.next && props.onOpenNeed
                        ? progress.next.action
                        : progress.review
                          ? "Review application"
                          : "View application"}
                    </button>
                  ) : null}
                  {hasPageError && !addingJob && !message ? (
                    <button
                      type="button"
                      className="browser-notice-action"
                      data-browser-error-reload
                      onClick={() => void command({ type: "reload" })}
                    >
                      <RotateCw size={14} aria-hidden="true" />
                      Reload
                    </button>
                  ) : null}
                  {showCheckButton && !addingJob && (!savedJob || handoff) ? (
                    <button
                      type="button"
                      className="browser-notice-action is-primary-handback"
                      data-browser-done-check-now
                      disabled={checkingNow}
                      onClick={() => void doneCheckNow()}
                    >
                      {checkingNow ? (
                        <LoaderCircle
                          size={14}
                          className="browser-spin"
                          aria-hidden="true"
                        />
                      ) : (
                        <RotateCw size={14} aria-hidden="true" />
                      )}
                      {checkingNow ? "Checking…" : CONFIRM_STEP_DONE_ACTION}
                    </button>
                  ) : null}
                  {notice && !addingJob && !progress?.pending ? (
                    <button
                      type="button"
                      aria-label="Dismiss browser message"
                      onClick={() => {
                        if (progress) applicationCheck.dismiss();
                        setCheck(null);
                        setMessage(null);
                        setSavedJob(null);
                      }}
                    >
                      <X size={14} />
                    </button>
                  ) : !progress && !canCheckNeedsYou && paused ? (
                    <button
                      type="button"
                      className="browser-notice-action"
                      onClick={() => void command({ type: "resume" })}
                    >
                      Done, resume agent
                    </button>
                  ) : null}
                </div>
              )}
              {state.passwordPrompt && bridge && (
                <BrowserPasswordOffer
                  key={state.passwordPrompt.id}
                  prompt={state.passwordPrompt}
                  bridge={bridge}
                  message={setMessage}
                />
              )}
              <div
                ref={viewportRef}
                className={`browser-page-viewport ${blank ? "is-blank" : ""} ${pageHidden && !blank ? "is-covered" : ""}`}
              >
                {firstLoad && !pageHidden ? (
                  <div
                    aria-live="polite"
                    className="browser-page-loading"
                    data-browser-page-loading
                    role="status"
                  >
                    <span className="browser-page-loading-host">
                      <LoaderCircle size={14} className="browser-spin" />
                      Loading {pageHost || "the page"}…
                    </span>
                    <span aria-hidden className="skeleton w-2/5" />
                    <span aria-hidden className="skeleton w-11/12" />
                    <span aria-hidden className="skeleton w-4/5" />
                    <span aria-hidden className="skeleton w-3/5" />
                    <span aria-hidden className="skeleton mt-4 w-1/3" />
                    <span aria-hidden className="skeleton w-10/12" />
                    <span aria-hidden className="skeleton w-9/12" />
                  </div>
                ) : !blank && !pageHidden && active ? (
                  <p className="browser-page-cue" data-browser-page-cue>
                    {active.loading ? (
                      <LoaderCircle size={14} className="browser-spin" />
                    ) : null}
                    {active.loading ? `Loading ${pageHost}…` : pageHost}
                  </p>
                ) : null}
                {pageHidden && !blank && snapshot && (
                  <img
                    className="browser-page-snapshot"
                    src={snapshot}
                    alt=""
                    aria-hidden="true"
                    draggable={false}
                  />
                )}
                {passwordPanel && bridge && (
                  <BrowserPasswordPanel
                    bridge={bridge}
                    tabId={state.activeTabId}
                    close={() => setPasswordPanel(false)}
                  />
                )}
                {blank && !importPanel && !passwordPanel && (
                  <div className="browser-welcome">
                    <div className="browser-welcome-icon">
                      <BrowserGlyph size={24} />
                    </div>
                    <h2>Your browser, right here.</h2>
                    <p>
                      Sign in to job sites once. Nestor browses in these same
                      tabs, and you can step in whenever it needs you.
                    </p>
                    <div className="browser-welcome-actions">
                      <button
                        type="button"
                        className="browser-welcome-go"
                        onClick={() => addressRef.current?.focus()}
                      >
                        Open a website
                      </button>
                      {importable.length > 0 && (
                        <button
                          type="button"
                          className="browser-welcome-secondary"
                          onClick={() => void openImportPicker()}
                        >
                          <Import size={14} />
                          Import cookies from{" "}
                          {importableBrowsers.length === 1
                            ? importableBrowsers[0]
                            : importableBrowsers.length === 2
                              ? importableBrowsers.join(" or ")
                              : "another browser"}
                        </button>
                      )}
                      <button
                        type="button"
                        className="browser-welcome-secondary"
                        onClick={() => void signInToGoogleHere()}
                      >
                        Sign in to Google here
                      </button>
                      {importSources &&
                        importSources.length > 0 &&
                        !importable.length && (
                          <>
                            <button
                              type="button"
                              className="browser-welcome-secondary"
                              onClick={() => void openImportPicker()}
                            >
                              View browser profiles
                            </button>
                            <button
                              type="button"
                              className="browser-welcome-secondary"
                              onClick={() => setPasswordPanel(true)}
                            >
                              <KeyRound size={14} />
                              Saved passwords
                            </button>
                          </>
                        )}
                    </div>
                    {importSources?.length && !importable.length ? (
                      <p data-browser-welcome-import-note>
                        {allWelcomeSourcesLocked
                          ? "Your other browser profiles lock their cookies on this device, so sessions can’t be imported automatically. Open a job site or sign in to Google here once — Nestor keeps your session — or open Saved passwords to import a password CSV."
                          : "None of your other browser profiles have cookies ready to import right now. Open a job site or sign in to Google here once — Nestor keeps your session — or open Saved passwords to import a password CSV."}
                      </p>
                    ) : importSources !== null && importSources.length === 0 ? (
                      <p data-browser-welcome-import-note>
                        No other browser profiles with cookies were found on
                        this device. Open a job site or sign in to Google here
                        once — Nestor keeps your session on this device.
                      </p>
                    ) : importSourcesError ? (
                      <p data-browser-welcome-import-note>
                        Installed browser profiles couldn’t be checked right
                        now. You can still sign in directly here or check
                        profiles from the browser menu.
                      </p>
                    ) : (
                      <p>Cookie import skips Google sign-ins.</p>
                    )}
                    <div
                      className="browser-welcome-summary"
                      data-browser-setup-summary
                    >
                      <div>
                        <strong>Kept on this device</strong>
                        <span>
                          Nestor keeps cookies and saved passwords on this
                          device when you close the browser or restart the app.
                        </span>
                      </div>
                      <div>
                        <strong>May need a fresh sign-in</strong>
                        <span>
                          Sign in to Google here. Other sites may ask you to
                          sign in again if cookies expire or they need to
                          verify your identity.
                        </span>
                      </div>
                      <div>
                        <strong>Hide without losing a form</strong>
                        <span>
                          Choose Hide or press Esc to keep your tabs open.
                          Select Browser to return. Close browser discards
                          unsaved forms.
                        </span>
                      </div>
                    </div>
                  </div>
                )}
                {importPanel && (
                  <div className="browser-import">
                    <div className="browser-import-card">
                      <div className="browser-import-head">
                        <div>
                          <h3>Import browser cookies</h3>
                          {importPanel.step !== "done" && (
                            <p>
                              {pickAllUnsupported
                                ? pickAllUnsupportedLocked
                                  ? "These browsers lock their cookies on this device, so Nestor can’t import their active sign-in sessions."
                                  : "None of these browser profiles have cookies Nestor can import right now. Check each profile’s note below, or sign in directly here."
                                : pickSomeUnsupported &&
                                    pickSupportedSources.length > 0
                                  ? pickAllUnsupportedLocked
                                    ? "Choose an available browser profile to copy its cookies into Nestor. Profiles locked by their browser can’t be imported here."
                                    : "Choose an available browser profile to copy its cookies into Nestor. Unavailable profiles list why they can’t be selected."
                                  : "Choose a profile to copy its cookies. Nestor keeps your existing sign-ins. Google and some sites may ask you to sign in again."}
                            </p>
                          )}
                        </div>
                        <button
                          type="button"
                          aria-label="Close import"
                          onClick={() => setImportPanel(null)}
                        >
                          <X size={16} />
                        </button>
                      </div>
                      {importPanel.step === "loading" && (
                        <div className="browser-import-empty">
                          <LoaderCircle size={16} className="browser-spin" />
                          Looking for browsers on this device…
                        </div>
                      )}
                      {importPanel.step === "pick" &&
                        (importPanel.sources.length === 0 ? (
                          <div className="browser-import-empty">
                            {importPanel.note ??
                              "No other browser profiles with cookies were found on this device."}
                          </div>
                        ) : (
                          <ul className="browser-import-list">
                            {orderedPickSources.map((source) => (
                              // Each supported row is named by its browser and
                              // profile ("Google Chrome Jamie"). The shared
                              // Keychain note belongs in the footer, while
                              // unavailable rows explain why they are disabled.
                              <li key={source.id}>
                                <button
                                  type="button"
                                  className="browser-import-source"
                                  disabled={!source.supported}
                                  onClick={() => void importFrom(source)}
                                >
                                  <BrowserBrandMark browser={source.browser} />
                                  <span className="browser-import-source-text">
                                    <span>{source.browserLabel}</span>
                                    <small>
                                      {source.profileLabel}
                                      {!source.supported &&
                                        " · cookies unavailable for import"}
                                    </small>
                                    {!source.supported && source.note && (
                                      <small className="browser-import-source-note">
                                        {source.note}
                                      </small>
                                    )}
                                  </span>
                                  {source.supported ? (
                                    <ArrowUpRight size={15} />
                                  ) : null}
                                </button>
                              </li>
                            ))}
                          </ul>
                        ))}
                      {importPanel.step === "pick" &&
                        (importPanel.sources.length === 0 ||
                          pickSomeUnsupported) && (
                          <div
                            className="browser-import-unavailable"
                            data-browser-import-unavailable={
                              importPanel.sources.length === 0
                                ? "none"
                                : pickAllUnsupported
                                  ? "all"
                                  : "partial"
                            }
                          >
                            <h4>
                              {pickSomeUnsupported &&
                              pickSupportedSources.length > 0
                                ? "For disabled browser profiles"
                                : "How to proceed in Nestor’s browser"}
                            </h4>
                            <p>
                              {pickSomeUnsupported &&
                              pickSupportedSources.length > 0
                                ? "You can still import cookies from the enabled profiles above. For other sites, sign in here."
                                : "Open a job site or sign in to Google directly in Nestor’s browser once. Nestor keeps your session for future visits."}
                            </p>
                            <p>
                              {pickHasDirectPasswordImport
                                ? "Saved passwords are still available separately, from a browser or a password CSV."
                                : "You can import a password CSV in Saved passwords."}
                            </p>
                            <div className="browser-import-unavailable-actions">
                              <button
                                className={`browser-import-google ${pickAllUnsupported || importPanel.sources.length === 0 ? "is-lead" : ""}`}
                                data-browser-import-open-site
                                type="button"
                                onClick={() => void openSiteForSignIn()}
                              >
                                Open a site to sign in
                              </button>
                              <button
                                className="browser-import-google"
                                data-browser-import-google-signin
                                type="button"
                                onClick={() => void signInToGoogleHere()}
                              >
                                Sign in to Google here
                              </button>
                              <button
                                className="browser-import-google"
                                data-browser-import-open-passwords
                                type="button"
                                onClick={openSavedPasswordsFromImport}
                              >
                                Saved passwords
                              </button>
                            </div>
                          </div>
                        )}
                      {importPanel.step === "importing" && (
                        <div className="browser-import-empty">
                          <LoaderCircle size={16} className="browser-spin" />
                          Importing cookies from{" "}
                          {importPanel.source.browserLabel}…
                        </div>
                      )}
                      {importPanel.step === "done" && (
                        <>
                          {importPanel.googleSignInNotice && (
                            <div className="browser-import-google-step">
                              <div>
                                <h4>Google sign-in in Nestor</h4>
                                <p>{importPanel.googleSignInNotice}</p>
                              </div>
                              <button
                                type="button"
                                className="browser-import-google is-lead"
                                onClick={() => void signInToGoogleHere()}
                              >
                                Sign in to Google here
                              </button>
                            </div>
                          )}
                          <div
                            role="status"
                            data-browser-import-outcome={importPanel.status}
                            className={`browser-import-result ${importPanel.ok ? "is-ok" : ""}`}
                          >
                            {importPanel.ok ? (
                              <Check size={16} />
                            ) : (
                              <KeyRound size={16} />
                            )}
                            <div className="browser-import-result-body">
                              <p className="browser-import-outcome-title">
                                <strong>
                                  {importOutcomeHeading(
                                    importPanel.status,
                                    importPanel.cookieCount,
                                    importPanel.counts?.existingSessions,
                                  )}
                                </strong>
                                {importPanel.browserLabel
                                  ? ` · ${importPanel.browserLabel}${importPanel.profileLabel ? ` (${importPanel.profileLabel})` : ""}`
                                  : null}
                              </p>
                              {outcomeSummary ? (
                                <p
                                  className="browser-import-summary"
                                  data-browser-import-summary
                                >
                                  {outcomeSummary}
                                </p>
                              ) : (
                                <p>{importPanel.message}</p>
                              )}
                              {importPanel.status === "imported" && (
                                <p className="browser-import-verify-note">
                                  Open a job site (or reload its sign-in page)
                                  to confirm you’re signed in. Some sites ask
                                  you to sign in again.
                                </p>
                              )}
                              {importPanel.counts &&
                                importPanel.counts.found >
                                  (importPanel.cookieCount ?? 0) && (
                                  <div className="browser-import-counts">
                                    <p>
                                      Not copied:{" "}
                                      {(
                                        importPanel.counts.found -
                                        (importPanel.cookieCount ?? 0)
                                      ).toLocaleString()}{" "}
                                      of{" "}
                                      {importPanel.counts.found.toLocaleString()}
                                    </p>
                                    <ul>
                                      {importLeftOutLines(
                                        importPanel.counts,
                                        importPanel.browserLabel ??
                                          "the other browser",
                                      ).map((line) => (
                                        <li key={line.text}>
                                          <span>
                                            {line.count.toLocaleString()}
                                          </span>
                                          <span>{line.text}</span>
                                        </li>
                                      ))}
                                    </ul>
                                  </div>
                                )}
                            </div>
                          </div>
                        </>
                      )}
                      {!(
                        importPanel.step === "pick" &&
                        (importPanel.sources.length === 0 || pickAllUnsupported)
                      ) && (
                        <div className="browser-import-foot">
                          {importPanel.step === "done" && !importPanel.ok ? (
                            <span>
                              {importPanel.status === "cancelled"
                                ? "Nothing was imported and your existing sign-ins weren’t changed. Try again to allow access, or sign in directly here."
                                : importPanel.status === "failed"
                                  ? "Your existing sign-ins in Nestor are still kept. Try again (closing the other browser first if it’s open), or sign in directly here."
                                  : "When a browser can’t share cookies, sign in to the site here. Nestor keeps that session for your next visit."}
                            </span>
                          ) : importPanel.step === "pick" &&
                            pickSupportedNote ? (
                            <div className="browser-import-foot-copy">
                              <span>{pickSupportedNote}</span>
                              <span>
                                This copies cookies only — skips Google
                                sign-ins and keeps existing Nestor sessions.
                                Import logins in Saved passwords.
                              </span>
                            </div>
                          ) : (
                            <span>
                              This copies cookies only. To import passwords,
                              open Saved passwords.
                            </span>
                          )}
                          {importPanel.step === "pick" &&
                            !pickSomeUnsupported && (
                              <div className="browser-import-actions">
                                <button
                                  type="button"
                                  className="browser-import-google"
                                  data-browser-import-open-passwords
                                  onClick={openSavedPasswordsFromImport}
                                >
                                  Saved passwords
                                </button>
                              </div>
                            )}
                          {importPanel.step === "done" && (
                            <div className="browser-import-actions">
                              {!importPanel.ok &&
                                importPanel.retryMode === "source" &&
                                importPanel.source && (
                                  <button
                                    className="browser-import-google is-lead"
                                    type="button"
                                    onClick={() =>
                                      void importFrom(importPanel.source!)
                                    }
                                  >
                                    Try again
                                  </button>
                                )}
                              {!importPanel.ok &&
                                importPanel.retryMode === "list" && (
                                  <button
                                    className="browser-import-google is-lead"
                                    type="button"
                                    onClick={() => void openImportPicker()}
                                  >
                                    Try again
                                  </button>
                                )}
                              {!importPanel.ok &&
                                importPanel.retryMode !== "list" && (
                                  <button
                                    className="browser-import-google"
                                    type="button"
                                    onClick={() => void openImportPicker()}
                                  >
                                    Choose another profile
                                  </button>
                                )}
                              <button
                                type="button"
                                className="browser-import-google"
                                data-browser-import-open-site
                                onClick={() => void openSiteForSignIn()}
                              >
                                {importPanel.ok
                                  ? "Open a site"
                                  : "Open a site to sign in"}
                              </button>
                              {(importPanel.ok ||
                                importPanel.status === "unsupported") && (
                                <button
                                  type="button"
                                  className="browser-import-google"
                                  data-browser-import-open-passwords
                                  onClick={openSavedPasswordsFromImport}
                                >
                                  Saved passwords
                                </button>
                              )}
                              {!importPanel.googleSignInNotice && (
                                <button
                                  type="button"
                                  className="browser-import-google"
                                  onClick={() => void signInToGoogleHere()}
                                >
                                  Sign in to Google here
                                </button>
                              )}
                              <button
                                type="button"
                                className={`browser-import-done ${importPanel.googleSignInNotice || importPanel.retryMode ? "is-quiet" : ""}`}
                                onClick={() => setImportPanel(null)}
                              >
                                Done
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
