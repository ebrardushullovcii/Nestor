import {
  frameMessage,
  type FrameReply,
  type FrameRequest,
} from "./frame-image";

// Chrome delays encoding by up to a second in a page nobody sees, such as the
// offscreen document. It does not in a worker.
interface FrameJob {
  frame: VideoFrame;
  request: FrameRequest;
}
interface WorkerScope {
  postMessage(this: void, reply: FrameReply): void;
  onmessage: ((event: MessageEvent<FrameJob>) => void) | null;
}
const scope = globalThis as unknown as WorkerScope;

async function encode({ frame, request }: FrameJob): Promise<FrameReply> {
  try {
    const size = { width: frame.displayWidth, height: frame.displayHeight };
    return await frameMessage(frame, size, request);
  } catch {
    return { type: "failed", id: request.id };
  } finally {
    frame.close();
  }
}

scope.onmessage = ({ data }) => void encode(data).then(scope.postMessage);
