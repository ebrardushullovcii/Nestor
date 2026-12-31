import {
  type PersonSendWatch,
  isFormWrite,
  readPersonSendPress,
  installPersonSendObserver,
  isUnknownExtensionMethodError,
} from "./person-send-observer";
import type { Binding, CompanionState } from "./companion-state";
import { runExclusively } from "./exclusive";

export function readPersonSend(
  runtime: CompanionState,
  watch: PersonSendWatch,
) {
  if (watch.reading) {
    watch.again = true;
    return;
  }
  watch.reading = readPersonSendPress(watch.tab)
    .then((at) => {
      if (at && watch.pressedAt === null) watch.pressedAt = at;
    })
    .catch(() => undefined)
    .finally(() => {
      watch.reading = null;
      if (watch.again) {
        watch.again = false;
        if (watch.pressedAt === null) readPersonSend(runtime, watch);
      }
    });
}

export function stopPersonSendWatch(runtime: CompanionState, binding: Binding) {
  const watch = binding.personSends;
  if (!watch?.extWatching) return;
  watch.extWatching = false;
  void runtime.transport
    .watchPersonSend?.(binding.browserId, watch.tab.id, false)
    .catch(() => undefined);
}

/** Start (or restart) watching for the person's own send on a held page. */
export function watchPersonSends(
  runtime: CompanionState,
  binding: Binding,
  alreadyExclusive = false,
): Promise<void> {
  if (binding.controller.signal.aborted) return Promise.resolve();
  const tab = binding.page.active;
  let watch = binding.personSends;
  if (!watch || watch.tab !== tab) {
    watch?.off();
    const next: PersonSendWatch = {
      tab,
      off: () => undefined,
      pressedAt: null,
      pressedOrigin: null,
      reported: null,
      reading: null,
      again: false,
      extWatching: false,
      sessions: new Set(),
    };
    const offCdp = runtime.transport.onCdpEvent(
      binding.browserId,
      tab.id,
      (event) => {
        if (event.tabId !== tab.id) return;
        if (event.method === "Target.detachedFromTarget") {
          const detachedSession =
            typeof event.params.sessionId === "string"
              ? event.params.sessionId
              : "";
          if (detachedSession) next.sessions.delete(detachedSession);
          return;
        }
        if (event.method === "Target.attachedToTarget") {
          const info = event.params.targetInfo as
            | { type?: unknown }
            | undefined;
          const attachedSession =
            typeof event.params.sessionId === "string"
              ? event.params.sessionId
              : "";
          if (
            info?.type === "iframe" &&
            attachedSession &&
            binding.person &&
            !binding.working &&
            next.pressedAt === null &&
            !next.sessions.has(attachedSession)
          ) {
            void runExclusively(runtime, binding.key, async () => {
              if (
                !binding.person ||
                binding.working ||
                binding.personSends !== next ||
                next.pressedAt !== null ||
                next.sessions.has(attachedSession)
              )
                return;
              await installPersonSendObserver(next, attachedSession);
            }).catch(() => undefined);
          }
          return;
        }
        if (
          event.method !== "Network.requestWillBeSent" ||
          !binding.person ||
          binding.working ||
          next.pressedAt !== null ||
          !isFormWrite(event.params)
        )
          return;
        readPersonSend(runtime, next);
      },
    );
    const offExt =
      runtime.transport.onPersonSendPressed?.(
        binding.browserId,
        tab.id,
        (event) => {
          if (
            event.tabId !== tab.id ||
            !binding.person ||
            binding.working ||
            next.pressedAt !== null
          )
            return;
          next.pressedAt = new Date(event.pressedAt).toISOString();
          next.pressedOrigin =
            event.origin && /^https?:\/\//iu.test(event.origin)
              ? event.origin
              : null;
        },
      ) ?? (() => undefined);
    next.off = () => {
      offCdp();
      offExt();
      if (next.extWatching) {
        next.extWatching = false;
        void runtime.transport
          .watchPersonSend?.(binding.browserId, tab.id, false)
          .catch(() => undefined);
      }
    };
    binding.personSends = watch = next;
  }
  // A new hold: only a press from now on is the person's. Installing waits
  // for any run on this page to finish, never interleaving its reads.
  watch.pressedAt = null;
  watch.pressedOrigin = null;
  watch.reported = null;
  const installing = watch;
  installing.extWatching = false;
  let extWatch: Promise<void> = Promise.resolve();
  if (runtime.transport.watchPersonSend) {
    extWatch = runtime.transport
      .watchPersonSend(binding.browserId, tab.id, true)
      .then(
        () => {
          if (
            binding.person &&
            !binding.working &&
            !binding.controller.signal.aborted &&
            binding.personSends === installing
          ) {
            installing.extWatching = true;
            return;
          }
          installing.extWatching = false;
          void runtime.transport
            .watchPersonSend?.(binding.browserId, tab.id, false)
            .catch(() => undefined);
        },
        (error: unknown) => {
          installing.extWatching = false;
          const detail = error instanceof Error ? error.message : String(error);
          console.warn(
            `[CompanionBrowserRuntime] Failed to arm personSend.watch on browser ${binding.browserId} tab ${tab.id}: ${detail}`,
          );
          if (isUnknownExtensionMethodError(error)) {
            runtime.transport.reportExtensionMethodUnsupported?.(
              binding.browserId,
              "personSend.watch",
            );
          }
        },
      );
  }
  const cdpInstall = alreadyExclusive
    ? installPersonSendObserver(installing).catch(() => undefined)
    : runExclusively(runtime, binding.key, () =>
        installPersonSendObserver(installing),
      ).catch(() => undefined);
  return Promise.all([extWatch, cdpInstall]).then(() => undefined);
}

/** The person holds this page now; their own send on it is watched. */
export function holdForPerson(
  runtime: CompanionState,
  binding: Binding,
  alreadyExclusive = false,
): Promise<void> {
  const was = binding.person;
  binding.person = true;
  if (
    !was ||
    !binding.personSends ||
    binding.personSends.tab !== binding.page.active
  ) {
    return watchPersonSends(runtime, binding, alreadyExclusive);
  }
  return Promise.resolve();
}
