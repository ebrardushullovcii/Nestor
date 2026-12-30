import {
  AssistantJobViewSchema,
  AssistantNeedsViewSchema,
  AssistantTrackerViewSchema,
  matchesAssistantListView,
  matchesJobFinderNavigationSearch,
  type AssistantNavigationDisplay,
} from "@nestor/contracts";

function shownElements(selector: string): Element[] {
  return [...document.querySelectorAll(selector)].filter(
    (element) =>
      !element.closest(
        '[data-kept-route="hidden"], [hidden], [aria-hidden="true"]',
      ),
  );
}

function renderedPane(element: Element | null): boolean {
  if (!(element instanceof HTMLElement)) return false;
  for (
    let node: HTMLElement | null = element;
    node;
    node = node.parentElement
  ) {
    const style = getComputedStyle(node);
    if (
      node.hidden ||
      style.display === "none" ||
      style.visibility === "hidden" ||
      style.contentVisibility === "hidden"
    )
      return false;
  }
  return true;
}

function parseRouteUrl(value: string): URL | null {
  try {
    return new URL(value, "https://nestor.local");
  } catch {
    return null;
  }
}

/** Read the same labels as the list's keyboard controls, after navigation. */
function displayedJobRows() {
  return shownElements("main [data-list-row-id]")
    .filter((row) => !row.closest("[inert]"))
    .flatMap((row) => {
      const jobId = Number(row.getAttribute("data-list-row-id"));
      const label = row
        .querySelector("[aria-controls][aria-label]")
        ?.getAttribute("aria-label")
        ?.trim();
      return Number.isSafeInteger(jobId) && jobId > 0 && label
        ? [{ jobId, label: label.slice(0, 300) }]
        : [];
    })
    .slice(0, 6);
}

/** A route request is complete only after its content is mounted and uncovered. */
export async function waitForDisplayedDestination(
  route: string,
  readRoute: () => string,
  timeoutMs = 2_000,
): Promise<AssistantNavigationDisplay> {
  const expected = parseRouteUrl(route);
  if (!expected) {
    return {
      displayedRoute: readRoute(),
      section: null,
      overlay: "none",
      status: "blocked",
      reason: "The requested page address could not be read.",
    };
  }
  const deadline = Date.now() + timeoutMs;
  let display: AssistantNavigationDisplay = {
    displayedRoute: readRoute(),
    section: null,
    overlay: "none",
    status: "blocked",
    reason: "The requested page has not been displayed.",
  };
  do {
    const rawActual = readRoute();
    const actual = parseRouteUrl(rawActual);
    if (!actual) {
      display = {
        displayedRoute: rawActual,
        section: null,
        overlay: "none",
        status: "blocked",
        reason: "The displayed page address could not be read.",
      };
      if (Date.now() >= deadline) break;
      await new Promise((resolve) => setTimeout(resolve, 40));
      continue;
    }

    const page = readPageSection(actual);
    let overlay = readPageOverlay(expected);
    try {
      const browser = await window.nestor?.browser?.getState();
      if (
        browser &&
        browser.phase !== "closed" &&
        browser.presentation !== "minimized"
      )
        overlay = "browser";
    } catch {
      return {
        ...display,
        reason: "The browser overlay could not be checked.",
      };
    }

    const destination = readDestination(expected, actual, page);
    const view = readListView(expected);
    display = {
      displayedRoute: `${actual.pathname}${actual.search}${actual.hash}`,
      section: page.section,
      overlay,
      status: "blocked",
      reason: blockedReason(overlay, view),
    };
    if (destination && view.viewDisplayed && overlay === "none") {
      const rows = displayedJobRows();
      return {
        ...display,
        status: "displayed",
        reason: null,
        ...(rows.length ? { rowPreview: rows } : {}),
      };
    }
    if (overlay === "dialog") return display;
    await new Promise((resolve) => setTimeout(resolve, 40));
  } while (Date.now() < deadline);
  return display;
}

