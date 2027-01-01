import type { BrowserState } from "../embedded-browser-state";
import { emit } from "../window/published-state";

export function setApplicationTabLabel(
  state: BrowserState,
  tabId: string,
  title: string,
  company: string,
  location = "",
  reference = tabId.slice(-6),
  restoredLabel?: string,
): void {
  const page = state.pageMap.get(tabId);
  if (!page || page.contents.isDestroyed()) return;
  const baseLabel =
    // The company leads, then the role ("Pebble Fernwheel · Senior
    // Software Engineer"): that is how the person names an application.
    // The place, then a short reference, are added only when two tabs
    // would otherwise read the same.
    restoredLabel?.slice(0, 280) ??
    [company.slice(0, 80), title.slice(0, 120)]
      .filter(Boolean)
      .join(" · ")
      .slice(0, 280);
  state.applicationTabLabels.set(tabId, {
    title: baseLabel,
    baseLabel,
    location: location.slice(0, 80),
    reference,
    url: page.contents.getURL(),
  });
  const matches = [...state.applicationTabLabels.values()].filter(
    (label) => label.baseLabel === baseLabel,
  );
  if (matches.length > 1)
    for (const [index, label] of matches.entries()) {
      const samePlace = matches.some(
        (other) =>
          other !== label && (other.location ?? "") === (label.location ?? ""),
      );
      const repeated = matches.some(
        (other) => other !== label && other.reference === label.reference,
      );
      const place = label.location ? ` · ${label.location}` : "";
      label.title = samePlace
        ? `${baseLabel}${place} · ${label.reference}${repeated ? `-${index + 1}` : ""}`
        : `${baseLabel}${place}`;
    }
  emit(state);
}
