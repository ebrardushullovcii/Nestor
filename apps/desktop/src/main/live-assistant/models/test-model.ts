import type { LiveAssistantSettings, LiveModelTask } from "@nestor/contracts";
import { nativeImage } from "electron";
import { randomInt, randomUUID } from "node:crypto";
import type { LiveAnswerModel } from "@nestor/ai-providers";
import type { LiveRoute } from "@nestor/live-assistant";
import { buildAnswerRoute } from "./answer-route";

/** Random order prevents a text-only reply from routinely passing the image check. */
function stripes() {
  const colors = [
    { name: "red", bgra: 0xffff0000 },
    { name: "blue", bgra: 0xff0000ff },
    { name: "green", bgra: 0xff00ff00 },
    { name: "yellow", bgra: 0xffffff00 },
    { name: "black", bgra: 0xff000000 },
  ];
  const width = 400,
    height = 160;
  const pixels = Buffer.alloc(width * height * 4);
  const names: string[] = [];
  while (colors.length) {
    const color = colors.splice(randomInt(colors.length), 1)[0]!;
    const left = names.length * 80;
    names.push(color.name);
    for (let y = 0; y < height; y++)
      for (let x = left; x < left + 80; x++)
        pixels.writeUInt32LE(color.bgra, 4 * (y * width + x));
  }
  const bytes = nativeImage.createFromBitmap(pixels, { width, height }).toPNG();
  return {
    names,
    images: [{ name: "sample.png", mimeType: "image/png", bytes }],
  };
}

export function testModel(
  task: LiveModelTask,
  { answer, developer }: Pick<LiveAssistantSettings, "answer" | "developer">,
) {
  const route = buildAnswerRoute({
    model: task === "chat" ? answer : (answer[task] ?? answer),
    stage: task === "summary" ? "afterCall" : "live",
    developer,
    ...(task === "chat" ? {} : { task }),
  });
  return askShortly(route, { picture: task === "vision", seconds: 30 });
}

/** One short generated question, to see whether it answers. */
export async function askShortly(
  route: LiveRoute<LiveAnswerModel>,
  { picture = false, seconds }: { picture?: boolean; seconds: number },
) {
  if (!route.ok) throw new Error(route.detail);
  const image = picture ? stripes() : null;
  const signal = AbortSignal.timeout(seconds * 1000);
  const started = performance.now();
  let firstTextMs: number | null = null;
  const reply = await route.value
    .answer({
      signal,
      conversationKey: "live-test:" + randomUUID(),
      system: "This is a connection test. Reply briefly.",
      messages: [
        {
          role: "user",
          text: image
            ? "Name the five vertical stripe colors from left to right. Reply with the five color names only, in English."
            : "Reply with OK.",
          images: image?.images,
        },
      ],
      onText(text, restart) {
        if (restart) firstTextMs = null;
        if (text.trim())
          firstTextMs ??= Math.round(performance.now() - started);
      },
    })
    .catch((error: unknown) => {
      if (signal.aborted)
        throw new Error(`No response within ${seconds} seconds. Try again.`);
      throw error;
    });
  if (!reply.trim()) throw new Error("The model returned an empty response.");
  if (
    image &&
    reply
      .toLowerCase()
      .match(/[a-z]+/g)
      ?.join(" ") !== image.names.join(" ")
  )
    throw new Error(
      "Connected, but the model didn’t read the test image correctly. Retry or choose a model with image support.",
    );
  return { firstTextMs, latencyMs: Math.round(performance.now() - started) };
}
