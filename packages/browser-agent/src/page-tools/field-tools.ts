import type { AgentLoopTool } from "@nestor/agent-runtime";
import type { OpenPage } from "./open-page";
import { asNonBlank, ok, pageTool } from "./tool-kit";

/** Changing what a form holds: typing, choosing and ticking. */
export function createFieldTools(page: OpenPage): AgentLoopTool[] {
  const { hands } = page;
  const done = async (lead: string) =>
    ok(`${lead} The page now:\n\n${page.describe(await page.observe())}`, true);
  return [
    pageTool(
      {
        name: "type",
        description: "Type into a field, replacing what is there.",
        properties: { ref: { type: "string" }, text: { type: "string" } },
        required: ["ref", "text"],
      },
      async (args) => {
        const ref = asNonBlank(args.ref);
        const text = typeof args.text === "string" ? args.text : null;
        if (!ref || text === null) return ok("type needs ref and text.");
        const written = await page.typeField(ref, text);
        if (!written.ok) return ok(written.content);
        return ok(
          `${written.content} The page now:\n\n${page.describe(page.state.observation!)}`,
          true,
        );
      },
    ),
    pageTool(
      {
        name: "select",
        description:
          "Choose an option in a list or dropdown by its exact label.",
        properties: { ref: { type: "string" }, option: { type: "string" } },
        required: ["ref", "option"],
      },
      async (args) => {
        const ref = asNonBlank(args.ref);
        const option = asNonBlank(args.option);
        if (!ref || !option) return ok("select needs ref and option.");
        const chosen = await hands.chooseOption(ref, option);
        if (chosen.ok) return done(`Chose "${option}" in ${ref}.`);
        const offered = chosen.offeredOptions?.length
          ? ` It offers: ${chosen.offeredOptions.join(", ")}.`
          : "";
        return ok(
          `The list did not take "${option}": ${chosen.error}${offered}`,
        );
      },
    ),
    pageTool(
      {
        name: "set_checkbox",
        description: "Tick or untick a checkbox or radio.",
        properties: { ref: { type: "string" }, checked: { type: "boolean" } },
        required: ["ref", "checked"],
      },
      async (args) => {
        const ref = asNonBlank(args.ref);
        if (!ref) return ok("set_checkbox needs ref.");
        const checked = args.checked !== false;
        const set = await hands.setToggle(ref, checked);
        if (!set.ok) return ok(`The box would not change: ${set.error}`);
        return done(`${checked ? "Ticked" : "Unticked"} ${ref}.`);
      },
    ),
  ];
}
