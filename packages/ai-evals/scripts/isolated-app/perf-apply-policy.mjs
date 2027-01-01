// What the scripted model does on an application form for `perf --load`, in
// Apply's own tools (packages/browser-agent/src/apply/tools/fill-fields-tool.ts): fill
// every field a stored fact or the resume answers in one fill_fields, go on
// to the next step, and leave the rest for the person, as a real Fill does.
// It reads only what the agent shows the model: the page view, the stored-
// fact catalog and the document list.

const NEXT = /^(?:save and continue|continue|next)\b/iu;
const SUBMIT = /^submit\b/iu;
// Label words to stored-fact ids, for fields a person's profile answers.
export const FACT_FOR_LABEL = [
  [/first name|given name/iu, /firstName$/u],
  [/last name|family name|surname/iu, /lastName$/u],
  [/full name|^name\b|your name/iu, /fullName$/u],
  [/e-?mail/iu, /\.email$/u],
  [/phone|mobile/iu, /phone/u],
  [/city|location|where do you live/iu, /currentLocation$/u],
  [/linkedin|professional profile/iu, /linkedin/iu],
];

// Apply sends only changes after the first page. Keep unchanged controls
// (including the submit button) and use the new values and handles.
function currentPage(messages) {
  const at = messages.findLastIndex((message) =>
    /Page: http\S*\n/u.test(message.content ?? ""),
  );
  if (at < 0) return null;
  const page = parseView(messages[at].content);
  const fields = new Map(page.fields.map((field) => [field.ref, field]));
  for (const message of messages.slice(at + 1)) {
    const content = String(message.content ?? "");
    if (!content.includes("Page update:")) continue;
    const changed = parseView(content);
    const previous = new Map(fields);
    const removed = content.match(/^Removed fields [^:]+: ([^.\n]+)/mu)?.[1];
    for (const ref of removed?.split(", ") ?? []) fields.delete(ref);
    for (const [, from, to] of content.matchAll(
      /\b([ac]\d+) → ([ac]\d+)\b/gu,
    )) {
      const field = previous.get(from);
      if (!field) continue;
      fields.delete(from);
      fields.set(to, { ...field, ref: to });
    }
    for (const field of changed.fields) fields.set(field.ref, field);
    if (/^Buttons:/mu.test(content)) {
      page.next = changed.next;
      page.submit = changed.submit;
    }
  }
  return { ...page, fields: [...fields.values()] };
}

function catalog(messages) {
  const facts = new Map();
  for (const message of messages) {
    // The facts come as a sentence and then their JSON.
    const content = String(message.content ?? "");
    if (!content.includes("storedFactCatalog")) continue;
    let data;
    try {
      data = JSON.parse(content.slice(content.indexOf("{")));
    } catch {
      continue;
    }
    for (const fact of data?.storedFactCatalog ?? [])
      if (typeof fact?.value === "string") facts.set(fact.id, fact.value);
  }
  return facts;
}

// The scripted provider receives a compact JSON catalog alongside the first
// page. A newer catalog supersedes earlier choices, even when it has no CV.
function resumeDocumentId(messages) {
  for (const message of messages.toReversed()) {
    const content = String(message.content ?? "");
    const catalog = content.match(
      /^Available application documents[^\n]*\n([^\n]*)/mu,
    );
    if (catalog) {
      try {
        const documents = JSON.parse(catalog[1]);
        return documents.find((file) => file.kind === "resume")?.id;
      } catch {
        return undefined;
      }
    }
    // Older recordings describe the resume as the first bullet.
    const legacy = content.match(
      /^Available documents for this application[^\n]*\n- ([^:\s]+):/mu,
    );
    if (legacy) return legacy[1];
  }
  return undefined;
}

function parseView(view) {
  // An indented option belongs to the "[radio group] · Question" line above it.
  let group = null;
  const fields = [];
  for (const line of view.split("\n")) {
    const header = line.match(/^- \[[^\]]+ group\] · (.+)$/u);
    if (header) {
      group = header[1].split(" · ")[0];
      continue;
    }
    const field = line.match(/^( {2})?- ([ac]\S*) \[([^\]]+)\] · (.+)$/u);
    if (!field) continue;
    const [, option, ref, kind, rest] = field;
    if (!option) group = null;
    const parts = rest.split(" · ");
    fields.push({
      question: group,
      ref,
      kind,
      label: parts[0] ?? "",
      required: parts.includes("required"),
      empty: parts.includes("empty"),
      editable: !rest.includes("cannot be edited"),
    });
  }
  const buttons = [...view.matchAll(/^- (a\S+): (.+)$/gmu)].map(
    ([, ref, label]) => ({
      ref,
      label,
      disabled: label.endsWith("(disabled)"),
    }),
  );
  return {
    key: `${view.match(/Page: (\S+)/u)?.[1]} ${view.match(/^Step[^\n]*$/mu)?.[0] ?? ""}`,
    fields,
    next: buttons.find((b) => NEXT.test(b.label) && !b.disabled),
    submit: buttons.find((b) => SUBMIT.test(b.label)),
  };
}

