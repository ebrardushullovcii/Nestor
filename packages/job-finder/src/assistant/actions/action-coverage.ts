export type ActionCoverage =
  | { kind: "tools"; tools: readonly string[] }
  | { kind: "excluded"; reason: string };

export interface ActionInventoryEntry {
  id: string;
  screen: string;
  action: string;
  /** The desktop IPC channel the screen uses for it. */
  channels: readonly string[];
  coverage: ActionCoverage;
}

export const tools = (...names: string[]): ActionCoverage => ({
  kind: "tools",
  tools: names,
});
