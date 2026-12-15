import { expect, test, vi } from "vitest";
import {
  CandidateProfileSchema,
  DiscoveryPageReadError,
  type ListingCard,
} from "@nestor/contracts";
import type { LLMClient } from "../agent/contracts";
import { screenCards } from "./listing-engine";
import { fingerprint } from "./listing-html";
import {
  buildRoleScreenWorkPlaces,
  professionEvidence,
  encodeScreeningEvidence,
} from "./listing-screening";

test("screening evidence blocks appear once per batch and reconstruct every original field exactly", () => {
  const common = "Menu\nLocations\n\nBuild accessible interfaces\nMenu";
  const encoded = encodeScreeningEvidence([
    [0, "One", "One\nMenu", common],
    [1, "Two", "Two\nMenu", common + "\nUnique duty"],
  ]);
  expect(new Set(encoded.evidenceBlocks).size).toBe(
    encoded.evidenceBlocks.length,
  );
  for (const [index, original] of [
    common,
    common + "\nUnique duty",
  ].entries()) {
    const refs = encoded.titles[index][3] as number[];
    expect(refs.map((id) => encoded.evidenceBlocks[id]).join("\n")).toBe(
      original,
    );
  }
});

test("published vacancy duties are supplied separately from an unmarked menu without losing page facts", async () => {
  const listing = card("Interface Specialist");
  const calls: Parameters<LLMClient["chatWithTools"]>[0][] = [];
  await screenCards({
    cards: [
      listing,
      {
        ...listing,
        url: listing.url + "-2",
        title: "Interface Developer",
        text: "Interface Developer",
      },
    ],
    goals,
    client: {
      chatWithTools: (messages) => {
        calls.push(messages);
        return Promise.resolve({
          content:
            calls.length === 1
              ? '{"keep":[{"index":0,"verdict":2},{"index":1,"verdict":2}]}'
              : '{"keep":[{"index":0,"verdict":1},{"index":1,"verdict":1}]}',
        });
      },
    },
    readPage: (url) =>
      Promise.resolve({
        finalUrl: url,
        html: `<body><div>Menu</div><div>Locations</div><h1>${listing.title}</h1><div>Build accessible interfaces</div><script type="application/ld+json">${JSON.stringify({ "@type": "JobPosting", title: listing.title, description: "Build accessible interfaces", hiringOrganization: { name: "Synthetic Employer" } })}</script></body>`,
      }),
  });
  const input = JSON.parse(calls[1][1].content) as {
    evidenceBlocks: string[];
    titles: [number, string, number[], number[]][];
  };
  const duties = input.titles[0][3]
    .map((id) => input.evidenceBlocks[id])
    .join("\n");
  expect(duties).toContain(
    "Published vacancy duties:\nBuild accessible interfaces",
  );
  expect(duties).toContain("Additional visible page evidence:\nMenu");
  expect(input.evidenceBlocks.filter((value) => value === "Menu")).toHaveLength(
    1,
  );
});

