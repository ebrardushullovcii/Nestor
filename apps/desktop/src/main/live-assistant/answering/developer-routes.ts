import {
  LiveDeveloperRouteSchema,
  LiveDeveloperToolSchema,
  LiveProxyConnectionSchema,
} from "@nestor/contracts";
import type { LiveAssistant } from "@nestor/live-assistant";
import { chooseDeveloperModel, developerSwitchedOn } from "./developer-choice";
import { readConnection } from "./developer-connections";
import { saveProxy } from "./developer-proxy";
import { toolRoute } from "./developer-route";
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
    // Routes look for the tools when built, and one may be installed since.
    core.updateSettings({});
    const { developer } = core.getState().settings;
    return Promise.all(
      LiveDeveloperToolSchema.options.map((tool) =>
        readConnection(tool, developer),
      ),
    );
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
