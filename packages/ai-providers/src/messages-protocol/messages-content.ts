import { isDeepStrictEqual } from "node:util";
import type {
  BetaContentBlockParam,
  BetaImageBlockParam,
  BetaTextBlockParam,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { ModelImageInput } from "@nestor/contracts";
import type { CompatibleMessage } from "../transport/model-protocol-payloads";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function imageBlock(url: string): BetaImageBlockParam {
  const match = /^data:([^;,]+);base64,(.*)$/su.exec(url);
  if (match) {
    return {
      type: "image",
      source: {
        type: "base64",
        media_type: match[1] as "image/png",
        data: match[2]!,
      },
    };
  }
  return { type: "image", source: { type: "url", url } };
}

export function textBlocks(text: string): BetaTextBlockParam[] {
  return text.length > 0 ? [{ type: "text", text }] : [];
}

export function cachedText(text: string): BetaTextBlockParam {
  return { type: "text", text, cache_control: { type: "ephemeral" } };
}

/** User or tool content: a string, or Chat Completions text/image parts. */
export function userContentBlocks(
  content: unknown,
): Array<BetaTextBlockParam | BetaImageBlockParam> {
  if (typeof content === "string") return textBlocks(content);
  if (!Array.isArray(content)) return [];
  return (content as unknown[]).flatMap(
    (part): Array<BetaTextBlockParam | BetaImageBlockParam> => {
      if (typeof part === "string") return textBlocks(part);
      if (!isRecord(part)) return [];
      if (part.type === "text" && typeof part.text === "string")
        return textBlocks(part.text);
      if (
        part.type === "image_url" &&
        isRecord(part.image_url) &&
        typeof part.image_url.url === "string"
      )
        return [imageBlock(part.image_url.url)];
      return [];
    },
  );
}

export function imageInputBlocks(
  images: readonly ModelImageInput[] | undefined,
): Array<BetaTextBlockParam | BetaImageBlockParam> {
  return (images ?? []).flatMap((image) => [
    ...textBlocks(image.label),
    imageBlock(image.dataUrl),
  ]);
}

export function contentText(content: unknown): string {
  return userContentBlocks(content)
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("\n");
}

function parseToolInput(argumentsText: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(argumentsText);
    if (isRecord(parsed)) return parsed;
  } catch {
    // A tool call this route produced always carries an object.
  }
  return {};
}

/**
 * The assistant turn as Anthropic produced it, thinking and signatures
 * included, when it still says what the app's transcript says; otherwise
 * rebuilt from the transcript (and its thinking is not replayed).
 */
export function assistantContentBlocks(
  message: CompatibleMessage,
): BetaContentBlockParam[] {
  const text = contentText(message.content);
  const rawCalls = message.tool_calls ?? [];
  const stored = message.anthropic_content;
  if (Array.isArray(stored) && stored.length > 0) {
    const blocks = stored.filter(isRecord);
    let storedText = "";
    const storedCalls: Array<{ id: string; name: string; input: unknown }> = [];
    for (const block of blocks) {
      if (block.type === "text" && typeof block.text === "string") {
        storedText += block.text;
      } else if (
        block.type === "tool_use" &&
        typeof block.id === "string" &&
        typeof block.name === "string"
      ) {
        storedCalls.push({
          id: block.id,
          name: block.name,
          input: block.input,
        });
      }
    }
    if (storedText === text && storedCalls.length === rawCalls.length) {
      let matches = true;
      for (let i = 0; i < rawCalls.length; i += 1) {
        const storedCall = storedCalls[i]!;
        const call = rawCalls[i]!;
        if (
          storedCall.id !== call.id ||
          storedCall.name !== call.function.name ||
          !isDeepStrictEqual(
            storedCall.input,
            parseToolInput(call.function.arguments),
          )
        ) {
          matches = false;
          break;
        }
      }
      if (matches) return blocks as unknown as BetaContentBlockParam[];
    }
  }
  return [
    ...textBlocks(text),
    ...rawCalls.map(
      (call): BetaContentBlockParam => ({
        type: "tool_use",
        id: call.id,
        name: call.function.name,
        input: parseToolInput(call.function.arguments),
      }),
    ),
  ];
}
