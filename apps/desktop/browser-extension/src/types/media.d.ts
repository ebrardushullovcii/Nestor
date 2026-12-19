// Chromium's insertable streams, which the DOM library does not describe yet.

declare class MediaStreamTrackProcessor<Chunk extends VideoFrame | AudioData> {
  constructor(init: { track: MediaStreamTrack; maxBufferSize?: number })
  readonly readable: ReadableStream<Chunk>
}
