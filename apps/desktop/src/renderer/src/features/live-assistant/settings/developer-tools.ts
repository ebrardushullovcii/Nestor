import type { LiveDeveloperTool } from "@nestor/contracts";

/** Development builds only. `maker` is whose logo stands beside it. */
export const DEVELOPER_TOOLS: Record<
  LiveDeveloperTool,
  { name: string; maker: string }
> = {
  claude: { name: "Claude Code", maker: "Claude" },
  codex: { name: "Codex", maker: "OpenAI" },
  proxy: { name: "Proxy", maker: "Other" },
};
