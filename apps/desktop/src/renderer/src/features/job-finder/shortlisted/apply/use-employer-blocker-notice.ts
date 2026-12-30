const BLOCKER_DISMISSED_STORAGE_KEY = "nestor.shortlisted-blocker-dismissed-v1";

export function readDismissedBlockerKey(): string | null {
  try {
    return window.sessionStorage.getItem(BLOCKER_DISMISSED_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function writeDismissedBlockerKey(key: string | null): void {
  try {
    if (key === null) {
      window.sessionStorage.removeItem(BLOCKER_DISMISSED_STORAGE_KEY);
    } else {
      window.sessionStorage.setItem(BLOCKER_DISMISSED_STORAGE_KEY, key);
    }
  } catch {
    // Ignore storage errors in restricted environments.
  }
}