/** One tool call for this turn: { name, args }. */
export function decideApplyAction(messages) {
  const page = currentPage(messages);
  if (!page) return { name: "observe", args: {} };
  const facts = catalog(messages);
  // This scripted model knows the exact success page served by the local
  // load fixture. A button press alone isn't evidence of delivery.
  const lastCall = messages
    .findLast((m) => m.role === "assistant" && m.tool_calls?.length)
    ?.tool_calls?.at(-1)?.function.name;
  if (lastCall === "submit_application") {
    const confirmation = "Thank you! Your application has been received.";
    const confirmed =
      messages.at(-1)?.role === "tool" &&
      messages.at(-1)?.content?.includes(confirmation);
    const evidence = confirmed
      ? confirmation
      : "No replica receipt was visible after the press.";
    return {
      name: "finish",
      args: {
        reason: evidence,
        sendOutcome: {
          outcome: confirmed ? "confirmed" : "uncertain",
          evidence,
        },
      },
    };
  }
  const documentId = resumeDocumentId(messages);
  // A step this script already filled twice: what is left needs the person.
  let viewKey = null;
  let triesHere = 0;
  for (const message of messages) {
    if (/Page: http\S*\n/u.test(message.content ?? ""))
      viewKey = parseView(message.content).key;
    if (
      message.role === "assistant" &&
      viewKey === page.key &&
      message.tool_calls?.some((c) => c.function.name === "fill_fields")
    )
      triesHere += 1;
  }

  const entries = [];
  const leftForPerson = [];
  for (const field of page.fields) {
    if (!field.empty || !field.editable) continue;
    if (field.kind === "file") {
      if (documentId && /resume|cv/iu.test(field.label))
        entries.push({ tool: "upload", ref: field.ref, documentId });
      else if (field.required) leftForPerson.push(field);
      continue;
    }
    // The replica scenario ticks required boxes.
    if (field.kind === "checkbox" && field.required) {
      entries.push({ tool: "set_checkbox", ref: field.ref, checked: true });
      continue;
    }
    const match = FACT_FOR_LABEL.find(([label]) => label.test(field.label));
    const factId = match
      ? [...facts.keys()].find((id) => match[1].test(id))
      : undefined;
    if (
      factId &&
      ["text", "email", "tel", "textarea", "url"].includes(field.kind)
    )
      entries.push({
        tool: "type",
        ref: field.ref,
        text: facts.get(factId),
        storedFactId: factId,
      });
    else if (field.required) leftForPerson.push(field);
  }

  // A page with no form at all (a missing job): nothing to apply on.
  if (page.fields.length === 0 && !page.next && !page.submit)
    return {
      name: "finish",
      args: { reason: "This page has no application form.", stuck: true },
    };
  if (entries.length > 0 && triesHere < 2) {
    const args = { fields: entries };
    if (leftForPerson.length === 0) {
      if (page.next && !page.submit) args.thenContinue = page.next.ref;
    }
    return { name: "fill_fields", args };
  }
  if (entries.length)
    return {
      name: "finish",
      args: {
        reason: "The replica form did not keep its filled fields.",
        stuck: true,
      },
    };
  if (leftForPerson.length > 0) {
    // One question per choice group, in the form's words, not one per option.
    const asked = new Map();
    for (const { ref, label, question } of leftForPerson)
      if (!asked.has(question ?? ref))
        asked.set(question ?? ref, { ref, question: question ?? label });
    return {
      name: "finish",
      args: {
        reason: "The profile does not answer every required question.",
        needsPerson: true,
        forPerson: [...asked.values()],
      },
    };
  }
  if (page.next && !page.submit)
    return {
      name: "click",
      args: { ref: page.next.ref, reason: "Go to the next step." },
    };
  const fillOnly = messages.some(
    (message) =>
      message.role === "system" &&
      message.content?.includes("Mode: Fill in for me."),
  );
  if (page.submit && !fillOnly)
    return { name: "submit_application", args: { ref: page.submit.ref } };
  return {
    name: "finish",
    args: { reason: "The form is filled in and ready for the person to send." },
  };
}
