import { readVisibleVerificationInputs } from "@nestor/browser-runtime/apply-page";
import { isVerificationCodeControl } from "@nestor/contracts";
import { isVerificationMailboxUrl } from "@nestor/core/run-trace";
import type { WebContents } from "electron";

const READ_VERIFICATION_INPUTS = `(${readVisibleVerificationInputs.toString()})()`;

export async function snapshotIsPrivate(contents: WebContents) {
  return (
    isVerificationMailboxUrl(contents.getURL()) ||
    (
      await Promise.all(
        contents.mainFrame.framesInSubtree.map(async (frame) => {
          if (isVerificationMailboxUrl(frame.url)) return true;
          const inputs = (await frame.executeJavaScript(
            READ_VERIFICATION_INPUTS,
          )) as ReturnType<typeof readVisibleVerificationInputs>;
          return inputs.some(isVerificationCodeControl);
        }),
      )
    ).some(Boolean)
  );
}
