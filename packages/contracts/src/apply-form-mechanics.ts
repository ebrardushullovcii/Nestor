import type {
  BrowserPasswordsList,
  BrowserGeneratedLoginResult,
  BrowserResolveAccountInput,
} from "./browser-passwords";
import type {
  BrowserPageImage,
  BrowserPointerInput,
} from "./browser-page-image";
import type {
  SubmissionActionRequest,
  SubmissionFieldAction,
} from "./application-authority";
/**
 * The raw shape of an application form, before any product meaning.
 *
 * These types are the seam between the browser layer, which can read and write
 * a page, and the workflow layer, which decides what any of it means. The
 * browser layer implements `ApplyRawPageHands`; nothing below that layer ever
 * needs to know what a resume field or a consent checkbox is.
 *
 * Nothing here crosses preload or IPC, so these are plain types rather than
 * schemas: the values are transient page reads, not persisted state.
 */

/**
 * Whether the browser reader could observe a human-readable value or selection
 * on this control, distinct from an empty control:
 * - "readable": value/selection (or empty state) was read cleanly (default when omitted).
 * - "opaque": the control holds a non-empty internal token (such as a UUID/WID)
 *   without a readable visible label or held items.
 * - "unreadable": a custom/composite/icon-only/shadow control whose selected
 *   value could not be reliably read from DOM text/value/options.
 */
export type ApplyControlValueReadability = "readable" | "opaque" | "unreadable";