function readPageSection(actual: URL) {
  const panel = shownElements('[role="tabpanel"][aria-labelledby]')[0];
  const profileSection =
    panel?.getAttribute("aria-labelledby")?.replace(/-tab$/u, "") ?? null;
  const settingsActiveControl = shownElements(
    'nav[aria-label="Settings sections"] [aria-current="location"]',
  )[0];
  const section =
    actual.pathname === "/job-finder/profile"
      ? profileSection
      : actual.pathname === "/job-finder/settings"
        ? (settingsActiveControl?.getAttribute("data-settings-pane") ??
          settingsActiveControl?.getAttribute("href")?.slice(1) ??
          null)
        : null;

  return { panel, section };
}
function readPageOverlay(expected: URL): AssistantNavigationDisplay["overlay"] {
  const dialog = shownElements("[role]").find(
    (element) =>
      ["dialog", "alertdialog"].includes(element.getAttribute("role") ?? "") &&
      !element.closest('[aria-hidden="true"], [hidden]') &&
      !(
        expected.pathname === "/job-finder/settings" &&
        element.hasAttribute("data-settings-modal")
      ),
  );
  const chat =
    shownElements(
      '[data-assistant-narrow-switch] button[aria-pressed="true"]',
    )[0]?.textContent === "Chat";
  return dialog ? "dialog" : chat ? "chat" : "none";
}
function readDestination(
  expected: URL,
  actual: URL,
  { panel, section }: ReturnType<typeof readPageSection>,
) {
  const matches =
    actual.pathname === expected.pathname &&
    (!expected.hash || actual.hash === expected.hash) &&
    matchesJobFinderNavigationSearch(expected, actual);
  const expectedSection =
    expected.pathname === "/job-finder/settings"
      ? expected.hash.slice(1) || null
      : expected.searchParams.get("section");
  const contentMounted =
    expected.pathname === "/job-finder/settings"
      ? shownElements("[data-settings-modal]").length > 0
      : expected.pathname.includes("/resume")
        ? shownElements("[data-resume-studio-content-area]").length > 0
        : expected.pathname === "/job-finder/profile"
          ? Boolean(panel)
          : expected.pathname === "/job-finder/applications"
            ? shownElements("main h1, [role=main] h1").some(
                (heading) => heading.textContent?.trim() === "Applications",
              )
            : Boolean(
                shownElements(
                  "main h1, main h2, [role=main] h1, [role=main] h2",
                )[0],
              );
  const settingsSectionMatches =
    expected.pathname === "/job-finder/settings" &&
    Boolean(expectedSection) &&
    (section === expectedSection ||
      shownElements("[data-settings-modal] [id]").some(
        (element) => element.id === expectedSection,
      ));

  const jobId = expected.searchParams.get(
    expected.pathname === "/job-finder/discovery" ? "job" : "jobId",
  );
  const jobDisplayed = jobIsDisplayed(jobId);
  const resumeModeDisplayed = resumeModeIsDisplayed(expected, jobId);
  return Boolean(
    matches &&
    contentMounted &&
    jobDisplayed &&
    resumeModeDisplayed &&
    (!expectedSection || section === expectedSection || settingsSectionMatches),
  );
}

function jobIsDisplayed(jobId: string | null) {
  return (
    !jobId ||
    shownElements("main [data-job-detail-id]").some(
      (element) => element.getAttribute("data-job-detail-id") === jobId,
    )
  );
}
function resumeModeIsDisplayed(expected: URL, jobId: string | null) {
  const resumeMode = expected.searchParams.get("resumeMode");
  return (
    !resumeMode ||
    shownElements("main [data-resume-mode]").some(
      (element) =>
        element.getAttribute("data-resume-mode") === resumeMode &&
        (!jobId || element.getAttribute("data-job-detail-id") === jobId) &&
        renderedPane(
          element.querySelector(`[data-resume-pane="${resumeMode}"]`),
        ) &&
        !renderedPane(
          element.querySelector(
            `[data-resume-pane="${resumeMode === "edit" ? "read" : "edit"}"]`,
          ),
        ),
    )
  );
}

function readListView(expected: URL) {
  let viewDisplayed = true;
  let listPreferencesOnBoard = false;
  const trackerView = expected.pathname === "/job-finder/applications";
  const needsView = expected.pathname === "/job-finder/actions";
  const schema = needsView
    ? AssistantNeedsViewSchema
    : trackerView
      ? AssistantTrackerViewSchema
      : AssistantJobViewSchema;
  const view = expected.searchParams.get(
    needsView ? "needs" : trackerView ? "applications" : "jobs",
  );

  if (!view) return { view, needsView, viewDisplayed, listPreferencesOnBoard };
  try {
    const requested = schema.parse(JSON.parse(view));
    const stateAttribute = needsView
      ? "data-needs-list-state"
      : trackerView
        ? "data-application-list-state"
        : "data-job-list-state";
    const state = shownElements(`main [${stateAttribute}]`)[0]?.getAttribute(
      stateAttribute,
    );
    const displayed = schema.parse(JSON.parse(state ?? "null"));
    listPreferencesOnBoard =
      trackerView &&
      "layout" in displayed &&
      displayed.layout === "board" &&
      ("density" in requested || "columns" in requested);
    viewDisplayed =
      !listPreferencesOnBoard && matchesAssistantListView(displayed, requested);

    if (needsView)
      viewDisplayed &&= needsFocusDisplayed(
        AssistantNeedsViewSchema.parse(requested).focusId,
      );
  } catch {
    viewDisplayed = false;
  }
  return { view, needsView, viewDisplayed, listPreferencesOnBoard };
}

function needsFocusDisplayed(focusId: number | undefined) {
  return (
    focusId === undefined ||
    shownElements("main [data-needs-detail-id]").some(
      (element) =>
        element.getAttribute("data-needs-detail-id") === String(focusId),
    )
  );
}

function blockedReason(
  overlay: AssistantNavigationDisplay["overlay"],
  {
    listPreferencesOnBoard,
    needsView,
    view,
    viewDisplayed,
  }: ReturnType<typeof readListView>,
) {
  return overlay !== "none"
    ? "An overlay still covers the destination."
    : listPreferencesOnBoard
      ? "Density and columns apply to the Applications list. The board does not display them."
      : needsView &&
          view &&
          !viewDisplayed &&
          shownElements('main [data-needs-editing="true"]').length > 0
        ? "Needs you has unsaved answer text. Save it before changing its view."
        : "The requested page or section has not been displayed.";
}
