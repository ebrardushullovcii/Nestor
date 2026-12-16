import { expect, test, vi } from "vitest";
import { KEYBOARD_TOOL_DEFINITIONS } from "../keyboard-tools";
import {
  createVisualPageTools,
  VISUAL_PAGE_TOOL_DEFINITIONS,
} from "../visual-page-tools";
import {
  FILL_FIELDS_TOOL_DEFINITION,
  fillFieldsDefinition,
  getApplyToolDefinitions,
  parseFillFields,
  parseApplyProposal,
} from "./apply-tools";
import type { ApplyFormObservation, ApplyPageHands } from "./types";

test("Send distinguishes an earlier application upload from a site profile preview", () => {
  const submit = getApplyToolDefinitions().find(
    (tool) => tool.function.name === "submit_application",
  );
  const field = submit?.function.parameters.properties.savedResume;
  const description =
    field && typeof field === "object" && "description" in field
      ? field.description
      : undefined;
  expect(description).toContain("uploaded for this application");
  expect(description).toContain("existing site profile");
  expect(parseApplyProposal("submit_application", '{"ref":"a0"}')).toEqual({
    ok: true,
    proposal: { tool: "submit_application", ref: "a0" },
  });
});

test("navigate preserves edits by default and accepts a fresh read on request", () => {
  const url = "https://board.example.test/status";
  const navigate = getApplyToolDefinitions().find((tool) => tool.function.name === "navigate");
  expect(navigate?.function.parameters.properties.fresh).toMatchObject({type:"boolean"});
  expect(parseApplyProposal("navigate", JSON.stringify({url}))).toEqual({
    ok:true, proposal:{tool:"navigate",url},
  });
  expect(parseApplyProposal("navigate", JSON.stringify({url, fresh:true}))).toEqual({
    ok:true, proposal:{tool:"navigate",url,fresh:true},
  });
  expect(parseApplyProposal("navigate", JSON.stringify({url, fresh:"true"}))).toMatchObject({ok:false});
});

test("finish publishes the same nonblank prior-submission fields it parses", () => {
  const finish = getApplyToolDefinitions().find(
    ({ function: definition }) => definition.name === "finish",
  );
  expect(finish?.function.parameters.properties.alreadyApplied).toMatchObject({
    properties: {
      evidence: { pattern: "\\S" },
      appliedDate: { pattern: "\\S" },
    },
  });
  for (const alreadyApplied of [
    { evidence: " \t" },
    { evidence: "Already applied", appliedDate: "  " },
  ]) {
    expect(
      parseApplyProposal(
        "finish",
        JSON.stringify({ reason: "Stopped", alreadyApplied }),
      ).ok,
    ).toBe(false);
  }
});

test("batch entries parse to the same proposals as the single-field tools", () => {
  const fields = [
    { tool: "type", ref: "c0", text: "Robin Ashford", groundedIn: ["profile"] },
    { tool: "select", ref: "c1", option: "Manchester" },
    { tool: "set_checkbox", ref: "c2", checked: false },
    { tool: "set_checkbox", ref: "c3", checked: true },
    { tool: "upload", ref: "c4", documentId: "synthetic_resume" },
    { tool: "click", ref: "e0", reason: "Dismiss the cookie banner" },
  ];
  expect(parseFillFields(JSON.stringify({ fields }))).toEqual({
    ok: true,
    fields,
  });
  for (const field of fields) {
    const { tool, ...args } = field;
    expect(parseApplyProposal(tool, JSON.stringify(args))).toEqual({
      ok: true,
      proposal: field,
    });
  }
  expect(FILL_FIELDS_TOOL_DEFINITION.function.description).toContain("radio");
});

test("inspect_pickers publishes and parses a non-empty list of control refs", () => {
  const inspect = getApplyToolDefinitions().find(
    ({ function: definition }) => definition.name === "inspect_pickers",
  );
  expect(inspect?.function.parameters).toMatchObject({
    properties: {
      refs: {
        type: "array",
        minItems: 1,
        items: { type: "string", pattern: "\\S" },
      },
    },
    required: ["refs"],
  });
  expect(
    parseApplyProposal("inspect_pickers", '{"refs":["c4"," c7 "]}'),
  ).toEqual({
    ok: true,
    proposal: { tool: "inspect_pickers", refs: ["c4", "c7"] },
  });
  expect(
    parseApplyProposal(
      "inspect_pickers",
      '{"refs":["c6"],"query":"  Oxford  "}',
    ),
  ).toEqual({
    ok: true,
    proposal: { tool: "inspect_pickers", refs: ["c6"], query: "Oxford" },
  });
  for (const refs of [undefined, "c4", [], ["c4", 7], ["c4", " "]]) {
    expect(
      parseApplyProposal("inspect_pickers", JSON.stringify({ refs })).ok,
    ).toBe(false);
  }
});

