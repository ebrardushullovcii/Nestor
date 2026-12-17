import { questionTopics, type Question, type Topic } from "./question-topics";
import type { LiveAnswerModel } from "@nestor/ai-providers";
import type { LiveServices } from "../live-services";
import type { Utterance } from "../transcription/utterance-grouper";
import {
  classify,
  localIntent,
  fallbackIntent,
  type Intent,
} from "./question-intent";

interface Options {
  model: () => LiveAnswerModel | null;
  sessionId: () => string;
  offer: (
    question: Question,
    replace?: string,
    hold?: boolean,
  ) => string | undefined;
  busy: () => boolean;
}

function parentTopic(previous: Topic | null, decision: Intent) {
  return decision.kind === "continue" ||
    (previous?.incomplete && decision.kind === "wait")
    ? previous
    : null;
}
function combine(
  speech: Utterance,
  intent: Intent,
  topic: Topic | null,
): Question {
  const continued = !!topic;
  return {
    ...speech,
    continued,
    update: !!topic?.sent || !!topic?.speech.update,
    scope: intent.scope ?? topic?.speech.scope,
    visual: intent.visual || !!topic?.speech.visual,
    text: topic
      ? (topic.speech.text + " " + speech.text).slice(-16000)
      : speech.text,
  };
}

/** Serialize only the optional classifier. Streaming an answer never blocks hearing the next question. */
export function questionThread(services: LiveServices, options: Options) {
  const preview = pendingPreview(services);
  const topics = questionTopics(services);
  const { recent } = topics;
  function apply(speech: Utterance, decision: Intent, hold = false) {
    const { smart } = services.settings().questions;
    const previous = recent(speech);
    if (smart && decision.kind === "ignore") return;
    const parent = parentTopic(previous, decision);
    const next = combine(speech, decision, parent);
    const incomplete = smart && decision.kind === "wait";
    if (incomplete) preview.replace(speech, next);
    const card = incomplete
      ? undefined
      : options.offer(next, parent?.card, hold);
    topics.remember(next, card, incomplete);
  }
  const classifier = classifySpeech(services, options, {
    preview,
    previous: recent,
    apply,
  });
  return {
    queue(speech: Utterance) {
      if (!speech.mixed) return classifier.queue(speech);
      // One mixed audio track can splice two questions together. Keep it
      // editable without sending a model request or replacing a named card.
      classifier.hold();
      options.offer(
        combine(speech, { kind: "new", visual: false }, null),
        undefined,
        true,
      );
    },
    pending: preview.read,
    pendingSpeech: preview.speech,
    complete(speech: Utterance | null) {
      if (!speech) return null;
      const prior = recent(speech);
      if (!prior?.incomplete || prior.speech.utteranceId === speech.utteranceId)
        return speech;
      return combine(speech, { kind: "continue", visual: false }, prior);
    },
    invalidate: classifier.invalidate,
    defer(card?: string) {
      classifier.hold();
      if (card) topics.restore(card);
    },
    sent: topics.sent,
    dismiss: topics.dismiss,
    reset() {
      classifier.invalidate();
      topics.clear();
    },
  };
}

function pendingPreview(services: LiveServices) {
  let current: Utterance | undefined;
  function publish(speech?: Utterance) {
    if (speech === current) return;
    current = speech;
    services.emit({ type: "pending-question", text: speech?.text ?? "" });
  }
  return {
    read: () => current?.text ?? "",
    start: publish,
    replace: (speech: Utterance, next: Utterance) => {
      if (current === speech) publish(next);
    },
    speech: () => current,
    clear: () => publish(),
    finish: (speech: Utterance, wait: boolean) => {
      if (speech === current && !wait) publish();
    },
  };
}

function classifySpeech(
  services: LiveServices,
  options: Options,
  context: {
    preview: ReturnType<typeof pendingPreview>;
    previous: (speech: Utterance) => Topic | null;
    apply: (speech: Utterance, intent: Intent, hold: boolean) => void;
  },
) {
  const { preview, previous, apply } = context;
  let controller: AbortController | undefined;
  let latest:
    | { speech: Utterance; hold: boolean; deadline: number }
    | undefined;
  function local(speech: Utterance, hold = false) {
    const prior = previous(speech);
    const topic = prior?.speech ?? null;
    const decision = services.settings().questions.smart
      ? fallbackIntent(topic, speech, !!prior?.incomplete)
      : localIntent(topic, speech);
    apply(speech, decision, hold);
  }
  function input(speech: Utterance, deadline: number) {
    const prior = previous(speech);
    return {
      timeoutMs: deadline - services.clock(),
      previous: prior?.speech ?? null,
      incomplete: prior?.incomplete ?? false,
      sharing: services.meeting?.sharing() ?? false,
      speech,
      sessionId: options.sessionId(),
    };
  }
  async function run() {
    while (latest) {
      controller = new AbortController();
      const item = latest;
      const speech = item.speech;
      const decision = await classify(
        options.model(),
        input(speech, item.deadline),
        controller.signal,
      );
      if (latest !== item) continue;
      latest = undefined;
      preview.finish(speech, decision.kind === "wait");
      if (decision.kind === "ignore" && previous(speech)?.incomplete)
        preview.start(previous(speech)?.speech);
      apply(speech, decision, item.hold);
    }
    controller = undefined;
  }
  function queue(speech: Utterance) {
    if (!services.settings().questions.smart) return local(speech);
    // At most one inference and one waiting utterance. Fold superseded speech
    // into the thread locally, without sending a stale automatic answer.
    const previous = latest;
    // Time spent behind the previous decision counts against this pause too.
    const deadline =
      services.clock() +
      Math.min(services.settings().questions.waitForPauseMs, 2000);
    latest = { speech, hold: options.busy(), deadline };
    preview.start(speech);
    if (previous) {
      local(previous.speech, true);
      // Interrupt the stale decision. The same loop picks up only the
      // newest speech after a burst, without spending its pause waiting.
      controller?.abort();
    }
    if (!controller) void run();
  }
  function invalidate() {
    preview.clear();
    controller?.abort();
    latest = undefined;
  }
  return {
    queue,
    invalidate,
    hold() {
      if (latest) latest.hold = true;
    },
  };
}
