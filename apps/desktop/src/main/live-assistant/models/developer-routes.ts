import {
  LiveDeveloperRouteSchema,
  LiveDeveloperToolSchema,
  LiveProxyConnectionSchema,
} from "@nestor/contracts";
import type { LiveAssistant } from "@nestor/live-assistant";
import {
  chooseDeveloperModel,
  developerSwitchedOn,
  readConnection,
  toolRoute,
} from "./developer-connections";
import { saveProxy } from "./developer-proxy";
import { askShortly } from "./test-model";

type Host = { core: Pick<LiveAssistant, "getState" | "updateSettings"> };

/** One of these takes a few seconds to start before it answers. */
const TEST_SECONDS = 90;

const refuse = () => {
  throw new Error("This isn’t available here.");
};
const needed = () => developerSwitchedOn() || refuse();

const routes = {
  async developerConnections({ core }: Host) {
    if (!developerSwitchedOn()) return null;
    const { developer } = core.getState().settings;
    const connections = await Promise.all(
      LiveDeveloperToolSchema.options.map((tool) =>
        readConnection(tool, developer),
      ),
    );
    // Apply the new login results, including signing in from a terminal.
    core.updateSettings({});
    return connections;
  },
  async testDeveloperRoute({ core }: Host, input: unknown) {
    needed();
    const { developer } = core.getState().settings;
    const route = LiveDeveloperRouteSchema.parse(input);
    await askShortly(toolRoute(route, developer.proxyUrl), {
      seconds: TEST_SECONDS,
    });
  },
  connectProxy({ core }: Host, input: unknown) {
    needed();
    const proxyUrl = saveProxy(LiveProxyConnectionSchema.parse(input));
    core.updateSettings({ developer: { proxyUrl } });
  },
  chooseLocalModel({ core }: Host, input: unknown) {
    needed();
    chooseDeveloperModel(core, LiveDeveloperRouteSchema.parse(input));
  },
};

/** Development builds only. In any other nothing is offered, run or looked for. */
export const developerRoutes: Record<
  keyof typeof routes,
  (host: Host, input: unknown) => unknown
> = import.meta.env.DEV
  ? routes
  : {
      developerConnections: () => null,
      testDeveloperRoute: refuse,
      connectProxy: refuse,
      chooseLocalModel: refuse,
    };