test.each([{ ref: "c0", checked: "false" }, { ref: "c0" }])(
  "set_checkbox rejects a missing or non-boolean checked argument: %j",
  (args) => {
    expect(parseApplyProposal("set_checkbox", JSON.stringify(args))).toEqual({
      ok: false,
      error: "set_checkbox needs checked as a boolean.",
    });
  },
);

test.each([
  ["wait", { milliseconds: "1000" }],
  ["wait", {}],
  ["scroll", { direction: 1 }],
  ["scroll", {}],
])(
  "%s rejects invalid arguments rather than choosing a default: %j",
  (tool, args) => {
    expect(parseApplyProposal(tool, JSON.stringify(args)).ok).toBe(false);
  },
);

test.each([
  'Upload was blocked.</reason>\n<parameter name="employerPageLocation">{}',
  'Upload was blocked. <PARAMETER NAME="employerPageLocation">{}',
])("finish rejects XML tool arguments embedded in its reason", (reason) => {
  expect(parseApplyProposal("finish", JSON.stringify({ reason }))).toEqual({
    ok: false,
    error:
      "Malformed tool call: pass employerPageLocation and other fields as structured JSON arguments rather than XML tags inside reason.",
  });
});

test.each([
  "not json",
  "{}",
  '{"fields":[]}',
  JSON.stringify({ fields: [{ tool: "type", ref: "c0" }] }),
  JSON.stringify({
    fields: [{ tool: "set_checkbox", ref: "c0", checked: "false" }],
  }),
  JSON.stringify({ fields: [{ tool: "upload", ref: "c0" }] }),
  JSON.stringify({ fields: [{ tool: "click" }] }),
  ...["navigate", "submit_application", "finish"].map((tool) =>
    JSON.stringify({
      fields: [
        {
          tool,
          ref: "a0",
          text: "send",
          documentId: "cv",
          url: "https://example.test",
        },
      ],
    }),
  ),
])("invalid or non-field actions cannot enter a batch: %s", (input) => {
  expect(parseFillFields(input).ok).toBe(false);
});

test("thenContinue accepts a ref or a blank string and rejects non-strings", () => {
  const fields = [{ tool: "type", ref: "c0", text: "Robin Ashford" }];
  expect(
    parseFillFields(JSON.stringify({ fields, thenContinue: " a0 " })),
  ).toEqual({ ok: true, fields, thenContinue: "a0" });
  for (const thenContinue of ["", "   "]) {
    expect(parseFillFields(JSON.stringify({ fields, thenContinue }))).toEqual({
      ok: true,
      fields,
    });
  }
  for (const thenContinue of [true, 12, null, {}]) {
    expect(parseFillFields(JSON.stringify({ fields, thenContinue })).ok).toBe(
      false,
    );
  }
  expect(
    FILL_FIELDS_TOOL_DEFINITION.function.parameters.properties,
  ).toHaveProperty("thenContinue");
});

test("field tools supply only the current employer's available source arguments", () => {
  const answer = {
    priorRole: { title: "Analyst", company: "Northwind" },
    storedFactId: "employerAnswer.2",
    prompt: "Have you worked here?",
    answer: "Yes",
    options: ["Yes", "No"],
    siteOrigin: "https://careers.example.test",
    country: "",
    savedAt: 123,
  };
  const withdrawn = { ...answer, storedFactId: "employerAnswer.9", withdrawnAt: 125 };
  const description = fillFieldsDefinition([answer, withdrawn]).function.description;
  expect(description).toContain('{"storedFactId":"employerAnswer.2"}');
  expect(description).not.toContain("employerAnswer.9");
  expect(description).not.toContain(answer.prompt);
  expect(fillFieldsDefinition([withdrawn])).toBe(FILL_FIELDS_TOOL_DEFINITION);
  expect(fillFieldsDefinition([])).toBe(FILL_FIELDS_TOOL_DEFINITION);
  expect(FILL_FIELDS_TOOL_DEFINITION.function.description).not.toContain(answer.storedFactId);
});

test("stored fact references survive single-field and batch parsing", () => {
  for (const field of [
    { tool: "type", ref: "c0", text: "Li", storedFactId: "profile.firstName" },
    {
      tool: "select",
      ref: "c1",
      option: "Go",
      storedFactId: "profile.skills.0",
    },
    {
      tool: "set_checkbox",
      ref: "c2",
      checked: true,
      storedFactId: "profile.skills.1",
    },
  ]) {
    const { tool, ...args } = field;
    const single = parseApplyProposal(tool, JSON.stringify(args));
    expect(single).toEqual({ ok: true, proposal: field });
    expect(parseFillFields(JSON.stringify({ fields: [field] }))).toEqual({
      ok: true,
      fields: [field],
    });
  }
});

