import type { LiveSentApplication } from "@nestor/contracts";
import { FileText, Send } from "lucide-react";
import { useEffect, useState } from "react";
import { Badge } from "@renderer/components/ui/badge";
import { LoadingNote } from "../shell/loading-note";

type Loaded =
  | { jobId: number; sent: LiveSentApplication | null }
  | { jobId: number; failed: true };

const LEVELS: Record<string, string> = {
  original: "Your résumé",
  light: "Lightly tailored",
  tailored: "Tailored",
  aggressive: "Aggressive",
};

/** Rereads when Job Finder records a send, so the tab never shows an older one. */
function useSentApplication(jobId: number) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  useEffect(() => {
    let current = true;
    const load = () =>
      void window.nestor.liveAssistant
        .sentApplication(jobId)
        .then((sent) => current && setLoaded({ jobId, sent }))
        .catch(() => current && setLoaded({ jobId, failed: true }));
    load();
    const stop = window.nestor.jobs.onChange(({ cause }) => {
      if (cause === "application") load();
    });
    return () => {
      current = false;
      stop();
    };
  }, [jobId]);
  return loaded?.jobId === jobId ? loaded : null;
}

function Label({ children }: { children: string }) {
  return <p className="text-xs font-medium text-foreground-soft">{children}</p>;
}

function SentResume({ resume }: { resume: LiveSentApplication["resume"] }) {
  if (!resume) return null;
  const level = resume.level ? LEVELS[resume.level] : undefined;
  return (
    <div className="grid gap-1">
      <Label>Résumé</Label>
      <p className="flex min-w-0 items-center gap-2 font-medium">
        <FileText className="size-4 shrink-0 text-foreground-soft" />
        <span className="min-w-0 truncate" title={resume.fileName ?? undefined}>
          {resume.fileName ?? "Résumé"}
        </span>
        {level ? <Badge variant="status">{level}</Badge> : null}
      </p>
      {resume.text ? (
        <details className="text-foreground-soft">
          <summary className="cursor-pointer font-medium">Résumé text</summary>
          <p className="mt-2 whitespace-pre-wrap break-words">{resume.text}</p>
        </details>
      ) : null}
    </div>
  );
}

function Answers({ answers }: { answers: LiveSentApplication["answers"] }) {
  if (!answers.length) return null;
  return (
    <div className="grid gap-2">
      <Label>{`Answers on their form (${answers.length})`}</Label>
      <dl className="grid gap-3">
        {answers.map(({ question, answer, written }, index) => (
          <div key={index} className="grid gap-0.5">
            <dt className="text-foreground-soft">{question}</dt>
            <dd className="whitespace-pre-wrap break-words font-medium">
              {answer}
              {written ? (
                <span className="ml-2 text-xs font-normal text-muted-foreground">
                  Written for this job
                </span>
              ) : null}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function sentLine(sent: LiveSentApplication) {
  const date = sent.sentAt
    ? new Date(sent.sentAt).toLocaleDateString(undefined, {
        day: "numeric",
        month: "short",
        year: "numeric",
      })
    : null;
  return [date ? "Sent " + date : "Sent", sent.site && "on " + sent.site]
    .filter(Boolean)
    .join(" ");
}

/** The résumé, form answers and letter the employer received, as recorded. */
export function SentApplication({ jobId }: { jobId: number }) {
  const loaded = useSentApplication(jobId);
  return (
    <div className="grid gap-4 text-(length:--text-small) leading-5">
      <h2 className="flex items-center gap-2 border-b border-(--border-subtle) pb-3 text-base font-semibold">
        <Send className="size-4 shrink-0 text-foreground-soft" />
        What you sent
      </h2>
      {!loaded ? (
        <LoadingNote className="text-muted-foreground">
          Reading the application…
        </LoadingNote>
      ) : "failed" in loaded ? (
        <p role="alert">Couldn’t read what was sent. Open the tab again.</p>
      ) : !loaded.sent ? (
        <p className="text-foreground-soft">
          Nothing sent for this job yet. Once Job Finder sends the application,
          the résumé and answers it sent show here, and live answers use them.
        </p>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">
            {sentLine(loaded.sent)}
          </p>
          <SentResume resume={loaded.sent.resume} />
          <Answers answers={loaded.sent.answers} />
          {loaded.sent.letter ? (
            <details className="text-foreground-soft">
              <summary className="cursor-pointer font-medium">
                Cover letter
              </summary>
              <p className="mt-2 whitespace-pre-wrap break-words">
                {loaded.sent.letter}
              </p>
            </details>
          ) : null}
        </>
      )}
    </div>
  );
}
