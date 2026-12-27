import type { LiveAssistantSettingsPatch } from "@nestor/contracts";
import {
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  useRef,
} from "react";
import "./percent-slider.css";
import { Link2, Sparkles } from "lucide-react";
import { Input } from "@renderer/components/ui/input";
import { Switch } from "@renderer/components/ui/switch";
import { Textarea } from "@renderer/components/ui/textarea";
import { Badge } from "@renderer/components/ui/badge";
import {
  SettingsRow,
  SETTINGS_MEASURE_CLASS,
} from "@renderer/components/settings-row";
import {
  Card,
  CardHeader,
  CardContent,
  CardDescription,
} from "@renderer/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@renderer/components/ui/select";
import { Disclosure } from "@renderer/components/ui/disclosure";

/** What a setting costs or needs, shown beside its name. */
interface SettingTag {
  kind: "ai" | "needs";
  label: string;
}
/** Sends extra requests to your AI provider, which may charge for them. */
export const AI_REQUESTS: SettingTag = { kind: "ai", label: "AI requests" };
export const needs = (what: string): SettingTag => ({
  kind: "needs",
  label: "Needs " + what,
});
const tagLook = {
  ai: { Icon: Sparkles, variant: "default" },
  needs: { Icon: Link2, variant: "outline" },
} as const;

function Tags({ tags }: { tags?: readonly SettingTag[] | undefined }) {
  return tags?.map(({ kind, label }) => {
    const { Icon, variant } = tagLook[kind];
    return (
      <Badge
        key={label}
        variant={variant}
        className="ml-1.5 align-middle font-normal"
      >
        <Icon aria-hidden />
        {label}
      </Badge>
    );
  });
}

interface RowText {
  label: string;
  hint?: ReactNode;
  tags?: readonly SettingTag[] | undefined;
  /** Something to press that belongs to this setting. */
  footer?: ReactNode;
}

export function SettingRow(
  props: RowText & { children: ReactNode; layout?: "fit" | "switch" | "below" },
) {
  return (
    <SettingsRow
      layout={props.layout ?? "field"}
      // Beside a tall field the hint stays under its name.
      className="[&>div>div:first-child]:content-start"
      label={
        <>
          {props.label}
          <Tags tags={props.tags} />
        </>
      }
      description={props.hint}
      footer={props.footer}
      control={props.children}
    />
  );
}

export function ToggleSetting(
  props: RowText & {
    checked: boolean;
    onChange: (value: boolean) => void | Promise<void>;
  },
) {
  return (
    <SettingRow layout="switch" {...props}>
      <Switch
        aria-label={props.label}
        checked={props.checked}
        onCheckedChange={(value) => void props.onChange(value)}
      />
    </SettingRow>
  );
}

/** A text field that saves when it loses focus, not on every key. */
export function TextSetting(
  props: RowText & {
    value: string;
    multiline?: boolean;
    placeholder?: string;
    invalid?: boolean;
    /** What a key press means as a whole. It is the new value at once. `typing` while a new one is being written. */
    pressed?: (event: KeyboardEvent, typing: boolean) => string | undefined;
    onSave: (value: string) => Promise<void>;
  },
) {
  const [draft, setDraft] = useState<{ text: string }>();
  const save = async (draft: { text: string } | undefined) => {
    if (!draft) return;
    if (draft.text !== props.value) await props.onSave(draft.text);
    // Reveal the stored value after validation, unless a new edit has begun.
    setDraft((current) => (current === draft ? undefined : current));
  };
  const shared = {
    "aria-label": props.label,
    "aria-invalid": props.invalid || undefined,
    value: draft?.text ?? props.value,
    placeholder: props.placeholder,
    onBlur: () => void save(draft),
  };
  return (
    <SettingRow {...props}>
      {props.multiline ? (
        <Textarea
          {...shared}
          onChange={(event) => setDraft({ text: event.target.value })}
        />
      ) : (
        <Input
          {...shared}
          spellCheck={!props.pressed}
          onChange={(event) => setDraft({ text: event.target.value })}
          onKeyDown={(event) => {
            const text = props.pressed?.(event, !!draft);
            if (text === undefined) {
              if (event.key === "Enter") event.currentTarget.blur();
              return;
            }
            event.preventDefault();
            const next = { text };
            setDraft(next);
            void save(next);
          }}
        />
      )}
    </SettingRow>
  );
}