test("field schemas report malformed source arguments without guessing the source or echoing it", () => {
  const items = FILL_FIELDS_TOOL_DEFINITION.function.parameters.properties.fields.items;
  expect(items.additionalProperties).toBe(false);
  for (const tool of ["type", "select", "set_checkbox"]) {
    const definition = getApplyToolDefinitions().find((d) => d.function.name === tool);
    expect(definition?.function.parameters.additionalProperties).toBe(false);
    const args = { ref: "c1", ...(
      tool === "type" ? { text: "Yes" } :
      tool === "select" ? { option: "Yes" } : { checked: true }
    ) };
    for (const malformed of [
      { "storedFactId private-data": "employerAnswer.4" },
      { storedFactId: 4 },
      { groundedIn: ["saved", 4] },
    ]) {
      const bad = { ...args, ...malformed };
      for (const parsed of [
        parseApplyProposal(tool, JSON.stringify(bad)),
        parseFillFields(JSON.stringify({ fields: [{ tool, ...bad }] })),
      ]) {
        expect(parsed.ok).toBe(false);
        if (!parsed.ok) {
          expect(parsed.error).toMatch(/storedFactId|groundedIn/);
          expect(parsed.error).not.toContain("private-data");
        }
      }
    }
    expect(parseApplyProposal(tool, JSON.stringify(args)).ok).toBe(true);
  }
});

test("type accepts empty string to clear a text or date field in standalone and fill_fields calls", () => {
  expect(
    parseApplyProposal("type", JSON.stringify({ ref: "c0", text: "" })),
  ).toEqual({
    ok: true,
    proposal: { tool: "type", ref: "c0", text: "" },
  });
  expect(
    parseApplyProposal("type", JSON.stringify({ ref: "c0", text: "   " })),
  ).toEqual({
    ok: true,
    proposal: { tool: "type", ref: "c0", text: "" },
  });
  expect(
    parseFillFields(
      JSON.stringify({
        fields: [
          { tool: "type", ref: "c0", text: "" },
          { tool: "type", ref: "c1", text: "2024-05-01" },
        ],
      }),
    ),
  ).toEqual({
    ok: true,
    fields: [
      { tool: "type", ref: "c0", text: "" },
      { tool: "type", ref: "c1", text: "2024-05-01" },
    ],
  });
  for (const text of [undefined, null, 42, {}]) {
    expect(
      parseApplyProposal("type", JSON.stringify({ ref: "c0", text })),
    ).toEqual({
      ok: false,
      error: "type needs the text to put in the field.",
    });
  }
  const typeTool = getApplyToolDefinitions().find(
    ({ function: definition }) => definition.name === "type",
  );
  expect(typeTool?.function.description).toContain('text: ""');
  expect(typeTool?.function.description).toContain(
    "replacing any existing text",
  );
});

test("finishing a fill batch is explicit and cannot also advance a step", () => {
  const fields = [{ tool: "type", ref: "c0", text: "Robin Ashford" }];
  expect(
    parseFillFields(
      JSON.stringify({ fields, finishWhenReady: true, thenContinue: "" }),
    ),
  ).toEqual({ ok: true, fields, finishWhenReady: true });
  expect(
    parseFillFields(JSON.stringify({ fields, finishWhenReady: "true" })).ok,
  ).toBe(false);
  expect(
    parseFillFields(
      JSON.stringify({ fields, finishWhenReady: true, thenContinue: "a0" }),
    ).ok,
  ).toBe(false);
});

test("finish employerPageLocation accepts concise location alongside verbatim quote and tool copy stays consistent", () => {
  const parsed = parseApplyProposal(
    "finish",
    JSON.stringify({
      outcome: "declined",
      reason: "Already signed in; role requires UK residence.",
      employerPageLocation: {
        pageUrl: "https://employer.example.test/jobs/1",
        quote:
          "Location: Remote, Candidates can be located anywhere in the United Kingdom.",
        location: "Remote, United Kingdom",
      },
    }),
  );
  expect(parsed).toMatchObject({
    ok: true,
    proposal: {
      tool: "finish",
      outcome: "declined",
      employerPageLocation: {
        pageUrl: "https://employer.example.test/jobs/1",
        quote:
          "Location: Remote, Candidates can be located anywhere in the United Kingdom.",
        location: "Remote, United Kingdom",
      },
    },
  });
  const definitions = getApplyToolDefinitions();
  const clickTool = definitions.find(
    ({ function: definition }) => definition.name === "click",
  );
  expect(clickTool?.function.description).not.toContain(
    "Never accept optional cookies, tracking or marketing consent.",
  );
  expect(clickTool?.function.description).toContain(
    "marketing or future-role contact consent",
  );
  const finishTool = definitions.find(
    ({ function: definition }) => definition.name === "finish",
  );
  const reasonProp = finishTool?.function.parameters.properties.reason as
    | { description?: string }
    | undefined;
  expect(reasonProp?.description).toContain("already signed in");
});

