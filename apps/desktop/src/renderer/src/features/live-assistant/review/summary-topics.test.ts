import { describe, expect, it } from "vitest";
import { summaryTopics } from "./summary-topics";

describe("summary topics", () => {
  it("splits at its headings, in their order", () => {
    expect(
      summaryTopics("## React\n- useMemo\n\n## **Next steps** ##\r\nA call."),
    ).toEqual([
      { title: "React", body: "- useMemo" },
      { title: "Next steps", body: "A call." },
    ]);
  });

  it("keeps text from before there were topics, and leaves out empty ones", () => {
    expect(summaryTopics("Just text.\n### Small\nMore.\n## Empty\n")).toEqual([
      { title: "", body: "Just text.\n### Small\nMore." },
    ]);
    expect(summaryTopics("")).toEqual([]);
  });

  it("does not take a comment in code for a heading", () => {
    const code = "```sh\n# install\npnpm i\n```";
    expect(summaryTopics("## Setup\n" + code)).toEqual([
      { title: "Setup", body: code },
    ]);
  });
});
