export { preparePublicProviderFeed } from "./public-provider-feed-preparation";
export { setDiscoveryFeedExecutor } from "./discovery-feed-executor";
import type { DiscoveryCpuTask, DiscoveryCpuResult } from "@nestor/contracts";
import { preparePublicProviderFeed } from "./public-provider-feed-preparation";
export async function runDiscoveryCpuTask(
  task: DiscoveryCpuTask,
): Promise<DiscoveryCpuResult> {
  return { kind: "feed", result: await preparePublicProviderFeed(task.input) };
}