test("finish accepts { ref, question } in forPerson and publishes matching JSON schema", () => {
  const parsed = parseApplyProposal(
    "finish",
    JSON.stringify({
      reason: "A required screening question needs an answer.",
      needsPerson: true,
      forPerson: [
        {
          ref: "c156",
          question: "Have you ever held a government security clearance?",
        },
      ],
    }),
  );
  expect(parsed).toMatchObject({
    ok: true,
    proposal: {
      tool: "finish",
      needsPerson: true,
      forPerson: [
        {
          ref: "c156",
          question: "Have you ever held a government security clearance?",
        },
      ],
    },
  });
  const finishTool = getApplyToolDefinitions().find(
    ({ function: definition }) => definition.name === "finish",
  );
  const forPerson = finishTool?.function.parameters.properties.forPerson as {
    description?: string;
    items?: { oneOf?: Array<Record<string, unknown>> };
  };
  expect(forPerson.description).toContain("{ref, question}");
  const details = JSON.stringify(forPerson.items);
  expect(details).toContain("A rule for unlisted employers answers prior employment here too");
  const tools = JSON.stringify(getApplyToolDefinitions());
  expect(tools).toContain("A standing instruction for omissions is evidence within its scope");
  expect(tools).not.toContain("Missing history cannot support a negative answer");
  expect(details).toContain("only if this employer-specific answer is still unknown");
  expect(details).not.toContain("Ask separately for each employer even when the words are identical");
  expect(forPerson.items?.oneOf).toContainEqual(
    expect.objectContaining({
      required: ["ref"],
      properties: expect.objectContaining({
        ref: { type: "string", minLength: 1 },
        question: { type: "string", minLength: 1, pattern: "\\S" },
      }) as Record<string, unknown>,
    }),
  );
});

test("finish distinguishes a six-part Rails textarea from Talk360 years and separate fields", () => {
  const finish = getApplyToolDefinitions().find(
    ({ function: definition }) => definition.name === "finish",
  );
  const { description } = finish?.function.parameters.properties.forPerson as {
    description: string;
  };
  expect(description).toContain("a separate concise question per missing fact");
  expect(description).toContain("multi-part essay in one textarea");
  expect(description).toContain("answerScope: 'employer'");
  expect(description).toContain("Do not link it to a portable fact");
  const forPerson = [
    {
      ref: "c1",
      question:
        "Describe your Rails years, versions, largest project, role, scaling challenges and results.",
      answerScope: "employer",
    },
    {
      ref: "c2",
      question: "How many years of Rails experience do you have?",
      answerScope: "global",
      factKey: "rails_years",
    },
    {
      ref: "c3",
      question: "Which Rails versions have you used?",
      answerScope: "global",
      factKey: "rails_versions",
    },
  ];
  expect(
    parseApplyProposal(
      "finish",
      JSON.stringify({
        reason: "The essay and two separate fields still need answers.",
        needsPerson: true,
        forPerson,
      }),
    ),
  ).toMatchObject({ ok: true, proposal: { forPerson } });
});

test("finish rejects needsPerson: true with empty or omitted forPerson so the model supplies a handoff item", () => {
  const expectedError =
    "needsPerson: true requires at least one forPerson item describing the question or on-page step (e.g. onPage: 'captcha' | 'sign_in' | 'mfa' | 'own_browser' | 'other').";
  expect(
    parseApplyProposal(
      "finish",
      JSON.stringify({
        needsPerson: true,
        stuck: false,
        forPerson: [],
        reason:
          "All answers and the CV are still on the open page, so the remaining step is the verification challenge itself.",
      }),
    ),
  ).toEqual({ ok: false, error: expectedError });
  expect(
    parseApplyProposal(
      "finish",
      JSON.stringify({
        needsPerson: true,
        reason: "Verification challenge on the open page.",
      }),
    ),
  ).toEqual({ ok: false, error: expectedError });
});

const UNSUPPORTED_RESPONSES_SCHEMA_KEYS = new Set([
  "if",
  "then",
  "else",
  "dependentRequired",
]);

