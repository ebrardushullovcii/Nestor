import type { JobStore } from "../shared/store";

export const notifyProfile = (
  store: JobStore,
  options?: Parameters<JobStore["notify"]>[1],
) =>
  store.notify(
    { cause: "profile", stages: [], ids: [], searchId: null },
    options,
  );

export const notifyProfileActivity = (store: JobStore) =>
  store.notify({
    cause: "profile_activity",
    stages: [],
    ids: [],
    searchId: null,
  });

export const notifySettings = (
  store: JobStore,
  options?: Parameters<JobStore["notify"]>[1],
) =>
  store.notify(
    { cause: "settings", stages: [], ids: [], searchId: null },
    options,
  );
