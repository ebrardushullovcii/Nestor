const clock = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
});

/** "10:42" in the person's own format; empty without a valid time. */
export function clockTime(at: string | undefined) {
  const time = at ? Date.parse(at) : NaN;
  return Number.isFinite(time) ? clock.format(time) : "";
}
