const OURS = "That didn’t work. Try again.";
const NAMES = [
  "TypeError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "ZodError",
  "$ZodError",
];

function technical(error: Error) {
  const code = "code" in error ? String(error.code) : "";
  return (
    NAMES.includes(error.name) || /^(?:E[A-Z]{3,}|ERR_|SQLITE)/u.test(code)
  );
}

/** A bare status is all some providers send. Their own words are kept. */
function bareStatus(message: string) {
  const status = Number(
    /^(?:Model request failed with status|Provider returned HTTP) (\d{3})\.?$/u.exec(
      message,
    )?.[1],
  );
  if (!status) return null;
  if (status === 401 || status === 403)
    return "Your AI provider refused the key. Check it under AI model in settings.";
  if (status === 429)
    return "Your AI provider is limiting requests. Wait a moment, then try again.";
  return "Your AI provider isn’t answering. Try again, or choose another model.";
}

const offline = (error: Error) => /^fetch failed$/iu.test(error.message);

/** Why something failed, for the person. Codes and our own mistakes go to the error log instead. */
export function plainFailure(reason: unknown): string {
  const error = reason instanceof Error ? reason : new Error(String(reason));
  const status = offline(error)
    ? "Couldn’t reach your AI provider. Check your internet connection."
    : bareStatus(error.message);
  if (!status && !technical(error)) return error.message || OURS;
  console.error("[Live Assistant]", error);
  return status ?? OURS;
}
