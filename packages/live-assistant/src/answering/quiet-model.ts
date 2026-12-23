/** Before its first word a model can think this long. Between words none does. */
const QUIET_MS = { begins: 10_000, goesOn: 5_000 };

/** Tells when the model sent nothing for a while. Late words still count, so nothing is stopped. */
export function quietModel(tell: () => void) {
  let silence: ReturnType<typeof setTimeout> | undefined;
  const over = () => clearTimeout(silence);
  return {
    over,
    listen(answer: string) {
      over();
      const ms = answer ? QUIET_MS.goesOn : QUIET_MS.begins;
      silence = setTimeout(tell, ms);
    },
  };
}
