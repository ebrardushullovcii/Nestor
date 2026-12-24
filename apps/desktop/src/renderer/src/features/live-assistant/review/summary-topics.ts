export interface SummaryTopic {
  /** Empty for what stands before the first heading, as in summaries from before there were topics. */
  readonly title: string;
  readonly body: string;
}

const HEADING = /^\s{0,3}##?\s+(.+?)\s*#*\s*$/;
const FENCE = /^\s*```/;

/** A summary by its `##` headings, in their order. A topic with nothing below it is left out. */
export function summaryTopics(text: string): SummaryTopic[] {
  const topics = [{ title: "", lines: [] as string[] }];
  let code = false;
  for (const line of text.split(/\r?\n/)) {
    if (FENCE.test(line)) code = !code;
    const title = code ? undefined : HEADING.exec(line)?.[1];
    if (title) topics.push({ title: title.replace(/[*_`]/g, ""), lines: [] });
    else topics.at(-1)?.lines.push(line);
  }
  return topics
    .map(({ title, lines }) => ({ title, body: lines.join("\n").trim() }))
    .filter(({ body }) => body);
}
