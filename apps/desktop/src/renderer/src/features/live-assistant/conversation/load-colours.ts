import type { CodePart } from "./code-lines";

export type ColourCode = (code: string, language: string) => CodePart[] | null;

let loaded: ColourCode | undefined;

/** The colours if they are here already, so later code is drawn once. */
export const loadedColours = () => loaded;

/** Without them code stays plain, and the next code asks again. */
export const loadColours = () =>
  import("./code-colours").then(
    ({ colourCode }) => (loaded = colourCode),
    () => undefined,
  );

export const partsOfCode = (
  code: string,
  language: string,
  colour: ColourCode | undefined,
): readonly CodePart[] => colour?.(code, language) ?? [{ text: code }];
