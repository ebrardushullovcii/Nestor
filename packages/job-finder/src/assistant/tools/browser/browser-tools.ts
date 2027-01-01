import { z } from "zod";
import {
  AssistantToolError,
  defineTool,
  json,
  type AssistantToolDefinition,
} from "../../turns/tool-kit";
import { plural } from "../job-and-tool-display";
import { collectPageJobsTool, savePageJobsTool } from "./browser-job-tools";
import {
  browserUseApplicationTool,
  applyHereTool,
} from "./browser-application-tools";
import { pageToolsFor, FORWARDED } from "./browser-forwarded-tools";
import { Id, leaseFor } from "./browser-page-access";

const browserOpenTool = defineTool({
  name: "browser_open",
  group: "browser",
  description:
    "Opens an address in a new task-owned tab, preserving every existing form and attachment. To inspect an existing prepared form, use browser_use_application; never open a blank copy.",
  parameters: json.object({ url: json.string() }, ["url"]),
  input: z.object({ url: z.string().trim().url() }),
  label: () => "Opening a page",
  effect: "external",
  async execute(input, context) {
    if (!context.ports.browser) {
      throw new AssistantToolError(
        "refused",
        "The browser is not available here.",
      );
    }
    const lease = await context.session.browserLease({
      openUrl: input.url,
      newTab: true,
    });
    context.session.assertCurrent();
    await context.ports.browser.show?.();
    const observation = await pageToolsFor(lease).observe();
    return {
      summary: `The new tab shows ${observation.url}. Inspect its fields and files before claiming any form was recovered.`,
      data: observation,
    };
  },
});

const browserFindTool = defineTool({
  name: "browser_find",
  group: "browser",
  description:
    "Finds controls, buttons and links on the page whose text matches the words given, with their handles.",
  parameters: json.object({ text: json.string() }, ["text"]),
  input: z.object({ text: z.string().trim().min(1).max(200) }),
  label: () => "Looking for something on the page",
  effect: "read",
  async execute(input, context) {
    const lease = await leaseFor(context);
    const observation = await pageToolsFor(lease).observe();
    const words = input.text.toLowerCase().split(/\s+/u).filter(Boolean);
    const hit = (label: string) => {
      const text = label.toLowerCase();
      return words.every((word) => text.includes(word));
    };
    const matches = [
      ...observation.controls
        .filter((control) =>
          hit(`${control.label} ${control.groupLabel} ${control.placeholder}`),
        )
        .map((control) => ({
          ref: control.ref,
          what: "field",
          label: control.label,
        })),
      ...observation.actions
        .filter((action) => hit(action.label))
        .map((action) => ({
          ref: action.ref,
          what: `button (${action.kind})`,
          label: action.label,
        })),
      ...observation.links
        .filter((link) => hit(`${link.label} ${link.href ?? ""}`))
        .map((link) => ({
          ref: link.ref,
          what: "link",
          label: link.label,
          href: link.href,
        })),
      ...observation.clickables
        .filter((entry) => hit(entry.label))
        .map((entry) => ({
          ref: entry.ref,
          what: "clickable",
          label: entry.label,
        })),
    ];
    return {
      summary: matches.length
        ? `${plural(matches.length, "match", "matches")} on ${observation.url}.`
        : `Nothing on ${observation.url} matches "${input.text}".`,
      data: matches,
    };
  },
});

const browserUploadTool = defineTool({
  name: "browser_upload",
  group: "browser",
  description:
    "Puts one of the person's files (by document id from list_documents) into a file field or drop zone on the page. A file list_documents shows as written for one job (forJob) is only for that job: pass that job's id as jobId. When no letter fits this job, leave the field empty and say so, or write one for this job.",
  parameters: json.object(
    {
      ref: json.string(),
      documentId: json.string(),
      jobId: json.string(
        "The saved job this application is for, when known. Required for a file written for one job.",
      ),
    },
    ["ref", "documentId"],
  ),
  input: z.object({ ref: Id, documentId: Id, jobId: Id.optional() }),
  label: () => "Uploading a file into the page",
  effect: "external",
  async execute(input, context) {
    const lease = await leaseFor(context);
    const document = (await context.ports.listDocuments()).find(
      (candidate) => candidate.id === input.documentId,
    );
    // A letter written for one job must never land in another job's form:
    // checked before anything touches the page, so the field stays empty.
    if (document?.forJob && document.forJob.jobId !== input.jobId) {
      throw new AssistantToolError(
        "refused",
        `${document.originalName} was written for ${document.forJob.title} at ${document.forJob.company}. Nothing was uploaded. Use a file made for this job, or write one for it.`,
      );
    }
    const file = await context.ports.loadDocumentFile(input.documentId);
    context.session.assertCurrent();
    const result = await lease.hands.uploadFile(input.ref, {
      name: file.name,
      mimeType: file.mimeType,
      bytes: file.bytes,
    });
    if (!result.ok) throw new AssistantToolError("transient", result.error);
    return { summary: `Attached ${file.name}.` };
  },
});

export const browserTools: AssistantToolDefinition[] = [
  ...FORWARDED,
  browserOpenTool,
  browserUseApplicationTool,
  browserFindTool,
  browserUploadTool,
  collectPageJobsTool,
  savePageJobsTool,
  applyHereTool,
];
