import type { wrapLanguageModel } from "ai";

export type SdkModel = Parameters<typeof wrapLanguageModel>[0]["model"];

/**
 * The library sends a failed request again by itself, 2 and 6 seconds later.
 * Whoever asked may not want that any more. What failed is the reason then.
 */
export async function askedAgain(
  model: SdkModel,
  again: (() => boolean) | undefined,
): Promise<SdkModel> {
  if (!again) return model;
  const { wrapLanguageModel } = await import("ai");
  let failed: unknown;
  return wrapLanguageModel({
    model,
    middleware: {
      async wrapStream({ doStream }) {
        if (failed && !again())
          throw new Error("Not sent again.", { cause: failed });
        try {
          return await doStream();
        } catch (error) {
          failed = error;
          throw error;
        }
      },
    },
  });
}
