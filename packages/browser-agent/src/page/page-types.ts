import type {
  ApplicationQuestionControlType,
  ApplicationQuestionKind,
  ApplyAnswerTags,
  ApplyControlValueReadability,
  ApplyFrameOwner,
  ApplyNavigationResult,
  ApplyRawPageHands,
  ApplyUploadFile,
  ApplyWriteResult,
  RawApplyPage,
  RawApplyControl,
  RawApplyEmbeddedFrame,
  RawApplySummaryRow,
  RawApplyUpload,
  RawApplyUploadOutcome,
} from "@nestor/contracts";

/**
 * Shapes for the agent that fills in an employer's application form.
 *
 * The agent never touches a page directly. It proposes one bounded action at a
 * time; a deterministic executor binds that proposal to the page as it is right
 * now, to the saved authority document, and to the answers Job Finder can
 * actually prove before anything is written. See ADR 0012 and ADR 0021.
 */

/** What a form control is, in terms the rest of the loop reasons about. */
export type ApplyControlKind =
  | "text"
  | "long_text"
  | "select"
  | "combobox"
  | "checkbox"
  | "radio"
  | "file"
  | "date"
  | "other";

/** What a button on the form does. */
export type ApplyActionKind = "advance" | "back" | "final" | "other";

export interface ApplyFormControl {
  interaction?: RawApplyControl["interaction"];
  visibility?: RawApplyControl["visibility"];
  /** Native identity behind this page-local ref. */
  nativeIdentity?: string;
  /** Native file-input identity, independent of mutable attachment labels. */
  fileControlKey?: string;
  frame?: ApplyFrameOwner;
  /** Stable handle for this control within one observation. */
  ref: string;
  kind: ApplyControlKind;
  /** Native date precision, retained so month inputs receive YYYY-MM. */
  dateInputType?: "date" | "month";
  /** Native URL inputs require a complete address even when the label is generic. */
  urlInput?: boolean;
  /** Native phone metadata and form/root identity, retained for calling-code binding. */
  telInput?: boolean;
  /** Current calling code read from this tel input's own native country button. */
  phoneCallingCode?: string;
  nativePhoneCountry?: RawApplyControl["nativePhoneCountry"];
  scopeKey?: string;
  formIndex?: number;
  inputConstraints?: {
    type: "number" | "date" | "month";
    min?: string;
    max?: string;
    step?: string;
  };
  acceptedTypes?: string[];
  label: string;
  maxLength?: number;
  /** Help text beside the field, such as the format it asks for. */
  hint?: string;
  groupLabel: string;
  /** Named ancestors, outermost first; the last choice-group name is its question. */
  sectionPath?: readonly string[];
  pageChrome?: boolean;
  rowScopeKey?: string;
  /** A repeated question whose section did not distinguish two form steps. */
  repeatedQuestion?: { prompt: string; step: string };
  /** Stable identity shared by controls that belong to one choice group. */
  choiceGroupKey?: string;
  placeholder: string;
  required: boolean;
  /**
   * What the page itself says, before the model's reading of the label may
   * mark the question required. Only the page's word can make a saved rule
   * skip a whole application.
   */
  requiredOnPage?: boolean;
  disabled: boolean;
  readOnly: boolean;
  visible: boolean;
  value: string;
  /** Credential meaning without exposing the secret value to the model. */
  credentialRole?: "identifier" | "password" | "one_time_code" | null;
  verificationCodeBox?: boolean;
  checked: boolean;
  options: string[];
  selectedOptionLabel: string;
  /**
   * What a search box holds as items in its own field (a Workday prompt's
   * chosen pills), when it has such a list; `value` is then search text.
   */
  selectedItems?: string[];
  /** Present when the control's visible value/selection is opaque or unreadable, distinct from empty. */
  valueReadability?: ApplyControlValueReadability;
  invalid: boolean;
  validationMessage: string;
  /** The browser's file selection and the site's upload display and responses. */
  upload?: RawApplyUpload;
  /** What the question is about, so an answer can be sourced for it. */
  questionKind: ApplicationQuestionKind;
  /** Model reading bound to the observed instructions and current source catalog. */
  answerTags?: ApplyAnswerTags | null;
  /** Model reading of current pay versus the person's saved expected pay. */
  asksCurrentPay?: boolean;
  /** Model reading: this asks for this application's hiring country. */
  asksHiringCountry?: boolean;
  answerControlType: ApplicationQuestionControlType;
  /** A displayed value whose applicant evidence has not been established. */
  answerUnverified?: boolean;
  /** True when the control already carries an answer. */
  answered: boolean;
}

