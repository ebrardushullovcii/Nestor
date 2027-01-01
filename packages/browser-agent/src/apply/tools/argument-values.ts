import type { ApplyProposal } from "../types";

export function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

export function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

export function asStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const values = value.filter(
    (entry): entry is string => typeof entry === "string",
  );
  return values.length > 0 ? values : null;
}

export type ApplyProposalParse =
  | { ok: true; proposal: ApplyProposal }
  | { ok: false; error: string };

export type Arguments = Record<string, unknown>;

export const propose = (proposal: ApplyProposal): ApplyProposalParse => ({
  ok: true,
  proposal,
});

export const refuse = (error: string): ApplyProposalParse => ({
  ok: false,
  error,
});

/** Same shape the discovery tools hand the model, so one client serves both. */
export interface ApplyToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: {
      type: "object";
      properties: Record<string, unknown>;
      required?: string[];
      additionalProperties?: boolean;
    };
  };
}
