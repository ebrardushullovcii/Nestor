// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CandidateExperienceSchema } from "@nestor/contracts";
import { useProfileExperienceChoices } from "./use-stored-profile";

function Harness(props: { enabled: boolean }) {
  const choices = useProfileExperienceChoices(props.enabled);
  return <pre data-choices>{JSON.stringify(choices)}</pre>;
}

describe("useProfileExperienceChoices", () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;
  const originalNestor = (window as unknown as { nestor?: unknown }).nestor;

  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    container?.remove();
    root = null;
    container = null;
    (window as unknown as { nestor?: unknown }).nestor = originalNestor;
  });

  it("loads all pages of non-draft experiences independently of tab pagination", async () => {
    const run = vi
      .fn()
      .mockImplementation(
        (_cmd: string, args: { collection: string; after: number }) => {
          if (args.after === 0) {
            return Promise.resolve({
              rows: [
                {
                  collection: "experiences",
                  record: CandidateExperienceSchema.parse({
                    id: "exp_1",
                    companyName: "Harbor Data L.L.C",
                    title: "Database Consultant",
                    isDraft: false,
                  }),
                },
                {
                  collection: "experiences",
                  record: CandidateExperienceSchema.parse({
                    id: "exp_draft",
                    companyName: "Draft Labs",
                    title: "Lead",
                    isDraft: true,
                  }),
                },
              ],
              total: 3,
              nextCursor: 2,
            });
          }
          return Promise.resolve({
            rows: [
              {
                collection: "experiences",
                record: CandidateExperienceSchema.parse({
                  id: "exp_2",
                  companyName: "Northwind Commerce",
                  title: "Senior Full-Stack Engineer",
                  isDraft: false,
                }),
              },
            ],
            total: 3,
            nextCursor: null,
          });
        },
      );

    (window as unknown as { nestor: unknown }).nestor = {
      jobs: {
        run,
        onChange: () => () => {},
      },
    };

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root!.render(<Harness enabled />);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(run).toHaveBeenCalledTimes(2);
    const rendered = JSON.parse(
      container.querySelector("[data-choices]")?.textContent ?? "[]",
    ) as Array<{ value: string; label: string }>;
    expect(rendered).toEqual([
      { value: "exp_1", label: "Harbor Data L.L.C — Database Consultant" },
      {
        value: "exp_2",
        label: "Northwind Commerce — Senior Full-Stack Engineer",
      },
    ]);
  });

  it("disambiguates repeat stints with the same employer and role by date range or record ID", async () => {
    const run = vi.fn().mockResolvedValue({
      rows: [
        {
          collection: "experiences",
          record: CandidateExperienceSchema.parse({
            id: "exp_stint_1",
            companyName: "Harbor Data L.L.C",
            title: "Database Consultant",
            startDate: "2020-01",
            endDate: "2021-12",
            isDraft: false,
          }),
        },
        {
          collection: "experiences",
          record: CandidateExperienceSchema.parse({
            id: "exp_stint_2",
            companyName: "Harbor Data L.L.C",
            title: "Database Consultant",
            startDate: "2023-06",
            isCurrent: true,
            isDraft: false,
          }),
        },
        {
          collection: "experiences",
          record: CandidateExperienceSchema.parse({
            id: "exp_nodate_a",
            companyName: "Orchid",
            title: "Advisor",
            isDraft: false,
          }),
        },
        {
          collection: "experiences",
          record: CandidateExperienceSchema.parse({
            id: "exp_nodate_b",
            companyName: "Orchid",
            title: "Advisor",
            isDraft: false,
          }),
        },
      ],
      total: 4,
      nextCursor: null,
    });

    (window as unknown as { nestor: unknown }).nestor = {
      jobs: {
        run,
        onChange: () => () => {},
      },
    };

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root!.render(<Harness enabled />);
      await Promise.resolve();
      await Promise.resolve();
    });

    const rendered = JSON.parse(
      container.querySelector("[data-choices]")?.textContent ?? "[]",
    ) as Array<{ value: string; label: string }>;
    expect(rendered).toEqual([
      {
        value: "exp_stint_1",
        label: "Harbor Data L.L.C — Database Consultant (2020-01 – 2021-12)",
      },
      {
        value: "exp_stint_2",
        label: "Harbor Data L.L.C — Database Consultant (2023-06 – Present)",
      },
      { value: "exp_nodate_a", label: "Orchid — Advisor (exp_nodate_a)" },
      { value: "exp_nodate_b", label: "Orchid — Advisor (exp_nodate_b)" },
    ]);
  });
});
