export function createApplicationFactsCutoff({
  active,
}: {
  active: Map<number, AbortController>;
}) {
  // The queue pump sees the durable edit once the profile and answers settle.
  const factsRecheck = () => ({
    settledBy: Date.now() - APPLICATION_FACTS_QUIET_MS,
    activeIds: [...active.keys()],
  });
  return { factsRecheck };
}

export const APPLICATION_FACTS_QUIET_MS = 10_000;
