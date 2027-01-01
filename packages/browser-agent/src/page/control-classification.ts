import type {
  ApplicationQuestionControlType,
  ApplicationQuestionKind,
} from "@nestor/contracts";
import type {
  ApplyActionKind,
  ApplyControlKind,
  ApplyFormControl,
} from "./page-types";

/**
 * Reading a form control's meaning from what it says about itself.
 *
 * Everything here works from the words on the page and the control's own
 * markup. There is nothing per-site: the same rules read an in-page modal, a
 * multi-screen form, and a single long page.
 */

export function normalizeSignal(value: string): string {
  return value
    .toLowerCase()
    .replace(/[‘’“”]/gu, "'")
    .replace(/[^a-z0-9]+/gu, " ")
    .trim();
}

function controlSignalText(
  control: Pick<ApplyFormControl, "label" | "groupLabel" | "placeholder"> & {
    name?: string;
    id?: string;
    autocomplete?: string;
  },
): string {
  return normalizeSignal(
    [
      control.label,
      control.groupLabel,
      control.placeholder,
      control.name ?? "",
      control.id ?? "",
      control.autocomplete ?? "",
    ].join(" "),
  );
}

function containsAny(haystack: string, needles: readonly string[]): boolean {
  return needles.some((needle) => haystack.includes(needle));
}

// Apply supplies employment eligibility when asking for a fact. Incidental
// wording on the page cannot establish a hiring jurisdiction.
const QUESTION_KIND_SIGNALS: ReadonlyArray<
  readonly [ApplicationQuestionKind, readonly string[]]
> = [
  ["resume", ["resume", "cv", "curriculum vitae", "upload your resume"]],
  [
    "cover_letter",
    [
      "cover letter",
      "covering letter",
      "motivation letter",
      "motivational letter",
      "letter of motivation",
    ],
  ],
  [
    "salary_expectation",
    [
      "salary",
      "compensation",
      "expected pay",
      "pay expectation",
      "desired salary",
      "rate expectation",
      "remuneration",
      "currency",
      "current pay",
      "past pay",
      "pay history",
      "hourly rate",
    ],
  ],
  ["notice_period", ["notice period", "how much notice", "resignation period"]],
  [
    "availability",
    [
      "start date",
      "available to start",
      "availability",
      "earliest start",
      "when can you start",
    ],
  ],
  [
    "relocation",
    ["relocate", "relocation", "willing to move", "willing to relocate"],
  ],
  ["travel", ["travel", "willing to travel", "travel requirement"]],
  [
    "clearance",
    ["security clearance", "clearance level", "government clearance"],
  ],
  [
    "portfolio",
    [
      "portfolio",
      "website",
      "personal site",
      "profile url",
      "profile link",
      "repository",
      "code sample",
    ],
  ],
  [
    "experience",
    [
      "years of experience",
      "years of professional experience",
      "how many years",
      "experience with",
      "level of experience",
      "describe your experience",
    ],
  ],
  [
    "location",
    [
      "city",
      "current location",
      "where are you based",
      "postal code",
      "zip code",
      "country",
      "state",
      "province",
      "address",
    ],
  ],
  [
    "personal_info",
    [
      "first name",
      "last name",
      "given name",
      "family name",
      "surname",
      "full name",
      "preferred name",
      "email",
      "phone",
      "mobile",
      "telephone",
      "pronouns",
    ],
  ],
];

