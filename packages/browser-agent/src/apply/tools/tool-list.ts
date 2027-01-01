import { VISUAL_PAGE_TOOL_DEFINITIONS } from "../../page-tools/visual-tools";
import { KEYBOARD_TOOL_DEFINITIONS } from "../../page-tools/keyboard-tools";
import { FINISH_TOOLS } from "./finish-tool";

const GROUNDED_IN_PARAMETER = {
  type: "array",
  items: { type: "string" },
  description:
    "Optional explanation. Omit when unnecessary. Never use placeholders. Cite saved answers in storedFactId first. A standing instruction for omissions is evidence within its scope. Ask via forPerson only for a required fact still unknown.",
};

export const GROUNDED_IN_PARAMETER_COMPACT = {
  ...GROUNDED_IN_PARAMETER,
  description:
    "Optional grounding notes (omit when unnecessary; cite storedFactId first).",
};

const STORED_FACT_PARAMETER = {
  type: "string",
  description:
    "Copy the storedFactId you used, including for name, email and Yes/No choices. For an employer answer use the ID on that earlierQuestionAnswers entry. Passing storedFactId inline already records the source alongside what you entered, even when you adapt the value—do not repeat with record_answer_source. Omit it for answers you chose without a stored source.",
};

export const STORED_FACT_PARAMETER_COMPACT = {
  ...STORED_FACT_PARAMETER,
  description:
    "Exact storedFactId used (including name, email, Yes/No, or earlierQuestionAnswers ID). Passing it inline already records the source—do not repeat with record_answer_source.",
};

const LEAVE_SITE_REASON_DESCRIPTION =
  "If leaving the listing's site: why it serves this application, what points there, and what you expect.";

/**
 * What the apply agent can do.
 *
 * This is a harness, not a form-filler on rails. The agent gets the ordinary
 * powers a person has in a browser — look, read, click anything, follow a
 * link, type, go back, wait, scroll — and is trusted to work out how a
 * particular site wants to be used. Job Finder does not decide in advance
 * which button is the Apply button, because every time it has tried, it has
 * been wrong about some site a person could have used without thinking.
 *
 * Answers are the application model's decisions, based on the complete
 * applicant record and settings. The host records writes and send outcomes.
 */

export const APPLY_TOOL_NAMES = [
  "screenshot",
  "pointer",
  "type_keys",
  "press_key",
  "observe",
  "inspect_pickers",
  "read_text",
  "navigate",
  "follow_link",
  "click",
  "type",
  "select",
  "set_checkbox",
  "upload",
  "scroll",
  "wait",
  "go_back",
  "submit_application",
  "finish",
] as const;

export type ApplyToolName = (typeof APPLY_TOOL_NAMES)[number];

/** Same shape the discovery tools hand the model, so one client serves both. */
export interface ApplyToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: {
      type: "object";
      properties: Record<string, unknown>;
      required?: string[];
      additionalProperties?: boolean;
    };
  };
}

