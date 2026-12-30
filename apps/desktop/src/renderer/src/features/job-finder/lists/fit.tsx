import type { JobStage } from "@nestor/contracts";
import { memo } from "react";

import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/cn";

import { describeFit, type FitLevel } from "./job-format";

const METER_STEPS = [1, 2, 3, 4] as const;

const METER_ROW_CLASS = "inline-flex shrink-0 items-center gap-0.5";
const METER_DETAIL_CLASS = "inline-flex shrink-0 items-center gap-1";
const METER_EARLIER_CLASS =
  "inline-flex shrink-0 items-center gap-0.5 hidden @[22rem]/row:inline-flex";
const DOT_ROW_FILLED = "block shrink-0 rounded-full size-2 bg-(--fit-meter)";
const DOT_ROW_EMPTY =
  "block shrink-0 rounded-full size-2 ring-1 ring-(--fit-meter-empty) ring-inset";
const DOT_DETAIL_FILLED =
  "block shrink-0 rounded-full size-2.5 bg-(--fit-meter)";
const DOT_DETAIL_EMPTY =
  "block shrink-0 rounded-full size-2.5 ring-1 ring-(--fit-meter-empty) ring-inset";

const FIT_UNSCORED_CLASS =
  "inline-flex items-center whitespace-nowrap text-(length:--text-small) text-foreground-muted";
const FIT_ROW_WRAP_CLASS = "inline-flex items-center whitespace-nowrap gap-1.5";
const FIT_DETAIL_WRAP_CLASS =
  "inline-flex items-center whitespace-nowrap gap-2";
const FIT_SCORE_ROW_CLASS =
  "font-semibold tabular-nums text-(--text-headline) text-(length:--text-small)";
const FIT_SCORE_DETAIL_CLASS =
  "font-semibold tabular-nums text-(--text-headline) text-(length:--text-heading-3)";
const FIT_LABEL_ROW_CLASS = "text-foreground-soft text-(length:--text-small)";
const FIT_LABEL_DETAIL_CLASS =
  "text-foreground-soft text-(length:--text-description) font-medium";
const FIT_LABEL_EARLIER_CLASS =
  "text-foreground-soft text-(length:--text-small) order-first @[22rem]/row:order-none";

/**
 * Four marks, filled from the left: ●●●● strong, ●●●○ good, ●●○○ stretch,
 * ●○○○ weak. A filled mark is a pine dot and an empty one a ring, so the
 * step reads by shape and count in grayscale, never by hue.
 */
export const FitMeter = memo(function FitMeter(props: {
  level: FitLevel;
  size?: "row" | "detail";
  className?: string | undefined;
}) {
  const detail = props.size === "detail";
  const baseClass = detail ? METER_DETAIL_CLASS : METER_ROW_CLASS;
  const filledClass = detail ? DOT_DETAIL_FILLED : DOT_ROW_FILLED;
  const emptyClass = detail ? DOT_DETAIL_EMPTY : DOT_ROW_EMPTY;
  return (
    <span
      aria-hidden="true"
      className={
        props.className
          ? props.className === "hidden @[22rem]/row:inline-flex" && !detail
            ? METER_EARLIER_CLASS
            : cn(baseClass, props.className)
          : baseClass
      }
      data-fit-meter={props.level}
    >
      {METER_STEPS.map((step) => (
        <span
          className={step <= props.level ? filledClass : emptyClass}
          key={step}
        />
      ))}
    </span>
  );
});

/**
 * The one way a fit is shown, in a row and in the details: the score, the
 * meter and one label form ("Strong fit", "Good fit", "Stretch fit", "Weak
 * fit", "Not scored yet"). A list row (one that passes `labelClassName`)
 * keeps the label for assistive tech and the tooltip only; the score and the
 * meter carry the step.
 */
export const Fit = memo(function Fit(props: {
  score: number | null;
  stale?: boolean;
  stage?: JobStage;
  size?: "row" | "detail";
  className?: string;
  labelClassName?: string;
}) {
  const fit = describeFit(props.score, props.stage);
  const detail = props.size === "detail";
  const label = props.stale
    ? detail
      ? `${fit.label} · Earlier score`
      : "Earlier score"
    : fit.label;
  // A previous score must stay visibly qualified even where the row has
  // room for only two words. Drop the dots before losing that distinction.
  const earlierInRow = props.stale && !detail && props.labelClassName;
  if (props.score === null)
    return (
      <HintTip content="Fit is checked in the background; this job has no score yet.">
        <span
          className={
            props.className
              ? cn(FIT_UNSCORED_CLASS, props.className)
              : FIT_UNSCORED_CLASS
          }
          data-fit="unscored"
        >
          {fit.label}
        </span>
      </HintTip>
    );
  const wrapBase = detail ? FIT_DETAIL_WRAP_CLASS : FIT_ROW_WRAP_CLASS;
  // In a list row (a row passes `labelClassName`) the score and the marks
  // carry the step, so "Good fit" beside "82 ●●●○" is said once, to
  // assistive tech and in the tooltip, and the title keeps that room. The
  // details pane still shows the words.
  const labelClass = earlierInRow
    ? FIT_LABEL_EARLIER_CLASS
    : !props.stale && props.labelClassName
      ? detail
        ? `${FIT_LABEL_DETAIL_CLASS} ${props.labelClassName}`
        : "sr-only"
      : detail
        ? FIT_LABEL_DETAIL_CLASS
        : FIT_LABEL_ROW_CLASS;
  const tipText = props.stale
    ? `Fit ${props.score} of 100 (${fit.label}) · Scored before your recent Profile or Preferences changes.`
    : `Fit ${props.score} of 100 · ${fit.label}`;
  return (
    <HintTip content={tipText}>
      <span
        className={
          props.className ? cn(wrapBase, props.className) : wrapBase
        }
        data-fit={fit.level}
      >
        <span
          className={detail ? FIT_SCORE_DETAIL_CLASS : FIT_SCORE_ROW_CLASS}
        >
          {props.score}
        </span>
        {/* Heard as "92, Strong fit", not "92Strong fit". */}
        <span className="sr-only">, </span>
        <FitMeter
          className={earlierInRow ? "hidden @[22rem]/row:inline-flex" : undefined}
          level={fit.level}
          size={props.size ?? "row"}
        />
        <span className={labelClass}>
          {earlierInRow ? (
            <>
              Earlier<span className={props.labelClassName}> score</span>
            </>
          ) : (
            label
          )}
        </span>
      </span>
    </HintTip>
  );
});
