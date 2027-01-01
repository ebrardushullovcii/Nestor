import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import type { ResumeImportFieldCandidateSummary } from "@nestor/contracts";
import {
  focusProfileDeepLink,
  resetProfileSectionScroll,
} from "./editing/fields/profile-deep-link-focus";
import type { ProfileDeepLinkFocus } from "./editing/fields/profile-deep-link-focus";
import {
  focusProfileImportSuggestion,
  getImportSuggestionFormRecordId,
  getNeedsYouSuggestionPath,
  getProfileImportSuggestionDestination,
} from "./resume/suggestions/profile-import-suggestion-navigation";
import { getJobFinderScrollBehavior } from "../shared/navigation/job-finder-scroll-behavior";
import type { ProfileSection } from "./profile-screen-progress";

function parseProfileSection(value: string | null): ProfileSection | null {
  switch (value) {
    case "basics":
    case "experience":
    case "background":
    case "preferences":
    case "sources":
    case "files":
    case "answers":
      return value;
    default:
      return null;
  }
}

export type ProfileNavigation = ReturnType<typeof useProfileNavigationState>;

export function useProfileNavigationState() {
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const requestedSection = searchParams.get("section");
  const requestedFocus = searchParams.get("focus");
  const [resumeDetailsOpen, setResumeDetailsOpen] = useState(false);
  const [activeSection, setActiveSection] = useState<ProfileSection>(
    parseProfileSection(requestedSection) ?? "basics",
  );
  const pendingImportSuggestionRef =
    useRef<ResumeImportFieldCandidateSummary | null>(null);
  const [importSuggestionFocusRequest, setImportSuggestionFocusRequest] =
    useState(0);
  // A review item's edit action asked for this drafted record. Unsaved
  // imported suggestions are shown in their list only once asked for.
  const [suggestionFocusRecord, setSuggestionFocusRecord] = useState<{
    section: "experience" | "background";
    recordId: string;
    signal: string;
  } | null>(null);

  function handleReviewImportSuggestion(
    candidate: ResumeImportFieldCandidateSummary,
  ) {
    const { section } = getProfileImportSuggestionDestination(candidate);
    if (!section) {
      void getNeedsYouSuggestionPath(candidate).then((path) => navigate(path));
      return;
    }
    pendingImportSuggestionRef.current = candidate;
    setActiveSection(section);
    setImportSuggestionFocusRequest((current) => current + 1);
  }

  function handleSectionChange(section: ProfileSection) {
    setActiveSection(section);
    const nextSearchParams = new URLSearchParams(searchParams);
    nextSearchParams.set("section", section);
    nextSearchParams.delete("focus");
    setSearchParams(nextSearchParams, {
      replace: true,
      state: location.state as unknown,
    });
  }

  function editSuggestion(candidate: ResumeImportFieldCandidateSummary) {
    const recordId = getImportSuggestionFormRecordId(candidate);
    const section =
      candidate.target.section === "experience"
        ? "experience"
        : candidate.target.section === "education"
          ? "background"
          : null;
    if (recordId && section) {
      setSuggestionFocusRecord({
        section,
        recordId,
        signal: recordId + ":" + Date.now(),
      });
      // The drafted row mounts in this click's commit.
      window.requestAnimationFrame(() => {
        focusProfileImportSuggestion(candidate);
      });
      return;
    }
    focusProfileImportSuggestion(candidate);
  }
  return {
    activeSection,
    requestedFocus,
    requestedSection,
    pendingImportSuggestionRef,
    importSuggestionFocusRequest,
    setActiveSection,
    resumeDetailsOpen,
    setResumeDetailsOpen,
    suggestionFocusRecord,
    handleReviewImportSuggestion,
    handleSectionChange,
    requestedFileKind: searchParams.get("kind"),
    requestedSourceFilter: searchParams.get("show"),
    editSuggestion,
  };
}

export function useProfileNavigationEffects(navigation: ProfileNavigation) {
  const {
    activeSection,
    pendingImportSuggestionRef,
    importSuggestionFocusRequest,
    requestedSection,
    requestedFocus,
    setActiveSection,
  } = navigation;
  // A freshly mounted section already starts at the top; resetting it on
  // mount only forced a layout of the whole new screen.
  const scrolledSectionRef = useRef(activeSection);
  useEffect(() => {
    if (scrolledSectionRef.current === activeSection) return;
    scrolledSectionRef.current = activeSection;
    resetProfileSectionScroll();
  }, [activeSection]);

  useEffect(() => {
    const candidate = pendingImportSuggestionRef.current;
    if (!candidate) {
      return;
    }

    let focusFrame = 0;
    let attemptsRemaining = 12;
    const focusWhenReady = () => {
      const review = document.getElementById(
        `profile-import-review-${candidate.id}`,
      );
      if (review) {
        review.scrollIntoView?.({
          behavior: getJobFinderScrollBehavior(window),
          block: "center",
        });
        review.focus({ preventScroll: true });
        pendingImportSuggestionRef.current = null;
        return;
      }
      if (focusProfileImportSuggestion(candidate)) {
        pendingImportSuggestionRef.current = null;
        return;
      }

      if (attemptsRemaining <= 0) {
        return;
      }

      attemptsRemaining -= 1;
      focusFrame = window.requestAnimationFrame(focusWhenReady);
    };

    focusFrame = window.requestAnimationFrame(focusWhenReady);
    return () => window.cancelAnimationFrame(focusFrame);
  }, [activeSection, importSuggestionFocusRequest]);

  useEffect(() => {
    const parsedSection = parseProfileSection(requestedSection);
    if (!parsedSection) {
      return;
    }

    const requestedDeepLink =
      requestedFocus === "job-sources" ||
      requestedFocus === "projects" ||
      requestedFocus === "work-eligibility" ||
      requestedFocus === "target-roles" ||
      requestedFocus === "work-modes"
        ? (requestedFocus as ProfileDeepLinkFocus)
        : null;
    const destinationSection =
      requestedDeepLink === "job-sources"
        ? "sources"
        : requestedDeepLink === "projects"
          ? "background"
          : requestedDeepLink === "work-eligibility" ||
              requestedDeepLink === "target-roles" ||
              requestedDeepLink === "work-modes"
            ? "preferences"
            : parsedSection;

    if (activeSection !== destinationSection) {
      setActiveSection(destinationSection);
      return;
    }

    if (!requestedDeepLink) {
      return;
    }

    let focusFrame = 0;
    let attemptsRemaining = 12;
    const focusWhenReady = () => {
      if (focusProfileDeepLink(requestedDeepLink) || attemptsRemaining <= 0) {
        return;
      }

      attemptsRemaining -= 1;
      focusFrame = window.requestAnimationFrame(focusWhenReady);
    };
    const renderFrame = window.requestAnimationFrame(focusWhenReady);

    return () => {
      window.cancelAnimationFrame(renderFrame);
      window.cancelAnimationFrame(focusFrame);
    };
  }, [activeSection, requestedFocus, requestedSection]);
}
