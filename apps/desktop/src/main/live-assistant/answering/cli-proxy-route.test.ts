import { afterEach, expect, test, vi } from "vitest";
import { cliProxyRoute } from "./cli-proxy-route";

afterEach(() => vi.unstubAllGlobals());

const env = {
  NESTOR_LIVE_CLIPROXY_MODEL: "local-test",
  NESTOR_LIVE_CLIPROXY_KEY: "fixture",
};

test("the local proxy never borrows a product key or sends calls to a remote URL", () => {
  expect(
    cliProxyRoute({
      ...env,
      NESTOR_LIVE_CLIPROXY_KEY: "",
      NESTOR_AI_API_KEY: "unused",
    }).ok,
  ).toBe(false);
  for (const url of [
    "https://localhost.example/v1",
    "https://localhost@example.test/v1",
    "file:///v1",
    "http://localhost:8317/v1?x=1",
    "invalid",
  ]) {
    expect(cliProxyRoute({ ...env, NESTOR_LIVE_CLIPROXY_URL: url }).ok).toBe(
      false,
    );
  }
});

test("streams a vision question to the local CLIProxyAPI model", async () => {
  const route = cliProxyRoute(env);
  if (!route.ok) throw Error(route.detail);
  const request = vi.fn((url: string, init: RequestInit) => {
    expect(String(url)).toBe("http://127.0.0.1:8317/v1/chat/completions");
    expect(new Headers(init.headers).get("authorization")).toBe(
      "Bearer fixture",
    );
    expect(init.redirect).toBe("error");
    expect(init.body).toContain("data:image/png;base64,AQID");
    expect(init.body).toContain("local-test");
    return Promise.resolve(
      new Response(
        'data: {"choices":[{"delta":{"content":"Chart"}}]}\n\ndata: [DONE]\n\n',
        { headers: { "Content-Type": "text/event-stream" } },
      ),
    );
  });
  vi.stubGlobal("fetch", request);
  const onText = vi.fn();
  const reply = await route.value.answer({
    system: "Help",
    conversationKey: "fixture",
    onText,
    signal: new AbortController().signal,
    messages: [
      {
        role: "user",
        text: "Describe it",
        images: [
          {
            name: "chart.png",
            mimeType: "image/png",
            bytes: Uint8Array.of(1, 2, 3),
          },
        ],
      },
    ],
  });
  expect(request).toHaveBeenCalledTimes(1);
  expect(onText).toHaveBeenCalledWith("Chart", false);
  expect(reply).toBe("Chart");
});
