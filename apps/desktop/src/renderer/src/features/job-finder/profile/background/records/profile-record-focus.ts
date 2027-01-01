import { getJobFinderScrollBehavior } from "../../../shared/navigation/job-finder-scroll-behavior";

const recordPrefixes: Partial<Record<string, string>> = {
  experience: "experience-record",
  education: "education-record",
  certification: "certification-record",
  project: "project-record",
  link: "link-record",
  language: "language-record",
  proof_point: "proof-record",
};

export function profileRecordCardId(domain: string, recordId: string | null) {
  const prefix = recordPrefixes[domain];
  return prefix && recordId ? `${prefix}-${recordId}` : null;
}

export function openProfileDisclosures(target: HTMLElement) {
  // Saved evidence in Extras is inside a second disclosure.
  for (
    let details = target.closest("details");
    details;
    details = details.parentElement?.closest("details") ?? null
  ) {
    details.open = true;
  }
}

const editable =
  ':is(input, textarea, select, [role="checkbox"], [role="combobox"]):not([type="hidden"], :disabled, [aria-disabled="true"], [aria-hidden="true"], [readonly])';

function editableField(container: HTMLElement) {
  return container.matches(editable)
    ? container
    : container.querySelector<HTMLElement>(editable);
}

/**
 * A first-open card mounts its controls in response to the native toggle.
 * Resolve the field after that commit, never a Remove button or a sibling row.
 */
export function focusProfileRecord(
  record: HTMLDetailsElement,
  fieldId: string | null,
  behavior: ScrollBehavior = getJobFinderScrollBehavior(
    record.ownerDocument.defaultView,
  ),
) {
  openProfileDisclosures(record);
  const focusField = () => {
    const exact = fieldId ? record.ownerDocument.getElementById(fieldId) : null;
    const field = exact && record.contains(exact) ? editableField(exact) : null;
    const target = field ?? editableField(record);
    if (!target) return false;
    target.focus({ preventScroll: true });
    target.scrollIntoView?.({ behavior, block: "center" });
    return true;
  };
  if (focusField()) return;

  const previousFocus = record.ownerDocument.activeElement;
  const observer = new MutationObserver(() => {
    observer.disconnect();
    if (
      record.isConnected &&
      record.open &&
      record.ownerDocument.activeElement === previousFocus
    ) {
      focusField();
    }
  });
  observer.observe(record, { childList: true, subtree: true });
  return () => observer.disconnect();
}
