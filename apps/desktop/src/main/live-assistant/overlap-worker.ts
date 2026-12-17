import {
  LiveOverlapJobSchema,
  LiveOverlapResultSchema,
} from "@nestor/contracts";
import { recoverOverlap } from "@nestor/os-integration";

// Keep ONNX allocation and speech decoding out of the live caption process.
process.parentPort.once("message", ({ data }) => {
  const job = LiveOverlapJobSchema.safeParse(data);
  if (!job.success) return process.parentPort.postMessage([]);
  const { folder, model, voices } = job.data;
  void recoverOverlap(folder, model, voices).then(
    (lines) =>
      process.parentPort.postMessage(
        LiveOverlapResultSchema.safeParse(lines).data ?? [],
      ),
    () => process.parentPort.postMessage([]),
  );
});
