import type {
  AgentLoopTool,
  AgentLoopToolDefinition,
} from "@nestor/agent-runtime";
import { z } from "zod";
import {
  rememberVerificationSecret,
  wasObservedInPrivateMailbox,
} from "@nestor/core/run-trace";
import { observedCommittedCallingCode } from "../apply/answers/phone-answer";
import {
  formatBoundedOptionList,
  type StoreContextPart,
} from "../apply/page/picker-options";
import type { ApplyFormObservation, ApplyPageHands } from "../apply/types";
import { describeObservation } from "../apply/page/page-changes";

export const KEYBOARD_TOOL_DEFINITIONS: AgentLoopToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "type_keys",
      description:
        "Focus a field and type text key by key with real browser keyboard events. Replaces any existing value by default (pass replace: false to append at the caret). Use for autocompletes that search on keydown or keyup. Reports offered options and lookup failures; click an observed option or use press_key. Use the vault tools for passwords.",
      parameters: {
        type: "object",
        properties: {
          ref: { type: "string" },
          text: { type: "string" },
          replace: {
            type: "boolean",
            description:
              "Replace existing value before typing (default true). Pass false to append at the caret.",
          },
        },
        required: ["ref", "text"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "press_key",
      description:
        "Press a keyboard key on an element or on the active page. Use for Enter, Escape, Tab, ArrowDown, ControlOrMeta+A, Backspace and keyboard-only controls. Never use press_key shortcuts (such as Ctrl+Enter or Cmd+Enter) to submit an application or send an application email in an auxiliary tab; use submit_application on the Send button so the send ledger records intent before dispatch. Omit ref to keep the current focus.",
      parameters: {
        type: "object",
        properties: { ref: { type: "string" }, key: { type: "string" } },
        required: ["key"],
        additionalProperties: false,
      },
    },
  },
];

const textInput = z
  .object({
    ref: z.string(),
    text: z.string(),
    replace: z.boolean().optional(),
  })
  .strict();
const keyInput = z
  .object({ ref: z.string().optional(), key: z.string() })
  .strict();

