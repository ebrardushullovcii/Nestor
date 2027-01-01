import { type LiveTurn, type SessionHostContext } from "../session-state/session-host-state";
import { AssistantToolError, type AssistantTurnSession } from "./tool-kit";

export function turnBrowserTools(
  this: Pick<
    SessionHostContext,
    | "releaseLease"
    | "isTabTakenBack"
    | "ports"
    | "resolveHostPorts"
    | "service"
    | "log"
    | "repository"
    | "now"
    | "recordTabTakenBack"
  >,
  live: LiveTurn,
  conversationId: string,
  getSession: () => AssistantTurnSession,
): Pick<AssistantTurnSession, "releaseBrowserLease" | "browserLease"> {
  return {
    releaseBrowserLease: async () => {
      delete live.focusedApplicationResultId;
      await this.releaseLease(live, "Reviewing your send instruction");
    },
    browserLease: async (options) => {
      const session = getSession();
      const { applicationResultId, tabId } = targetForBrowserLease(
        live,
        options,
      );
      if (
        canReuseBrowserLease(live.lease, {
          options,
          applicationResultId,
        })
      )
        return live.lease!;
      // A tab the person took back stays theirs until they send a new
      // message; neither this turn nor its continuations lease it again
      // (ADR 0038).
      const takenBack =
        (live.lease?.revoked.aborted === true &&
          /took this tab back/iu.test(
            String(live.lease.revoked.reason ?? ""),
          )) ||
        this.isTabTakenBack(conversationId, tabId, live.sourceMessage?.id);
      if (takenBack) {
        throw new AssistantToolError(
          "refused",
          "You took this tab back. Stop using the browser for this request. Begin your reply with: You took this tab back, so I stopped there. Then report only what you finished; they can ask again in a new message.",
        );
      }
      if (!this.ports.browser) {
        throw new AssistantToolError(
          "refused",
          "The browser is not available here.",
        );
      }
      await this.releaseLease(live, "Switching browser tabs");
      session.assertCurrent();
      const lease = await this.ports.browser.lease({
        tabId,
        ...(applicationResultId ? { applicationResultId } : {}),
        // The edit already happened; its tracker note is best-effort, so a
        // job with no tracker row yet does not turn the edit into an error.
        onApplicationChange: async (recordId, field) => {
          try {
            const application = await this.ports.readCommand(
              "get_application_details",
              { id: Number(recordId) },
            );
            const resolvedPorts = await this.resolveHostPorts();
            const command = resolvedPorts.commands?.find(
              (command) => command.name === "add_event",
            );
            if (application && command)
              await command.execute(
                {
                  jobId: application.application.jobId,
                  kind: "note",
                  title: "Prepared form edited",
                  body: `Assistant changed ${field.slice(0, 160)} in the prepared form. Nothing was sent.`,
                },
                { service: this.service, ports: resolvedPorts, session },
              );
          } catch (error) {
            this.log("Could not note a prepared-form edit", error);
          }
          this.ports.publishWorkspaceUpdate();
        },
        conversationId,
        turnId: live.turn.id,
        signal: session.signal,
        openUrl: options?.openUrl ?? null,
      });
      try {
        session.assertCurrent();
      } catch (error) {
        await lease.release("The turn stopped");
        throw error;
      }
      live.lease = lease;
      live.focusedApplicationResultId = lease.applicationResultId;
      await this.repository.upsertLease({
        id: lease.leaseId,
        conversationId,
        turnId: live.turn.id,
        tabId: lease.tabId,
        generation: live.generation,
        documentUrl: lease.currentUrl().slice(0, 2000),
        childTabIds: [],
        status: "active",
        revokedReason: null,
        createdAt: this.now(),
      });
      lease.revoked.addEventListener(
        "abort",
        () => {
          // Only the person's own click or key counts as taking it back.
          if (/took this tab back/iu.test(String(lease.revoked.reason ?? ""))) {
            this.recordTabTakenBack(
              conversationId,
              lease.tabId,
              live.sourceMessage?.id ?? null,
            );
          }
          void this.repository.upsertLease({
            id: lease.leaseId,
            conversationId,
            turnId: live.turn.id,
            tabId: lease.tabId,
            generation: live.generation,
            documentUrl: lease.currentUrl().slice(0, 2000),
            childTabIds: lease.childTabIds().slice(0, 8),
            status: "revoked",
            revokedReason: String(lease.revoked.reason ?? "revoked").slice(
              0,
              400,
            ),
            createdAt: this.now(),
          });
        },
        { once: true },
      );
      return lease;
    },
  };
}

type BrowserLeaseOptions = Parameters<AssistantTurnSession["browserLease"]>[0];
function targetForBrowserLease(live: LiveTurn, options: BrowserLeaseOptions) {
  const applicationResultId = options?.newTab
    ? undefined
    : (options?.applicationResultId ?? live.focusedApplicationResultId);
  const tabId = options?.newTab
    ? null
    : (options?.tabId ?? live.sourceMessage?.context?.browser?.tabId ?? null);

  return { applicationResultId, tabId };
}
function canReuseBrowserLease(
  lease: LiveTurn["lease"],
  {
    options,
    applicationResultId,
  }: Omit<ReturnType<typeof targetForBrowserLease>, "tabId"> & {
    options: BrowserLeaseOptions;
  },
): boolean | null {
  return (
    lease &&
    !lease.revoked.aborted &&
    !options?.newTab &&
    (!options?.tabId || lease.tabId === options.tabId) &&
    (!applicationResultId || lease.applicationResultId === applicationResultId)
  );
}
