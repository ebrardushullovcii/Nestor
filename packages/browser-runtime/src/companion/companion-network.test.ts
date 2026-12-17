import { describe, expect, test, vi } from "vitest";
import { CompanionNetwork } from "./companion-network";

const PDF_BYTES = Buffer.from("%PDF-1.4 synthetic candidate resume payload");

function b64(text: string): string {
  return Buffer.from(text, "utf8").toString("base64");
}

function sendEvent(
  network: CompanionNetwork,
  method: string,
  params: Record<string, unknown>,
  sessionId?: string,
) {
  network.event({
    tabId: 7,
    method,
    params,
    ...(sessionId ? { sessionId } : {}),
  });
}

describe("CompanionNetwork upload carrier matching", () => {
  test("matches multipart postDataEntries (disk-backed file) and ignores unrelated binary, octet-stream, text-only FormData, and other-file traffic", async () => {
    const network = new CompanionNetwork();
    network.inspectRequestPostData = vi.fn(() => Promise.resolve(null));
    network.inspectResponseBody = vi.fn(() =>
      Promise.resolve(
        JSON.stringify({ id: "att_42", fileName: "candidate-resume.pdf" }),
      ),
    );
    const file = network.rememberSelection(
      "candidate-resume.pdf",
      PDF_BYTES.length,
      "application/pdf",
    );

    // 1. Unrelated binary/typeless beacon with missing Content-Length must NOT confirm.
    sendEvent(network, "Network.requestWillBeSent", {
      requestId: "r-beacon",
      type: "Fetch",
      request: {
        url: "https://ats.example/telemetry/beacon",
        method: "POST",
        headers: {},
        hasPostData: true,
      },
    });
    sendEvent(network, "Network.responseReceived", {
      requestId: "r-beacon",
      response: { status: 200, mimeType: "text/plain", headers: {} },
    });
    sendEvent(network, "Network.loadingFinished", { requestId: "r-beacon" });

    // 2. Unrelated application/octet-stream POST with no Content-Length must NOT confirm.
    sendEvent(network, "Network.requestWillBeSent", {
      requestId: "r-octet",
      type: "XHR",
      request: {
        url: "https://ats.example/datadome/check",
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        hasPostData: true,
      },
    });
    sendEvent(network, "Network.responseReceived", {
      requestId: "r-octet",
      response: { status: 200, mimeType: "application/octet-stream", headers: {} },
    });
    sendEvent(network, "Network.loadingFinished", { requestId: "r-octet" });

    // 3. Unrelated text-only multipart FormData (no filename) must NOT confirm even if getRequestPostData returns null.
    sendEvent(network, "Network.requestWillBeSent", {
      requestId: "r-text-fd",
      type: "Fetch",
      request: {
        url: "https://ats.example/api/autosave",
        method: "POST",
        headers: { "Content-Type": "multipart/form-data; boundary=---B1" },
        hasPostData: true,
        postData:
          "-----B1\r\nContent-Disposition: form-data; name=\"step\"\r\n\r\n1\r\n-----B1--\r\n",
      },
    });
    sendEvent(network, "Network.responseReceived", {
      requestId: "r-text-fd",
      response: { status: 200, mimeType: "application/json", headers: {} },
    });
    sendEvent(network, "Network.loadingFinished", { requestId: "r-text-fd" });

    // 4. Opaque multipart POST whose getRequestPostData fails must NOT confirm.
    sendEvent(network, "Network.requestWillBeSent", {
      requestId: "r-opaque-mp",
      type: "Fetch",
      request: {
        url: "https://ats.example/api/other-form",
        method: "POST",
        headers: { "Content-Type": "multipart/form-data; boundary=---B2" },
        hasPostData: true,
      },
    });
    sendEvent(network, "Network.responseReceived", {
      requestId: "r-opaque-mp",
      response: { status: 200, mimeType: "application/json", headers: {} },
    });
    sendEvent(network, "Network.loadingFinished", { requestId: "r-opaque-mp" });

    // 5. Different file multipart POST must NOT confirm candidate-resume.pdf.
    sendEvent(network, "Network.requestWillBeSent", {
      requestId: "r-other-file",
      type: "Fetch",
      request: {
        url: "https://ats.example/api/avatar",
        method: "POST",
        headers: { "Content-Type": "multipart/form-data; boundary=---B3" },
        hasPostData: true,
        postDataEntries: [
          {
            bytes: b64(
              '-----B3\r\nContent-Disposition: form-data; name="avatar"; filename="photo.png"\r\nContent-Type: image/png\r\n\r\n',
            ),
          },
          {},
          { bytes: b64("\r\n-----B3--\r\n") },
        ],
      },
    });
    sendEvent(network, "Network.responseReceived", {
      requestId: "r-other-file",
      response: { status: 201, mimeType: "application/json", headers: {} },
    });
    sendEvent(network, "Network.loadingFinished", { requestId: "r-other-file" });

    // 6. Unrelated JSON autosave mentioning the filename without a file carrier must NOT confirm.
    sendEvent(network, "Network.requestWillBeSent", {
      requestId: "r-mention",
      type: "Fetch",
      request: {
        url: "https://ats.example/api/draft",
        method: "POST",
        headers: { "Content-Type": "application/json" },
        hasPostData: true,
        postData: JSON.stringify({ selectedResume: "candidate-resume.pdf" }),
      },
    });
    sendEvent(network, "Network.responseReceived", {
      requestId: "r-mention",
      response: { status: 200, mimeType: "application/json", headers: {} },
    });
    sendEvent(network, "Network.loadingFinished", { requestId: "r-mention" });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(network.uploadEvidence(file)).toBeUndefined();

    // 7. Real async multipart upload with postData omitted and filename in postDataEntries -> accepted!
    sendEvent(network, "Network.requestWillBeSent", {
      requestId: "r-real",
      type: "Fetch",
      request: {
        url: "https://ats.example/oneclick-ui/api/v1/attachments",
        method: "POST",
        headers: { "Content-Type": "multipart/form-data; boundary=---SR" },
        hasPostData: true,
        postDataEntries: [
          {
            bytes: b64(
              '-----SR\r\nContent-Disposition: form-data; name="file"; filename="candidate-resume.pdf"\r\nContent-Type: application/pdf\r\n\r\n',
            ),
          },
          {},
          { bytes: b64("\r\n-----SR--\r\n") },
        ],
      },
    });
    expect(network.uploadEvidence(file)?.network).toBe("pending");
    sendEvent(network, "Network.responseReceived", {
      requestId: "r-real",
      response: { status: 201, mimeType: "application/json", headers: {} },
    });
    sendEvent(network, "Network.loadingFinished", { requestId: "r-real" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(network.uploadEvidence(file)).toEqual({
      network: "accepted",
      requests: [
        {
          endpoint: "ats.example/oneclick-ui/api/v1/attachments",
          status: 201,
          blocked: false,
        },
      ],
    });
  });

  test("waits for Network.loadingFinished before reading 200 JSON error bodies and treats 202/pending as unconfirmed", async () => {
    const network = new CompanionNetwork();
    let finished = false;
    network.inspectResponseBody = vi.fn((requestId) => {
      if (requestId === "r-json-err") {
        return Promise.resolve(
          finished
            ? JSON.stringify({ success: false, error: "Unsupported PDF" })
            : null,
        );
      }
      if (requestId === "r-pending-json") {
        return Promise.resolve(
          JSON.stringify({ uploadId: "u_9", status: "processing" }),
        );
      }
      return Promise.resolve(null);
    });
    const file = network.rememberSelection(
      "candidate-resume.pdf",
      PDF_BYTES.length,
      "application/pdf",
    );

    sendEvent(network, "Network.requestWillBeSent", {
      requestId: "r-json-err",
      type: "Fetch",
      request: {
        url: "https://ats.example/upload",
        method: "POST",
        headers: { "Content-Type": "multipart/form-data; boundary=---B" },
        hasPostData: true,
        postData:
          '-----B\r\nContent-Disposition: form-data; name="file"; filename="candidate-resume.pdf"\r\n\r\n%PDF\r\n-----B--',
      },
    });
    sendEvent(network, "Network.responseReceived", {
      requestId: "r-json-err",
      response: { status: 200, mimeType: "application/json", headers: {} },
    });
    setTimeout(() => {
      finished = true;
      sendEvent(network, "Network.loadingFinished", {
        requestId: "r-json-err",
      });
    }, 30);
    await network.waitForUploadSettle(file, {
      startWaitMs: 50,
      maxWaitMs: 500,
    });
    expect(network.uploadEvidence(file)?.network).toBe("rejected");

    const file2 = network.rememberSelection(
      "queued-resume.pdf",
      PDF_BYTES.length,
      "application/pdf",
    );
    sendEvent(network, "Network.requestWillBeSent", {
      requestId: "r-pending-json",
      type: "Fetch",
      request: {
        url: "https://ats.example/upload",
        method: "POST",
        headers: { "Content-Type": "multipart/form-data; boundary=---B" },
        hasPostData: true,
        postData:
          '-----B\r\nContent-Disposition: form-data; name="file"; filename="queued-resume.pdf"\r\n\r\n%PDF\r\n-----B--',
      },
    });
    sendEvent(network, "Network.responseReceived", {
      requestId: "r-pending-json",
      response: { status: 200, mimeType: "application/json", headers: {} },
    });
    sendEvent(network, "Network.loadingFinished", {
      requestId: "r-pending-json",
    });
    await network.waitForUploadSettle(file2, {
      startWaitMs: 50,
      maxWaitMs: 500,
    });
    expect(network.uploadEvidence(file2)?.network).toBe("unconfirmed");
  });

  test("correlates presigned PUT via ExtraInfo/presign token and propagates follow-up confirm rejection", async () => {
    const network = new CompanionNetwork();
    network.inspectResponseBody = vi.fn((requestId) => {
      if (requestId === "r-presign") {
        return Promise.resolve(
          JSON.stringify({
            uploadId: "up_token_7890",
            uploadUrl: "https://storage.example/uploads/up_token_7890",
          }),
        );
      }
      return Promise.resolve("");
    });
    const file = network.rememberSelection(
      "candidate-resume.pdf",
      PDF_BYTES.length,
      "application/pdf",
    );

    // Step 1: Presign mention
    sendEvent(network, "Network.requestWillBeSent", {
      requestId: "r-presign",
      type: "Fetch",
      request: {
        url: "https://ats.example/api/uploads/presign",
        method: "POST",
        headers: { "Content-Type": "application/json" },
        hasPostData: true,
        postData: JSON.stringify({
          fileName: "candidate-resume.pdf",
          contentType: "application/pdf",
        }),
      },
    });
    sendEvent(network, "Network.responseReceived", {
      requestId: "r-presign",
      response: { status: 200, mimeType: "application/json", headers: {} },
    });
    sendEvent(network, "Network.loadingFinished", { requestId: "r-presign" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    // Presign alone without storage PUT must NOT confirm.
    expect(network.uploadEvidence(file)).toBeUndefined();

    // Step 2: Raw PUT to presigned URL (Content-Length arrives via ExtraInfo)
    sendEvent(network, "Network.requestWillBeSent", {
      requestId: "r-put",
      type: "Fetch",
      request: {
        url: "https://storage.example/uploads/up_token_7890",
        method: "PUT",
        headers: { "Content-Type": "application/pdf" },
        hasPostData: true,
      },
    });
    sendEvent(network, "Network.requestWillBeSentExtraInfo", {
      requestId: "r-put",
      headers: { "Content-Length": String(PDF_BYTES.length) },
    });
    sendEvent(network, "Network.responseReceived", {
      requestId: "r-put",
      response: { status: 204, headers: {} },
    });
    expect(network.uploadEvidence(file)?.network).toBe("accepted");

    // Step 3: Follow-up confirm carrying handed-out token fails -> rejected!
    sendEvent(network, "Network.requestWillBeSent", {
      requestId: "r-confirm",
      type: "Fetch",
      request: {
        url: "https://ats.example/api/uploads/confirm",
        method: "POST",
        headers: { "Content-Type": "application/json" },
        hasPostData: true,
        postData: JSON.stringify({ uploadId: "up_token_7890" }),
      },
    });
    sendEvent(network, "Network.responseReceived", {
      requestId: "r-confirm",
      response: { status: 422, mimeType: "application/json", headers: {} },
    });
    expect(network.uploadEvidence(file)?.network).toBe("rejected");
  });
});
