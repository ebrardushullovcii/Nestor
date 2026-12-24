import {
  LIVE_MISSING_SOUND,
  type LiveAssistantStatus,
  type LiveSessionRecord,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Panel } from "@renderer/components/ui/panel";
import { hasInterviewer } from "../conversation/asked-by";
import { useOpenSettings } from "../settings/open-settings";
import { useLiveValue } from "../state/live-store";
import type { CallWorkspace } from "../state/use-call-workspace";
import { PracticePoints } from "./practice-points";
import { ReviewSide } from "./review-side";
import { TopicSummary } from "./topic-summary";
import { YourAnswers } from "./your-answers";

/** The model that writes after a call. */
const canWrite = ({ answer, overrides }: LiveAssistantStatus) =>
  (overrides?.summary ?? answer).ready;

/** What to know before reading on: a part of the call is missing. */
function missingPart({ session, lines }: LiveSessionRecord) {
  if (session.status === "interrupted")
    return "Nestor closed during this call, so what came after that is missing.";
  const heard = new Set(
    lines
      .filter(({ engine }) => engine !== LIVE_MISSING_SOUND)
      .map(({ speaker }) => speaker),
  );
  if (heard.size !== 1) return "";
  return heard.has("me")
    ? "Only your side was recorded, so the questions are missing."
    : "Only their side was recorded, so your answers can’t be reviewed.";
}

/** Everything about a finished call on one page: to read on the left, to do on the right. */
export function CallReview(props: {
  record: LiveSessionRecord;
  nav: CallWorkspace["nav"];
  reload: () => void;
  openLine: (lineId: string) => void;
}) {
  const { record } = props;
  const ready = useLiveValue((view) => canWrite(view.status)) ?? false;
  return (
    <div className="grid items-start gap-x-10 gap-y-8 @min-[54rem]/review:grid-cols-[minmax(0,1fr)_20rem] @min-[84rem]/review:grid-cols-[minmax(0,1fr)_24rem]">
      <div className="@container/main grid min-w-0 content-start gap-8">
        <ToRead record={record} ready={ready} openLine={props.openLine} />
      </div>
      <ReviewSide
        record={record}
        nav={props.nav}
        ready={ready}
        reload={props.reload}
      />
    </div>
  );
}

const isEmpty = ({ session, summary }: LiveSessionRecord) =>
  !session.lineCount && !session.turnCount && !summary?.text;

/** An interview with something they said in it, or one that was reviewed before. */
const reviewable = ({ session, lines, review }: LiveSessionRecord) =>
  hasInterviewer(session) &&
  (!!review?.answers.length || lines.some(({ speaker }) => speaker === "me"));

function ToRead(props: {
  record: LiveSessionRecord;
  ready: boolean;
  openLine: (lineId: string) => void;
}) {
  const { record, ready } = props;
  if (isEmpty(record))
    return (
      <Nothing text="Nothing was said or asked in this call, so there is nothing to review. You can still add notes." />
    );
  const missing = missingPart(record);
  return (
    <>
      {missing ? (
        <p className="border-l-2 border-(--warning-text) pl-3 text-(length:--text-small) leading-5">
          {missing}
        </p>
      ) : null}
      {ready ? null : <NeedsModel />}
      {ready || record.summary ? (
        <TopicSummary record={record} ready={ready} />
      ) : null}
      {reviewable(record) && (ready || record.review) ? (
        <>
          <YourAnswers {...props} />
          <PracticePoints record={record} ready={ready} />
        </>
      ) : null}
    </>
  );
}

function Nothing({ text }: { text: string }) {
  return (
    <Panel className="px-5 py-4 text-sm leading-6 text-foreground-soft">
      {text}
    </Panel>
  );
}

/** Said once, in place of a button that can’t work in every section. */
function NeedsModel() {
  const openSettings = useOpenSettings();
  return (
    <Panel className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
      <p className="max-w-[70ch] text-sm leading-6">
        Nestor needs an AI model to write the summary and look at your answers.
      </p>
      <Button size="sm" onClick={() => openSettings("model")}>
        Set up an AI model
      </Button>
    </Panel>
  );
}
