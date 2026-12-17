import { expect, test, vi } from "vitest";
import { image, setup } from "../../test/question-fixture";
import { deferred } from "../../test/deferred";
import type { LiveSharedViews } from "../live-services";

function views(version = "1.1"): LiveSharedViews {
  return {
    images: ["folder", "file", "test"].map((name) => ({
      ...image,
      name: name + ".png",
    })),
    version,
    preview: (input) => ({ ...input, name: "thumbnail.png" }),
    lifetime: new AbortController().signal,
    current: () => true,
  };
}
const wait = '{"kind":"wait","visual":false}';
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

test("Smart remembers an unfinished task across pauses and acknowledgements", async () => {
  const { hear, state, classify, advance } = setup({
    smart: true,
    mode: "suggest",
  });
  classify
    .mockResolvedValueOnce(wait)
    .mockResolvedValueOnce(wait)
    .mockResolvedValueOnce('{"kind":"ignore","visual":false}')
    .mockResolvedValueOnce(
      '{"kind":"continue","visual":true,"scope":"sequence"}',
    );
  hear("Imagine two services.");
  await flush();
  advance(28000);
  hear("One has a queue.");
  await flush();
  advance(1000);
  hear("Okay.");
  await flush();
  expect(state().pendingQuestion).toBe(
    "Imagine two services. One has a queue.",
  );
  expect(state().suggestions).toHaveLength(0);
  hear("Where could this fail?");
  await flush();
  expect(state().suggestions[0]).toMatchObject({
    text: "Imagine two services. One has a queue. Where could this fail?",
    visual: true,
  });
  const prompt = classify.mock.calls[1]![0].messages[0]!;
  expect(JSON.parse(prompt.text)).toMatchObject({
    previousIncomplete: true,
    gapMs: 28000,
    remoteShare: true,
  });
  expect(prompt.images).toBeUndefined();
});

test("Answer now combines an incomplete setup with live words and skips the classifier wait", async () => {
  const { core, hear, classify, advance } = setup({ smart: true });
  classify.mockResolvedValueOnce(wait);
  hear("Given a list of requests,");
  await flush();
  advance(30000);
  hear("how would you", false);
  expect((await core.answerNow()).question).toBe(
    "Given a list of requests, how would you",
  );
  expect(classify).toHaveBeenCalledOnce();
});

test("an unrelated new request after the setup expires starts clean", async () => {
  const { hear, state, classify, advance } = setup({
    smart: true,
    mode: "suggest",
  });
  classify.mockResolvedValueOnce(wait);
  hear("If we had");
  await flush();
  advance(61000);
  hear("Design a cache.");
  await flush();
  expect(state().suggestions[0]?.text).toBe("Design a cache.");
  expect(
    JSON.parse(classify.mock.calls[1]![0].messages[0]!.text),
  ).not.toHaveProperty("previous");
});

test.each([
  ["Compare these two files on screen and explain how the bug occurs.", 3],
  ["What is wrong with this query? Please explain the error.", 1],
  ["Compare the performance of TCP and UDP.", 0],
] as const)(
  "when classification fails, %s uses %i shared views",
  async (text, count) => {
    const { hear, classify, answer, collect } = setup({
      smart: true,
      followShare: true,
    });
    classify.mockRejectedValueOnce(new Error("offline"));
    collect.mockResolvedValue(views());
    hear(text);
    await flush();
    expect(answer).toHaveBeenCalledOnce();
    expect(answer.mock.calls[0]![0].messages.at(-1)?.images ?? []).toHaveLength(
      count,
    );
    if (!count) expect(collect).not.toHaveBeenCalled();
  },
);

test.each(["current", "sequence", "unfolding"])(
  "scope %s only sends appropriate stable views without extra AI",
  async (scope) => {
    const { hear, state, classify, answer, collect, capture } = setup({
      smart: true,
      followShare: true,
    });
    classify.mockResolvedValueOnce(
      JSON.stringify({ kind: "new", visual: true, scope }),
    );
    collect.mockResolvedValue(views());
    hear("Solve the exercise.");
    await flush();
    expect(collect).toHaveBeenCalledWith(
      expect.objectContaining({ unfolding: scope === "unfolding" }),
    );
    expect(capture).not.toHaveBeenCalled();
    expect(answer).toHaveBeenCalledOnce();
    expect(state().turns[0]?.attachments).toHaveLength(
      scope === "current" ? 1 : 3,
    );
    expect(answer.mock.calls[0]![0].messages.at(-1)?.images?.at(-1)?.name).toBe(
      "test.png",
    );
  },
);

