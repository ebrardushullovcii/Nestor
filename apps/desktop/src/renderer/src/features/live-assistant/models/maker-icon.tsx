import { Box } from "lucide-react";
import anthropic from "@renderer/assets/model-makers/anthropic.svg";
import claude from "@renderer/assets/model-makers/claude-color.svg";
import deepseek from "@renderer/assets/model-makers/deepseek-color.svg";
import gemini from "@renderer/assets/model-makers/gemini-color.svg";
import google from "@renderer/assets/model-makers/google-color.svg";
import grok from "@renderer/assets/model-makers/grok.svg";
import kimi from "@renderer/assets/model-makers/kimi.svg";
import meta from "@renderer/assets/model-makers/meta-color.svg";
import openai from "@renderer/assets/model-makers/openai.svg";
import opencode from "@renderer/assets/model-makers/opencode.svg";
import openrouter from "@renderer/assets/model-makers/openrouter.svg";
import qwen from "@renderer/assets/model-makers/qwen-color.svg";
import zhipu from "@renderer/assets/model-makers/zhipu-color.svg";
import { cn } from "@renderer/lib/utils";

/** Logos in their own colors. */
const COLOR: Readonly<Record<string, string>> = {
  Claude: claude,
  Gemini: gemini,
  DeepSeek: deepseek,
  Muse: meta,
  Qwen: qwen,
  GLM: zhipu,
};
/** Single-color logos take the text color, so they read in light and dark. */
const MONO: Readonly<Record<string, string>> = {
  OpenAI: openai,
  Grok: grok,
  Kimi: kimi,
};

/** Provider logos, by provider id; the same color rule as makers. */
const PROVIDER_COLOR: Readonly<Record<string, string>> = {
  google,
  meta_ai: meta,
  deepseek,
};
const PROVIDER_MONO: Readonly<Record<string, string>> = {
  opencode_go: opencode,
  opencode_zen: opencode,
  openrouter,
  openai,
  anthropic,
};

function Logo(props: {
  color: string | undefined;
  mono: string | undefined;
  className?: string | undefined;
}) {
  const size = cn("size-4 shrink-0", props.className);
  if (props.color)
    return <img src={props.color} alt="" aria-hidden className={size} />;
  if (!props.mono)
    return <Box aria-hidden className={cn(size, "text-muted-foreground")} />;
  return (
    <span
      aria-hidden
      className={cn(size, "bg-current mask-contain mask-center mask-no-repeat")}
      style={{ maskImage: `url("${props.mono}")` }}
    />
  );
}

/** The logo of who makes a model; decorative, the name is always written next to or over it. */
export function MakerIcon(props: { maker: string; className?: string }) {
  return (
    <Logo
      color={COLOR[props.maker]}
      mono={MONO[props.maker]}
      className={props.className}
    />
  );
}

/** The logo of the service a key is for; decorative like MakerIcon. */
export function ProviderIcon(props: {
  providerId: string;
  className?: string;
}) {
  return (
    <Logo
      color={PROVIDER_COLOR[props.providerId]}
      mono={PROVIDER_MONO[props.providerId]}
      className={props.className}
    />
  );
}
