import { LoaderCircle, Plus, X } from "lucide-react";
import { type DesktopBrowserState } from "@nestor/contracts";

import { SiteIcon } from "../../job-sites/site-list/site-icon";

import type { BrowserCommand, BrowserTab } from "../browser-peek-state";

function tabLabel(tab: DesktopBrowserState["tabs"][number]): string {
  return tab.checkingSite ? `Checking ${tab.checkingSite}` : tab.title;
}

export function BrowserTabs({
  state,
  active,
  command,
}: {
  state: DesktopBrowserState;
  active: BrowserTab | undefined;
  command: BrowserCommand;
}) {
  if (state.tabs.length <= 1) return null;
  return (
    <div className="browser-tabs" role="tablist" aria-label="Browser tabs">
      {state.tabs.map((tab) => (
        <div
          className={`browser-tab ${tab.id === active?.id ? "is-active" : ""}`}
          key={tab.id}
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab.id === active?.id}
            title={tab.title}
            onClick={() => void command({ type: "select_tab", tabId: tab.id })}
          >
            {/* The site's own icon (14px), or a readable
                            neutral globe, not an 11px grey dot. */}
            {tab.loading || tab.checkingSite ? (
              <LoaderCircle size={14} className="browser-spin" />
            ) : (
              <SiteIcon url={tab.url} />
            )}
            <span>{tabLabel(tab)}</span>
          </button>
          <button
            type="button"
            aria-label={`Close tab ${tabLabel(tab)}`}
            onClick={() => void command({ type: "close_tab", tabId: tab.id })}
          >
            <X size={11} />
          </button>
        </div>
      ))}
      <button
        className="browser-add-tab"
        type="button"
        disabled={state.tabs.length >= 8}
        aria-label="New browser tab"
        onClick={() => void command({ type: "new_tab" })}
      >
        <Plus size={14} />
      </button>
    </div>
  );
}
