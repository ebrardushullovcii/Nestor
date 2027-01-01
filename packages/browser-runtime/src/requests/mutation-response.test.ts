import { expect, test } from "vitest";
import replay from "../../../../apps/desktop/test-fixtures/job-finder/apply-replays/mutation-response.json";
import typesReplay from "../../../../apps/desktop/test-fixtures/job-finder/apply-replays/mutation-response-types.json";
import resumeReceipt from "../../../../apps/desktop/test-fixtures/job-finder/apply-replays/resume-storage-receipt.json";
import {
  inspectMutationResponse as inspectStructuralResponse,
  type MutationResponsePermit,
  mutationResponseSaysError,
} from "./mutation-response";

const endpoint = "https://storage.example.test/upload";
const carrier = {
  method: () => "POST",
  url: () => endpoint,
  frame: () => ({ url: () => "https://form.example.test/apply" }),
};
const permit: MutationResponsePermit = {
  actionKind: "upload",
  frameOrigin: "https://form.example.test",
  method: "POST",
  endpoint,
  authorizedCarrier: carrier,
  file: {
    field: "resume",
    name: "synthetic.pdf",
    size: 123,
    sha256: "a".repeat(64),
  },
  uploadLeg: "file",
};
const inspectMutationResponse = (
  response: Parameters<typeof inspectStructuralResponse>[0],
) =>
  inspectStructuralResponse(
    { ...response, url: () => endpoint, request: () => carrier },
    { permit },
  );

test("a resume parser's returned storage handle confirms the exact permitted file carrier", async () => {
  const url = `https://form.example.test${resumeReceipt.request.path}`;
  const request = { ...carrier, url: () => url };
  const response = {
    status: () => 200,
    headers: () => ({ "content-type": "application/json" }),
    url: () => url,
    request: () => request,
    text: () => Promise.resolve(JSON.stringify(resumeReceipt.response)),
  };
  const confirmation = {
    permit: { ...permit, endpoint: url, authorizedCarrier: request },
  };
  expect(
    (await inspectStructuralResponse(response, confirmation)).judgment,
  ).toBe("accepted");
  expect((await inspectStructuralResponse(response)).judgment).toBe("accepted");
  for (const body of [
    { ...resumeReceipt.response, resumeStorageId: undefined },
    { ...resumeReceipt.response, resumeStorageId: "" },
    { ...resumeReceipt.response, status: "processing" },
    { ...resumeReceipt.response, error: "Upload rejected" },
  ]) {
    expect(
      (
        await inspectStructuralResponse(
          { ...response, text: () => Promise.resolve(JSON.stringify(body)) },
          confirmation,
        )
      ).accepted,
    ).toBe(false);
  }
});

test.each(replay.refused)(
  "a successful HTTP status cannot override refusal %j",
  async (body) => {
    expect(mutationResponseSaysError(body)).toBe(true);
    expect(
      await inspectMutationResponse({
        status: () => 200,
        headers: () => ({ "content-type": "application/json" }),
        text: () => Promise.resolve(JSON.stringify(body)),
      }),
    ).toMatchObject({ accepted: false });
  },
);
test.each(replay.accepted)(
  "an ordinary successful response is accepted %j",
  async (body) => {
    expect(
      await inspectMutationResponse({
        status: () => 200,
        headers: () => ({ "content-type": "application/json" }),
        text: () => Promise.resolve(JSON.stringify(body)),
      }),
    ).toMatchObject({ accepted: true, body });
  },
);
test("a redirect or unreadable JSON body alone cannot confirm a save", async () => {
  for (const [status, body] of [
    [302, ""],
    [200, "{"],
  ] as const)
    expect(
      await inspectMutationResponse({
        status: () => status,
        headers: () => ({ "content-type": "application/json" }),
        text: () => Promise.resolve(body),
      }),
    ).toMatchObject({ accepted: false });
});

test.each(replay.plainText)(
  "a plain-text response is judged by refusal wording: $text",
  async ({ text, accepted }) => {
    expect(
      await inspectMutationResponse({
        status: () => 200,
        headers: () => ({ "content-type": "text/plain; charset=utf-8" }),
        text: () => Promise.resolve(text),
      }),
    ).toMatchObject({ accepted });
  },
);

test.each(typesReplay.cases)("response-type replay: $name", async (entry) => {
  const checked = await inspectMutationResponse({
    status: () => entry.status,
    headers: () => (entry.type ? { "content-type": entry.type } : {}),
    text: () => Promise.resolve(entry.body),
  });
  expect(checked.judgment).toBe(entry.judgment);
  expect(checked.accepted).toBe(entry.judgment === "accepted");
});

test("an unreadable response is unconfirmed rather than accepted", async () => {
  expect(
    await inspectMutationResponse({
      status: () => 200,
      headers: () => ({ "content-type": "application/octet-stream" }),
      text: () => Promise.reject(new Error("Body unavailable")),
    }),
  ).toMatchObject({ judgment: "unconfirmed", accepted: false });
});

test("property: generated successful statuses and wording never substitute for a permit or receipt", async () => {
  const words = [
    "completed",
    "complete",
    "done",
    "sent",
    "applied",
    "abgeschlossen",
    "terminé",
    "enviado",
    "concluído",
    "完了",
  ];
  const wrappers = [
    "data",
    "result",
    "response",
    "payload",
    "body",
    "attachment",
    "upload",
    "anything",
  ];
  for (const word of words)
    for (const wrapper of wrappers) {
      const response = {
        status: () => 200,
        headers: () => ({ "content-type": "application/json" }),
        text: () =>
          Promise.resolve(
            JSON.stringify({ [wrapper]: { status: word, success: true } }),
          ),
        url: () => endpoint,
        request: () => carrier,
      };
      expect((await inspectStructuralResponse(response)).accepted).toBe(false);
      expect(
        (await inspectStructuralResponse(response, { permit })).accepted,
      ).toBe(false);
    }
});

