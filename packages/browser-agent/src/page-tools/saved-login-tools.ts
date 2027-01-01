import { z } from "zod";
import { parseToolArguments, type AgentLoopTool } from "@nestor/agent-runtime";
import type { ApplyFormObservation, ApplyPageHands } from "../page/page-types";

type RefreshPage = () => Promise<string>;

// The host owns both the next action's refs and the model's view history.
// Keep the vault receipt (especially a pending draft ID) if the read fails.
export function createVaultPageReader(
  observe: () => Promise<ApplyFormObservation>,
  describe: (page: ApplyFormObservation) => string,
): RefreshPage {
  return async () => {
    try {
      return describe(await observe());
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") throw error;
      return "The page could not be read after the vault action. Use observe to check the current fields before trying again.";
    }
  };
}

export function createSavedLoginTools(
  hands: ApplyPageHands,
  refreshPage: RefreshPage,
): AgentLoopTool[] {
  return [
    {
      definition: {
        type: "function",
        function: {
          name: "list_saved_logins",
          description:
            "List saved IDs, usernames, origins and dates for this site without passwords. To choose an account, use its id as credentialId in fill_saved_login.",
          parameters: { type: "object", properties: {} },
        },
      },
      describeError: () => "The vault could not list saved logins.",
      execute: async () => ({
        kind: "ok",
        content: JSON.stringify(
          (await hands.listSavedCredentials?.()) ?? {
            available: false,
            credentials: [],
            message: "Login metadata is unavailable in this browser.",
          },
        ),
      }),
    },
    {
      definition: {
        type: "function",
        function: {
          name: "fill_saved_login",
          description:
            "Fill only the observed password ref with the chosen saved login from list_saved_logins. Enter its username separately if needed. Inspect the returned page before continuing. This does not submit the form or return the password.",
          parameters: {
            type: "object",
            properties: {
              ref: { type: "string" },
              credentialId: { type: "string" },
            },
            required: ["ref", "credentialId"],
          },
        },
      },
      failureKind: "browser",
      describeError: () => "The vault could not fill the named password field.",
      execute: async (raw) => {
        const args = parseToolArguments(raw);
        if (
          typeof args.ref !== "string" ||
          typeof args.credentialId !== "string"
        )
          return {
            kind: "ok",
            status: "failed",
            content: "fill_saved_login requires ref and credentialId strings.",
          };
        const ok = await hands.fillSavedCredential?.(
          args.ref,
          args.credentialId,
        );
        return {
          kind: "ok",
          status: ok ? "done" : "failed",
          content: `${ok ? "The vault filled the password field." : "The vault could not fill that field; inspect the page and metadata."}\n${await refreshPage()}`,
        };
      },
    },
  ];
}

export function createAccountCredentialTools(
  hands: ApplyPageHands,
  refreshPage: RefreshPage,
): AgentLoopTool[] {
  return [
    createAccountDraftTool(hands, refreshPage),
    {
      definition: {
        type: "function",
        function: {
          name: "list_account_drafts",
          description:
            "List pending signup drafts for the current site's origin, even after a restart. Only usernames and draft IDs are returned.",
          parameters: {
            type: "object",
            properties: {},
            additionalProperties: false,
          },
        },
      },
      describeError: () => "The vault could not list pending signup drafts.",
      execute: async (raw) => {
        const parsed = z.object({}).strict().safeParse(parseToolArguments(raw));
        if (!parsed.success)
          return {
            kind: "ok",
            status: "failed",
            content: `list_account_drafts contract: ${parsed.error.message}`,
          };
        return {
          kind: "ok",
          content: JSON.stringify(
            (await hands.listAccountDrafts?.()) ?? {
              available: false,
              credentials: [],
              message: "Account drafts are unavailable in this browser.",
            },
          ),
        };
      },
    },
    fillAccountDraftTool(hands, refreshPage),
    resolveAccountDraftTool(hands),
  ];
}

export async function accountDraftFacts(
  hands: ApplyPageHands,
): Promise<string | null> {
  if (!hands.listAccountDrafts) return null;
  const list = await hands.listAccountDrafts().catch(() => null);
  if (!list?.available)
    return "Pending signup drafts could not be read at run start. Use list_account_drafts to retry when needed.";
  if (!list.credentials.length) return null;
  return `Pending signup drafts for the open site's origin: ${JSON.stringify(list.credentials)}. They survived from an earlier signup attempt. Inspect the current page. Use fill_account_draft to complete signup or test sign-in with the same password. Resolve the draft after observing the site's result.`;
}

