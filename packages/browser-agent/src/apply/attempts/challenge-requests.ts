import { normalizeHost } from "./attempt-history";
import type { SubmissionActionRequest } from "@nestor/contracts";

export interface ClassifiedChallengeRequest {
  provider: string;
  kind: "verify" | "reload" | "payload" | "frame" | "check";
  label: string;
}

function matchesDomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

export function isDedicatedChallengeHost(host: string): boolean {
  return (
    matchesDomain(host, "recaptcha.net") ||
    matchesDomain(host, "hcaptcha.com") ||
    host === "challenges.cloudflare.com" ||
    matchesDomain(host, "arkoselabs.com") ||
    matchesDomain(host, "funcaptcha.com") ||
    matchesDomain(host, "captcha-delivery.com") ||
    matchesDomain(host, "geetest.com") ||
    matchesDomain(host, "awswaf.com") ||
    matchesDomain(host, "friendlycaptcha.com") ||
    matchesDomain(host, "friendlycaptcha.eu")
  );
}

/**
 * Classifies an already-observed browser network request from a verification
 * provider without blocking or modifying any request.
 */
export function classifyChallengeRequest(
  request: SubmissionActionRequest,
): ClassifiedChallengeRequest | null {
  const host = normalizeHost(request.host);
  const path = request.path.toLowerCase();
  const method = request.method.toUpperCase();
  if (!host) return null;

  if (
    (host === "google.com" ||
      host === "www.google.com" ||
      host === "recaptcha.net" ||
      host === "www.recaptcha.net") &&
    path.startsWith("/recaptcha/")
  ) {
    if (path.includes("/userverify")) {
      return {
        provider: "reCAPTCHA",
        kind: "verify",
        label: "reCAPTCHA userverify",
      };
    }
    if (path.includes("/reload")) {
      return {
        provider: "reCAPTCHA",
        kind: "reload",
        label: "reCAPTCHA reload",
      };
    }
    if (path.includes("/payload")) {
      return {
        provider: "reCAPTCHA",
        kind: "payload",
        label: "reCAPTCHA payload",
      };
    }
    if (path.includes("/replaceimage")) {
      return {
        provider: "reCAPTCHA",
        kind: "check",
        label: "reCAPTCHA tile-replace",
      };
    }
    if (path.includes("/bframe") || path.includes("/anchor")) {
      return {
        provider: "reCAPTCHA",
        kind: "frame",
        label: "reCAPTCHA frame",
      };
    }
    if (method === "POST") {
      return {
        provider: "reCAPTCHA",
        kind: "check",
        label: "reCAPTCHA check",
      };
    }
    return null;
  }

  if (matchesDomain(host, "hcaptcha.com")) {
    if (path.includes("/checkcaptcha")) {
      return {
        provider: "hCaptcha",
        kind: "verify",
        label: "hCaptcha checkcaptcha",
      };
    }
    if (path.includes("/getcaptcha")) {
      return {
        provider: "hCaptcha",
        kind: "reload",
        label: "hCaptcha getcaptcha",
      };
    }
    if (method === "POST") {
      return {
        provider: "hCaptcha",
        kind: "check",
        label: "hCaptcha check",
      };
    }
    return null;
  }

  if (
    (host === "challenges.cloudflare.com" &&
      (path.startsWith("/turnstile/") ||
        path.startsWith("/cdn-cgi/challenge-platform/"))) ||
    path.startsWith("/cdn-cgi/challenge-platform/")
  ) {
    if (path.endsWith(".js") && method === "GET") return null;
    return {
      provider: "Cloudflare",
      kind: "check",
      label: "Cloudflare challenge",
    };
  }

  if (
    matchesDomain(host, "arkoselabs.com") ||
    matchesDomain(host, "funcaptcha.com")
  ) {
    if (path.includes("/verify") || path.includes("/fc/ca")) {
      return {
        provider: "Arkose",
        kind: "verify",
        label: "Arkose verify",
      };
    }
    if (method === "POST") {
      return {
        provider: "Arkose",
        kind: "check",
        label: "Arkose challenge",
      };
    }
    return null;
  }

  if (matchesDomain(host, "captcha-delivery.com")) {
    if (path.includes("/check")) {
      return {
        provider: "DataDome",
        kind: "verify",
        label: "DataDome check",
      };
    }
    if (path.includes("/captcha")) {
      return {
        provider: "DataDome",
        kind: "reload",
        label: "DataDome captcha",
      };
    }
    return {
      provider: "DataDome",
      kind: "check",
      label: "DataDome challenge",
    };
  }

  if (matchesDomain(host, "geetest.com")) {
    if (path.includes("/verify") || path.includes("/ajax")) {
      return {
        provider: "GeeTest",
        kind: "verify",
        label: "GeeTest verify",
      };
    }
    if (path.includes("/get") || path.includes("/refresh")) {
      return {
        provider: "GeeTest",
        kind: "reload",
        label: "GeeTest reload",
      };
    }
    return null;
  }

  if (
    matchesDomain(host, "awswaf.com") &&
    (path.includes("/captcha") ||
      path.includes("/verify") ||
      path.includes("/problem"))
  ) {
    return {
      provider: "AWS WAF",
      kind: path.includes("/verify")
        ? "verify"
        : path.includes("/problem")
          ? "reload"
          : "check",
      label: path.includes("/verify")
        ? "AWS WAF verify"
        : path.includes("/problem")
          ? "AWS WAF problem"
          : "AWS WAF captcha",
    };
  }

  if (
    matchesDomain(host, "friendlycaptcha.com") ||
    matchesDomain(host, "friendlycaptcha.eu")
  ) {
    return {
      provider: "Friendly Captcha",
      kind: "check",
      label: "Friendly Captcha check",
    };
  }

  return null;
}

export function describeObservedRequests(
  requests: readonly SubmissionActionRequest[],
): {
  classified: Array<{
    req: SubmissionActionRequest;
    info: ClassifiedChallengeRequest;
  }>;
  hasVerify: boolean;
  hasPuzzleLoad: boolean;
  summary: string;
} {
  const classified: Array<{
    req: SubmissionActionRequest;
    info: ClassifiedChallengeRequest;
  }> = [];
  for (const req of requests) {
    const info = classifyChallengeRequest(req);
    if (info) classified.push({ req, info });
  }
  const hasVerify = classified.some((entry) => entry.info.kind === "verify");
  const hasPuzzleLoad = classified.some(
    (entry) => entry.info.kind === "reload" || entry.info.kind === "payload",
  );
  const parts: string[] = [];
  for (const { req, info } of classified) {
    const status = req.failure
      ? `failed: ${req.failure}`
      : req.status !== null
        ? `${req.status}`
        : "pending";
    const part = `${info.label} (${status})`;
    if (!parts.includes(part)) parts.push(part);
  }
  return {
    classified,
    hasVerify,
    hasPuzzleLoad,
    summary: parts.slice(0, 4).join(", "),
  };
}
