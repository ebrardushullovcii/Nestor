// @vitest-environment jsdom
import { ResumeDraftSchema, type ResumeDraft } from "@nestor/contracts";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it } from "vitest";
import { ResumeEditor } from "./resume-editor";

afterEach(cleanup);

it("moves roles in preview and saved order, resets immediately and retires stale displayed dates", () => {
  const updatedAt = "2026-12-10T00:00:00Z";
  const draft = ResumeDraftSchema.parse({
    id: "test",
    jobId: "1",
    templateId: "classic_ats",
    status: "draft",
    writtenLanguage: "German",
    createdAt: updatedAt,
    updatedAt,
    sections: [
      {
        id: "roles",
        kind: "experience",
        label: "Experience",
        origin: "imported",
        sortOrder: 0,
        updatedAt,
        entries: ["Lead", "Analyst"].map((title, sortOrder) => ({
          id: title,
          title,
          sortOrder,
          updatedAt,
          entryType: "experience",
          startDate: sortOrder ? "2019" : "2022",
          endDate: sortOrder ? "2021" : "2025",
          dateRange: sortOrder
            ? "Mai 2019 – März 2021"
            : "Mai 2022 – März 2025",
          origin: "imported",
          bullets: sortOrder
            ? []
            : [
                {
                  id: "bullet",
                  text: "A complete accomplishment.",
                  origin: "imported",
                  updatedAt,
                },
              ],
        })),
      },
    ],
  });
  let saved: ResumeDraft = draft;
  function Editor() {
    const [current, setCurrent] = useState(draft);
    return (
      <ResumeEditor
        draft={current}
        disabled={false}
        templates={[]}
        onChange={(next) => {
          saved = ResumeDraftSchema.parse(next);
          setCurrent(next);
        }}
      />
    );
  }
  render(<Editor />);
  const entries = () => saved.sections[0]!.entries;
  fireEvent.click(screen.getByRole("button", { name: "Move Analyst up" }));
  expect.soft(entries().map(({ id, sortOrder }) => [id, sortOrder])).toEqual([
    ["Analyst", 0],
    ["Lead", 1],
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Reset to chronology" }));
  expect.soft(entries().map(({ id }) => id)).toEqual(["Lead", "Analyst"]);
  fireEvent.change(screen.getAllByLabelText("Start date")[0]!, {
    target: { value: "2023" },
  });
  expect.soft(entries()[0]!.dateRange).toBeNull();
  fireEvent.change(screen.getAllByLabelText("Start date")[0]!, {
    target: { value: "" },
  });
  fireEvent.change(screen.getAllByLabelText("End date")[0]!, {
    target: { value: "" },
  });
  expect(entries()[0]).toMatchObject({
    startDate: null,
    endDate: null,
    dateRange: null,
  });
  const line = screen.getByDisplayValue("A complete accomplishment.");
  fireEvent.focus(line);
  fireEvent.change(line, { target: { value: "A" } });
  fireEvent.change(line, { target: { value: "" } });
  expect(line).toHaveProperty("value", "");
  expect(entries()[0]!.bullets[0]).toMatchObject({
    text: "A complete accomplishment.",
    included: false,
    origin: "imported",
  });
  fireEvent.change(line, { target: { value: "Replacement." } });
  expect(entries()[0]!.bullets[0]).toMatchObject({
    text: "Replacement.",
    included: true,
    origin: "user_edited",
  });
});