/** Where an action or clickable sits on the page; see `RawApplyPlacement`. */
export interface ApplyPlacement {
  scopeKey?: string;
  formIndex?: number;
  frame?: ApplyFrameOwner;
  /** The part of the page holding it: legend, dialog or section name, or nearby words. */
  section?: string;
  /** The short words nearest it, when they differ from its section. */
  nearby?: string;
  /** Inside a form, a fieldset or a group of fields. */
  inForm?: boolean;
}

export interface ApplyFormAction extends ApplyPlacement {
  ref: string;
  label: string;
  role?: string;
  kind: ApplyActionKind;
  visible: boolean;
  disabled: boolean;
  formAction?: string;
  formMethod?: string;
  /** Pressing it submits its form (a submit button, not type=button). */
  submitsForm?: boolean;
}

/** What a link on the page opens, read from the address itself. */
export type ApplyLinkDestination = "page" | "email" | "document" | "other";

/**
 * A link on the page the run landed on.
 *
 * A listing and the form it leads to are usually two pages. These are how the
 * run finds the way through; nothing here is specific to any site.
 */
export interface ApplyPageLink {
  frame?: ApplyFrameOwner;
  /** Stable handle for this link within one observation. */
  ref: string;
  label: string;
  href: string;
  origin: string | null;
  destination: ApplyLinkDestination;
  /** True when the link opens a window of its own rather than this one. */
  opensNewWindow: boolean;
  visible: boolean;
  /** Distance from the top of the page, used only to rank candidates. */
  topOffset: number;
}

/** Where the person is in a form that runs over several screens. */
export interface ApplyStepPosition {
  label: string | null;
  index: number | null;
  total: number | null;
}

export type ApplyBlockerCode =
  | "browser_blocked"
  | "site_login_required"
  | "account_creation_required"
  | "security_challenge"
  | "multi_factor_required"
  | "person_step_required"
  | "application_closed"
  | "application_page_unreachable"
  /** The form saves each answer to the site as it is typed. */
  | "site_saves_as_you_go";

export interface ApplyBlocker {
  code: ApplyBlockerCode;
  /** True when this page cannot progress until the person completes the step. */
  requiresPerson?: boolean;
  /** One plain sentence about what the page is showing. */
  summary: string;
  detail: string;
  nextActionLabel: string;
  /**
   * The site the page was trying to reach, when the next action is about one.
   * It is what a one-click "allow saving on this site" would be granted for.
   */
  host?: string | null;
}

/** Anything clickable that is not a control, a button, or a link. */
export interface ApplyClickable extends ApplyPlacement {
  ref: string;
  label: string;
  role: string;
  tagName: string;
  visible: boolean;
  disabled: boolean;
}

export interface ApplyHeading {
  level: number;
  text: string;
}

export interface ApplyOpenedTab {
  index: number;
  url: string;
  title: string;
}

/**
 * The whole page, as the model sees it.
 *
 * Nothing here is filtered by a phrase list or a guess about what matters. A
 * page that shows an Apply button shows it here, whatever it is made of and
 * whatever it is called, and the model decides what to do with it. Filtering
 * the observation is how a harness ends up unable to see a button a person can
 * see plainly.
 */
export interface ApplyFormObservation {
  tabs?: RawApplyPage["tabs"];
  navigationNote?: string;
  /** Known browser request count; absence cannot establish a no-op upload gesture. */
  networkMutationCount?: number;
  observedAt: string;
  /** Changes whenever the page changes; a write proposed against an older one is retried. */
  signature: string;
  url: string | null;
  origin: string | null;
  title: string | null;
  step: ApplyStepPosition;
  /** A bounded excerpt of what the page says. `read_text` gets the rest. */
  bodyTextExcerpt: string;
  /** Complete bounded read for question/answer meaning; the navigation prompt stays short. */
  bodyTextForQuestions?: string;
  /** Read from the full observed page before its model excerpt is shortened. */
  ownWordsRequired?: boolean;
  headings: ApplyHeading[];
  controls: ApplyFormControl[];
  actions: ApplyFormAction[];
  links: ApplyPageLink[];
  clickables: ApplyClickable[];
  /** Tabs the page opened for itself. Going to one is the model's choice. */
  openedTabs: ApplyOpenedTab[];
  /** A ref-bound account child currently owned by this application session. */
  accountWindow?: RawApplyPage["accountWindow"];
  /** Visible `dt`/`dd` rows, read as the page shows them. */
  summaryRows?: readonly RawApplySummaryRow[];
  /** Visible child iframe geometry and DOM readability facts. */
  embeddedFrames?: readonly RawApplyEmbeddedFrame[];
  validationErrors: string[];
  /** True while the page is still loading. The model may wait and look again. */
  loading: boolean;
  /**
   * The server's word on files Nestor gave this page's file fields, by file
   * name, including fields the widget removed once it had the file.
   */
  uploads?: readonly RawApplyUploadOutcome[];
  /**
   * Something only the person can do. Reported as a fact the model can act on
   * or work around; it never ends the run on its own.
   */
  blocker: ApplyBlocker | null;
}