const card = (title: string, id = title): ListingCard => ({
  title,
  url: `https://jobs.example/${id}`,
  text: `${title}\nSynthetic Employer`,
  sourceId: "one",
  sourceLabel: "Synthetic",
  cardFingerprint: id,
});
const goals = {
  targetRoles: ["Frontend Engineer"],
  relatedRoles: [],
  strategy: "target_roles" as const,
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("a proven match streams before an uncertain profession finishes and is emitted once", async () => {
  const response = deferred<Awaited<ReturnType<LLMClient["chatWithTools"]>>>();
  const match = card("Frontend Engineer");
  const onRelated = vi.fn<
    NonNullable<Parameters<typeof screenCards>[0]["onRelated"]>
  >(() => Promise.resolve());
  const work = screenCards({
    cards: [match, card("Landscape Architect")],
    decisions: new Map([
      [`${match.title.toLowerCase()}\n${professionEvidence(match)}`, true],
    ]),
    goals,
    client: { chatWithTools: () => response.promise },
    onRelated,
  });
  await vi.waitFor(() => expect(onRelated).toHaveBeenCalledWith([match]));
  response.resolve({ content: '{"keep":{"0":0}}' });
  const result = await work;
  expect(result.related).toEqual([match]);
  expect(result.seen).toHaveLength(1);
  expect(onRelated).toHaveBeenCalledTimes(1);
});

test("completed model batches stream while another batch is still pending", async () => {
  const last = deferred<Awaited<ReturnType<LLMClient["chatWithTools"]>>>();
  const cards = Array.from({ length: 26 }, (_, i) =>
    card(`Interface Specialist ${i}`),
  );
  const onRelated = vi.fn<
    NonNullable<Parameters<typeof screenCards>[0]["onRelated"]>
  >(() => Promise.resolve());
  const chatWithTools = vi
    .fn<LLMClient["chatWithTools"]>()
    .mockResolvedValueOnce({
      content: JSON.stringify({
        keep: cards.slice(0, 25).map((_, index) => ({ index, verdict: 1 })),
      }),
    })
    .mockImplementationOnce(() => last.promise);
  const work = screenCards({
    cards,
    goals,
    onRelated,
    client: { chatWithTools },
  });
  await vi.waitFor(() =>
    expect(onRelated).toHaveBeenCalledWith(cards.slice(0, 25)),
  );
  last.resolve({ content: '{"keep":[{"index":0,"verdict":1}]}' });
  expect((await work).related).toEqual(cards);
  const [[full, , fullOptions], [tail, , tailOptions]] =
    chatWithTools.mock.calls;
  const titleIndices = (messages: typeof full) =>
    (
      JSON.parse(messages[1].content) as { titles: [number, string][] }
    ).titles.map(([index]) => index);
  expect(titleIndices(full)).toEqual(Array.from({ length: 25 }, (_, i) => i));
  expect(titleIndices(tail)).toEqual([0]);
  expect(full[0].content).toContain(
    'Return {"keep":[{"index":0,"verdict":1},{"index":1,"verdict":0}]}',
  );
  expect(fullOptions?.jsonSchema).toEqual(tailOptions?.jsonSchema);
  expect(fullOptions?.jsonSchema?.schema).toMatchObject({
    properties: {
      keep: {
        type: "array",
        items: {
          required: ["index", "verdict"],
          properties: { verdict: { enum: [0, 1, 2] } },
        },
      },
    },
  });
  expect(onRelated).toHaveBeenCalledTimes(2);
});

test("cold listing screen releases its other lanes after the first request completes", async () => {
  const first = deferred<Awaited<ReturnType<LLMClient["chatWithTools"]>>>();
  const cards = Array.from({ length: 51 }, (_, i) =>
    card(`Interface Specialist ${i}`),
  );
  const answer = (length: number) => ({
    content: JSON.stringify({
      keep: Array.from({ length }, (_, index) => ({ index, verdict: 1 })),
    }),
  });
  const chatWithTools = vi
    .fn<LLMClient["chatWithTools"]>()
    .mockImplementationOnce(() => first.promise)
    .mockResolvedValueOnce(answer(25))
    .mockResolvedValueOnce(answer(1));
  const work = screenCards({
    cards,
    goals,
    signal: new AbortController().signal,
    onStreamEvent: vi.fn(),
    client: { chatWithTools },
  });

  try {
    await vi.waitFor(() => expect(chatWithTools).toHaveBeenCalledOnce());
    const onStream = chatWithTools.mock.calls[0][2]?.onStreamEvent;
    expect(onStream).toBeTypeOf("function");
    onStream?.({ type: "provider_wait", delayMs: 100 });
    await Promise.resolve();
    expect(chatWithTools).toHaveBeenCalledOnce();
    onStream?.({ type: "reasoning_delta", text: "Reading the cards." });
    await Promise.resolve();
    expect(chatWithTools).toHaveBeenCalledOnce();
    first.resolve(answer(25));
    await vi.waitFor(() => expect(chatWithTools).toHaveBeenCalledTimes(3));
    const lead = JSON.stringify({ goals }).slice(0, -1);
    for (const [messages, , options] of chatWithTools.mock.calls) {
      expect(options?.stableLead).toBe(lead);
      expect(messages[1].content.startsWith(lead)).toBe(true);
    }
  } finally {
    first.resolve(answer(25));
    await work;
  }
  expect((await work).related).toEqual(cards);
});

test("screenCards chunks large title lists into 25-title batches with up to 4 concurrent lanes and streams early batches", async () => {
  const cards = Array.from({ length: 105 }, (_, i) =>
    card(`Platform Role ${i}`),
  );
  const pendingBatches = Array.from({ length: 5 }, () =>
    deferred<Awaited<ReturnType<LLMClient["chatWithTools"]>>>(),
  );
  let active = 0;
  let peakActive = 0;
  let callIndex = 0;
  const batchSizes: number[] = [];
  const onRelated = vi.fn<
    NonNullable<Parameters<typeof screenCards>[0]["onRelated"]>
  >(() => Promise.resolve());
  const chatWithTools = vi.fn<LLMClient["chatWithTools"]>(async (messages) => {
    const myIndex = callIndex++;
    const parsed = JSON.parse(messages[1].content) as { titles: unknown[] };
    batchSizes.push(parsed.titles.length);
    active += 1;
    peakActive = Math.max(peakActive, active);
    try {
      return await pendingBatches[myIndex].promise;
    } finally {
      active -= 1;
    }
  });
  const keepAll = (length: number) => ({
    content: JSON.stringify({
      keep: Array.from({ length }, (_, index) => ({ index, verdict: 1 })),
    }),
  });
  const work = screenCards({
    cards,
    goals,
    onRelated,
    client: { chatWithTools },
  });
  await vi.waitFor(() => expect(chatWithTools).toHaveBeenCalledTimes(4));
  expect(peakActive).toBe(4);
  expect(batchSizes).toEqual([25, 25, 25, 25]);
  // Resolve the first batch while the other 3 lanes are still running.
  pendingBatches[0].resolve(keepAll(25));
  await vi.waitFor(() =>
    expect(onRelated).toHaveBeenCalledWith(cards.slice(0, 25)),
  );
  // The 5th batch starts in the freed lane immediately.
  await vi.waitFor(() => expect(chatWithTools).toHaveBeenCalledTimes(5));
  expect(batchSizes[4]).toBe(5);
  pendingBatches[1].resolve(keepAll(25));
  pendingBatches[2].resolve(keepAll(25));
  pendingBatches[3].resolve(keepAll(25));
  pendingBatches[4].resolve(keepAll(5));
  const result = await work;
  expect(result.related).toEqual(cards);
  expect(onRelated.mock.calls.flatMap(([batch]) => batch)).toHaveLength(105);
});

test("an ambiguous title the model asks to read streams after its full-text judgment with its captured page", async () => {
  const listing = card("Interface Specialist");
  const body =
    "Build frontend components with React and TypeScript, collaborating with designers on accessible interfaces.";
  const onRelated = vi.fn<
    NonNullable<Parameters<typeof screenCards>[0]["onRelated"]>
  >(() => Promise.resolve());
  const chatWithTools = vi
    .fn<LLMClient["chatWithTools"]>()
    .mockResolvedValueOnce({ content: '{"keep":{"0":2}}' })
    .mockResolvedValueOnce({ content: '{"keep":{"0":1}}' });
  await screenCards({
    cards: [listing],
    goals,
    onRelated,
    client: { chatWithTools },
    readPage: (url) =>
      Promise.resolve({
        html: `<main><h1>${listing.title}</h1><p>${body}</p></main>`,
        finalUrl: url,
      }),
  });
  expect(onRelated).toHaveBeenCalledTimes(1);
  expect(chatWithTools).toHaveBeenCalledTimes(2);
  expect(onRelated.mock.calls[0]?.[0]?.[0]?.listingText).toContain(body);
});

test("a streaming persistence error propagates rather than becoming a profession verdict", async () => {
  const failure = new Error("Could not save the listing");
  await expect(
    screenCards({
      cards: [card("Frontend Engineer")],
      goals,
      client: {
        chatWithTools: vi.fn(() =>
          Promise.resolve({ content: '{"keep":{"0":1}}' }),
        ),
      },
      onRelated: () => Promise.reject(failure),
    }),
  ).rejects.toBe(failure);
});

test("a proven match does not wait for another listing's full read", async () => {
  const detail = deferred<{ html: string; finalUrl: string }>();
  const match = card("Frontend Engineer"),
    uncertain = card("Interface Specialist");
  const onRelated = vi.fn<
    NonNullable<Parameters<typeof screenCards>[0]["onRelated"]>
  >(() => Promise.resolve());
  const chatWithTools = vi
    .fn<LLMClient["chatWithTools"]>()
    .mockResolvedValueOnce({ content: '{"keep":{"0":2}}' })
    .mockImplementationOnce((messages) => {
      expect(messages[1].content).toContain("Care for landscape gardens");
      return Promise.resolve({ content: '{"keep":{"0":0}}' });
    });
  const work = screenCards({
    cards: [match, uncertain],
    decisions: new Map([
      [`${match.title.toLowerCase()}\n${professionEvidence(match)}`, true],
    ]),
    goals,
    onRelated,
    client: { chatWithTools },
    readPage: () => detail.promise,
  });
  await vi.waitFor(() => expect(onRelated).toHaveBeenCalledWith([match]));
  await vi.waitFor(() => expect(chatWithTools).toHaveBeenCalledTimes(1));
  detail.resolve({
    html: `<main><h1>${uncertain.title}</h1><p>Care for landscape gardens and maintain outdoor planting.</p></main>`,
    finalUrl: uncertain.url,
  });
  expect((await work).related).toEqual([match]);
  expect(chatWithTools).toHaveBeenCalledTimes(2);
});

test("an authenticated title the model asks to read is read through the browser before its grounded judgment", async () => {
  const listing = card("Interface Specialist");
  const readPage = vi.fn<
    NonNullable<Parameters<typeof screenCards>[0]["readPage"]>
  >((url, options) =>
    options.rendered
      ? Promise.resolve({
          html: `<main><h1>${listing.title}</h1><p>Build accessible frontend components with React and TypeScript.</p></main>`,
          finalUrl: url,
        })
      : Promise.reject(new DiscoveryPageReadError(401)),
  );
  const chatWithTools = vi
    .fn<LLMClient["chatWithTools"]>()
    .mockResolvedValueOnce({ content: '{"keep":{"0":2}}' })
    .mockResolvedValue({ content: '{"keep":{"0":1}}' });
  const result = await screenCards({
    cards: [listing],
    goals,
    readPage,
    client: { chatWithTools },
  });
  expect(result.failed).toEqual([]);
  expect(result.related[0]?.listingText).toContain("Build accessible frontend");
  expect(readPage).toHaveBeenCalledTimes(2);
  expect(chatWithTools).toHaveBeenCalledTimes(2);
});

test("old policy rejections are reconsidered rather than hiding newly ambiguous professions", async () => {
  const listing = card("Software Engineer");
  const legacyGoalsKey = fingerprint([
    7,
    ["frontend engineer"],
    [],
    "target_roles",
    "",
  ]);
  const legacyFingerprint = fingerprint([
    listing.cardFingerprint,
    professionEvidence(listing),
  ]);
  const chatWithTools = vi
    .fn<LLMClient["chatWithTools"]>()
    .mockResolvedValue({ content: '{"keep":{"0":1}}' });
  const result = await screenCards({
    cards: [listing],
    goals,
    client: { chatWithTools },
    lookupSeenCards: (_cards, key) =>
      Promise.resolve(
        key === legacyGoalsKey
          ? [
              {
                url: listing.url,
                cardFingerprint: legacyFingerprint,
                roleGoalsKey: legacyGoalsKey,
                verdict: "unrelated",
              },
            ]
          : [],
      ),
  });
  expect(result.related).toEqual([listing]);
  expect(chatWithTools).toHaveBeenCalledTimes(1);
});

test("screenCards attributes known employer ATS cards separately from unknown-provenance board cards", async () => {
  const atsCard: ListingCard = {
    url: "https://jobs.ashbyhq.com/exampleco/eu-req",
    title: "Backend Engineer",
    text: "Backend Engineer\nRemote",
    cardFingerprint: "ats-eu",
    sourceId: "exampleco",
    sourceLabel: "ExampleCo",
    providerFacts: {
      company: "ExampleCo",
      location: "Europe",
      workModes: ["remote"],
      employmentType: "FullTime",
      salaryText: null,
      applyUrl: null,
      postedAt: null,
    },
  };
  const boardCard: ListingCard = {
    url: "https://board.example.test/jobs/42",
    title: "Backend Engineer",
    text: "Backend Engineer\nRemote",
    locationHint: "Europe",
    cardFingerprint: "board-eu",
    sourceId: "board",
    sourceLabel: "Board",
  };
  expect(professionEvidence(atsCard)).toContain("Employer ATS: ashby");
  expect(professionEvidence(atsCard)).toContain(
    "Employer ATS location: Europe",
  );
  expect(professionEvidence(boardCard)).not.toContain("Employer ATS:");
  expect(professionEvidence(boardCard)).toContain("Location: Europe");

  const captured: Array<{ system: string; user: string }> = [];
  await screenCards({
    cards: [atsCard, boardCard],
    goals: {
      ...goals,
      workPlaces: {
        currentCountry: "United States",
        workEligibility: {
          authorizedWorkCountries: ["United States"],
          requiresVisaSponsorship: false,
          willingToRelocate: false,
          willingToTravel: false,
          preferredRelocationRegions: [],
          remoteEligible: true,
        },
      },
    },
    client: {
      chatWithTools: (messages) => {
        captured.push({
          system: messages[0].content,
          user: messages[1].content,
        });
        return Promise.resolve({
          content: JSON.stringify({
            keep: [
              { index: 0, verdict: 0 },
              { index: 1, verdict: 1 },
            ],
          }),
        });
      },
    },
  });
  expect(captured).toHaveLength(1);
  expect(captured[0].system).toContain("Employer ATS:");
  expect(captured[0].system).toContain(
    "Do not dismiss an employer ATS header as a board label",
  );
  expect(captured[0].user).toContain("Employer ATS: ashby");
  expect(captured[0].user).toContain("Employer ATS location: Europe");
});

test("direct-ATS in-office and hybrid cards outside home and accepted moves are unreachable even with work authorization there", async () => {
  // Synthetic person: lives in Kosovo, is authorized in the US, and would
  // move only within Europe.
  const profile = CandidateProfileSchema.parse({
    id: "synthetic-screen",
    fullName: "Synthetic Applicant",
    headline: "Frontend Engineer",
    currentLocation: "Pristina, Kosovo",
    currentCity: "Pristina",
    currentCountry: "Kosovo",
    yearsExperience: 6,
    skills: ["TypeScript", "React"],
    workEligibility: {
      authorizedWorkCountries: ["Kosovo", "United States"],
      willingToRelocate: true,
      preferredRelocationRegions: ["Germany", "Netherlands"],
      remoteEligible: true,
    },
    baseResume: {
      id: "synthetic",
      fileName: "synthetic.txt",
      uploadedAt: "2026-10-27T00:00:00Z",
    },
  });
  const atsCard = (title: string, id: string, location: string) => ({
    ...card(title, id),
    url: `https://job-boards.greenhouse.io/synthetic/jobs/${id}`,
    text: `${title}\nLocation: ${location}`,
  });
  const inOffice = atsCard(
    "Frontend Engineer",
    "101",
    "In-Office / Austin, TX, United States / New York, NY",
  );
  const hybrid = atsCard(
    "Frontend Engineer II",
    "102",
    "Hybrid / Austin, TX, United States",
  );
  const calls: Parameters<LLMClient["chatWithTools"]>[0][] = [];
  const result = await screenCards({
    cards: [inOffice, hybrid],
    goals: {
      ...goals,
      workPlaces: buildRoleScreenWorkPlaces({ profile }),
    },
    client: {
      chatWithTools: (messages) => {
        calls.push(messages);
        return Promise.resolve({
          content: '{"keep":[{"index":0,"verdict":0},{"index":1,"verdict":0}]}',
        });
      },
    },
  });
  const [system, user] = calls[0];
  expect(system.content).toContain(
    "An employer-published in-office, onsite or hybrid location requires presence there: return 0 when every listed place lies outside home and outside every accepted move (only preferredRelocationRegions when that list is non-empty; none when willingToRelocate is false), even when authorizedWorkCountries includes that country, because work authorization never makes a place reachable.",
  );
  // Ambiguous and board-only scope still goes to the full read.
  expect(system.content).toContain(
    "Keep ambiguous, board-only, or unknown-provenance scope for the full read",
  );
  const input = JSON.parse(user.content) as {
    goals: { workPlaces: { workEligibility: Record<string, unknown> } };
    evidenceBlocks: string[];
  };
  expect(input.goals.workPlaces.workEligibility).toMatchObject({
    authorizedWorkCountries: ["Kosovo", "United States"],
    preferredRelocationRegions: ["Germany", "Netherlands"],
    willingToRelocate: true,
  });
  expect(input.evidenceBlocks).toContain("Employer ATS: greenhouse");
  // The model's verdict is carried out as given.
  expect(result.related).toEqual([]);
});