function collectForbiddenSchemaPaths(
  value: unknown,
  path: string,
  findings: string[],
): void {
  if (Array.isArray(value)) {
    value.forEach((entry, index) => {
      collectForbiddenSchemaPaths(entry, `${path}[${index}]`, findings);
    });
    return;
  }
  if (typeof value !== "object" || value === null) return;
  for (const [key, entry] of Object.entries(value)) {
    const nextPath = `${path}.${key}`;
    if (UNSUPPORTED_RESPONSES_SCHEMA_KEYS.has(key)) {
      findings.push(nextPath);
    }
    collectForbiddenSchemaPaths(entry, nextPath, findings);
  }
}

test("apply, fill_fields, visual, and keyboard wire schemas avoid unsupported OpenAI Responses keywords", () => {
  const definitions = [
    ...getApplyToolDefinitions(),
    FILL_FIELDS_TOOL_DEFINITION,
    ...VISUAL_PAGE_TOOL_DEFINITIONS,
    ...KEYBOARD_TOOL_DEFINITIONS,
  ];
  const findings: string[] = [];
  for (const definition of definitions) {
    collectForbiddenSchemaPaths(
      definition.function.parameters,
      definition.function.name,
      findings,
    );
  }
  expect(findings).toEqual([]);

  const pointerTool = VISUAL_PAGE_TOOL_DEFINITIONS.find(
    ({ function: definition }) => definition.name === "pointer",
  );
  expect(pointerTool?.function.parameters).not.toHaveProperty("allOf");
  expect(pointerTool?.function.description).toContain(
    "drag requires endX/endY; hold requires durationMs",
  );

  const finishTool = getApplyToolDefinitions().find(
    ({ function: definition }) => definition.name === "finish",
  );
  const forPerson = finishTool?.function.parameters.properties.forPerson as {
    items?: {
      oneOf?: Array<{
        type?: string;
        required?: string[];
        additionalProperties?: boolean;
        properties?: Record<string, { description?: string }>;
      }>;
    };
  };
  const oneOfBranches = forPerson.items?.oneOf ?? [];
  const consolidateBranches = oneOfBranches.filter(
    (branch) => branch.properties?.consolidateQuestionIds !== undefined,
  );
  expect(consolidateBranches).toHaveLength(2);
  for (const branch of consolidateBranches) {
    expect(branch.required).toEqual(
      expect.arrayContaining(["existingQuestionId", "consolidateQuestionIds"]),
    );
    expect(branch.properties?.consolidateQuestionIds?.description).toContain(
      "existingQuestionId",
    );
  }
  const matchesOneOfObjectBranch = (item: Record<string, unknown>) =>
    oneOfBranches.filter((branch) => {
      if (branch.type !== "object" || !branch.properties) return false;
      const keys = Object.keys(item);
      if (
        branch.additionalProperties === false &&
        keys.some((key) => !(key in branch.properties!))
      ) {
        return false;
      }
      return (branch.required ?? []).every((req) => req in item);
    }).length === 1;
  // Published wire schema and runtime validation agree on consolidation items.
  expect(
    matchesOneOfObjectBranch({ ref: "c1", consolidateQuestionIds: [2] }),
  ).toBe(false);
  expect(
    matchesOneOfObjectBranch({
      refs: ["c1", "c2"],
      question: "What is your preferred work location?",
      consolidateQuestionIds: [2],
    }),
  ).toBe(false);
  expect(
    matchesOneOfObjectBranch({
      ref: "c1",
      existingQuestionId: 1,
      consolidateQuestionIds: [2],
    }),
  ).toBe(true);
  expect(
    matchesOneOfObjectBranch({
      refs: ["c1", "c2"],
      question: "What is your preferred work location?",
      existingQuestionId: 1,
      consolidateQuestionIds: [2],
    }),
  ).toBe(true);
});

test("runtime validation still enforces pointer drag/hold and finish consolidateQuestionIds requirements", async () => {
  const pointer = vi.fn();
  const hands = { pointer } as unknown as ApplyPageHands;
  const observe = vi.fn(() => Promise.resolve({} as ApplyFormObservation));
  const pointerTool = createVisualPageTools(hands, observe).find(
    (tool) => tool.definition.function.name === "pointer",
  )!;

  for (const [args, expectedError] of [
    [{ action: "drag", x: 10, y: 20 }, "endX and endY"],
    [{ action: "drag", x: 10, y: 20, endX: 40 }, "endX and endY"],
    [{ action: "drag", x: 10, y: 20, endY: 50 }, "endX and endY"],
    [{ action: "hold", x: 10, y: 20 }, "durationMs"],
  ] as const) {
    const result = await pointerTool.execute(JSON.stringify(args), { step: 1 });
    expect(result).toMatchObject({
      kind: "ok",
      status: "failed",
      content: expect.stringContaining(expectedError) as string,
    });
  }
  expect(pointer).not.toHaveBeenCalled();

  for (const item of [
    { ref: "c1", consolidateQuestionIds: [2] },
    {
      refs: ["c1", "c2"],
      question: "What is your preferred work location?",
      consolidateQuestionIds: [2],
    },
  ]) {
    const parsed = parseApplyProposal(
      "finish",
      JSON.stringify({
        reason: "Needs the person's answer.",
        needsPerson: true,
        forPerson: [item],
      }),
    );
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.error).toContain("existingQuestionId");
    }
  }

  for (const item of [
    { ref: "c1", existingQuestionId: 1, consolidateQuestionIds: [2] },
    {
      refs: ["c1", "c2"],
      question: "What is your preferred work location?",
      existingQuestionId: 1,
      consolidateQuestionIds: [2],
    },
  ]) {
    const parsed = parseApplyProposal(
      "finish",
      JSON.stringify({
        reason: "Needs the person's answer.",
        needsPerson: true,
        forPerson: [item],
      }),
    );
    expect(parsed.ok).toBe(true);
  }
});

