import { z } from "zod";
import {
  asRecord,
  asString,
  asStringArray,
  type ApplyProposalParse,
  type Arguments,
  propose,
  refuse,
} from "./argument-values";
import { parseFinish } from "./parse-finish";
import { getApplyToolDefinitions } from "./tool-list";

const InspectPickersSchema = z.object({
  refs: z.array(z.string().regex(/\S/u)).nonempty(),
  query: z.string().optional(),
});

/** Turns one model tool call into a proposal, or says plainly what was wrong. */
export function parseApplyProposal(
  toolName: string,
  rawArguments: string,
): ApplyProposalParse {
  let parsedArguments: unknown = {};
  if (rawArguments.trim().length > 0) {
    try {
      parsedArguments = JSON.parse(rawArguments);
    } catch {
      return {
        ok: false,
        error: `The arguments for ${toolName} were not valid JSON.`,
      };
    }
  }
  const args = asRecord(parsedArguments);
  const properties = writeArguments.get(toolName);
  if (properties) {
    const error = fieldArgumentError(toolName, args, properties);
    if (error) return { ok: false, error };
  }
  return parseProposalArguments(toolName, args);
}

type Parser = (args: Arguments) => ApplyProposalParse;

/** A tool that acts on one element, which the model names by its handle. */
const onElement =
  (
    tool: string,
    parse: (ref: string, args: Arguments) => ApplyProposalParse,
  ): Parser =>
  (args) => {
    const ref = asString(args.ref);
    return ref
      ? parse(ref, args)
      : refuse(`${tool} needs the handle of what to act on, in ref.`);
  };

function reasonIn(args: Arguments): { reason?: string } {
  const reason = asString(args.reason);
  return reason ? { reason } : {};
}

/** Where the model says an answer came from. */
function sourceIn(args: Arguments): {
  storedFactId?: string;
  groundedIn?: string[];
} {
  const storedFactId = asString(args.storedFactId);
  const groundedIn = asStringArray(args.groundedIn);
  return {
    ...(storedFactId ? { storedFactId } : {}),
    ...(groundedIn ? { groundedIn } : {}),
  };
}

const PARSERS = new Map<string, Parser>(
  Object.entries({
    observe: () => propose({ tool: "observe" }),
    inspect_pickers: (args) => {
      const parsed = InspectPickersSchema.safeParse(args);
      if (!parsed.success) {
        return refuse(
          "inspect_pickers needs a non-empty list of control refs.",
        );
      }
      const query = parsed.data.query?.trim();
      return propose({
        tool: "inspect_pickers",
        refs: parsed.data.refs.map((ref) => ref.trim()),
        ...(query ? { query } : {}),
      });
    },
    read_text: (args) => {
      const ref = asString(args.ref);
      return propose({ tool: "read_text", ...(ref ? { ref } : {}) });
    },
    navigate: (args) => {
      const url = asString(args.url);
      const { fresh } = args;
      if (fresh !== undefined && typeof fresh !== "boolean") {
        return refuse("navigate fresh must be a boolean.");
      }
      if (!url) return refuse("navigate needs a url.");
      return propose({
        tool: "navigate",
        url,
        ...(fresh === undefined ? {} : { fresh }),
        ...reasonIn(args),
      });
    },
    follow_link: onElement("follow_link", (ref, args) =>
      propose({ tool: "follow_link", ref, ...reasonIn(args) }),
    ),
    click: onElement("click", (ref, args) =>
      propose({ tool: "click", ref, ...reasonIn(args) }),
    ),
    type: onElement("type", (ref, args) =>
      typeof args.text === "string"
        ? propose({
            tool: "type",
            ref,
            text: args.text.trim(),
            ...sourceIn(args),
          })
        : refuse("type needs the text to put in the field."),
    ),
    select: onElement("select", (ref, args) => {
      const option = asString(args.option);
      return option
        ? propose({ tool: "select", ref, option, ...sourceIn(args) })
        : refuse("select needs the option's label.");
    }),
    set_checkbox: onElement("set_checkbox", (ref, args) =>
      typeof args.checked === "boolean"
        ? propose({
            tool: "set_checkbox",
            ref,
            checked: args.checked,
            ...sourceIn(args),
          })
        : refuse("set_checkbox needs checked as a boolean."),
    ),
    upload: onElement("upload", (ref, args) => {
      const documentId = asString(args.documentId);
      const { method } = args;
      if (
        method !== undefined &&
        method !== "input" &&
        method !== "chooser" &&
        method !== "drop"
      ) {
        return refuse("upload method must be input, chooser or drop.");
      }
      if (!documentId) return refuse("upload needs a documentId.");
      return propose({
        tool: "upload",
        ref,
        documentId,
        ...(method ? { method } : {}),
      });
    }),
    scroll: ({ direction }) =>
      direction === "down" ||
      direction === "up" ||
      direction === "top" ||
      direction === "bottom"
        ? propose({ tool: "scroll", direction })
        : refuse("scroll takes down, up, top, or bottom."),
    wait: ({ milliseconds }) =>
      typeof milliseconds === "number" && Number.isFinite(milliseconds)
        ? propose({ tool: "wait", milliseconds })
        : refuse("wait needs milliseconds as a finite number."),
    go_back: () => propose({ tool: "go_back" }),
    submit_application: onElement("submit_application", (ref, args) => {
      const savedResume = asString(args.savedResume);
      if (args.savedResume !== undefined && !savedResume) {
        return refuse("savedResume must be a non-empty label when supplied.");
      }
      return propose({
        tool: "submit_application",
        ref,
        ...(savedResume ? { savedResume } : {}),
      });
    }),
    finish: parseFinish,
  } satisfies Record<string, Parser>),
);

export function parseProposalArguments(
  toolName: string,
  args: Arguments,
): ApplyProposalParse {
  const parse = PARSERS.get(toolName);
  return parse ? parse(args) : refuse(`There is no tool called ${toolName}.`);
}

const writeArguments = new Map(
  getApplyToolDefinitions().flatMap(({ function: { name, parameters } }) =>
    parameters.additionalProperties === false &&
    "storedFactId" in parameters.properties
      ? [[name, parameters.properties] as const]
      : [],
  ),
);

// A malformed argument name can carry the source ID itself. Report the
// contract to the caller without echoing untrusted keys or guessing the ID.
export function fieldArgumentError(
  name: string,
  args: Record<string, unknown>,
  properties: Record<string, unknown>,
): string | undefined {
  if (Object.keys(args).some((key) => !Object.hasOwn(properties, key))) {
    return `${name} has an unknown argument. Use only these exact keys: ${Object.keys(properties).join(", ")}. For a saved answer, copy its ID as a separate JSON value like "storedFactId":"<id>". No fields were written by this call.`;
  }
  if (args.storedFactId !== undefined && typeof args.storedFactId !== "string")
    return `${name} needs storedFactId as a string.`;
  if (
    args.groundedIn !== undefined &&
    (!Array.isArray(args.groundedIn) ||
      args.groundedIn.some((value) => typeof value !== "string"))
  )
    return `${name} needs groundedIn as an array of strings.`;
  return undefined;
}
