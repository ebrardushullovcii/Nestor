import type { LiveServices } from "../live-services";
import type { TranscribedChunk } from "./transcription-lanes";
// User-provided literal spellings. One pass prevents A → B → C chains.
// Never send the dictionary itself to a model.
export function vocabulary() {
  let saved = "";
  let pattern: RegExp | undefined;
  const words = new Map<string, string>();
  function compile(source: string) {
    saved = source;
    words.clear();
    for (const rule of source.split(/\r?\n/)) {
      const [heard, written] = rule.split("=").map((part) => part.trim());
      if (heard && written) words.set(heard.toLowerCase(), written);
    }
    const alternatives = [...words.keys()]
      .sort((a, b) => b.length - a.length)
      .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    pattern = alternatives.length
      ? new RegExp(
          "(?<![\\p{L}\\p{N}_])(?:" +
            alternatives.join("|") +
            ")(?![\\p{L}\\p{N}_])",
          "giu",
        )
      : undefined;
  }
  return (source: string, text: string) => {
    if (source !== saved) compile(source);
    return pattern
      ? text.replace(pattern, (word) => words.get(word.toLowerCase()) ?? word)
      : text;
  };
}

export function correctSpelling(services: LiveServices) {
  const spell = vocabulary();
  return (input: TranscribedChunk) =>
    input.text
      ? {
          ...input,
          text: spell(
            services.settings().interviewTools.vocabulary,
            input.text,
          ),
        }
      : input;
}
