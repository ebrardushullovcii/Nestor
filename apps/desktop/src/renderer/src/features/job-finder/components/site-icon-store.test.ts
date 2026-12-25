import {
  SITE_ICONS_MAX_PER_REQUEST,
  SiteIconsInputSchema,
  type SiteIconsBridge,
} from "@nestor/contracts";
import { expect, test } from "vitest";
import { createSiteIconStore } from "./site-icon-store";

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

test("a missing bridge, rejected batch and cache miss all allow a later read", async () => {
  const origin = "https://jobs.example";
  let bridge: SiteIconsBridge | undefined = undefined;
  const store = createSiteIconStore(() => bridge);
  store.ask(origin);
  let reads = 0;
  let changed = () => {};
  bridge = {
    onChanged(listener) {
      changed = listener;
      return () => {};
    },
    get() {
      if (++reads === 1) return Promise.reject(new Error("Bridge starting"));
      if (reads === 2) return Promise.resolve({ icons: {} });
      return Promise.resolve({
        icons: { [origin]: "data:image/png;base64,AA==" },
      });
    },
  };
  store.ask(origin);
  store.ask(origin);
  await tick();
  expect(reads).toBe(1);
  store.ask(origin);
  await tick();
  expect(store.get(origin)).toBeNull();
  changed();
  await tick();
  expect(store.get(origin)).toBe("data:image/png;base64,AA==");
  store.ask(origin);
  await tick();
  expect(reads).toBe(3);
});

test("a synchronous bridge failure leaves later batches and retries usable", async () => {
  const icon = "data:image/png;base64,AA==";
  let reads = 0;
  const store = createSiteIconStore(() => ({
    onChanged: () => () => {},
    get({ urls }) {
      if (++reads === 1) throw new Error("Bridge starting");
      return Promise.resolve({ icons: { [urls[0]!]: icon } });
    },
  }));
  const first = "https://jobs0.example";
  for (let i = 0; i <= SITE_ICONS_MAX_PER_REQUEST; i++)
    store.ask(`https://jobs${i}.example`);
  await tick();
  expect(store.get(first)).toBeNull();
  expect(store.get(`https://jobs${SITE_ICONS_MAX_PER_REQUEST}.example`)).toBe(
    icon,
  );
  store.ask(first);
  await tick();
  expect(store.get(first)).toBe(icon);
});

test("requests and refreshes respect the preload batch limit", async () => {
  const batches: number[] = [];
  let changed = () => {};
  const store = createSiteIconStore(() => ({
    onChanged(listener) {
      changed = listener;
      return () => {};
    },
    get(input) {
      batches.push(SiteIconsInputSchema.parse(input).urls.length);
      return Promise.resolve({ icons: {} });
    },
  }));
  for (let i = 0; i <= SITE_ICONS_MAX_PER_REQUEST; i++)
    store.ask(`https://jobs${i}.example`);
  await tick();
  changed();
  await tick();
  expect(batches).toEqual([
    SITE_ICONS_MAX_PER_REQUEST,
    1,
    SITE_ICONS_MAX_PER_REQUEST,
    1,
  ]);
});