test("fill_fields description matches upload-halt and ordinary-field-continuation behavior", () => {
  const description = FILL_FIELDS_TOOL_DEFINITION.function.description;
  expect(description).toContain("Keep correct committed answers and uploads");
  expect(description).toContain("exact storedFactId");
  expect(description).toContain("Omit unused properties");
  expect(description).toContain(
    "A failed or site-rejected upload halts remaining batch entries",
  );
  expect(description).toContain("thenContinue");
  expect(description).toContain("finishWhenReady");
  expect(description).toContain("returns a fresh page read");
  expect(description).toContain(
    "other entries still run after an ordinary failed entry",
  );
  expect(description).toContain(
    'any failed entry leaves Continue unpressed (reported as "Continue not pressed: entry N failed.")',
  );
  expect(description).toContain(
    "keeps finishWhenReady from finishing, with a one-line reason naming the failed entry or new validation errors",
  );
  const properties = FILL_FIELDS_TOOL_DEFINITION.function.parameters
    .properties as Record<string, { description?: string }>;
  expect(properties.thenContinue?.description).toContain(
    "pressed only after every entry in the batch went through",
  );
});

test("finish forPerson description clarifies non-own_browser cards have no answer sheet", () => {
  const finish = getApplyToolDefinitions().find(
    ({ function: definition }) => definition.name === "finish",
  );
  const forPersonDesc = (
    finish?.function.parameters.properties.forPerson as {
      description?: string;
    }
  )?.description;
  expect(forPersonDesc).toContain(
    "When a visual image-grid or interactive CAPTCHA still blocks, reloads a new puzzle, or expires after a real attempt, hand off right away with {onPage: captcha, instructions} on the open form",
  );
  expect(forPersonDesc).toContain("with no answer sheet");
  expect(forPersonDesc).toContain(
    "do not refer to an answer sheet in instructions for sign_in, captcha, mfa, passkey, or other",
  );
  expect(forPersonDesc).toContain(
    "Only the own_browser card includes a copyable answer sheet",
  );
  expect(forPersonDesc).toContain(
    "repeatedly resets a Turnstile/anti-bot interstitial blocking access to the posting or form",
  );
  const outcomeDesc = (
    finish?.function.parameters.properties.outcome as { description?: string }
  )?.description;
  expect(outcomeDesc).toContain(
    "never for an unreadable Turnstile/anti-bot block or a different requisition",
  );
});

test("finish accepts schema-valid combinations (e.g. declined + forPerson + sendOutcome) without non-schema parser vetoes", () => {
  const parsed = parseApplyProposal(
    "finish",
    JSON.stringify({
      outcome: "declined",
      needsPerson: true,
      forPerson: [
        {
          onPage: "own_browser",
          instructions: "Open the posting in your browser.",
        },
      ],
      sendOutcome: {
        outcome: "uncertain",
        evidence: "Submit response was ambiguous.",
      },
      reason: "Turnstile blocked the page.",
    }),
  );
  expect(parsed.ok).toBe(true);
  if (parsed.ok && parsed.proposal.tool === "finish") {
    expect(parsed.proposal.needsPerson).toBe(true);
    expect(parsed.proposal.forPerson).toHaveLength(1);
    expect(parsed.proposal.sendOutcome?.outcome).toBe("uncertain");
  }
});

