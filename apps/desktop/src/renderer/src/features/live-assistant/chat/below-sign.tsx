import type { LiveTurn } from "@nestor/contracts";
import { ArrowDown } from "lucide-react";
import type { ComponentProps, RefObject } from "react";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { Writing } from "./chat-message";
import { useAddedWords } from "../questions/current-question";
import { readOn, type useFollowNewest } from "./follow-newest";

type Below = ReturnType<typeof useFollowNewest>;

const Sign = (props: ComponentProps<typeof Button>) => (
  <Button
    type="button"
    size="xs"
    className="absolute bottom-1 left-[calc(50%-0.25rem)] max-w-[min(100%-1rem,28rem)] -translate-x-1/2 shadow-sm [&>span]:min-w-0"
    {...props}
  />
);

/** What it is about. Its beginning can be the question they still see above. */
function Asked({ turn }: { turn: LiveTurn }) {
  const text = turn.question || turn.heard || "";
  const update = turn.update && turn.sentAs !== "edited";
  const added = useAddedWords({ text, update }, turn.createdAt);
  return text ? `: ${added ? "… " + added : text}` : null;
}

/** The answer broke off, and what says so is out of view. */
const CUT: Partial<Record<LiveTurn["status"], string>> = {
  cancelled: "Stopped",
  failed: "Not finished",
};

/** What there is below of the answer they read. */
function RestOf({ answer: { status, quiet } }: { answer: LiveTurn }) {
  if (status === "streaming" && !quiet) return <Writing />;
  return CUT[status] ?? "More";
}

/**
 * What is out of view below, and the way there: a newer question, or the rest
 * of the answer they read. Half an answer must never look like all of it.
 */
export function BelowSign(
  props: Below & {
    list: RefObject<HTMLDivElement | null>;
    newest: LiveTurn | undefined;
  },
) {
  const { newest } = props;
  if (props.behind)
    return (
      <Sign onClick={props.catchUp}>
        <ArrowDown />
        <span className="truncate">
          {newest?.answer ? "New answer" : "New question"}
          {newest ? <Asked turn={newest} /> : null}
        </span>
      </Sign>
    );
  if (!props.more) return null;
  return (
    <HintTip content="Read on">
      <Sign variant="secondary" onClick={() => readOn(props.list.current)}>
        {newest ? <RestOf answer={newest} /> : "More"}
        <ArrowDown />
      </Sign>
    </HintTip>
  );
}
