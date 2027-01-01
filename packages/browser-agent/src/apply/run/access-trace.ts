import { parseToolArguments, type AgentLoopTool } from "@nestor/agent-runtime";
import type { BrowserPasswordsList } from "@nestor/contracts";
import {
  isVerificationMailboxUrl,
  rememberTraceValue,
  traceApplyLifecycle,
} from "@nestor/core/run-trace";
import { z } from "zod";
import type {
  ApplyFormObservation,
  ApplyPageHands,
} from "../../page/page-types";

export function traceApplyVault(
  hands: ApplyPageHands,
  currentPage: () => ApplyFormObservation | null,
): ApplyPageHands {
  const lookup = (read: () => Promise<BrowserPasswordsList>) => async () => {
    const url = currentPage()?.url ?? null;
    try {
      const result = await read();
      for (const credential of result.credentials)
        rememberTraceValue(credential.username);
      const status = !result.available
        ? "unavailable"
        : result.credentials.length
          ? "matched"
          : "not_found";
      traceApplyLifecycle({ event: "vault_lookup", url, status });
      return result;
    } catch {
      traceApplyLifecycle({ event: "vault_lookup", url, status: "error" });
      throw new Error(
        "The vault lookup failed. Retry the lookup or report the vault error.",
      );
    }
  };
  const fill = async <T>(
    ref: string | undefined,
    write: () => Promise<T>,
    filled: (result: T) => boolean,
  ): Promise<T> => {
    const page = currentPage();
    const url =
      page?.controls.find((control) => control.ref === ref)?.frame?.origin ??
      page?.url ??
      null;
    try {
      const result = await write();
      traceApplyLifecycle({
        event: "vault_fill",
        url,
        status: filled(result) ? "filled" : "not_filled",
      });
      return result;
    } catch {
      traceApplyLifecycle({ event: "vault_fill", url, status: "error" });
      throw new Error("The vault could not fill the named password field.");
    }
  };
  const wrapFill =
    (write: NonNullable<ApplyPageHands["fillSavedCredential"]>) =>
    (ref: string, credentialId: string) =>
      fill(
        ref,
        () => write(ref, credentialId),
        (result) => result,
      );
  const {
    listSavedCredentials,
    listAccountDrafts,
    fillSavedCredential,
    fillAccountDraft,
    generateAccountCredential,
  } = hands;
  return {
    ...hands,
    ...(listSavedCredentials
      ? { listSavedCredentials: lookup(listSavedCredentials) }
      : {}),
    ...(listAccountDrafts
      ? { listAccountDrafts: lookup(listAccountDrafts) }
      : {}),
    ...(fillSavedCredential
      ? { fillSavedCredential: wrapFill(fillSavedCredential) }
      : {}),
    ...(fillAccountDraft
      ? { fillAccountDraft: wrapFill(fillAccountDraft) }
      : {}),
    ...(generateAccountCredential
      ? {
          generateAccountCredential: (args) => {
            rememberTraceValue(args.username);
            return fill(
              args.passwordRefs[0],
              () => generateAccountCredential(args),
              (result) => result.ok,
            );
          },
        }
      : {}),
  };
}

function mailboxProvider(url: unknown) {
  if (typeof url !== "string" || !isVerificationMailboxUrl(url)) return null;
  const host = URL.parse(url)?.hostname ?? "";
  if (["mail.google.com", "gmail.com", "www.gmail.com"].includes(host))
    return "gmail";
  if (host.startsWith("outlook.")) return "outlook";
  return "webmail";
}

const lookupReport = z
  .object({ status: z.enum(["matched", "not_found", "error"]) })
  .strict();

/** The model knows whether it found the right message. The trace needs only that result. */
export function createVerificationLookupTrace(
  currentTab: () => { id: string; url: string | null } | undefined,
) {
  const tabs = new Map<
    string,
    {
      provider: NonNullable<ReturnType<typeof mailboxProvider>>;
      startedAt: number;
    }
  >();
  const report = (
    provider: NonNullable<ReturnType<typeof mailboxProvider>>,
    startedAt: number,
    status: z.infer<typeof lookupReport>["status"],
  ) =>
    traceApplyLifecycle({
      event: "verification_code_lookup",
      provider,
      status,
      durationMs: Math.round(performance.now() - startedAt),
    });
  return {
    async open<T>(
      url: unknown,
      openTab: () => Promise<T>,
      failed: (result: T) => boolean,
    ): Promise<T> {
      const provider = mailboxProvider(url);
      if (!provider) return openTab();
      const startedAt = performance.now();
      try {
        const result = await openTab();
        const tab = currentTab();
        if (failed(result) || !tab) report(provider, startedAt, "error");
        else tabs.set(tab.id, { provider, startedAt });
        return result;
      } catch (error) {
        report(provider, startedAt, "error");
        throw error;
      }
    },
    observe(tab: ReturnType<typeof currentTab>) {
      if (!tab || tabs.has(tab.id)) return;
      const provider = mailboxProvider(tab.url);
      if (provider)
        tabs.set(tab.id, { provider, startedAt: performance.now() });
    },
    tool: {
      definition: {
        type: "function",
        function: {
          name: "record_verification_code_lookup",
          description:
            "After attempting to find an emailed verification code, record matched, not_found, or error while still on the mailbox tab. Pass only the status. When the email has not arrived yet, stay on this mailbox tab: wait 5000 to 10000 and check the inbox again (use the mailbox's own refresh control if the list did not update) rather than switching back to the form between checks. switch_tab to the form once you have the code, then close_tab the mailbox.",
          parameters: {
            type: "object",
            properties: {
              status: {
                type: "string",
                enum: lookupReport.shape.status.options,
              },
            },
            required: ["status"],
            additionalProperties: false,
          },
        },
      },
      execute: (raw) => {
        const parsed = lookupReport.safeParse(parseToolArguments(raw));
        const tab = currentTab();
        const attempt = tab ? tabs.get(tab.id) : undefined;
        if (!parsed.success || !attempt)
          return Promise.resolve({
            kind: "ok",
            status: "failed",
            content:
              "Report only matched, not_found, or error from the mailbox tab you used.",
          });
        report(attempt.provider, attempt.startedAt, parsed.data.status);
        attempt.startedAt = performance.now();
        return Promise.resolve({
          kind: "ok",
          content:
            parsed.data.status === "not_found"
              ? "Recorded the lookup status. The code has not arrived in this mailbox yet: stay on this tab, wait 5000 to 10000 and check the inbox again; switch back to the form only to type the code."
              : parsed.data.status === "matched"
                ? "Recorded the lookup status. switch_tab to the form to type the code, then close_tab this mailbox."
                : "Recorded the lookup status.",
        });
      },
    } satisfies AgentLoopTool,
  };
}