test("submit_application, click, and press_key tool docs direct auxiliary-tab/webmail sends through submit_application without blocking press_key", async () => {
  const definitions = getApplyToolDefinitions();
  const submitTool = definitions.find(
    ({ function: definition }) => definition.name === "submit_application",
  );
  const clickTool = definitions.find(
    ({ function: definition }) => definition.name === "click",
  );
  const pressKeyTool = KEYBOARD_TOOL_DEFINITIONS.find(
    ({ function: definition }) => definition.name === "press_key",
  );

  expect(submitTool?.function.description).toContain(
    "webmail/Gmail compose Send button in an auxiliary tab",
  );
  expect(submitTool?.function.description).toContain("Ctrl+Enter");
  expect(clickTool?.function.description).toContain(
    "Never use click for a final application Send button (including webmail/Gmail compose in an auxiliary tab); use submit_application",
  );
  expect(pressKeyTool?.function.description).toContain(
    "Never use press_key shortcuts (such as Ctrl+Enter or Cmd+Enter) to submit an application or send an application email in an auxiliary tab; use submit_application",
  );

  // ADR 0079: press_key remains unblocked (no code veto/keypress guard).
  const { createKeyboardTools } = await import("../keyboard-tools");
  const pressKey = vi.fn(() =>
    Promise.resolve({ ok: true as const, observedValue: "Control+Enter" }),
  );
  const hands = { pressKey } as unknown as ApplyPageHands;
  const observe = vi.fn(() =>
    Promise.resolve({
      url: "https://mail.google.com/mail/u/0/#inbox?compose=new",
      origin: "https://mail.google.com",
      title: "Compose",
      headings: [],
      controls: [],
      actions: [],
      links: [],
      clickables: [],
      openedTabs: [],
      loading: false,
      validationErrors: [],
      step: { label: null, index: null, total: null },
      bodyTextExcerpt: "",
      navigationNote: "",
      blocker: null,
      signature: "sig",
      observedAt: "2026-12-07T00:00:00.000Z",
    } as ApplyFormObservation),
  );
  const keyTool = createKeyboardTools(hands, observe).find(
    (tool) => tool.definition.function.name === "press_key",
  )!;
  const res = await keyTool.execute(JSON.stringify({ key: "Control+Enter" }), {
    step: 1,
  });
  expect(res).toMatchObject({ kind: "ok", status: "done" });
  expect(pressKey).toHaveBeenCalledWith(undefined, "Control+Enter");
});

test("finish tool accepts structured Needs you fact links on ref and refs items and rejects unknown profileTarget", () => {
  const finishTool = getApplyToolDefinitions().find(
    ({ function: definition }) => definition.name === "finish",
  );
  const forPersonSchema = JSON.stringify(
    finishTool?.function.parameters.properties.forPerson,
  );
  expect(forPersonSchema).toContain("answerScope");
  expect(forPersonSchema).toContain("profileTarget");
  expect(forPersonSchema).toContain("factKey");
  expect(forPersonSchema).toContain("sameAsTaskId");
  expect(forPersonSchema).toContain("applicationFacts.noticePeriod");

  const valid = parseApplyProposal(
    "finish",
    JSON.stringify({
      reason: "Need notice period and why-company answer.",
      needsPerson: true,
      forPerson: [
        {
          ref: "c0",
          question: "What is your notice period?",
          answerScope: "global",
          profileTarget: "applicationFacts.noticePeriod",
          factKey: "notice_period",
          sameAsTaskId: 12,
        },
        {
          refs: ["c1", "c2"],
          question: "Why do you want to join Acme?",
          answerScope: "employer",
        },
      ],
    }),
  );
  expect(valid).toEqual({
    ok: true,
    proposal: {
      tool: "finish",
      reason: "Need notice period and why-company answer.",
      stuck: false,
      applicationClosed: false,
      needsPerson: true,
      forPerson: [
        {
          ref: "c0",
          question: "What is your notice period?",
          answerScope: "global",
          profileTarget: "applicationFacts.noticePeriod",
          factKey: "notice_period",
          sameAsTaskId: 12,
        },
        {
          refs: ["c1", "c2"],
          question: "Why do you want to join Acme?",
          answerScope: "employer",
        },
      ],
    },
  });

  const invalidTarget = parseApplyProposal(
    "finish",
    JSON.stringify({
      reason: "Need a fact.",
      needsPerson: true,
      forPerson: [
        {
          ref: "c0",
          profileTarget: "nonexistentField",
        },
      ],
    }),
  );
  expect(invalidTarget.ok).toBe(false);

  const invalidScope = parseApplyProposal(
    "finish",
    JSON.stringify({
      reason: "Need a fact.",
      needsPerson: true,
      forPerson: [
        {
          ref: "c0",
          answerScope: "company_only",
        },
      ],
    }),
  );
  expect(invalidScope.ok).toBe(false);
});