export function ChoiceSetting<T extends string>(
  props: RowText &
    Choice<T> & {
      /** What the choice needs next to it, such as the model of a tool. */
      more?: ReactNode;
    },
) {
  const { tags, hint, footer, more, ...choice } = props;
  return (
    <SettingRow label={props.label} tags={tags} hint={hint} footer={footer}>
      <div className="grid gap-2">
        <ChoiceSelect {...choice} />
        {more}
      </div>
    </SettingRow>
  );
}

export type SaveSettings = (patch: LiveAssistantSettingsPatch) => Promise<void>;

/** A titled group of settings. */
export function SettingsSection(props: {
  title: string;
  detail?: string | null;
  /** Its content takes the card's whole height, as a chat does. */
  fill?: boolean;
  children: ReactNode;
}) {
  return (
    <Card className="min-w-0 bg-(--surface-panel)">
      <CardHeader className="gap-1 border-b border-(--surface-panel-border)">
        <h2 className="text-(length:--text-title) font-semibold text-(--text-headline)">
          {props.title}
        </h2>
        {props.detail ? (
          <CardDescription>{props.detail}</CardDescription>
        ) : null}
      </CardHeader>
      <CardContent
        className={props.fill ? "flex min-h-0 flex-1 flex-col" : undefined}
      >
        {props.fill ? (
          props.children
        ) : (
          <div className={SETTINGS_MEASURE_CLASS}>{props.children}</div>
        )}
      </CardContent>
    </Card>
  );
}

interface Choice<T extends string> {
  label: string;
  /** Null when nothing is chosen: `placeholder` stands there. */
  value: T | null;
  placeholder?: string;
  onOpen?: () => void;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (value: T) => void;
}

/** One choice of a few, without a row of its own. */
export function ChoiceSelect<T extends string>(props: Choice<T>) {
  return (
    <Select
      value={props.value ?? ""}
      disabled={!props.options.length}
      onOpenChange={(open) => {
        if (open) props.onOpen?.();
      }}
      onValueChange={(value) => props.onChange(value as T)}
    >
      <SelectTrigger aria-label={props.label} className="w-full">
        <SelectValue placeholder={props.placeholder} />
      </SelectTrigger>
      {/* Longer names run on into the page, not past its edge. */}
      <SelectContent position="popper" align="end" collisionPadding={8}>
        {props.options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** A percentage the popup follows while it is dragged. */
export function PercentSlider({
  label,
  value,
  min,
  max = 100,
  step = 1,
  save,
}: {
  label: string;
  value: number;
  min: number;
  max?: number;
  step?: number;
  save: (level: number) => Promise<void>;
}) {
  const [draft, setDraft] = useState<number>();
  const next = useRef<number>(undefined);
  const saving = useRef(false);
  const level = draft ?? value;
  /** One save at a time; a drag only keeps its newest value waiting. */
  async function change(to: number) {
    setDraft(to);
    next.current = to;
    if (saving.current) return;
    saving.current = true;
    try {
      while (next.current !== undefined) {
        const newest = next.current;
        next.current = undefined;
        await save(newest);
      }
    } finally {
      saving.current = false;
      setDraft(undefined);
    }
  }
  return (
    <label className="flex min-h-6 w-full max-w-72 min-w-0 items-center gap-2 text-(length:--text-small)">
      <input
        aria-label={label}
        type="range"
        min={min}
        max={max}
        step={step}
        value={level}
        aria-valuetext={level + "%"}
        className="percent-slider h-6 min-w-0 flex-1 cursor-pointer rounded-full accent-primary focus-ring"
        style={
          {
            "--level": ((level - min) / (max - min)) * 100 + "%",
          } as CSSProperties
        }
        onChange={(event) => void change(event.currentTarget.valueAsNumber)}
      />
      <span className="w-10 text-right tabular-nums">{level}%</span>
    </label>
  );
}

/**
 * Less common settings, folded away so each section opens on its basics.
 * `note` says what they set inside themselves, so it doesn’t go unseen.
 */
export function AdvancedSettings(props: {
  children: ReactNode;
  note?: string | undefined;
  open?: boolean;
}) {
  return (
    <Disclosure
      size="block"
      defaultOpen={!!props.open}
      className="border-t border-(--surface-panel-border) pt-3"
      contentClassName="pt-3"
      summary={
        <span>
          Advanced
          {props.note ? (
            <span className="font-normal text-muted-foreground">
              {" · " + props.note}
            </span>
          ) : null}
        </span>
      }
    >
      {props.children}
    </Disclosure>
  );
}
