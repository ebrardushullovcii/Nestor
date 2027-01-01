import type { ModelTokenUsage, ModelImageInput } from "@nestor/contracts";

export type CompatibleMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content: unknown;
  images?: ModelImageInput[];
  /** DeepSeek thinking-mode continuation, sent back on later tool turns. */
  reasoning_content?: string;
  /** Anthropic Messages: the assistant's content blocks, sent back unchanged. */
  anthropic_content?: unknown[];
  tool_call_id?: string;
  tool_calls?: Array<{
    id: string;
    type: string;
    function: { name: string; arguments: string };
  }>;
};

export type CompatibleTool = {
  type: "function";
  function: {
    name: string;
    description?: string;
    parameters: unknown;
  };
};

export type ModelUsagePayload = {
  total_tokens?: number | undefined;
  nestor_estimated?: ModelTokenUsage["estimated"];
  prompt_tokens?: number | undefined;
  completion_tokens?: number | undefined;
  prompt_tokens_details?: { cached_tokens?: number | undefined } | undefined;
  completion_tokens_details?:
    | { reasoning_tokens?: number | undefined }
    | undefined;
  /** DeepSeek reports cache hits under its own names. */
  prompt_cache_hit_tokens?: number | undefined;
  /** Anthropic Messages: input written to the prompt cache this request. */
  cache_creation_input_tokens?: number | undefined;
};

export type ChatCompletionsPayload = {
  usage?: ModelUsagePayload;
  choices?: Array<{
    finish_reason?: string;
    message?: {
      content?: string;
      reasoning_content?: string;
      anthropic_content?: unknown[];
      tool_calls?: Array<{
        id: string;
        type: string;
        function: {
          name: string;
          arguments: string;
        };
      }>;
    };
  }>;
  error?: { message?: string };
};

export type ResponsesPayload = {
  output?: Array<{
    type?: string;
    phase?: string;
    call_id?: string;
    name?: string;
    arguments?: string;
    content?: Array<{ type?: string; text?: string }>;
  }>;
  output_text?: string;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    input_tokens_details?: { cached_tokens?: number };
    output_tokens_details?: { reasoning_tokens?: number };
  };
  status?: string;
  error?: { message?: string };
};
