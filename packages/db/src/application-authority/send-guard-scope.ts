import type { SendGuardState } from "../application-authority-repository-types";

export interface SendGuardCollectionScope {
  ids?: readonly string[];
  idempotencyKeys?: readonly string[];
  preflightIds?: readonly string[];
  jobIds?: readonly string[];
  status?: string;
}

/** Optional indexed narrowing for reads and targeted mutations. */
export interface SendGuardReadScope {
  id?: string;
  idempotencyKey?: string;
  preflightId?: string;
  jobId?: string;
  status?: string;
  collections?: Partial<Record<keyof SendGuardState, SendGuardCollectionScope>>;
}

export interface SendGuardStateStore {
  read(scope?: SendGuardReadScope): SendGuardState;
  mutate<T>(
    operation: (state: SendGuardState) => T,
    scope?: SendGuardReadScope,
  ): T;
}
