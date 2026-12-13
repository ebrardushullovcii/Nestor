import type { ApplyRawPageHands, SavedJob } from "@nestor/contracts";
import type { AssistantHostPorts } from "@nestor/job-finder";

/** A listing with pay visible only on the employer's page. Nothing goes to the network. */
export function listingBrowser(
  job: SavedJob,
  reads: string[],
): NonNullable<AssistantHostPorts["browser"]> {
  const url = job.canonicalUrl;
  const title = `${job.title} at ${job.company}`;
  const text = `${title}\n${job.description}\nAnnual base salary: USD 132,000 to 158,000.`;
  const unavailable = () => Promise.reject(new Error("This listing has no form or links."));
  const hands: ApplyRawPageHands = {
    readPage: () => {
      reads.push(url);
      return Promise.resolve({
        url,
        title,
        bodyText: text,
        headings: [],
        controls: [],
        actions: [],
        links: [],
        clickables: [],
        openedTabs: [],
        validationErrors: [],
        stepLabel: null,
        loading: false,
      });
    },
    readText: () => {
      reads.push(url);
      return Promise.resolve(text);
    },
    wait: () => Promise.resolve(),
    fillText: unavailable,
    chooseOption: unavailable,
    setToggle: unavailable,
    uploadFile: unavailable,
    clickAction: unavailable,
    followLink: unavailable,
    navigate: unavailable,
    clickElement: unavailable,
    pressKey: unavailable,
    scroll: unavailable,
    goBack: unavailable,
  };
  let opened = false;
  const tabId = "lane_employer_listing";
  return {
    visibleTab: () => (opened ? { tabId, url, title } : null),
    lease: (input) => {
      if (input.openUrl !== url && !(opened && input.tabId === tabId && !input.openUrl))
        return Promise.reject(new Error("No synthetic page at this address."));
      opened = true;
      return Promise.resolve({
        leaseId: "lane_listing_lease",
        tabId,
        isApplicationBound: () => Promise.resolve(false),
        revoked: new AbortController().signal,
        hands,
        currentUrl: () => url,
        childTabIds: () => [],
        release: () => Promise.resolve(),
      });
    },
  };
}
