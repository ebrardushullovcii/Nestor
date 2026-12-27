import { useLiveValue } from "../state/live-store";

/** For what covers the chat box, which must show what is typed from the meeting. */
export function useCloseWhileTyping(open: boolean, close: () => void) {
  const typing = useLiveValue((view) => !!view.typing?.on);
  if (typing && open) close();
}