/** Reading the page, following links and pressing. */
const LOOKING_TOOLS: readonly ApplyToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "observe",
      description:
        "Look at the whole page: its address, headings, every visible field, every button, every link with where it goes, anything else clickable, tabs the page opened, and an excerpt of the text. Nothing is filtered — what a person could see, you can see. The first page view is supplied before your first turn. Use observe when that read failed or you need page facts beyond the fresh view returned by fill_fields.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "inspect_pickers",
      description:
        "Read the choices offered by several dropdowns in one call. Opens and dismisses each picker in sequence without selecting anything. Returns each field's options, whether it is searchable, and the count when the list was read to the end. For large pickers (> 40 options), returns matched/nearest options (filtered by optional query) plus total option count and a read_context_part archive handle. When a searchable location picker offers nothing for a local or accented spelling, search again with the common English or ASCII spelling and with the country name before asking the person.",
      parameters: {
        type: "object",
        properties: {
          refs: {
            type: "array",
            minItems: 1,
            items: { type: "string", pattern: "\\S" },
            description: "Observed dropdown control handles, such as c4.",
          },
          query: {
            type: "string",
            description:
              "Optional search filter for large pickers (> 40 options) to return the closest matching choices directly.",
          },
        },
        required: ["refs"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_text",
      description:
        "Read the full text of the page, or of one element, when the excerpt in observe was not enough.",
      parameters: {
        type: "object",
        properties: {
          ref: {
            type: "string",
            description:
              "Optional handle of one element. Omit for the whole page.",
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "navigate",
      description:
        "Go to a web address. Use it for an address you read on the page, or to get back to one you saw earlier.",
      parameters: {
        type: "object",
        properties: {
          url: { type: "string" },
          fresh: {
            type: "boolean",
            description:
              "Open the address with a fresh GET even if already there, for example to check for a late receipt. By default the current page and edits are kept. A fresh read discards unsaved edits.",
          },
          reason: {
            type: "string",
            description:
              "If this leaves the site the listing is on: exactly why it serves the application, what on the page points there, and what you expect to find. You decide whether the move serves this application.",
          },
        },
        required: ["url"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "follow_link",
      description:
        "Open what a link points at, in this same tab, whether or not the site wanted it in a new one. This is how you get from a job listing to the form that belongs to it, including onto a different company's site.",
      parameters: {
        type: "object",
        properties: {
          ref: {
            type: "string",
            description: "The link handle, such as l4.",
          },
          reason: {
            type: "string",
            description: LEAVE_SITE_REASON_DESCRIPTION,
          },
        },
        required: ["ref"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "click",
      description:
        "Press a button, link, card, tab, a cookie banner's Reject or Essential only, or the close cross on a chat widget. Never accept optional cookies or tracking. Follow the person's browser and declaration settings. Use their actual permission or matching answer for marketing or future-role contact consent. Required does not imply consent. Never use click for a final application Send button (including webmail/Gmail compose in an auxiliary tab); use submit_application so the send ledger records pre-send intent first.",
      parameters: {
        type: "object",
        properties: {
          ref: {
            type: "string",
            description: "Any handle from observe: a3, l7, e12, c2.",
          },
          reason: {
            type: "string",
            description: LEAVE_SITE_REASON_DESCRIPTION,
          },
        },
        required: ["ref"],
      },
    },
  },
];

/** Writing to one field. */
const FIELD_TOOLS: readonly ApplyToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "type",
      description:
        'Type into one field, replacing any existing text (no separate ControlOrMeta+A turn is needed). Pass text: "" (empty string) to clear an unwanted or bogus text or <input type="date"> field cleanly instead of using ControlOrMeta+A + Backspace or pixel clicks. To fill several fields at once, use fill_fields. Compose the answer from the complete applicant facts and settings; Job Finder executes and records your decision.',
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          ref: { type: "string" },
          text: {
            type: "string",
            description:
              'The text to put in the field (replaces existing value), or "" to clear a text or date field.',
          },
          storedFactId: STORED_FACT_PARAMETER,
          groundedIn: GROUNDED_IN_PARAMETER,
        },
        required: ["ref", "text"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "select",
      description:
        "Choose an exact option in a list, dropdown or searchable picker. Searches and reads back the selection. For multiple choices, use one select per missing option in fill_fields.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          ref: { type: "string" },
          storedFactId: STORED_FACT_PARAMETER_COMPACT,
          groundedIn: GROUNDED_IN_PARAMETER_COMPACT,
          option: {
            type: "string",
            description: "The option's exact label.",
          },
        },
        required: ["ref", "option"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "set_checkbox",
      description:
        "Tick or untick a checkbox or radio. Anything the person has to declare themselves — certifying answers are true, consenting to a background check, equal-opportunity questions — is only ticked when they approved that kind in advance; otherwise it waits for them.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          ref: { type: "string" },
          storedFactId: STORED_FACT_PARAMETER_COMPACT,
          groundedIn: GROUNDED_IN_PARAMETER_COMPACT,
          checked: { type: "boolean" },
        },
        required: ["ref", "checked"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "upload",
      description:
        "Attach a supplied file to a file input or custom dropzone control/button ref. Choose input (default), chooser (the site's file-picker control), or drop (the site's drop zone). Read the result and Uploaded files recorded to verify it attached, or try another method.",
      parameters: {
        type: "object",
        properties: {
          ref: { type: "string" },
          method: { type: "string", enum: ["input", "chooser", "drop"] },
          documentId: {
            type: "string",
            description: "An id from the file list in your instructions.",
          },
        },
        required: ["ref", "documentId"],
      },
    },
  },
];

/** Scrolling, waiting and going back. */
const MOVING_TOOLS: readonly ApplyToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "scroll",
      description:
        "Move the page only for content that genuinely lazy-loads on scroll, or to bring a visual challenge or unreadable area into view for screenshot or pointer. Observed fields below the viewport are already listed and directly reachable by fill_fields and inspect_pickers without scrolling.",
      parameters: {
        type: "object",
        properties: {
          direction: {
            type: "string",
            enum: ["down", "up", "top", "bottom"],
          },
        },
        required: ["direction"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "wait",
      description:
        "Wait for a page that is still settling, then look again. Use it sparingly. While an emailed verification code has not arrived yet, stay on the mailbox tab and wait 5000 to 10000 between inbox checks instead of switching back and forth between tabs.",
      parameters: {
        type: "object",
        properties: {
          milliseconds: {
            type: "number",
            description:
              "Up to 30000. A page checking the browser by itself can take a minute or two: wait 20000 to 30000 at a time.",
          },
        },
        required: ["milliseconds"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "go_back",
      description: "Go back, when a link turned out to be the wrong way.",
      parameters: { type: "object", properties: {} },
    },
  },
];

/** Sending the application. */
const SEND_TOOLS: readonly ApplyToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "submit_application",
      description:
        "Use this for every final application send—including a webmail/Gmail compose Send button in an auxiliary tab—never send an application with click or press_key (such as Ctrl+Enter or Cmd+Enter). First read the fresh page returned by fill_fields or observe and dismiss ordinary cookie banners, newsletter dialogs, and chat overlays using their own controls; readable fields can still have a covered send button. Job Finder writes a durable pre-send intent and presses the Send control once per call ID. A press on the observed emailed-code verification form continues its original sendCallId, including after an uncertain report. Inspect the returned page and request facts: for a clear terminal outcome (confirmed, or pending/delayed delivery with no further page action), pass sendOutcome directly inside finish in the same turn instead of a separate record_send_outcome turn; use record_send_outcome when staying on the page for further action (e.g. waiting for a verification code or recovering after a failed press). A press that only opened a CAPTCHA or other challenge on the still-open form, with no request reaching the employer's site, has not sent the application: record it failed, then solve the challenge or hand it off with onPage: captcha.",
      parameters: {
        type: "object",
        properties: {
          ref: { type: "string" },
          savedResume: {
            type: "string",
            minLength: 1,
            pattern: "\\S",
            description:
              "Omit this field for a résumé uploaded for this application, even if a later step shows its filename or has no file input. Nestor already records uploads. Only give the visible filename or label when the site shows it will use a résumé from an existing site profile, including a read-only profile preview. Omit if unclear. No URLs or private data.",
          },
        },
        required: ["ref"],
      },
    },
  },
];

/** Every tool of the application run, in the order the model sees them. */
export function getApplyToolDefinitions(): ApplyToolDefinition[] {
  return [
    ...VISUAL_PAGE_TOOL_DEFINITIONS,
    ...KEYBOARD_TOOL_DEFINITIONS,
    ...LOOKING_TOOLS,
    ...FIELD_TOOLS,
    ...MOVING_TOOLS,
    ...SEND_TOOLS,
    ...FINISH_TOOLS,
  ];
}
