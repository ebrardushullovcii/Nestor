export interface TabAudio {
  close(): void;
  pause(paused: boolean): void;
}

export async function tabAudio(
  stream: MediaStream,
  send: (packet: { type: "audio"; pcm: string }) => void,
  fail: () => void,
): Promise<TabAudio> {
  // Chrome redirects the tab's sound while it is captured. Keep playback
  // at device quality even during pause, separately from the mono speech path.
  const playback = new AudioContext();
  const speech = new AudioContext({ sampleRate: 16000 });
  let node: AudioWorkletNode | undefined;
  function close() {
    node?.port.close();
    void speech.close();
    void playback.close();
  }
  try {
    playback.createMediaStreamSource(stream).connect(playback.destination);
    await speech.audioWorklet.addModule("pcm-worklet.js");
    const worklet = new AudioWorkletNode(speech, "meeting-pcm", {
      channelCountMode: "explicit",
      channelCount: 1,
      numberOfOutputs: 0,
    });
    node = worklet;
    worklet.onprocessorerror = fail;
    worklet.port.onmessage = ({ data }: MessageEvent<Int16Array>) =>
      send({
        type: "audio",
        pcm: btoa(String.fromCharCode(...new Uint8Array(data.buffer))),
      });
    speech.createMediaStreamSource(stream).connect(worklet);
    await Promise.all([playback.resume(), speech.resume()]);
    return { close, pause: (paused) => worklet.port.postMessage(!paused) };
  } catch (e) {
    close();
    throw e;
  }
}
