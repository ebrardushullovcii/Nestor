import { mutationResponseSaysError } from "../../requests/mutation-response";

/** The shared response inspection also sees errors in unrelated mutations. */
export function refusesAttachment(
  body: unknown,
  name: string,
  depth = 0,
): boolean {
  if (depth > 8) return false;
  if (typeof body === "string")
    return (
      (body.toLowerCase().includes(name) ||
        /\b(?:file upload|upload|attachment|resume|file type|file size|invalid file|unsupported file|file too large|file exceeds)\b/iu.test(
          body,
        )) &&
      mutationResponseSaysError(body)
    );
  if (!body || typeof body !== "object") return false;
  return Object.entries(body as Record<string, unknown>).some(
    ([key, value]) => {
      const uploadField =
        /^(?:upload|uploaded|file|attachment|resume)(?:status|error|errors|errorCode|errorMessage|Result)?$/iu.test(
          key.replace(/[-_]/gu, ""),
        );
      return (
        (uploadField && mutationResponseSaysError({ [key]: value })) ||
        refusesAttachment(value, name, depth + 1)
      );
    },
  );
}

const ATTACHMENT_MENTION_RE =
  /\b(?:file\s*upload|upload(?:ed|ing)?|attachment|resume|curriculum\s+vitae|\bcv\b|file\s*type|file\s*size|invalid\s+(?:file|document)|unsupported\s+(?:file|document)|(?:file|document)\s+(?:too\s+large|exceeds|rejected|corrupt|invalid|failed)|virus|malware|infected|mime\s*type|extension|\.pdf|\.docx?)\b/iu;

const ATTACHMENT_KEY_TOKEN_RE =
  /^(?:upload|uploads|uploaded|uploading|file|files|filename|filesize|filetype|attachment|attachments|resume|resumes|cv)$/iu;

function keyMentionsAttachment(key: string): boolean {
  const tokens = key
    .replace(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .split(/[^a-zA-Z0-9]+/u)
    .filter(Boolean);
  return tokens.some((token) => ATTACHMENT_KEY_TOKEN_RE.test(token));
}

function bodyMentionsAttachment(
  body: unknown,
  name: string,
  depth = 0,
): boolean {
  if (depth > 8 || body === null || body === undefined) return false;
  if (typeof body === "string") {
    return (
      (name.length > 0 && body.toLowerCase().includes(name)) ||
      ATTACHMENT_MENTION_RE.test(body)
    );
  }
  if (typeof body !== "object") return false;
  return Object.entries(body as Record<string, unknown>).some(
    ([key, value]) =>
      keyMentionsAttachment(key) ||
      bodyMentionsAttachment(value, name, depth + 1),
  );
}

/**
 * True when a non-carrier HTTP error body is a readable non-attachment form
 * refusal (e.g. an emailed security-code / verification prompt, anti-bot check,
 * or ordinary form-field validation error on a later wizard step such as phone,
 * address, or required answer fields) rather than an attachment refusal.
 * Never matches empty/unreadable bodies or any body that mentions/refuses an
 * attachment, file, upload, or resume.
 */
export function isNonAttachmentFormRefusal(
  body: unknown,
  name: string,
  depth = 0,
): boolean {
  if (depth > 8 || body === null || body === undefined) return false;
  if (refusesAttachment(body, name) || bodyMentionsAttachment(body, name)) {
    return false;
  }
  if (typeof body === "string") {
    const trimmed = body.trim();
    if (!trimmed) return false;
    return /\b(?:security code|verification code|emailed code|email verification|enter the code|check your email|one[- ]time (?:code|passcode)|verify your email|confirm your email|verification required|invalid (?:security |verification )?code|captcha|turnstile|validation|required field|field is required|invalid phone|phone number|postal code|zip code|country code|invalid value|must be selected|please enter|please select|please provide|cannot be blank)\b/iu.test(
      trimmed,
    );
  }
  if (typeof body !== "object") return false;
  return Object.entries(body as Record<string, unknown>).some(
    ([key, value]) =>
      /(?:security|verification|email|otp|captcha|turnstile).*code|security_code|verification_code|email_verification|validationerrors?|fielderrors?|invalidfields?|phone|address|country|postal|required/iu.test(
        key,
      ) || isNonAttachmentFormRefusal(value, name, depth + 1),
  );
}
