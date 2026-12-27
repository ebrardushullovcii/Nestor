import {
  LIVE_ASSISTANT_CHANNELS as CHANNEL,
  type DesktopLiveAssistantBridge,
  type LiveApplicationPacket,
} from "@nestor/contracts";

export type Listener = (event: unknown, payload: unknown) => void;

export interface LiveIpc {
  invoke: (channel: string, ...args: unknown[]) => Promise<unknown>;
  on: (channel: string, listener: Listener) => void;
  removeListener: (channel: string, listener: Listener) => void;
}

/** Electron prefixes every refusal with the channel; people see the reason. */
export function plainError(reason: unknown) {
  const message = reason instanceof Error ? reason.message : String(reason);
  return new Error(
    message.replace(
      /^Error invoking remote method '[^']+': (?:[A-Za-z]*Error: )?/u,
      "",
    ),
  );
}

function listenForFinish(
  ipc: LiveIpc,
  listener: (id: string) => Promise<void>,
) {
  const finish: Listener = (_event, id) => {
    if (typeof id !== "string") return;
    void listener(id)
      .finally(() => ipc.invoke(CHANNEL.finishCapture, id))
      .catch(() => undefined);
  };
  ipc.on(CHANNEL.finishCapture, finish);
  return () => ipc.removeListener(CHANNEL.finishCapture, finish);
}

/** The call's sound: testing it, recording it, and saying when it stops. */
export function soundBridge(
  ipc: LiveIpc,
  call: <T>(channel: string, input?: unknown) => Promise<T>,
): Pick<
  DesktopLiveAssistantBridge,
  | "cancelAudioTest"
  | "testAudio"
  | "listAudioApplications"
  | "captureApplication"
  | "sendAudio"
  | "reportSound"
  | "retrySound"
  | "refreshPrivacy"
  | "openPrivacy"
  | "onFinishCapture"
> {
  return {
    cancelAudioTest: () => call(CHANNEL.cancelAudioTest),
    testAudio: (input) => call(CHANNEL.testAudio, input),
    listAudioApplications: () => call(CHANNEL.listAudioApplications),
    captureApplication(input, listener) {
      const { token } = input;
      const receive: Listener = (_event, value) => {
        const packet = value as LiveApplicationPacket;
        if (packet.token === token) listener(packet);
      };
      ipc.on(CHANNEL.captureApplication, receive);
      void call(CHANNEL.captureApplication, input).catch((reason: unknown) => {
        listener({
          token,
          error: plainError(reason).message,
        });
      });
      return () => {
        ipc.removeListener(CHANNEL.captureApplication, receive);
        void call(CHANNEL.stopApplication, token).catch(() => undefined);
      };
    },
    sendAudio: (input) => call(CHANNEL.sendAudio, input),
    reportSound: (input) => call(CHANNEL.reportSound, input),
    retrySound: (speaker) => call(CHANNEL.retrySound, speaker),
    refreshPrivacy: () => call(CHANNEL.refreshPrivacy),
    openPrivacy: (page) => call(CHANNEL.openPrivacy, page),
    onFinishCapture: (listener) => listenForFinish(ipc, listener),
  };
}