function fillAccountDraftTool(
  hands: ApplyPageHands,
  refreshPage: RefreshPage,
): AgentLoopTool {
  return {
    definition: {
      type: "function",
      function: {
        name: "fill_account_draft",
        description:
          "Type a pending draft password into one observed password field on its site. Use this to finish signup or sign in after resuming. Type the username yourself from the draft metadata. The password is never returned and the draft stays pending.",
        parameters: {
          type: "object",
          properties: {
            ref: { type: "string" },
            credentialId: { type: "string" },
          },
          required: ["ref", "credentialId"],
          additionalProperties: false,
        },
      },
    },
    failureKind: "browser",
    describeError: () =>
      "The vault could not fill the pending signup password. Inspect the page and draft metadata.",
    execute: async (raw) => {
      const parsed = z
        .object({ ref: z.string(), credentialId: z.string() })
        .strict()
        .safeParse(parseToolArguments(raw));
      if (!parsed.success)
        return {
          kind: "ok",
          status: "failed",
          content: `fill_account_draft contract: ${parsed.error.message}`,
        };
      const filled = await hands.fillAccountDraft?.(
        parsed.data.ref,
        parsed.data.credentialId,
      );
      return {
        kind: "ok",
        status: filled ? "done" : "failed",
        content: `${filled ? "The vault filled the pending signup password." : "That draft or password field is unavailable on this page. Inspect the page and draft metadata."}\n${await refreshPage()}`,
      };
    },
  };
}

function createAccountDraftTool(
  hands: ApplyPageHands,
  refreshPage: RefreshPage,
): AgentLoopTool {
  return {
    definition: {
      type: "function",
      function: {
        name: "generate_account_login",
        description:
          "For a new password account, have the vault draft a strong password and type it into every observed password/confirm field you name. Supply the username and passwordRefs. The result contains the draft credentialId and metadata, never the password. A retry for the same site and username reuses the encrypted draft even after restart. Check the returned page for validation or changed fields. After signup, use the site's response to resolve_account_login.",
        parameters: {
          type: "object",
          properties: {
            username: { type: "string" },
            passwordRefs: {
              type: "array",
              items: { type: "string" },
              minItems: 1,
            },
          },
          required: ["username", "passwordRefs"],
          ...{ additionalProperties: false },
        },
      },
    },
    failureKind: "browser",
    describeError: () =>
      "The vault could not generate or fill the account login; retry the vault tool or report the error.",
    execute: async (raw) => {
      const parsed = z
        .object({
          username: z.string(),
          passwordRefs: z.array(z.string()).min(1),
        })
        .strict()
        .safeParse(parseToolArguments(raw));
      if (!parsed.success)
        return {
          kind: "ok",
          status: "failed",
          content:
            "generate_account_login needs username and a nonempty passwordRefs list; it never accepts a password value.",
        };
      if (!hands.generateAccountCredential)
        return {
          kind: "ok",
          status: "failed",
          content:
            "This browser has no vault account-generation implementation. This is an app error, not a missing personal fact.",
        };
      const { ok, credentialId, origin, username, message } =
        await hands.generateAccountCredential(parsed.data);
      return {
        kind: "ok",
        status: ok ? "done" : "failed",
        content: JSON.stringify({
          ok,
          credentialId,
          origin,
          username,
          message,
          page: await refreshPage(),
        }),
        progress: ok,
      };
    },
  };
}

function resolveAccountDraftTool(hands: ApplyPageHands): AgentLoopTool {
  return {
    definition: {
      type: "function",
      function: {
        name: "resolve_account_login",
        description:
          "Resolve your generated draft by credentialId. Use accepted after you observe that the site accepted this new password login, including required verification. The vault then saves it for later runs. Use discarded when the site rejected signup and you are dropping the draft. Saved or imported logins cannot be discarded with this tool.",
        parameters: {
          type: "object",
          properties: {
            credentialId: { type: "string" },
            outcome: { type: "string", enum: ["accepted", "discarded"] },
          },
          required: ["credentialId", "outcome"],
          additionalProperties: false,
        },
      },
    },
    failureKind: "browser",
    describeError: () =>
      "The vault could not resolve the draft login. Retry the vault tool or report the error.",
    execute: async (raw) => {
      const parsed = z
        .object({
          credentialId: z.string(),
          outcome: z.enum(["accepted", "discarded"]),
        })
        .strict()
        .safeParse(parseToolArguments(raw));
      if (!parsed.success)
        return {
          kind: "ok",
          status: "failed",
          content: `resolve_account_login contract: ${parsed.error.message}`,
        };
      const resolved = await hands.resolveAccountCredential?.(parsed.data);
      return {
        kind: "ok",
        status: resolved ? "done" : "failed",
        content: !hands.resolveAccountCredential
          ? "This browser has no vault draft resolution implementation."
          : !resolved
            ? "That draft is unavailable in this task's tabs. Saved logins were not changed."
            : parsed.data.outcome === "accepted"
              ? "The vault saved the accepted login. Use list_saved_logins to find its saved ID."
              : "The vault discarded the draft login.",
      };
    },
  };
}
