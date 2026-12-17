// @vitest-environment jsdom

import { ResumeDraftSchema, type ResumeDraft } from "@nestor/contracts";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addSectionToResumeDraft,
  canDeleteResumeSection,
  deleteSectionFromResumeDraft,
  ResumeAddSectionControl,
} from "./resume-section-management";

const NOW = "2026-12-16T12:00:00.000Z";

function sampleDraft(): ResumeDraft {
  return ResumeDraftSchema.parse({
    id: "draft_1",
    jobId: "42",
    templateId: "classic_ats",
    status: "draft",
    createdAt: NOW,
    updatedAt: NOW,
    sections: [
      {
        id: "summary",
        kind: "summary",
        label: "Summary",
        text: "Builds reliable web apps.",
        origin: "imported",
        sortOrder: 0,
        updatedAt: NOW,
      },
      {
        id: "experience",
        kind: "experience",
        label: "Experience",
        origin: "imported",
        sortOrder: 1,
        updatedAt: NOW,
        entries: [
          {
            id: "role_1",
            entryType: "experience",
            title: "Senior Engineer",
            subtitle: "Northfield",
            origin: "imported",
            sortOrder: 0,
            updatedAt: NOW,
            bullets: [
              {
                id: "bullet_1",
                text: "Shipped resilient queues.",
                origin: "imported",
                updatedAt: NOW,
              },
            ],
          },
        ],
      },
    ],
  });
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("resume section add/delete helpers with undo/redo semantics", () => {
  it("adds standard and custom sections with manual section order and valid schema output", () => {
    const initial = sampleDraft();
    const addedStandard = addSectionToResumeDraft(initial, {
      kind: "certifications",
      label: "Certifications",
      id: "sec_certs",
      now: NOW,
    });
    const parsedStandard = ResumeDraftSchema.parse(addedStandard.draft);
    expect(parsedStandard.sectionOrder).toBe("manual");
    expect(
      parsedStandard.sections.map((section) => [
        section.id,
        section.kind,
        section.label,
        section.sortOrder,
      ]),
    ).toEqual([
      ["summary", "summary", "Summary", 0],
      ["experience", "experience", "Experience", 1],
      ["sec_certs", "certifications", "Certifications", 2],
    ]);

    const addedCustom = addSectionToResumeDraft(parsedStandard, {
      kind: "projects",
      label: "Publications",
      id: "sec_pubs",
      now: NOW,
    });
    const parsedCustom = ResumeDraftSchema.parse(addedCustom.draft);
    expect(parsedCustom.sections.at(-1)).toMatchObject({
      id: "sec_pubs",
      kind: "projects",
      label: "Publications",
      origin: "user_edited",
      sortOrder: 3,
    });
  });

  it("removes unlocked sections, reindexes sortOrder, and refuses locked content", () => {
    const base = sampleDraft();
    const afterDelete = ResumeDraftSchema.parse(
      deleteSectionFromResumeDraft(base, "summary"),
    );
    expect(afterDelete.sections.map((s) => [s.id, s.sortOrder])).toEqual([
      ["experience", 0],
    ]);

    const withLockedSection: ResumeDraft = {
      ...base,
      sections: base.sections.map((section) =>
        section.id === "summary" ? { ...section, locked: true } : section,
      ),
    };
    expect(canDeleteResumeSection(withLockedSection.sections[0]!)).toBe(false);
    expect(
      deleteSectionFromResumeDraft(withLockedSection, "summary").sections,
    ).toHaveLength(2);

    const withLockedBullet: ResumeDraft = {
      ...base,
      sections: base.sections.map((section) =>
        section.id === "experience"
          ? {
              ...section,
              entries: section.entries.map((entry) => ({
                ...entry,
                bullets: entry.bullets.map((bullet) => ({
                  ...bullet,
                  locked: true,
                })),
              })),
            }
          : section,
      ),
    };
    expect(canDeleteResumeSection(withLockedBullet.sections[1]!)).toBe(false);
    expect(
      deleteSectionFromResumeDraft(withLockedBullet, "experience").sections,
    ).toHaveLength(2);
  });

  it("round-trips add and delete cleanly across an undo/redo draft history stack", () => {
    const past: ResumeDraft[] = [];
    const future: ResumeDraft[] = [];
    let current = sampleDraft();

    const commit = (next: ResumeDraft) => {
      past.push(current);
      future.length = 0;
      current = next;
    };
    const undo = () => {
      const prev = past.pop();
      if (!prev) return;
      future.push(current);
      current = prev;
    };
    const redo = () => {
      const next = future.pop();
      if (!next) return;
      past.push(current);
      current = next;
    };

    const { draft: withVolunteering, section } = addSectionToResumeDraft(
      current,
      { kind: "summary", label: "Volunteering", id: "sec_vol", now: NOW },
    );
    commit(withVolunteering);
    expect(current.sections.map((s) => s.id)).toEqual([
      "summary",
      "experience",
      section.id,
    ]);

    commit(deleteSectionFromResumeDraft(current, "summary"));
    expect(current.sections.map((s) => s.id)).toEqual([
      "experience",
      section.id,
    ]);

    // Undo delete -> restores Summary with its original text and sortOrder
    undo();
    expect(current.sections.map((s) => s.id)).toEqual([
      "summary",
      "experience",
      section.id,
    ]);
    expect(current.sections[0]?.text).toBe("Builds reliable web apps.");

    // Undo add -> restores original 2-section draft
    undo();
    expect(current.sections.map((s) => s.id)).toEqual(["summary", "experience"]);

    // Redo add & redo delete
    redo();
    expect(current.sections.map((s) => s.id)).toEqual([
      "summary",
      "experience",
      section.id,
    ]);
    redo();
    expect(current.sections.map((s) => s.id)).toEqual([
      "experience",
      section.id,
    ]);
  });
});

describe("ResumeAddSectionControl", () => {
  it("adds missing standard sections and custom titled sections", () => {
    const onAdd = vi.fn();
    const draft = sampleDraft();
    render(
      <ResumeAddSectionControl
        disabled={false}
        existingSections={draft.sections}
        onAdd={onAdd}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Add section" }));
    // Summary & Experience already exist, so standard quick-adds offer missing ones like Projects & Certifications.
    expect(screen.queryByRole("button", { name: "Summary" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Projects" }));
    expect(onAdd).toHaveBeenCalledWith({ kind: "projects", label: "Projects" });

    // Re-open and add a custom section.
    fireEvent.click(screen.getByRole("button", { name: "Add section" }));
    fireEvent.change(screen.getByLabelText("Custom section title"), {
      target: { value: "Publications" },
    });
    fireEvent.change(screen.getByLabelText("Section layout"), {
      target: { value: "projects" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add custom section" }));
    expect(onAdd).toHaveBeenCalledWith({
      kind: "projects",
      label: "Publications",
    });
  });
});
