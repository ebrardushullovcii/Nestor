import {
  call,
  jsonOf,
  type ScriptedToolResult,
  type Step,
} from "./scripted-model-input";

export function planResumeEdit(
  lower: string,
  context: string,
  last: ScriptedToolResult | undefined,
): Step | undefined {
  if (
    /shorten|make (?:this|it) shorter|tighten/iu.test(lower) &&
    /Resume studio for job (\S+)/u.test(context)
  ) {
    const jobId = /Resume studio for job (\S+):/u.exec(context)?.[1];
    const bullets = /bullets ([^,\s]+)/u.exec(context)?.[1];
    const section = /section (\S+?)[,\s]/u.exec(context)?.[1];
    const selectedText = /text "([^"]+)"/u.exec(context)?.[1];
    if (!last) return { toolCalls: [call("read_resume", { jobId })] };
    if (last.name === "read_resume" && bullets && section && selectedText) {
      const data = jsonOf(last.content);
      const draft = (data?.draft ?? {}) as {
        revision?: string;
        sections?: {
          id: string;
          entries: { id: string; bullets: { id: string }[] }[];
        }[];
      };
      const entryId = draft.sections
        ?.find((candidate) => candidate.id === section)
        ?.entries.find((entry) =>
          entry.bullets.some((bullet) => bullet.id === bullets),
        )?.id;
      const shorter = selectedText.split(/[,.;]/u)[0]!.trim();
      return {
        toolCalls: [
          call("edit_resume", {
            jobId,
            revision: draft.revision,
            summary: "Shorten the selected bullet",
            edits: [
              {
                operation: "update_bullet",
                sectionId: section,
                ...(entryId ? { entryId } : {}),
                bulletId: bullets,
                text: shorter.length > 10 ? shorter : selectedText.slice(0, 80),
              },
            ],
          }),
        ],
      };
    }
    return { content: last.content.split("\n")[0]! };
  }
}
