import type { LiveSentApplication } from "@nestor/contracts";
import { FileText } from "lucide-react";
import { useEffect, useState } from "react";
import { Badge } from "@renderer/components/ui/badge";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { formatDate } from "@renderer/lib/format-date";
import { cn } from "@renderer/lib/utils";
import { LoadingNote } from "../shell/loading-note";

type Loaded =
  | { jobId: number; sent: LiveSentApplication | null }
  | { jobId: number; failed: true };

const LEVELS: Record<string, string> = {
  original: "Not changed",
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

function Title({ children }: { children: string }) {
  return <h3 className="text-sm leading-5 font-semibold">{children}</h3>;
}

/** Long text, closed until asked for, in lines that are easy to read. */
function LongText(props: { summary: string; children: string }) {
  return (
    <Disclosure className="-ml-2" summary={props.summary}>
      <p className="max-w-[75ch] px-2 text-sm leading-6 break-words whitespace-pre-wrap">
        {props.children}
      </p>
    </Disclosure>
  );
}

function SentCv({ resume }: { resume: LiveSentApplication["resume"] }) {
  if (!resume) return null;
  const { fileName, text } = resume;
  const level = resume.level ? LEVELS[resume.level] : undefined;
  return (
    <section className="grid gap-1">
      <Title>CV</Title>
      <p className="flex min-w-0 items-center gap-2">
        <FileText className="size-4 shrink-0 text-foreground-soft" />
        <span className="min-w-0 truncate" title={fileName ?? undefined}>
          {fileName ?? "Sent with the application"}
        </span>
        {level ? <Badge variant="status">{level}</Badge> : null}
      </p>
      {text ? (
        <LongText summary="Read it">{text}</LongText>
      ) : (
        <p className="text-foreground-soft">
          Its text wasn’t saved, so answers use your base CV.
        </p>
      )}
    </section>
  );
}

/** An answer that needs the whole width to read well. */
const LONG = 90;

function Answers({ answers }: { answers: LiveSentApplication["answers"] }) {
  if (!answers.length) return null;
  return (
    <section className="@container grid gap-3">
      <Title>{`Your answers on their form (${answers.length})`}</Title>
      <dl className="grid gap-x-8 gap-y-3 @min-[40rem]:grid-cols-2">
        {answers.map(({ question, answer, written }, index) => (
          <div
            key={index}
            className={cn(
              "grid content-start gap-0.5",
              answer.length > LONG && "col-span-full max-w-[75ch]",
            )}
          >
            <dt className="text-foreground-soft">{question}</dt>
            <dd
              className={cn(
                "break-words whitespace-pre-wrap",
                answer.length > LONG ? "text-sm leading-6" : "font-medium",
              )}
            >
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
    </section>
  );
}

function sentLine(sent: LiveSentApplication) {
  const date = formatDate(sent.sentAt);
  return [date ? "Sent " + date : "Sent", sent.site && "on " + sent.site]
    .filter(Boolean)
    .join(" ");
}

/** The CV, form answers and letter the employer received, as recorded. */
export function SentApplication({ jobId }: { jobId: number }) {
  const loaded = useSentApplication(jobId);
  if (!loaded)
    return (
      <LoadingNote className="text-(length:--text-small) text-muted-foreground">
        Reading the application…
      </LoadingNote>
    );
  if ("failed" in loaded)
    return (
      <p role="alert" className="text-(length:--text-small)">
        Couldn’t read what was sent. Open the tab again.
      </p>
    );
  const { sent } = loaded;
  if (!sent)
    return (
      <p className="max-w-[75ch] text-sm leading-6 text-foreground-soft">
        Nothing sent for this job yet. Once Job Finder sends the application,
        you can read here what they got. Until then answers use your base CV.
      </p>
    );
  return (
    <div className="grid content-start gap-5 text-(length:--text-small) leading-5">
      <p className="text-foreground-soft">{sentLine(sent)}</p>
      <SentCv resume={sent.resume} />
      <Answers answers={sent.answers} />
      {sent.letter ? (
        <section className="grid gap-1">
          <Title>Cover letter</Title>
          <LongText summary="Read it">{sent.letter}</LongText>
        </section>
      ) : null}
    </div>
  );
}
