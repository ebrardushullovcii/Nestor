import type { AiProviderPresetId } from "@nestor/contracts";
import type { LiveAnswerModel } from "@nestor/ai-providers";

/** The key each company refused when it was last asked with it. Only for this run, and never leaves main. */
const refused = new Map<AiProviderPresetId, string>();
let changed: () => void = () => undefined;

/** Another key is another matter, so this ends by itself once it is replaced. */
export const isRefused = (company: AiProviderPresetId, key: string | null) =>
  !!key && refused.get(company) === key;

/** Who tells the windows. */
export const onRefusalChange = (tell: () => void) => {
  changed = tell;
};

/** Its company was asked again and takes it, or another one is saved. */
export function forgetRefusal(company: AiProviderPresetId) {
  if (refused.delete(company)) changed();
}

const isRefusal = (error: unknown) =>
  error instanceof Error && "kind" in error && error.kind === "key";

/** Notices what the company says about the key, in a call and everywhere else it is asked. */
export function watchKey(
  model: LiveAnswerModel,
  company: AiProviderPresetId,
  key: string,
): LiveAnswerModel {
  return {
    ...model,
    async answer(request) {
      try {
        const text = await model.answer(request);
        if (isRefused(company, key)) forgetRefusal(company);
        return text;
      } catch (error) {
        if (isRefusal(error) && !isRefused(company, key)) {
          refused.set(company, key);
          changed();
        }
        throw error;
      }
    },
  };
}