export function createKeyboardTools(
  hands: Pick<ApplyPageHands, "typeKeys" | "pressKey">,
  observe: () => Promise<ApplyFormObservation>,
  describe: (observation: ApplyFormObservation) => string = describeObservation,
  storeContextPart?: StoreContextPart,
  onControlWrite?: (
    after: ApplyFormObservation,
    ref: string | undefined,
    before: ApplyFormObservation,
    typedNonEmpty: boolean | undefined,
  ) => void,
  currentObservation?: () => ApplyFormObservation | null,
): AgentLoopTool[] {
  return KEYBOARD_TOOL_DEFINITIONS.map((definition) => ({
    definition,
    failureKind: "browser",
    execute: async (raw, context) => {
      context.signal?.throwIfAborted();
      let args: unknown;
      try {
        args = JSON.parse(raw || "{}");
      } catch {
        return {
          kind: "ok",
          status: "failed",
          content: "Tool arguments must be valid JSON.",
        };
      }
      let result;
      let lead: string;
      let typedQuery: string | undefined;
      let typedReplace = true;
      let targetRef: string | undefined;
      let beforeObs: ApplyFormObservation | undefined;
      let verificationWrite = false;
      if (definition.function.name === "type_keys") {
        const parsed = textInput.safeParse(args);
        if (!parsed.success)
          return {
            kind: "ok",
            status: "failed",
            content: parsed.error.message,
          };
        if (!hands.typeKeys)
          throw new Error("This browser has no key-by-key typing mechanic.");
        const { ref, text, replace } = parsed.data;
        targetRef = ref;
        typedQuery = text;
        typedReplace = replace !== false;
        beforeObs = currentObservation?.() ?? (await observe());
        const role = beforeObs.controls.find(
          (c) => c.ref === ref,
        )?.credentialRole;
        verificationWrite =
          role === "one_time_code" ||
          role === "password" ||
          wasObservedInPrivateMailbox(text);
        if (verificationWrite) rememberVerificationSecret(text, ref);
        result =
          replace === undefined
            ? await hands.typeKeys(ref, text)
            : await hands.typeKeys(ref, text, { replace });
        lead = `Typed key by key into ${ref}.`;
      } else {
        const parsed = keyInput.safeParse(args);
        if (!parsed.success)
          return {
            kind: "ok",
            status: "failed",
            content: parsed.error.message,
          };
        if (!hands.pressKey)
          throw new Error("This browser has no key-press mechanic.");
        const { ref, key } = parsed.data;
        beforeObs = currentObservation?.() ?? (await observe());
        const focused = beforeObs.controls.filter(
          (c) => c.interaction?.focused,
        );
        targetRef = ref ?? (focused.length === 1 ? focused[0]?.ref : undefined);
        if (key.length === 1) {
          const target = beforeObs.controls.find((c) => c.ref === targetRef);
          verificationWrite =
            target?.credentialRole === "one_time_code" ||
            target?.credentialRole === "password";
          if (verificationWrite) rememberVerificationSecret(key, targetRef);
        }
        result = await hands.pressKey(ref, key);
        lead = verificationWrite
          ? "Typed into a private input."
          : `Pressed ${key}${ref ? ` on ${ref}` : ""}.`;
      }
      const after = await observe();
      if (result.ok && !verificationWrite) {
        onControlWrite?.(
          after,
          targetRef,
          beforeObs,
          typedQuery === undefined ? undefined : Boolean(typedQuery.trim()),
        );
      }
      const beforeControl = targetRef
        ? beforeObs?.controls.find((c) => c.ref === targetRef)
        : undefined;
      const candidateControl = targetRef
        ? after.controls.find((c) => c.ref === targetRef)
        : undefined;
      const sameControlTarget = (
        before: ApplyFormObservation["controls"][number] | undefined,
        current: ApplyFormObservation["controls"][number] | undefined,
      ): boolean => {
        if (!current) return false;
        if (!before) return true;
        if (before.kind !== current.kind || before.frame !== current.frame) {
          return false;
        }
        if (before.nativeIdentity || current.nativeIdentity) {
          return before.nativeIdentity === current.nativeIdentity;
        }
        if (before.choiceGroupKey || current.choiceGroupKey) {
          return (
            before.choiceGroupKey === current.choiceGroupKey &&
            before.label === current.label
          );
        }
        if (before.label && current.label && before.label === current.label) {
          return true;
        }
        return (
          Boolean(before.groupLabel) && before.groupLabel === current.groupLabel
        );
      };
      const afterControl = sameControlTarget(beforeControl, candidateControl)
        ? candidateControl
        : undefined;
      if (
        definition.function.name === "type_keys" &&
        !verificationWrite &&
        result.ok &&
        afterControl &&
        afterControl.selectedItems === undefined &&
        afterControl.valueReadability !== "opaque" &&
        afterControl.valueReadability !== "unreadable" &&
        typedReplace &&
        typedQuery !== undefined &&
        afterControl.value !== typedQuery
      ) {
        lead = `Typed key by key into ${targetRef}; field now holds ${JSON.stringify(afterControl.value)} (requested ${JSON.stringify(typedQuery)}).`;
      }
      const optionFacts =
        !verificationWrite && result.optionList
          ? `\n${result.optionList.complete ? "Option list after lookup" : "Observed option list (incomplete)"}: ${JSON.stringify(formatBoundedOptionList(result.optionList, { query: typedQuery, storeContextPart }))}`
          : "";
      const resultText = result.ok
        ? lead
        : verificationWrite
          ? "The verification input did not accept the write."
          : result.error;
      const freshState =
        !verificationWrite &&
        afterControl &&
        afterControl.credentialRole !== "password" &&
        afterControl.credentialRole !== "one_time_code"
          ? (() => {
              const committedCallingCode =
                observedCommittedCallingCode(afterControl);
              return {
                present: true,
                value: afterControl.value,
                ...(afterControl.selectedItems !== undefined
                  ? { selectedItems: [...afterControl.selectedItems] }
                  : {}),
                ...(afterControl.selectedOptionLabel
                  ? { selectedOptions: [afterControl.selectedOptionLabel] }
                  : {}),
                ...(afterControl.valueReadability === "opaque" ||
                afterControl.valueReadability === "unreadable"
                  ? { valueReadability: afterControl.valueReadability }
                  : {}),
                ...(committedCallingCode ? { committedCallingCode } : {}),
              };
            })()
          : !verificationWrite &&
              afterControl?.credentialRole !== "password" &&
              afterControl?.credentialRole !== "one_time_code"
            ? result.controlState
            : undefined;
      const state = freshState
        ? `\nControl state: ${JSON.stringify(freshState)}`
        : "";
      return {
        kind: "ok",
        status: result.ok ? "done" : "failed",
        progress: result.ok,
        content: `${resultText}${state}${optionFacts}\n\nThe page now:\n\n${describe(after)}`,
      };
    },
  }));
}

export const KEYBOARD_INSTRUCTIONS =
  "Use type_keys to type text key by key into a field, and press_key for ArrowDown, Enter, Tab, Escape or other named keys. type_keys replaces any existing value by default (pass replace: false to append at the caret). For an autocomplete, read the returned suggestions and choose the person's value by clicking it or using ArrowDown and Enter. Probe fields only with the person's real values; never try an unrelated or invented value to test a field.";
