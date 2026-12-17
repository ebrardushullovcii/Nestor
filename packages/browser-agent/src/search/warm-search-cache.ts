type Wave = { ready: Promise<void>; active: number; warmed: boolean };
const searches = new WeakMap<
  object,
  WeakMap<AbortSignal, Map<string, Wave>>
>();

/**
 * Give the provider a completed request before sending the rest of the wave.
 * A first stream delta does not tell us whether its cache entry is reusable.
 * If the wave leader fails before warming completes, the next waiter assumes
 * leadership instead of stampeding every follower against a cold cache.
 */
export async function withWarmSearchCache<T>(
  client: object,
  signal: AbortSignal | undefined,
  key: string,
  send: () => Promise<T>,
): Promise<T> {
  if (!signal) return send();
  let runs = searches.get(client);
  if (!runs) {
    runs = new WeakMap();
    searches.set(client, runs);
  }
  let prefixes = runs.get(signal);
  if (!prefixes) {
    prefixes = new Map();
    runs.set(signal, prefixes);
  }
  for (;;) {
    signal.throwIfAborted();
    const first = prefixes.get(key);
    if (first) {
      first.active++;
      try {
        await first.ready;
        signal.throwIfAborted();
        if (first.warmed) {
          return await send();
        }
      } finally {
        if (--first.active === 0 && prefixes.get(key) === first) {
          prefixes.delete(key);
        }
      }
      continue;
    }
    let release!: () => void;
    const wave: Wave = {
      ready: new Promise<void>((resolve) => {
        release = resolve;
      }),
      active: 1,
      warmed: false,
    };
    prefixes.set(key, wave);
    try {
      const result = await send();
      wave.warmed = true;
      return result;
    } finally {
      if (!wave.warmed && prefixes.get(key) === wave) {
        prefixes.delete(key);
      }
      release();
      // A later wave may run after the cache expired or the provider refused
      // the first wave. Coordinate it again when no request is left in flight.
      if (--wave.active === 0 && prefixes.get(key) === wave) {
        prefixes.delete(key);
      }
    }
  }
}
