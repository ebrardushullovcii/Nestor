import type { AssistantMessage } from "@nestor/contracts";
import { AssistantMarkdown } from "@renderer/components/assistant-markdown";
import { FileText } from "lucide-react";
import { AddedSourcesCard } from "../sources/added-sources-card";
import { ActivityPart, PlanPart } from "../parts/assistant-activity-part";
import { ChangePart } from "../parts/assistant-change-part";
import type { AssistantPartActions } from "../parts/assistant-part-actions";
import { ProposalPart } from "../parts/assistant-proposal-part";
import { QuestionPart } from "../parts/assistant-question-part";
import { RecordsPart } from "../parts/assistant-records-part";
import {
  consolidateJobLists,
  deduplicateQuestionParts,
} from "./assistant-thread-part-order";
import { RecommendedSourcesCard } from "../sources/recommended-sources-card";
import { SuggestedAnswersCard } from "../answers/suggested-answers-card";

export function AssistantMessageParts(props: {
  message: AssistantMessage;
  actions: AssistantPartActions;
}) {
  const { message } = props;
  return (
    <div className="grid gap-2">
      {deduplicateQuestionParts(consolidateJobLists(message.parts)).map(
        (part, index) => {
          const key = `${message.id}_${index}`;
          switch (part.type) {
            case "text":
              return message.role === "user" ? (
                <p className="whitespace-pre-wrap break-words" key={key}>
                  {part.text}
                </p>
              ) : (
                <AssistantMarkdown content={part.text} key={key} />
              );
            case "change":
              return (
                <ChangePart actions={props.actions} key={key} part={part} />
              );
            case "proposal":
              return (
                <ProposalPart
                  actions={props.actions}
                  key={key}
                  message={message}
                  part={part}
                />
              );
            case "records":
              return (
                <RecordsPart actions={props.actions} key={key} part={part} />
              );
            case "activity":
              return <ActivityPart key={key} part={part} />;
            case "question":
              return (
                <QuestionPart
                  actions={props.actions}
                  key={part.questionId}
                  part={part}
                />
              );
            case "plan":
              return <PlanPart key={key} part={part} />;
            case "notice":
              return part.kind === "compacted" || part.kind === "archived" ? (
                <div
                  className="flex items-center gap-2 text-xs text-muted-foreground"
                  data-assistant-notice={part.kind}
                  key={key}
                  role="separator"
                >
                  <span className="h-px flex-1 bg-(--control-border)" />
                  {part.text}
                  <span className="h-px flex-1 bg-(--control-border)" />
                </div>
              ) : (
                <p
                  className="text-(length:--text-small) text-muted-foreground"
                  data-assistant-notice={part.kind}
                  key={key}
                >
                  {part.text}
                </p>
              );
            case "attachment":
              return (
                <span
                  className="inline-flex w-fit items-center gap-1.5 rounded-(--radius-button) border border-(--control-border) px-2 py-0.5 text-xs"
                  key={key}
                >
                  <FileText aria-hidden="true" className="size-3" />
                  {part.attachment.fileName}
                </span>
              );
            case "suggested_answers":
            case "recommended_sources": {
              // Earlier job lists can collapse in the rendered message.
              const address = {
                conversationId: message.conversationId,
                messageId: message.id,
                partIndex: message.parts.indexOf(part),
              };
              const cardId = JSON.stringify([address, part]);
              return part.type === "suggested_answers" ? (
                <SuggestedAnswersCard
                  key={cardId}
                  cardId={cardId}
                  address={address}
                  part={part}
                />
              ) : (
                <RecommendedSourcesCard
                  actions={props.actions}
                  key={cardId}
                  cardId={cardId}
                  address={address}
                  part={part}
                />
              );
            }
            case "added_sources":
              return (
                <AddedSourcesCard
                  actions={props.actions}
                  key={key}
                  part={part}
                />
              );
            default:
              return null;
          }
        },
      )}
    </div>
  );
}
