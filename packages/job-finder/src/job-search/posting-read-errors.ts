import type {
  DiscoveryAccessBlockerReason,
  ResumeFailureAccessReason,
} from "@nestor/contracts";

/**
 * Live posting verification was blocked by a structured site access check
 * (`site_protection`, `auth_required`, or `manual_step_required`) reported on
 * `discovery.agentMetadata.accessBlockerReason`.
 */
export class PostingAccessBlockedError extends Error {
  override name = "PostingAccessBlockedError";
  readonly accessBlockerReason: DiscoveryAccessBlockerReason;

  constructor(
    accessBlockerReason: DiscoveryAccessBlockerReason,
    message: string,
  ) {
    super(message);
    this.accessBlockerReason = accessBlockerReason;
  }
}

/**
 * Live posting verification stopped because the AI account or model route
 * refused the call (propagated via `discovery.warning` from browser discovery).
 */
export class PostingAiAccessError extends Error {
  override name = "PostingAiAccessError";
  readonly accessReason?: ResumeFailureAccessReason | undefined;

  constructor(message: string, accessReason?: ResumeFailureAccessReason) {
    super(message);
    this.accessReason = accessReason;
  }
}