// Batch 3 (Ensono #729): a self-note "Leave the Ensono form open; after you
// confirm … I will complete the picker and submit" became an on-page step,
// and the eligibility card quoted preferredRelocationRegions to the person.
test("finish keeps onPage for the person's own page step and eligibility facts in plain words", () => {
  const finish = getApplyToolDefinitions().find(
    ({ function: definition }) => definition.name === "finish",
  );
  const properties = finish?.function.parameters.properties as Record<
    string,
    {
      description?: string;
      properties?: Record<string, { description?: string }>;
      items?: { oneOf?: Array<{ properties?: Record<string, { description?: string }> }> };
    }
  >;
  const forPerson = properties.forPerson;
  expect(forPerson?.description).toContain(
    "Never add an onPage item to keep the tab open, to wait for the person's answers or eligibility choice, or to say what Nestor will do afterwards",
  );
  const onPage = forPerson?.items?.oneOf?.find((entry) => entry.properties?.onPage)
    ?.properties?.onPage;
  expect(onPage?.description).toContain(
    "A step the person must perform on the web page themselves",
  );
  expect(onPage?.description).toContain(
    "Never a note to keep the tab open or a description of what Nestor will do after the person answers.",
  );
  const applicantFact =
    properties.eligibilityConflictConfirmation?.properties?.applicantFact;
  expect(applicantFact?.description).toContain(
    "in the plain everyday words the person would use",
  );
  expect(applicantFact?.description).toContain(
    "Never use internal field or record names such as preferredRelocationRegions",
  );
  expect(applicantFact?.description).toContain("applicantLocationRequirements");
  expect(applicantFact?.description).toContain(
    'Never write a subjectless fragment like "lives in Kosovo"',
  );

  const requirement =
    properties.eligibilityConflictConfirmation?.properties?.requirement;
  expect(requirement?.description).toContain("applicantLocationRequirements");

  // Explanations/summaries (finish.reason) must also avoid raw JSON-LD / schema
  // keys and never promise a question-only pause tab stays open in RAM.
  const reason = properties.reason;
  expect(reason?.description).toContain("applicantLocationRequirements");
  expect(reason?.description).toContain(
    "For a question-only or eligibility-choice pause with no onPage step, do not say the browser tab was left open",
  );
  expect(reason?.description).toContain(
    "closes the tab on settle, then reopens and continues automatically once the person answers",
  );
  expect(forPerson?.description).toContain("applicantLocationRequirements");
  expect(forPerson?.description).toContain(
    "closes the tab on settle, and reopens and continues automatically once they answer",
  );

  const pickers = getApplyToolDefinitions().find(
    ({ function: definition }) => definition.name === "inspect_pickers",
  );
  expect(pickers?.function.description).toContain(
    "search again with the common English or ASCII spelling and with the country name before asking the person",
  );
});

test("deduplicated finish fact-link branches stay schema-identical, inline storedFactId avoids redundant record_answer_source, and submit_application prefers finish.sendOutcome for terminal outcomes", async () => {
  const definitions = getApplyToolDefinitions();
  const finish = definitions.find(
    ({ function: definition }) => definition.name === "finish",
  );
  const forPerson = finish?.function.parameters.properties.forPerson as {
    items?: {
      oneOf?: Array<{
        properties?: Record<string, Record<string, unknown>>;
      }>;
    };
  };
  const branches = forPerson.items?.oneOf ?? [];
  const factLinkKeys = [
    "eligibilityKind",
    "eligibilityCountry",
    "roleSpecific",
    "answerScope",
    "profileTarget",
    "factKey",
    "sameAsTaskId",
  ] as const;
  const stripDescription = (schema: Record<string, unknown>) => {
    const { description: _desc, ...rest } = schema;
    void _desc;
    return rest;
  };
  const primaryBranch = branches[1]?.properties ?? {};
  for (const key of factLinkKeys) {
    expect(typeof primaryBranch[key]?.description).toBe("string");
  }
  for (const idx of [2, 3, 4]) {
    const branchProps = branches[idx]?.properties ?? {};
    for (const key of factLinkKeys) {
      expect(branchProps[key]).toEqual(stripDescription(primaryBranch[key]));
    }
  }

  expect(FILL_FIELDS_TOOL_DEFINITION.function.description).toContain(
    "do not repeat it with record_answer_source",
  );
  expect(
    FILL_FIELDS_TOOL_DEFINITION.function.parameters.properties.fields.items
      .properties.storedFactId.description,
  ).toContain("do not repeat with record_answer_source");

  const { answerSourceTool } = await import("./answer-source-tool");
  const sourceTool = answerSourceTool({} as never, () => null);
  expect(sourceTool.definition.function.description).toContain(
    "already recorded and do not need record_answer_source",
  );

  const submit = definitions.find(
    ({ function: definition }) => definition.name === "submit_application",
  );
  expect(submit?.function.description).toContain(
    "pass sendOutcome directly inside finish in the same turn instead of a separate record_send_outcome turn",
  );
});
