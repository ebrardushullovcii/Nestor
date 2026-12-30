import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import type { ToastInput } from "@renderer/components/ui/toast";
import type { Dispatch, SetStateAction } from "react";
import type { useEmployerAnswers } from "./employer-answers";
import { savedAnswerOptions, SavedAnswerPane } from "./saved-answer-pane";
import type { useSavedAnswers } from "./use-profile-answers";
import { siteLabel } from "./use-profile-answers";

type SavedAnswersProps = {
  saved: ReturnType<typeof useSavedAnswers>;
  busy: boolean;
  promote: (ids: number[] | "all") => void;
  setText: Dispatch<SetStateAction<string>>;
  text: string;
  employer: ReturnType<typeof useEmployerAnswers>;
  openId: number | null;
  setOpenId: Dispatch<SetStateAction<number | null>>;
  showToast: (toast: ToastInput) => void;
};

export function ProfileSavedAnswers({
  saved,
  busy,
  promote,
  setText,
  text,
  employer,
  openId,
  setOpenId,
  showToast,
}: SavedAnswersProps) {
  return (
    <section aria-label="Saved answers" className="grid gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="grid gap-1">
          <h3 className="font-medium">
            Saved answers{" "}
            <span className="text-foreground-muted" data-saved-answers-count>
              {saved.total.toLocaleString()} for any employer
            </span>
          </h3>
          <p className="text-(length:--text-small) text-foreground-soft">
            Used on any employer’s forms. Answers kept to one site are used only
            there until you apply them everywhere. Country limits still apply.
            Answers kept for one employer are listed below.
          </p>
        </div>
        {saved.siteScopedTotal ? (
          <Button
            disabled={busy}
            onClick={() => promote("all")}
            size="sm"
            variant="outline"
          >
            {saved.siteScopedTotal === 1
              ? "Apply it everywhere"
              : `Apply all ${saved.siteScopedTotal.toLocaleString()} everywhere`}
          </Button>
        ) : null}
      </div>
      <Input
        aria-label="Filter saved answers"
        onChange={(event) => setText(event.target.value)}
        placeholder="Filter"
        size="toolbar"
        type="search"
        value={text}
      />
      {saved.error ? (
        <p className="text-sm text-(--warning-text)" role="alert">
          {saved.error}
        </p>
      ) : saved.rows === null ? (
        <p className="text-sm text-foreground-soft" role="status">
          Loading saved answers…
        </p>
      ) : saved.rows.length === 0 ? (
        <p className="text-sm text-foreground-soft">
          {text
            ? "No saved answer matches."
            : employer.rows?.length
              ? "No answer saved for any employer yet. Answers kept for one employer are below."
              : "No saved answers yet. They appear as you answer in Needs you."}
        </p>
      ) : (
        <ul aria-label="Saved answers" className="grid gap-3">
          {saved.rows.map((row) => (
            <li
              className="grid gap-3 rounded-(--radius-panel) border border-(--surface-panel-border) px-4 py-3"
              key={row.id}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <button
                  aria-expanded={openId === row.id}
                  className="grid min-w-0 flex-1 gap-0.5 text-left outline-none focus-ring"
                  onClick={() =>
                    setOpenId((id) => (id === row.id ? null : row.id))
                  }
                  type="button"
                >
                  <span className="break-words text-sm font-medium">
                    {row.prompt}
                  </span>
                  <span className="truncate text-sm text-foreground-soft">
                    {row.preview}
                  </span>
                  {row.options.length ? (
                    <span
                      className="truncate text-(length:--text-small) text-foreground-muted"
                      title={row.options.join(", ")}
                    >
                      {savedAnswerOptions(row.options)}
                    </span>
                  ) : null}
                </button>
                <div className="flex items-center gap-2">
                  <span className="rounded-full border border-(--surface-panel-border) px-2.5 py-0.5 text-(length:--text-small) text-foreground-soft">
                    {row.scope.siteOrigin
                      ? siteLabel(row.scope.siteOrigin)
                      : "Every site"}
                    {row.scope.country ? ` · ${row.scope.country}` : ""}
                  </span>
                  {row.scope.siteOrigin ? (
                    <Button
                      disabled={busy}
                      onClick={() => promote([row.id])}
                      size="sm"
                      variant="outline"
                    >
                      Apply everywhere
                    </Button>
                  ) : null}
                </div>
              </div>
              {openId === row.id ? (
                <SavedAnswerPane
                  id={row.id}
                  onEditing={() => undefined}
                  onForget={async (ids) => {
                    await window.nestor.needsYou.run("forget_form_answers", {
                      ids,
                    });
                    setOpenId(null);
                    showToast({ title: "Forgot it.", tone: "success" });
                    await saved.refresh();
                  }}
                  onMissing={() => setOpenId(null)}
                  onSaved={(message) => {
                    showToast({ title: message, tone: "success" });
                    void saved.refresh();
                  }}
                />
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {saved.nextCursor !== null && saved.rows?.length ? (
        <Button
          className="justify-self-start"
          onClick={saved.loadMore}
          size="sm"
          variant="ghost"
        >
          Show more
        </Button>
      ) : null}
    </section>
  );
}