test("AI readiness waits for a changed view and sends distinct full-size originals in chronological order", async () => {
  const { hear, state, answer, collect } = setup({
    followShare: true,
    checkViews: true,
  });
  collect.mockResolvedValueOnce(views()).mockResolvedValueOnce(views("1.2"));
  answer
    .mockResolvedValueOnce('{"ready":false}')
    .mockResolvedValueOnce('{"ready":true,"views":[3,1,1]}');
  hear("Explain this puzzle.");
  await vi.waitFor(() => expect(state().turns[0]?.status).toBe("done"));
  expect(collect.mock.calls[1]![0].after).toBe("1.1");
  const sent = answer.mock.calls.map(([req]) =>
    req.messages.at(-1)?.images?.map((i) => i.name),
  );
  const thumbnails = Array(3).fill("thumbnail.png");
  expect(sent).toEqual([thumbnails, thumbnails, ["folder.png", "test.png"]]);
  expect(answer.mock.calls[2]![0].system).toContain("oldest to newest");
  expect(state().turns[0]?.attachments).toHaveLength(2);
});

test.each(['{"ready":false}', '{"ready":true,"views":[8]}', "unknown"])(
  "unverified views stay on a review card for %s",
  async (result) => {
    const { hear, answer, state, collect } = setup({
      followShare: true,
      checkViews: true,
    });
    collect.mockResolvedValueOnce(views()).mockResolvedValueOnce(views("1.2"));
    answer.mockResolvedValue(result);
    hear("Read this code.");
    await vi.waitFor(() => expect(state().suggestions).toHaveLength(1));
    expect(state().turns).toHaveLength(0);
    expect(answer.mock.calls.length).toBe(result.includes("false") ? 2 : 1);
  },
);
test("explicit sends use the checked views and skip automatic readiness", async () => {
  const { core, hear, answer, state, collect } = setup({
    mode: "suggest",
    followShare: true,
    checkViews: true,
  });
  collect.mockResolvedValue(views());
  hear("Explain this puzzle.");
  expect(collect).not.toHaveBeenCalled();
  core.attachMeetingWindow(state().suggestions[0]!.id, true);
  expect((await core.sendSuggestion()).attachments).toHaveLength(3);
  expect(answer).toHaveBeenCalledOnce();
});
test("no pixels are requested until the first sharing label arrives", async () => {
  const { hear, sharing, collect, capture, state } = setup({
    followShare: true,
  });
  sharing.mockReturnValue(false);
  collect.mockResolvedValue(views());
  hear("Explain this puzzle.");
  expect(collect).not.toHaveBeenCalled();
  expect(capture).not.toHaveBeenCalled();
  sharing.mockReturnValue(true);
  await vi.waitFor(() => expect(state().turns[0]?.attachments).toHaveLength(3));
});
test.each(["speech", "pause", "source", "setting", "draft"])(
  "pending readiness stops on %s",
  async (action) => {
    const { core, draft, hear, answer, state, collect } = setup({
      followShare: true,
      checkViews: true,
    });
    collect.mockResolvedValue(views());
    const pending = deferred<string>();
    answer.mockReturnValueOnce(pending.promise);
    hear("Explain this puzzle.");
    await vi.waitFor(() => expect(answer).toHaveBeenCalledOnce());
    if (action === "speech") hear("With another constraint", false);
    if (action === "pause") core.togglePause();
    if (action === "source") core.meetingChanged();
    if (action === "setting")
      core.updateSettings({ questions: { followShare: false } });
    if (action === "draft") draft("A message");
    expect(answer.mock.calls[0]![0].signal.aborted).toBe(true);
    pending.resolve('{"ready":true,"views":[1]}');
    await flush();
    expect(state().turns).toHaveLength(0);
    expect(answer).toHaveBeenCalledOnce();
  },
);

test("current-only questions keep older pages out of the AI preview too", async () => {
  const { hear, answer, state, collect, classify } = setup({
    smart: true,
    followShare: true,
    checkViews: true,
  });
  classify.mockResolvedValueOnce(
    '{"kind":"new","visual":true,"scope":"current"}',
  );
  collect.mockResolvedValue(views());
  answer.mockResolvedValueOnce('{"ready":true,"views":[1]}');
  hear("Explain this puzzle.");
  await vi.waitFor(() => expect(state().turns[0]?.status).toBe("done"));
  expect(answer.mock.calls[0]![0].messages.at(-1)?.images).toHaveLength(1);
  expect(answer.mock.calls[1]![0].messages.at(-1)?.images?.[0]?.name).toBe(
    "test.png",
  );
});
test("turning off visual assistance while waiting restores a text-only suggestion", async () => {
  const { hear, answer, state, collect, core } = setup({
    followShare: true,
    checkViews: true,
  });
  collect.mockResolvedValue(views());
  const pending = deferred<string>();
  answer.mockReturnValueOnce(pending.promise);
  hear("Compare these files.");
  await vi.waitFor(() => expect(answer).toHaveBeenCalledOnce());
  core.updateSettings({ questions: { visuals: "manual" } });
  pending.resolve('{"ready":true,"views":[1]}');
  await flush();
  expect(state().suggestions[0]).toMatchObject({
    visual: false,
    includeWindow: false,
  });
  expect(state().turns).toHaveLength(0);
});
