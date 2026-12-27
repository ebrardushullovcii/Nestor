const DIDNT_WORK = "That didn’t work. Try again.";

/** Why a request failed, in words; a mistake of ours says nothing useful. */
export function failureText(reason: unknown, fallback = DIDNT_WORK) {
  if (reason instanceof TypeError || !(reason instanceof Error))
    return fallback;
  return reason.message || fallback;
}