export function inferQuestionKind(
  control: Pick<
    ApplyFormControl,
    "label" | "groupLabel" | "placeholder" | "kind"
  >,
): ApplicationQuestionKind {
  const signal = controlSignalText(control);
  // Choice labels are sometimes observed together with every option. A
  // job-source question can therefore contain "Company website" even though
  // it is not asking for the candidate's portfolio URL. Keep that question
  // in the exact-answer lane so a saved "Job board" answer wins.
  if (
    containsAny(signal, [
      "how did you hear about",
      "where did you hear about",
      "how did you find this job",
      "how did you learn about",
    ])
  ) {
    return "other";
  }
  for (const [kind, needles] of QUESTION_KIND_SIGNALS) {
    // A checkbox asks whether a statement applies or a term is accepted.
    // Its wording can mention places, email, website, CV, or cover letters
    // without asking for those non-boolean field values.
    if (
      control.kind === "checkbox" &&
      (kind === "location" ||
        kind === "resume" ||
        kind === "cover_letter" ||
        kind === "portfolio" ||
        kind === "personal_info")
    ) {
      continue;
    }
    if (containsAny(signal, needles)) {
      return kind;
    }
  }
  // A file control that names no resume, letter or portfolio is some other
  // document (a transcript, a certificate, a work sample, or one the page
  // does not name). Calling it a resume hid Profile › Files from the person
  // and kept a restored transcript from continuing the application.
  return "other";
}

export function toAnswerControlType(
  kind: ApplyControlKind,
  multiple: boolean,
): ApplicationQuestionControlType {
  switch (kind) {
    case "file":
      return "file";
    case "date":
      return "date";
    case "checkbox":
      return "boolean";
    case "radio":
      return "single_choice";
    case "select":
    case "combobox":
      return multiple ? "multi_choice" : "single_choice";
    default:
      return "text";
  }
}

const FINAL_ACTION_SIGNALS = [
  "submit application",
  "submit my application",
  "send application",
  "submit",
  "apply now",
  "finish and submit",
  "send my application",
  "complete application",
];

const ADVANCE_ACTION_SIGNALS = [
  "next",
  "continue",
  "save and continue",
  "save and next",
  "proceed",
  "review",
  "go to next",
];

const BACK_ACTION_SIGNALS = ["back", "previous", "go back", "return to"];

export function inferActionKind(label: string): ApplyActionKind {
  const signal = normalizeSignal(label);
  if (!signal) {
    return "other";
  }
  if (containsAny(signal, FINAL_ACTION_SIGNALS)) {
    return "final";
  }
  if (containsAny(signal, BACK_ACTION_SIGNALS)) {
    return "back";
  }
  if (containsAny(signal, ADVANCE_ACTION_SIGNALS)) {
    return "advance";
  }
  return "other";
}

/** True when the control already holds an answer a person would call filled in. */
export function isControlAnswered(control: ApplyFormControl): boolean {
  if (
    control.valueReadability === "opaque" ||
    control.valueReadability === "unreadable"
  ) {
    return false;
  }
  // A search box beside the items it holds is answered by those items; its
  // text is only a search.
  if (control.selectedItems) return control.selectedItems.length > 0;
  switch (control.kind) {
    case "checkbox":
    case "radio":
      return control.checked;
    case "select": {
      // A native select can display placeholder text while its submitted value
      // is empty or holds a hidden mobile fallback sentinel ("blank"). The
      // label is presentation; the backing value and DOM validity decide.
      const value = control.value.trim();
      if (!value || (!control.visible && value === "blank")) {
        return false;
      }
      return !control.invalid;
    }
    case "combobox":
      return (
        control.selectedOptionLabel.trim().length > 0 ||
        control.value.trim().length > 0
      );
    case "file":
      return control.value.trim().length > 0;
    default:
      return control.value.trim().length > 0;
  }
}

export function fieldNamesAnotherPerson(
  control: Pick<
    ApplyFormControl,
    "label" | "groupLabel" | "placeholder" | "hint" | "sectionPath"
  >,
): boolean {
  return /\b(?:references?|referees?|supervisors?|referrers?|person who referred you|emergency contacts?|another person|other person|someone else|spouse|partner)\b/iu.test(
    `${control.sectionPath?.join(" ") ?? ""} ${control.groupLabel} ${control.label} ${control.hint ?? ""} ${control.placeholder}`,
  );
}
