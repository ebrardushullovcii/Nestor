import { ResumeDocumentBundleSchema } from "@nestor/contracts";
import { describe, expect, test } from "vitest";

import { createSeed } from "../test-fixtures";
import { applyResolvedResumeImportCandidatesToWorkspace } from "./resume-import-apply";
import { extractLiteralCandidates } from "./resume-import-literal-extraction";

const createdAt = "2026-09-15T09:00:00.000Z";

function bundle(fullText: string) {
  return ResumeDocumentBundleSchema.parse({
    id: "bundle_test",
    runId: "run_test",
    sourceResumeId: "resume_test",
    sourceFileKind: "pdf",
    primaryParserKind: "pdfjs_text",
    createdAt,
    fullText,
    blocks: fullText.split("\n").map((text, index) => ({
      id: `block_${index}`,
      pageNumber: 1,
      kind: text.includes("2016") ? "experience_header" : "contact",
      sectionHint: text.includes("2016") ? "experience" : "contact",
      text,
      readingOrder: index,
    })),
  });
}

test.each([
  ["React | Next.js | https://example.test", "https://example.test"],
  ["React | Node.js | Vue.js", undefined],
  ["Next.js", undefined],
  ["alex@example.test | Node.js", undefined],
  ["React | stack.dev", undefined],
  ["alex@example.test | alex.dev", "https://alex.dev"],
  [
    "alex.dev | https://example.test | Website: alex.example",
    "https://alex.example",
  ],
  [
    "Portfolio: work.example | Next.js | http://example.test",
    "http://example.test",
  ],
])(
  "extracts the personal website from contact fields in %s",
  (line, expected) => {
    const candidates = extractLiteralCandidates(
      "run_test",
      bundle(`Alex Rivera\n${line}`),
      createdAt,
    );
    expect(
      candidates.find((entry) => entry.target.key === "personalWebsiteUrl")
        ?.value,
    ).toBe(expected);
  },
);

test.each([
  ["alex.dev", "personalWebsiteUrl", "https://employer.example"],
  ["linkedin.com/in/alex", "linkedinUrl", "https://linkedin.com/company/acme"],
  ["github.com/alex", "githubUrl", "https://github.com/acme"],
])(
  "prefers the bare header contact %s over an employer link",
  (raw, key, employer) => {
    const candidates = extractLiteralCandidates(
      "run_test",
      bundle(
        `Alex Rivera\nalex@example.test | Next.js | ${raw}\nExperience\nAcme 2016\n${employer}`,
      ),
      createdAt,
    );
    expect(candidates.find((entry) => entry.target.key === key)).toMatchObject({
      value: "https://" + raw,
      evidenceText: raw,
      sourceBlockIds: ["block_1"],
    });
  },
);

test("recognizes a labeled bare LinkedIn profile before an employer's URL", () => {
  const candidates = extractLiteralCandidates(
    "run_test",
    bundle(
      "Alex Rivera\nLinkedIn: linkedin.com/in/alex\nExperience\nhttps://linkedin.com/company/acme",
    ),
    createdAt,
  );
  expect(
    candidates.find((entry) => entry.target.key === "linkedinUrl")?.value,
  ).toBe("https://linkedin.com/in/alex");
});

test("imports Web into the personal website slot shown in Basics without duplicating links", () => {
  const url = "https://alexrivera.dev";
  const seed = createSeed();
  const candidates = extractLiteralCandidates(
    "run_test",
    bundle(`Alex Rivera\nWeb: ${url}`),
    createdAt,
  );
  const apply = (profile: typeof seed.profile) =>
    applyResolvedResumeImportCandidatesToWorkspace({
      profile,
      candidates,
      searchPreferences: seed.searchPreferences,
      analysisProviderKind: "deterministic",
      analysisProviderLabel: "Deterministic test provider",
      analysisWarnings: [],
    }).profile;
  const fresh = apply({
    ...seed.profile,
    portfolioUrl: null,
    personalWebsiteUrl: null,
    links: [],
  });
  expect(fresh).toMatchObject({ personalWebsiteUrl: url, portfolioUrl: null });
  const portfolioUrl = "https://portfolio.example.test";
  const reimport = apply({ ...fresh, portfolioUrl });
  expect(reimport).toMatchObject({ personalWebsiteUrl: url, portfolioUrl });
  expect(fresh.links).toEqual([
    expect.objectContaining({ url: new URL(url).href }),
  ]);
  expect(reimport.links).toEqual(fresh.links);
});