/**
 * The only way the loop reaches a page.
 *
 * Everything here is a browser mechanic. Nothing here decides what to write or
 * whether writing is allowed; that is the executor's job.
 */
export interface ApplyPageHands {
  watchFormMutations?: ApplyRawPageHands["watchFormMutations"];
  screenshot?: ApplyRawPageHands["screenshot"];
  pointer?: ApplyRawPageHands["pointer"];
  generateAccountCredential?: ApplyRawPageHands["generateAccountCredential"];
  resolveAccountCredential?: ApplyRawPageHands["resolveAccountCredential"];
  listAccountDrafts?: ApplyRawPageHands["listAccountDrafts"];
  fillAccountDraft?: ApplyRawPageHands["fillAccountDraft"];
  openTab?: ApplyRawPageHands["openTab"];
  switchTab?: ApplyRawPageHands["switchTab"];
  closeTab?: ApplyRawPageHands["closeTab"];
  closeAuxiliaryTabs?: ApplyRawPageHands["closeAuxiliaryTabs"];
  readMailboxSession?: ApplyRawPageHands["readMailboxSession"];
  readProviderSessions?: ApplyRawPageHands["readProviderSessions"];
  prepareBrowserCredentials?: ApplyRawPageHands["prepareBrowserCredentials"];
  listSavedCredentials?: ApplyRawPageHands["listSavedCredentials"];
  fillSavedCredential?: ApplyRawPageHands["fillSavedCredential"];
  clickAuthorizedFormAction?: ApplyRawPageHands["clickAuthorizedFormAction"];
  observe: () => Promise<ApplyFormObservation>;
  navigate: ApplyRawPageHands["navigate"];
  clickElement: (
    ref: string,
    options?: { applicationSend: boolean },
  ) => Promise<ApplyWriteResult>;
  clickWithoutWrites?: ApplyRawPageHands["clickWithoutWrites"];
  clickBoundAction?: ApplyRawPageHands["clickBoundAction"];
  /** Presses a keyboard key on one element, or on the active page. */
  pressKey?: (
    ref: string | undefined,
    key: string,
  ) => Promise<ApplyWriteResult>;
  scroll: (
    direction: "down" | "up" | "top" | "bottom",
  ) => Promise<ApplyWriteResult>;
  wait: (milliseconds: number) => Promise<void>;
  goBack: () => Promise<ApplyNavigationResult>;
  readText: (ref?: string) => Promise<string>;
  readLinkedText?: () => Promise<string>;
  fillText: (ref: string, value: string) => Promise<ApplyWriteResult>;
  typeKeys?: ApplyRawPageHands["typeKeys"];
  chooseOption: (ref: string, optionLabel: string) => Promise<ApplyWriteResult>;
  selectOption?: ApplyRawPageHands["selectOption"];
  readOptions?: ApplyRawPageHands["readOptions"];
  inspectPicker?: ApplyRawPageHands["inspectPicker"];
  setToggle: (ref: string, checked: boolean) => Promise<ApplyWriteResult>;
  uploadFile: (ref: string, file: ApplyUploadFile) => Promise<ApplyWriteResult>;
  clickAction: (ref: string) => Promise<ApplyWriteResult>;
  /** Report whether an intended action is reachable, without clicking it. */
  checkAction?: (ref: string) => Promise<ApplyWriteResult>;
  /** Opens what a link points at, in the same page. A read, never a write. */
  followLink: (ref: string) => Promise<ApplyNavigationResult>;
  /** Moves the run into a tab the page opened, closing that tab. */
  adoptOpenedTab?: (index: number) => Promise<ApplyNavigationResult>;
  readAccountFlowEntry?: ApplyRawPageHands["readAccountFlowEntry"];
  clickOpeningAccountWindow?: ApplyRawPageHands["clickOpeningAccountWindow"];
  renewAccountWindow?: ApplyRawPageHands["renewAccountWindow"];
}
