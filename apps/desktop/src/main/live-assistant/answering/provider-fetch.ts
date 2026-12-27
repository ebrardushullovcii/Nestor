import { net } from "electron";

/**
 * Asks the AI through Chromium's network, which keeps a connection open for
 * minutes; Node's own fetch closes it after four seconds, so nearly every
 * question paid for a new one. When a kept connection turns out to be dead
 * before anything came back, as after sleep, Chromium sends the request once
 * more on a new one. After the first byte it never does, so no answer comes twice.
 */
export const providerFetch: typeof fetch = async (input, init) => {
  try {
    const url = input instanceof URL ? input.href : input;
    // No cookies: the key is all a provider should know the app by.
    return await net.fetch(url, { ...init, credentials: "omit" });
  } catch (error) {
    if (init?.signal?.aborted) throw error;
    // As Node words it, which the AI library reads to try again.
    throw new TypeError("fetch failed", { cause: error });
  }
};