describe("literal resume phone extraction", () => {
  test("does not turn an employment date range into a phone number", () => {
    const candidates = extractLiteralCandidates(
      "run_test",
      bundle(
        "Alex Vanguard\nProduct Designer | Northstar Studio | 2016 - 2020",
      ),
      createdAt,
    );

    expect(
      candidates.find((candidate) => candidate.target.key === "phone"),
    ).toBeUndefined();
  });

  test("keeps a short local phone number and its extension", () => {
    const candidates = extractLiteralCandidates(
      "run_test",
      bundle("Alex Vanguard\n5555 0198 ext. 42"),
      createdAt,
    );

    expect(
      candidates.find((candidate) => candidate.target.key === "phone")?.value,
    ).toBe("5555 0198 ext. 42");
  });
});

describe("literal resume header work-mode extraction", () => {
  test("keeps an explicit remote preference when the model omits it", () => {
    const candidates = extractLiteralCandidates(
      "run_test",
      bundle(
        "Morgan Lee\nRemote, Berlin, Germany | morgan@example.test\nProduct Engineer\nExperience\nRemote collaboration across three countries",
      ),
      createdAt,
    );

    expect(
      candidates.find(
        (candidate) =>
          candidate.target.section === "search_preferences" &&
          candidate.target.key === "workModes",
      ),
    ).toMatchObject({
      value: ["remote"],
      resolution: "auto_applied",
      notes: ["explicit_header_work_mode"],
    });
  });

  test("does not treat remote work in an experience description as a preference", () => {
    const candidates = extractLiteralCandidates(
      "run_test",
      bundle(
        "Morgan Lee\nBerlin, Germany | morgan@example.test\nProduct Engineer\nExperience\nLed a remote team across three countries",
      ),
      createdAt,
    );

    expect(
      candidates.find(
        (candidate) => candidate.target.key === "workModes",
      ),
    ).toBeUndefined();
  });

  test.each([
    "Morgan Lee\nNot open to remote work\nProduct Engineer",
    "Morgan Lee\nFlexible Engineer\nBerlin, Germany",
  ])("does not guess a work preference from %s", (fullText) => {
    const candidates = extractLiteralCandidates(
      "run_test",
      bundle(fullText),
      createdAt,
    );

    expect(
      candidates.find(
        (candidate) => candidate.target.key === "workModes",
      ),
    ).toBeUndefined();
  });

  test("stops at a section heading inside a multiline block", () => {
    const candidates = extractLiteralCandidates(
      "run_test",
      bundle(
        "Morgan Lee\nBerlin, Germany\nProduct Engineer\nExperience\nRemote collaboration across three countries",
      ),
      createdAt,
    );

    expect(
      candidates.find(
        (candidate) => candidate.target.key === "workModes",
      ),
    ).toBeUndefined();
  });

  test("reads an explicit remote preference after the header location", () => {
    const candidates = extractLiteralCandidates(
      "run_test",
      bundle("Morgan Lee\nBerlin, Germany | Remote\nProduct Engineer"),
      createdAt,
    );

    expect(
      candidates.find(
        (candidate) => candidate.target.key === "workModes",
      )?.value,
    ).toEqual(["remote"]);
  });

  test("extracts header name, location, and work mode beyond block 12 without truncation", () => {
    const lines = [
      "Curriculum Vitae — 2026",
      "Portfolio: https://morgan.example.test",
      "GitHub: https://github.com/morgan-example",
      "LinkedIn: https://linkedin.com/in/morgan-example",
      "Tag 1",
      "Tag 2",
      "Tag 3",
      "Tag 4",
      "Tag 5",
      "Tag 6",
      "Tag 7",
      "Tag 8",
      "Tag 9",
      "Morgan Lee",
      "Berlin, Germany | Remote",
      "Experience",
      "Built distributed services on-site in Munich",
    ];
    const candidates = extractLiteralCandidates(
      "run_test",
      bundle(lines.join("\n")),
      createdAt,
    );

    expect(
      candidates.find((candidate) => candidate.target.key === "fullName")?.value,
    ).toBe("Morgan Lee");
    expect(
      candidates.find(
        (candidate) => candidate.target.key === "currentLocation",
      )?.value,
    ).toBe("Berlin, Germany");
    expect(
      candidates.find((candidate) => candidate.target.key === "workModes")
        ?.value,
    ).toEqual(["remote"]);
  });
});