const OPAQUE_CONTROL_VALUE_PATTERN =
  /^(?:(?=\d*[a-f])[\da-f]{32}|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/iu;

/** True when a trimmed string looks like an internal opaque ID (UUID or 32-hex WID with hex letters). */
export function isOpaqueControlValue(value: string): boolean {
  return OPAQUE_CONTROL_VALUE_PATTERN.test(value.trim());
}

/** Owning child document, without URL credentials, query or fragment. */
export interface ApplyFrameOwner {
  origin: string;
  pathname: string;
}

/**
 * Visible child iframe geometry and DOM readability facts observed alongside
 * the top document. Factual metadata only; never vetoes or caps actions.
 */
export interface RawApplyEmbeddedFrame {
  origin: string;
  name?: string;
  width: number;
  height: number;
  crossOrigin: boolean;
  readable: boolean;
  controlCount: number;
  actionCount: number;
}

export interface RawApplyControl {
  /** Per-node input, change or activation revision and focus. No event payloads. */
  interaction?: { editRevision: number; focused: boolean };
  /** Browser geometry and styling facts, without deciding whether to fill it. */
  visibility?: {
    x: number;
    y: number;
    width: number;
    height: number;
    viewportWidth: number;
    viewportHeight: number;
    inViewport: boolean;
    offCanvas: boolean;
    zeroSize: boolean;
    ariaHidden: boolean;
    cssHidden: boolean;
  };
  frame?: ApplyFrameOwner;
  /** Stable handle supplied by the browser when the control is inside a frame. */
  ref?: string;
  /** Position among the form controls on the page. Refs are built from this. */
  index: number;
  tagName: string;
  inputType: string;
  /** Native field constraints, without interpreting the question. */
  accept?: string;
  min?: string;
  max?: string;
  step?: string;
  maxLength?: number;
  role: string;
  id: string;
  name: string;
  /** Transient identity of the containing form/root within this page read. */
  scopeKey?: string;
  /** Native form owner position in this document, when present. */
  formIndex?: number;
  /** Transient identity of the nearest enclosing row/group within that form. */
  rowScopeKey?: string;
  /** Current visible calling code on this tel input's own collapsed country button. */
  phoneCallingCode?: string;
  /** The option held by the native country select next to a telephone input. */
  nativePhoneCountry?: { label: string; value: string };
  label: string;
  /** Help text beside the field, besides its label. */
  hint?: string;
  groupLabel: string;
  /** Identity of a radio or checkbox group's owning container in this read. */
  choiceGroupKey?: string;
  /** Named enclosing sections, outermost first, without interpreting their meaning. */
  sectionPath?: string[];
  /** Inside a document banner, navigation, search or footer landmark. */
  pageChrome?: boolean;
  placeholder: string;
  autocomplete: string;
  required: boolean;
  invalid: boolean;
  validationMessage: string;
  disabled: boolean;
  readOnly: boolean;
  visible: boolean;
  value: string;
  /** Presence only; the value of a code field is never retained in a page read. */
  secretValuePresent?: boolean;
  /** One of several inputs that share a verification-code prompt. */
  verificationCodeBox?: boolean;
  checked: boolean;
  multiple: boolean;
  options: string[];
  selectedOptionLabel: string;
  /**
   * The items a search box holds in the list inside its own field (a
   * Workday prompt's chosen pills), present when it has such a list. Its
   * value is then only the text typed to search.
   */
  selectedItems?: string[];
  /**
   * Present when the control's visible value/selection is opaque or unreadable,
   * distinguishing it from a genuinely empty control.
   */
  valueReadability?: ApplyControlValueReadability;
  /** What a file input's own field shows about its upload. */
  upload?: RawApplyUpload;
}

/** Privacy metadata only: this never prevents a model's field write. */
export function isVerificationCodeControl(
  control: Pick<
    RawApplyControl,
    "autocomplete" | "label" | "placeholder" | "name" | "id"
  > &
    Partial<
      Pick<RawApplyControl, "maxLength" | "groupLabel" | "verificationCodeBox">
    > & { groupedShortInputs?: boolean },
): boolean {
  return (
    control.verificationCodeBox === true ||
    /(?:^|\s)one-time-code(?:\s|$)/iu.test(control.autocomplete) ||
    /\b(?:otp|(?:verification|authentication|security|email|emailed|one[ -]?time)[ -]+(?:code|password)|\d+[ -]character code)\b/iu.test(
      `${control.label} ${control.placeholder}`,
    ) ||
    ((control.maxLength === 1 ||
      control.groupedShortInputs ||
      /\b(?:character|digit)\s+\d+\s+of\s+\d+\b/iu.test(control.label)) &&
      /\b(?:otp|(?:verification|authentication|security|email|emailed|one[ -]?time)[ -]+(?:code|password)|\d+[ -]character code|enter (?:the|your) code)\b/iu.test(
        control.groupLabel ?? "",
      )) ||
    /(?:^|[_\W])(?:otp|mfa|passcode|(?:verification|authentication|auth|security|email(?:ed)?|one[ _-]?time)[ _-]?code|security[ _-]?input)(?:\d|[_\W]|$)/iu.test(
      `${control.name} ${control.id}`,
    )
  );
}

export interface RawApplyUpload {
  /** Text the input points at with aria-describedby or aria-errormessage. */
  described: string;
  /** Text of the input's own field: the widest box holding no other field. */
  nearby: string;
  /** The browser's own file widget is on screen, showing the chosen name. */
  shown: boolean;
  /** Current browser FileList, empty when the native input holds no files. */
  inputFiles?: readonly { name: string; size: number }[];
  /** First file in the input, also used to correlate upload receipt evidence. */
  fileName?: string;
  fileSize?: number;
  /** The file selected by this runtime, even if the widget emptied its input. */
  selectedFileName?: string;
  /** That file's size, so a replaced file of the same name is told apart. */
  selectedFileSize?: number;
  /**
   * The input is named inside a POST multipart/form-data form, so the
   * form's own submission sends whatever file the input holds then (HTML
   * form submission). Not a storage receipt for any earlier request.
   */
  formSubmits?: boolean;
  /** Resolved action of that native multipart form. */
  formAction?: string;
  /** Distinguishes an ARIA refusal from native file validation. */
  ariaInvalid?: boolean;
  /** Visible error explicitly associated with the upload control. */
  error?: string;
  /**
   * The site's server on the request that carried this file: a 2xx, a
   * refusal, or still waiting. Absent when no such request was seen, as on
   * forms that send the file with the final submission. "unconfirmed" when
   * the read that hears the requests could not be tied to this control.
   */
  network?: "accepted" | "rejected" | "pending" | "unconfirmed";
  /** Bounded request facts only: no query, credentials or response body. */
  requests?: readonly {
    endpoint: string;
    status: number | null;
    blocked: boolean;
    /** Safe guard stage only; never body, answers, local paths or digests. */
    guardRefusal?: string;
  }[];
}

/**
 * Where an action or clickable sits on the page, read from the page itself:
 * the name of the part holding it (its fieldset legends, the label of the
 * dialog, region or section around it, or else the words beside it), and
 * whether that part is a form with fields. Nothing here says what to press.
 */
export interface RawApplyPlacement {
  /** Identity of the containing form or application dialog in this document. */
  scopeKey?: string;
  formIndex?: number;
  frame?: ApplyFrameOwner;
  section?: string;
  /** The short words nearest it, when they differ from its section. */
  nearby?: string;
  inForm?: boolean;
  /** For a toggle button: the question it answers is marked required. */
  sectionRequired?: boolean;
}

export interface RawApplyAction extends RawApplyPlacement {
  ref?: string;
  index: number;
  /** An explicit ARIA role, such as a tab implemented as a native button. */
  role?: string;
  label: string;
  visible: boolean;
  disabled: boolean;
  /** Resolved destination of the form this action would submit, if any. */
  formAction?: string;
  /** HTTP method of the form this action would submit, if any. */
  formMethod?: string;
  /** Pressing it submits its form: a submit button or input, not type=button. */
  submitsForm?: boolean;
  /** A toggle button's `aria-pressed` state; absent on ordinary buttons. */
  pressed?: boolean;
}

/** Exact current page action identified as final by the application policy. */
export interface ApplyFinalActionTarget {
  ref: string;
  label: string;
}

/**
 * One link on the page, as the browser resolved it.
 *
 * A job listing and the form it leads to are usually two different pages, so
 * the workflow layer has to be able to see the way through. Nothing here says
 * which link matters; that is a reading of the words, and it happens above.
 */
export interface RawApplyLink {
  frame?: ApplyFrameOwner;
  ref?: string;
  /** Position among the page's links. Refs are built from this. */
  index: number;
  label: string;
  /** Absolute for a web address; the raw attribute for any other scheme. */
  href: string;
  /** The anchor's own target attribute, empty when it has none. */
  target: string;
  visible: boolean;
  /** Distance from the top of the document in CSS pixels, for ranking only. */
  topOffset: number;
}

/**
 * Anything on the page a person could click that is not a form control, a
 * button, or a link.
 *
 * Sites are built out of divs with click handlers, cards, tiles, and custom
 * widgets. A harness that can only press `<button>` cannot use the web, so
 * everything clickable is reported and the model decides what it is.
 */
export interface RawApplyClickable extends RawApplyPlacement {
  ref?: string;
  index: number;
  /** The element's visible text, trimmed and bounded. */
  label: string;
  role: string;
  tagName: string;
  visible: boolean;
  disabled: boolean;
  topOffset: number;
}

/** One heading, so the model can see how the page is organised. */
export interface RawApplyHeading {
  level: number;
  text: string;
}

/** A tab or window the page opened for itself. */
export interface RawApplyOpenedTab {
  index: number;
  url: string;
  title: string;
}

/**
 * One visible description-list row (`dt` and its single `dd`), as a review
 * page shows it. A generic read: nothing here says what the row means.
 */
export interface RawApplySummaryRow {
  frame?: ApplyFrameOwner;
  label: string;
  value: string;
}

export interface RawApplyPage {
  /** Task-owned tabs. The original application remains bound while another is read. */
  tabs?: {
    id: string;
    url: string;
    title: string;
    active: boolean;
    primary: boolean;
  }[];
  navigationNote?: string;
  /** Monotonic count of non-GET/HEAD/OPTIONS page requests, independent of file matching. */
  networkMutationCount?: number;
  /** Visible `dt`/`dd` rows, outermost document first; absent when none. */
  summaryRows?: RawApplySummaryRow[];
  /** Visible child iframe geometry and DOM readability facts; absent when none. */
  embeddedFrames?: RawApplyEmbeddedFrame[];
  /** Transient account surface; never includes query, fragment or userinfo. */
  accountWindow?: {
    surface?: "same_tab";
    origin: string;
    pathname: string;
    /** Legacy observations may contain a remaining count; current mechanics do not impose one. */
    actionsLeft?: number;
    refusal?: { reason: "second_window"; detail: string };
  };
  url: string | null;
  title: string | null;
  bodyText: string;
  headings: RawApplyHeading[];
  controls: RawApplyControl[];
  actions: RawApplyAction[];
  links: RawApplyLink[];
  clickables: RawApplyClickable[];
  /** Tabs or windows the page opened while the run was on it. */
  openedTabs: RawApplyOpenedTab[];
  validationErrors: string[];
  stepLabel: string | null;
  /** True when the page is still loading; the model may wait and look again. */
  loading: boolean;
  /**
   * The server's word on each file Nestor gave a file field on this page,
   * kept even when the widget then removed the field (Greenhouse replaces
   * its input with the file's name once the upload lands).
   */
  uploads?: RawApplyUploadOutcome[];
  /**
   * What the page said through its own alert, confirm or prompt. Nestor
   * dismisses those and never shows them as a window; their text is here.
   */
  pageMessages?: RawApplyPageMessage[];
  /**
   * When the page's send was last pressed while sends were let through (the
   * person's own window, or the run's one authorized click): trusted input
   * pressed a final application control, excluding sign-in and wizard steps.
   */
  sendPressedAt?: string;
  /** Short receipt statements already present before that exact final press. */
  sendConfirmationBefore?: string[];
  /** Origin of the exact document whose final control the person pressed. */
  sendOrigin?: string;
  /** Visible receipt statements from the exact document, before body-text truncation. */
  submissionConfirmationMessages?: string[];
}

export interface RawApplyPageMessage {
  kind: "alert" | "confirm" | "prompt";
  text: string;
  /** When the page said it, in epoch milliseconds. */
  at: number;
}

export interface RawApplyUploadOutcome {
  fileName: string;
  network: NonNullable<RawApplyUpload["network"]>;
}

/** Exact retained form control chosen by browser-agent for a human handoff. */
export interface ApplicationFormActionHandoff {
  pageBindingKey: string;
  pageUrl: string;
  ref: string;
  label: string;
  formAction: string;
  formMethod: "POST";
}

/** Descriptive facts from an ordinary press; these never imply a send. */
export interface ApplyClickFacts {
  pageBefore: { origin: string | null; safePath: string | null };
  pageAfter: { origin: string | null; safePath: string | null };
  urlChanged: boolean;
  requestsAfterClick: SubmissionActionRequest[];
}

export type ApplyWriteResult = (
  | { ok: true; observedValue: string; attachedControlRef?: string }
  | {
      ok: false;
      error: string;
      /** `binding_changed`: refused before anything was pressed. */
      reason?: "option_not_offered" | "binding_changed";
      offeredOptions?: string[];
    }
) & {
  clickFacts?: ApplyClickFacts;
  /** Observed after the action, including when the site did not retain it. */
  controlState?: {
    present: boolean;
    value?: string;
    checked?: boolean;
    selected?: boolean;
    selectedOptions?: string[];
    selectedItems?: string[];
    valueReadability?: ApplyControlValueReadability;
  };
  /** An incomplete list is still useful page evidence, never proof of absence. */
  optionList?: {
    open: boolean;
    busy: boolean;
    options: string[];
    complete: boolean;
  };
};

export interface ApplyPickerOptions {
  options: string[];
  searchable: boolean;
  /** Number of offered labels in the list read, or null if its end was not observed. */
  totalCount: number | null;
}

export interface ApplyInspectPickerOptions {
  query?: string | undefined;
  signal?: AbortSignal | undefined;
  onProgress?: (() => void) | undefined;
}

export interface ApplySelectOptionOptions {
  signal?: AbortSignal | undefined;
  onProgress?: (() => void) | undefined;
}

/** Where following a link left the browser. */
export type ApplyNavigationResult =
  | { ok: true; url: string }
  | { ok: false; error: string };

/** One fresh, policy-approved click that may open one account window. */
export interface ApplyAccountWindowGrant {
  ref: string;
  frame: { origin: string; pathname: string } | null;
  writeOrigins: readonly string[];
  maxActions?: number;
  disclosableValues?: readonly string[];
}
export type ApplyAccountWindowResult =
  | { kind: "opened"; url: string }
  | { kind: "no_window"; url: string }
  | {
      kind: "refused";
      reason:
        | "ref_changed"
        | "frame_changed"
        | "busy"
        | "window_blocked"
        | "not_claimed"
        | "navigated_before_containment"
        | "second_window"
        | "aborted";
      detail: string;
    };

/** One file, already verified by whoever owns it, on its way into a form. */
export interface ApplyUploadFile {
  method?: "input" | "chooser" | "drop";
  name: string;
  mimeType: string;
  bytes: Uint8Array;
}

/**
 * Reading and writing one open application page.
 *
 * Implemented by the browser layer over its own page handle, which never
 * leaves that layer. Every method is a mechanic: none of them chooses a
 * control, an answer, or whether a write is allowed.
 */
export interface ApplyRawPageHands {
  /** Observe requests from a form after its initial send press. */
  watchFormMutations?: (
    origin: string,
    isCurrent: () => boolean,
    fieldAction?: () => SubmissionFieldAction | undefined,
  ) => {
    stop: () => void;
    flush: (signal?: AbortSignal) => Promise<SubmissionActionRequest[]>;
  };
  screenshot?: (frame?: string) => Promise<BrowserPageImage>;
  pointer?: (input: BrowserPointerInput) => Promise<ApplyWriteResult>;
  generateAccountCredential?: (input: {
    username: string;
    passwordRefs: string[];
  }) => Promise<BrowserGeneratedLoginResult>;
  resolveAccountCredential?: (
    input: BrowserResolveAccountInput,
  ) => Promise<boolean>;
  listAccountDrafts?: () => Promise<BrowserPasswordsList>;
  fillAccountDraft?: (ref: string, credentialId: string) => Promise<boolean>;
  openTab?: (url: string) => Promise<ApplyNavigationResult>;
  switchTab?: (tabId: string) => Promise<ApplyNavigationResult>;
  closeTab?: (tabId: string) => Promise<ApplyNavigationResult>;
  /** A handoff can keep the specific working tab alongside the original page. */
  closeAuxiliaryTabs?: (keepTabId?: string) => Promise<void>;
  /** Non-secret facts from opening the mailbox in the task's browser session. */
  readMailboxSession?: () => Promise<
    | { status: "signed_in"; accounts: { email: string; url: string }[] }
    | { status: "google_accounts_redirect" }
    | { status: "unknown" }
  >;
  /** Non-secret sign-in observations from identity providers in this browser context. */
  readProviderSessions?: () => Promise<
    { provider: string; status: "signed_in" | "unknown" }[]
  >;
  /** Host-only exact-site autofill. It never returns credentials. */
  prepareBrowserCredentials?: (url: string) => Promise<boolean>;
  listSavedCredentials?: () => Promise<BrowserPasswordsList>;
  fillSavedCredential?: (ref: string, credentialId: string) => Promise<boolean>;
  /** One host-autofilled existing-account JS sign-in press, never a native submit. */
  clickAuthorizedLoginAction?: (input: {
    ref: string;
    frame: { origin: string; pathname: string } | null;
    /** Current Profile identifier, for its existing saved-username fallback only. */
    identifier?: string;
  }) => Promise<ApplyWriteResult>;
  /** One exact POST form action, authorized by the workflow policy. */
  clickAuthorizedFormAction?: (ref: string) => Promise<ApplyWriteResult>;
  readPage: () => Promise<RawApplyPage>;
  fillText: (ref: string, value: string) => Promise<ApplyWriteResult>;
  /** Focus a field and type text with real key events, replacing existing text by default unless replace is false. */
  typeKeys?: (
    ref: string,
    text: string,
    options?: { replace?: boolean },
  ) => Promise<ApplyWriteResult>;
  chooseOption: (ref: string, optionLabel: string) => Promise<ApplyWriteResult>;
  /** Select one picker choice with optional cancellation and scan progress reporting. */
  selectOption?: (
    ref: string,
    optionLabel: string,
    options?: ApplySelectOptionOptions,
  ) => Promise<ApplyWriteResult>;
  /**
   * The choices a list or dropdown offers, read by opening it and closing it
   * again without choosing. Null when the list could not be read.
   */
  readOptions?: (ref: string) => Promise<string[] | null>;
  /** Read one picker's choices without choosing. */
  inspectPicker?: (
    ref: string,
    options?: ApplyInspectPickerOptions,
  ) => Promise<ApplyPickerOptions>;
  setToggle: (ref: string, checked: boolean) => Promise<ApplyWriteResult>;
  uploadFile: (ref: string, file: ApplyUploadFile) => Promise<ApplyWriteResult>;
  clickAction: (ref: string) => Promise<ApplyWriteResult>;
  /** Scroll to an action and report obstruction without pressing it. */
  checkAction?: (ref: string) => Promise<ApplyWriteResult>;
  /**
   * Opens what one of the page's links points at, in the same tab.
   *
   * Following a link is a read: it asks the site for a page it already
   * publishes and writes nothing. A link that would normally open a new tab
   * is followed in place, because a harness that loses the page it was working
   * on cannot finish the job.
   */
  followLink: (ref: string) => Promise<ApplyNavigationResult>;
  /** Visit an address. A fresh read explicitly opens even the current URL
   * with a GET. It never replays the request that produced the page. */
  navigate: (url: string, options?: { fresh: boolean }) => Promise<ApplyNavigationResult>;
  /** Presses anything on the page, whatever it is made of. */
  clickElement: (
    ref: string,
    options?: { applicationSend: boolean },
  ) => Promise<ApplyWriteResult>;
  /** Compatibility entry point: press the DOM control identified by this ref. */
  clickWithoutWrites?: (input: {
    ref: string;
    label: string;
    url: string;
    stepLabel: string | null;
  }) => Promise<ApplyWriteResult>;
  /**
   * Compatibility entry point: press the DOM control identified by this ref.
   * Legacy page/label/form metadata stays accepted but does not veto the call.
   */
  clickBoundAction?: (input: {
    ref: string;
    label: string;
    url: string;
    stepLabel: string | null;
    frame: ApplyFrameOwner | null;
    /** Workflow-approved non-final native save, bound to this exact POST. */
    nativeForm?: { action: string; method: "POST" };
  }) => Promise<ApplyWriteResult>;
  /** Presses a keyboard key on one element, or on the active page. */
  pressKey: (ref: string | undefined, key: string) => Promise<ApplyWriteResult>;
  /** Moves the page, so content that loads on scroll can be seen. */
  scroll: (
    direction: "down" | "up" | "top" | "bottom",
  ) => Promise<ApplyWriteResult>;
  /** Waits, for a page that is still settling. */
  wait: (milliseconds: number) => Promise<void>;
  goBack: () => Promise<ApplyNavigationResult>;
  /** Reads one element's text, or the page's, in full rather than excerpted. */
  readText: (ref?: string) => Promise<string>;
  /** Visible text with inline link destinations and semantic item boundaries. */
  readLinkedText?: () => Promise<string>;
  /**
   * Brings a tab the page opened into this one: the working tab goes to the
   * tab's address and the extra tab is closed. This compatibility navigation
   * does not affect the separate auxiliary tabs opened with openTab.
   */
  adoptOpenedTab?: (index: number) => Promise<ApplyNavigationResult>;
  /** Private transient policy input; never include these URLs in observations or logs. */
  readAccountFlowEntry?: (
    origins: readonly string[],
  ) => Promise<readonly string[]>;
  clickOpeningAccountWindow?: (
    grant: ApplyAccountWindowGrant,
  ) => Promise<ApplyAccountWindowResult>;
  /**
   * Restarts an open account surface's deadline once the workflow has
   * validated forward progress on it. Refused unless that surface is still
   * live on exactly this origin and path, has committing actions left, and has
   * moved to a new document since it opened or was last renewed. It never
   * restores spent committing actions.
   */
  renewAccountWindow?: (expected: ApplyFrameOwner) => Promise<boolean>;
}

/**
 * An attempt the prepare-only guard stopped.
 *
 * During a run that may only fill a form in, nothing may be transmitted. When
 * the page tries anyway, the guard blocks it and records this. Some of these
 * are the page's own background noise; one of them can be the site saving an
 * answer that was just typed, which is a reason to stop and tell the person.
 */
export interface ApplyBlockedAttempt {
  kind:
    | "dom_submit"
    | "form_submit"
    | "form_request_submit"
    | "send_beacon"
    | "fetch"
    | "xhr"
    | "websocket"
    | "webtransport"
    | "eventsource"
    | "window_open"
    | "network_request"
    | "popup_open"
    | "download";
  method: string;
  url: string | null;
  at: string;
  /**
   * Whether the attempt carried a value that was in a form field when it was
   * blocked. Set by the page guard, which can see the form; absent for
   * network-layer blocks, which are then treated as if they might have.
   */
  carriedPreparedValue?: boolean;
}

/** A service worker that could influence the application origin. */
export interface ApplyServiceWorkerFinding {
  reason: string;
  summary: string;
  detail: string;
}

/**
 * One open application page, with the safety mechanics that go with it.
 *
 * The browser layer owns the page and implements this. The workflow layer
 * reads and writes through it and asks it, after every write, whether the
 * guard stopped something. Neither layer can skip the other: there is no way
 * to reach the page except through these operations.
 */
/**
 * The request a permit was issued for. A Playwright `Request` fits; the
 * judgment compares it by identity with the response's own request.
 */
export interface ApplyPermitCarrier {
  method(): string;
  url(): string;
  frame(): { url(): string };
}

/**
 * What let one upload request through the prepare-only fence, kept on the
 * request so the response judgment can require it: no permit, no confirmed
 * attachment. Only the runtime issues one. In Fill in for me an upload is the
 * only write that leaves without the person's own click.
 */
export interface ApplyRequestPermit {
  actionKind: "upload";
  frameOrigin: string;
  /** Upper case. */
  method: string;
  /** The request's full URL. */
  endpoint: string;
  authorizedCarrier: ApplyPermitCarrier;
  /** The exact file the runtime put in the file input. */
  file: { field: string | null; name: string; size: number; sha256: string };
  /**
   * "file": this request stores the file. "scan": it carries the file for
   * inspection before storage. "presign": it asks for somewhere to put it.
   * Neither a scan nor a presign confirms an attachment by itself.
   */
  uploadLeg: "file" | "scan" | "presign";
}

export interface ApplyPageSession extends ApplyRawPageHands {
  /**
   * Installs the guard that stops a prepare-only run from transmitting
   * anything. Called once, before the first read.
   */
  installPrepareOnlyGuard: (input: {
    attachmentUploadsAuthorized?: boolean;
    intermediateMutationsAuthorized: boolean;
    allowedOrigins: readonly string[];
  }) => Promise<void>;
  /** The most recent attempt the guard stopped, or null. */
  readBlockedAttempt: () => Promise<ApplyBlockedAttempt | null>;
  /**
   * Tells the guard that this exact value is now in a form field, so it can
   * tell a request that carries it from one that does not.
   */
  registerPreparedValue: (value: string) => Promise<void>;
  /**
   * Opens the short, same-origin window in which the site may save the field
   * that was just filled, when the person authorized that. Throws when the
   * current origin is outside that authority.
   */
  openIntermediateWriteWindow: () => Promise<void>;
  closeIntermediateWriteWindow: () => Promise<void>;
  /**
   * Lets an upload already on its way finish, then shuts the attachment
   * window, so a later press cannot carry the selected file.
   */
  closeUploadWindow: () => Promise<void>;
  /**
   * Presses one exact form action through a short, single-request guard
   * window. The workflow layer must first prove that the action is an
   * explicitly authorized non-application action, such as signing in with
   * credentials the person supplied for this task.
   */
  clickAuthorizedFormAction: (ref: string) => Promise<ApplyWriteResult>;
  /** How many intermediate writes the guard has let through so far. */
  readIntermediateWriteCount: () => number;
  /** Finish response checks already in flight before reading the disclosure count. */
  drainIntermediateWrites?: () => Promise<void>;
  /**
   * Rechecks whether a service worker can influence this origin. Called
   * before any click that advances the form.
   */
  checkServiceWorker: () => Promise<ApplyServiceWorkerFinding | null>;
}

export const APPLY_LISTBOX_TRIGGER_SELECTOR =
  ":is(button, input[type='button'], [role='button'])[aria-haspopup='listbox' i]";

/** The same control ordering is used for public refs and private vault fills. */
export const APPLY_CONTROL_SELECTOR = `input:not([type='hidden']):not([type='submit']):not([type='button']), textarea, select, [role='combobox'], [role='checkbox'], [role='radio'], [contenteditable='true'], ${APPLY_LISTBOX_TRIGGER_SELECTOR}`;
