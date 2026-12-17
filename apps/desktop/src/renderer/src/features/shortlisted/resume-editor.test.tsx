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

it("authors and deletes entries and bullets from empty lists, and persists manual section order", () => {
  const updatedAt = "2026-12-12T00:00:00Z";
  let saved = ResumeDraftSchema.parse({
    id: "test",
    jobId: "1",
    templateId: "classic_ats",
    status: "draft",
    createdAt: updatedAt,
    updatedAt,
    sections: ["projects", "summary"].map((kind, sortOrder) => ({
      id: kind,
      label: kind === "projects" ? "Projects" : "Summary",
      kind,
      sortOrder,
      updatedAt,
      origin: "imported",
    })),
  });
  function Editor() {
    const [draft, setDraft] = useState(saved);
    return (
      <ResumeEditor
        draft={draft}
        disabled={false}
        templates={[]}
        onChange={(next) => {
          saved = ResumeDraftSchema.parse(next);
          setDraft(next);
        }}
      />
    );
  }
  render(<Editor />);
  const click = (name: string) =>
    fireEvent.click(screen.getByRole("button", { name }));
  const type = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  click("Add entry");
  type("Title", "Release tracker");
  click("Add entry bullet");
  const project = () => saved.sections[0]!.entries[0]!;
  expect(project().bullets).toEqual([]);
  type("Entry bullet 1", "Published a CLI");
  expect(project()).toMatchObject({
    title: "Release tracker",
    entryType: "project",
    origin: "user_edited",
    bullets: [
      { text: "Published a CLI", included: true, origin: "user_edited" },
    ],
  });
  click("Delete entry bullet 1");
  expect(project().bullets).toEqual([]);
  click("Delete entry Release tracker");
  expect(saved.sections[0]!.entries).toEqual([]);
  click("Add section bullet");
  type("Section bullet 1", "Portfolio available");
  expect(saved.sections[0]!.bullets[0]?.text).toBe("Portfolio available");
  click("Delete bullet 1");
  expect(saved.sections[0]!.bullets).toEqual([]);
  click("Move Summary section up");
  expect(saved.sectionOrder).toBe("manual");
  expect(saved.sections.map(({ id, sortOrder }) => [id, sortOrder])).toEqual([
    ["summary", 0],
    ["projects", 1],
  ]);
  expect(
    screen.getByRole("button", { name: "Move Summary section up" }),
  ).toHaveProperty("disabled", true);
});
