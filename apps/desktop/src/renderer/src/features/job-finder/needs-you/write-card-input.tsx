import {
  isUploadRepairPrompt,
  STEP_PRESSED_ANSWER,
  UPLOAD_ATTACHED_ANSWER,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { InlineAnswer } from "./inline-answer";
import type { useWriteCardDraft } from "./use-write-card-draft";
import type { WriteCardProps } from "./write-card-props";

export function WriteCardInput({
  props,
  card,
}: {
  props: Pick<WriteCardProps, "busy" | "inputRef">;
  card: Pick<
    ReturnType<typeof useWriteCardDraft>,
    | "onPage"
    | "upload"
    | "disabled"
    | "onSite"
    | "working"
    | "fileName"
    | "save"
    | "value"
    | "draft"
    | "pagePress"
    | "task"
    | "instant"
    | "roles"
    | "prefilled"
  >;
}) {
  const {
    onPage,
    upload,
    disabled,
    onSite,
    working,
    fileName,
    save,
    value,
    draft,
    pagePress,
    task,
    instant,
    roles,
    prefilled,
  } = card;
  return onPage ? (
    <div className="flex flex-wrap items-center gap-2">
      {upload ? (
        <Button disabled={disabled} onClick={() => void onSite("file")}>
          {working === "file" ? "Choosing…" : "Choose a file"}
        </Button>
      ) : null}
      {fileName && !working ? (
        <>
          <Button
            disabled={disabled}
            onClick={() => save(value)}
            variant="outline"
          >
            Retry with {fileName}
          </Button>
          <Button
            variant="ghost"
            disabled={props.busy || draft.saving}
            onClick={() => draft.change("", false, [], null)}
          >
            Clear selection
          </Button>
        </>
      ) : null}
      <Button
        disabled={disabled}
        onClick={() => void onSite("open")}
        variant={upload ? "outline" : "primary"}
      >
        {working === "open" ? "Opening…" : "Open page"}
      </Button>
      {pagePress ? (
        <Button
          disabled={disabled}
          onClick={() => save(STEP_PRESSED_ANSWER)}
          variant="outline"
        >
          I pressed it, continue
        </Button>
      ) : isUploadRepairPrompt(task.prompt) ? (
        <Button
          disabled={disabled}
          onClick={() => save(UPLOAD_ATTACHED_ANSWER)}
          variant="outline"
        >
          It's attached
        </Button>
      ) : null}
    </div>
  ) : (
    <div className="flex min-w-0 flex-wrap items-end gap-2">
      <div className="min-w-0 flex-1 basis-64" data-inline-answer>
        <InlineAnswer
          disabled={disabled}
          long
          onChange={(next) => {
            if (instant) save(next);
            else draft.change(next, false, roles.ids, null);
          }}
          question={task}
          ref={instant ? undefined : props.inputRef}
          value={value}
        />
      </div>
      {instant && !prefilled ? null : (
        <Button
          disabled={disabled || !value.trim()}
          onClick={() => save(value)}
        >
          Save
        </Button>
      )}
    </div>
  );
}
