/* global AudioContext, AudioWorkletNode, btoa */
export async function tabAudio(stream, send, fail) {
  // Chrome redirects the tab's sound while it is captured. Keep playback
  // at device quality even during pause, separately from the mono speech path.
  const playback = new AudioContext();
  const speech = new AudioContext({ sampleRate: 16000 });
  let node;
  function close() {
    node?.port.close();
    void speech.close();
    void playback.close();
  }
  try {
    playback.createMediaStreamSource(stream).connect(playback.destination);
    await speech.audioWorklet.addModule("pcm-worklet.mjs");
    node = new AudioWorkletNode(speech, "meeting-pcm", {
      channelCountMode: "explicit",
      channelCount: 1,
      numberOfOutputs: 0,
    });
    node.onprocessorerror = fail;
    node.port.onmessage = ({ data }) =>
      send({
        type: "audio",
        pcm: btoa(String.fromCharCode(...new Uint8Array(data.buffer))),
      });
    speech.createMediaStreamSource(stream).connect(node);
    await Promise.all([playback.resume(), speech.resume()]);
    return { close, pause: (paused) => node.port.postMessage(!paused) };
  } catch (e) {
    close();
    throw e;
  }
}