test.each([
  [202, '{"uploadId":"up123","status":"pending"}', {}, "unconfirmed"],
  [200, '{"uploadId":"up123","status":"queued"}', {}, "unconfirmed"],
  [201, '{"upload":{"id":"up123","state":"allocated"}}', {}, "unconfirmed"],
  [200, '{"uploadId":"up123","completed":false}', {}, "unconfirmed"],
  [201, '{"uploadId":"up123","status":"complete"}', {}, "accepted"],
  // S3 PutObject: an empty 200 with the object's ETag.
  [200, "", { etag: '"9b2cf535f27731c974343645a3985328"' }, "accepted"],
  [200, "", {}, "unconfirmed"],
] as const)("%i %s %j is %s", async (status, body, headers, judgment) => {
  expect(
    (
      await inspectMutationResponse({
        status: () => status,
        headers: () => ({ "content-type": "application/json", ...headers }),
        text: () => Promise.resolve(body),
      })
    ).judgment,
  ).toBe(judgment);
});

test("XSSI-prefixed JSON 200 responses with null/false error fields are not misclassified as refused", async () => {
  for (const body of [
    `)]}'\n{"error":null,"errors":[],"failed":false,"status":"ok"}`,
    `)]}'\r\n48\n[["sync",{"error":null,"failed":false}]]`,
    `while(1);{"error":null,"result":"saved"}`,
    `for(;;);{"error":false,"draft":"ok"}`,
  ]) {
    const checked = await inspectMutationResponse({
      status: () => 200,
      headers: () => ({ "content-type": "application/json; charset=utf-8" }),
      text: () => Promise.resolve(body),
    });
    expect(checked.judgment).toBe("unconfirmed");
    expect(checked.accepted).toBe(false);
  }

  const refused = await inspectMutationResponse({
    status: () => 200,
    headers: () => ({ "content-type": "application/json; charset=utf-8" }),
    text: () => Promise.resolve(`)]}'\n{"error":"File too large"}`),
  });
  expect(refused.judgment).toBe("refused");
  expect(refused.accepted).toBe(false);

  // A multi-frame length-prefixed response whose later frame reports an error
  // or is truncated must never confirm accepted from the first frame alone.
  const framedRefusal = await inspectMutationResponse({
    status: () => 200,
    headers: () => ({ "content-type": "application/json; charset=utf-8" }),
    text: () =>
      Promise.resolve(
        `)]}'\n21\n{"uploadId":"up_123"}\n26\n{"error":"File too large"}`,
      ),
  });
  expect(framedRefusal.judgment).toBe("refused");
  expect(framedRefusal.accepted).toBe(false);

  const framedTruncated = await inspectMutationResponse({
    status: () => 200,
    headers: () => ({ "content-type": "application/json; charset=utf-8" }),
    text: () =>
      Promise.resolve(`)]}'\n21\n{"uploadId":"up_123"}\n15\n{"incomplete"`),
  });
  expect(framedTruncated.accepted).toBe(false);
  expect(framedTruncated.judgment).toBe("unconfirmed");
});

test("recognizes file-metadata storage receipts (Workday-style id+fileName, attachments array, documentId) without weakening bare responses", async () => {
  for (const body of [
    { id: "a387f6576c5c9001", fileName: "resume.pdf", fileSize: 72229 },
    { wid: "a387f6576c5c9001", contentType: "application/pdf" },
    { attachments: [{ id: "att_9981" }] },
    { resumeAttachment: { id: "ra_4412" } },
    { documentId: "doc_7710" },
  ]) {
    expect(
      await inspectMutationResponse({
        status: () => 200,
        headers: () => ({ "content-type": "application/json" }),
        text: () => Promise.resolve(JSON.stringify(body)),
      }),
    ).toMatchObject({ judgment: "accepted", accepted: true });
  }

  for (const body of [
    { id: "12345" },
    { id: "candidate-123", contentType: "application/json" },
    { id: "page-1", mimeType: "text/html" },
    { status: "complete", success: true },
    { attachments: [{ status: "pending", id: "att_9981" }] },
  ]) {
    expect(
      await inspectMutationResponse({
        status: () => 200,
        headers: () => ({ "content-type": "application/json" }),
        text: () => Promise.resolve(JSON.stringify(body)),
      }),
    ).toMatchObject({ judgment: "unconfirmed", accepted: false });
  }
});

test("ignores inline script, style, and comment text in HTML responses while still refusing visible HTML error pages", async () => {
  const htmlWithInlineScript = `<!doctype html>
    <html>
      <head>
        <style>.error-banner { color: red; /* invalid state */ }</style>
        <script>function onFail() { throw new Error("Upload failed"); }</script>
      </head>
      <body>
        <!-- cannot process earlier draft -->
        <main><h1>Step 2: Registration</h1><p>Resume parsed.</p></main>
      </body>
    </html>`;
  expect(
    await inspectMutationResponse({
      status: () => 200,
      headers: () => ({ "content-type": "text/html; charset=utf-8" }),
      text: () => Promise.resolve(htmlWithInlineScript),
    }),
  ).toMatchObject({ judgment: "unconfirmed", accepted: false });

  const visibleErrorHtml = `<!doctype html><html><body><h1>Upload failed: unsupported file type</h1></body></html>`;
  expect(
    await inspectMutationResponse({
      status: () => 200,
      headers: () => ({ "content-type": "text/html; charset=utf-8" }),
      text: () => Promise.resolve(visibleErrorHtml),
    }),
  ).toMatchObject({ judgment: "refused", accepted: false });
});
