import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  ChevronDown,
  Globe2,
  Import,
  KeyRound,
  LoaderCircle,
  Lock,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Play,
  Plus,
  RotateCw,
  Search,
  Square,
  X,
} from "lucide-react";
import { type DesktopBrowserState } from "@nestor/contracts";

import type {
  BrowserCommand,
  BrowserTab,
  BrowserStatus,
} from "./browser-peek-state";
import type { useBrowserAddress } from "./use-browser-address";

import type { useBrowserJobCapture } from "./use-browser-job-capture";
import type { BrowserPeekRefs } from "./browser-peek-types";
import type { Dispatch, SetStateAction } from "react";

type BrowserMenuProps = {
  blank: boolean;
  busy: boolean;
  state: DesktopBrowserState;
  capture: ReturnType<typeof useBrowserJobCapture>;
  menu: {
    open: boolean;
    setOpen: Dispatch<SetStateAction<boolean>>;
    ref: BrowserPeekRefs["menuRef"];
  };
  setMessage: (message: string | null) => void;
  command: BrowserCommand;
  openImportPicker: () => Promise<void>;
  closeBrowser: () => Promise<void>;
};
type ToolbarProps = BrowserMenuProps & {
  active: BrowserTab | undefined;
  activity: BrowserStatus;
  addressBar: ReturnType<typeof useBrowserAddress>;
  togglePasswords: () => void;
  minimize: () => void;
};

export function BrowserToolbar(props: ToolbarProps) {
  const {
    state,
    active,
    blank,
    activity,
    command,
    addressBar,
    togglePasswords,
    minimize,
  } = props;
  const { needsYou, paused } = activity;
  return (
    <div className="browser-toolbar">
      <BrowserNavigation active={active} blank={blank} command={command} />
      <BrowserAddressBar
        activity={activity}
        state={state}
        addressBar={addressBar}
      />
      <div className="browser-window-actions">
        {paused && !needsYou && state.phase !== "pausing" && (
          <button
            type="button"
            className="browser-resume"
            title="Hand the page back to the agent and resume activity"
            onClick={() => void command({ type: "resume" })}
          >
            <Play size={12} />
            Resume agent
          </button>
        )}
        <button
          type="button"
          title="Saved passwords"
          aria-label="Saved passwords"
          onClick={togglePasswords}
        >
          <KeyRound size={16} />
        </button>
        <BrowserMenu {...props} />
        <button
          type="button"
          title={
            state.presentation === "expanded"
              ? "Shrink to peek"
              : "Fill the window"
          }
          aria-label={
            state.presentation === "expanded"
              ? "Shrink to peek"
              : "Fill the window"
          }
          onClick={() =>
            void command({
              type: "expand",
              expanded: state.presentation !== "expanded",
            })
          }
        >
          {state.presentation === "expanded" ? (
            <Minimize2 size={15} />
          ) : (
            <Maximize2 size={15} />
          )}
        </button>
        <button
          type="button"
          className="browser-hide"
          title="Hide browser — keeps open tabs, forms, and agent activity. Return anytime from the Browser button at the top."
          aria-label="Hide browser"
          onClick={minimize}
        >
          <ChevronDown size={15} aria-hidden="true" />
          <span>Hide</span>
        </button>
      </div>
    </div>
  );
}

function BrowserNavigation({
  active,
  blank,
  command,
}: {
  active: BrowserTab | undefined;
  blank: boolean;
  command: BrowserCommand;
}) {
  return (
    <div className="browser-nav">
      <button
        type="button"
        aria-label="Go back"
        disabled={!active?.canGoBack}
        onClick={() => void command({ type: "back" })}
      >
        <ArrowLeft size={16} />
      </button>
      <button
        type="button"
        aria-label="Go forward"
        disabled={!active?.canGoForward}
        onClick={() => void command({ type: "forward" })}
      >
        <ArrowRight size={16} />
      </button>
      <button
        type="button"
        aria-label={active?.loading ? "Stop loading" : "Reload page"}
        disabled={!active || blank}
        onClick={() =>
          void command({
            type: active?.loading ? "stop" : "reload",
          })
        }
      >
        {active?.loading ? <Square size={12} /> : <RotateCw size={14} />}
      </button>
    </div>
  );
}

function BrowserAddressBar({
  activity,
  state,
  addressBar,
}: {
  activity: BrowserStatus;
  state: DesktopBrowserState;
  addressBar: ReturnType<typeof useBrowserAddress>;
}) {
  const {
    address,
    setAddress,
    addressRef,
    currentAddress,
    isSecure,
    typing,
    willSearch,
    submitAddress,
  } = addressBar;
  const { busy, needsYou, paused, status } = activity;
  return (
    <form
      className={`browser-address ${busy ? "is-working" : ""} ${needsYou ? "is-needs-you" : ""}`}
      onSubmit={submitAddress}
    >
      <span className="browser-address-lead" aria-hidden="true">
        {willSearch ? (
          <Search size={13} />
        ) : busy ? (
          <LoaderCircle size={13} className="browser-spin" />
        ) : isSecure ? (
          <Lock size={12} />
        ) : (
          <Globe2 size={13} />
        )}
      </span>
      <input
        ref={addressRef}
        aria-label="Website address"
        placeholder="Search or enter a website address"
        value={address}
        onChange={(event) => setAddress(event.target.value)}
        onFocus={(event) => event.currentTarget.select()}
        onKeyDown={(event) => {
          // Escape restores the current address and leaves the
          // bar, as in any browser; it must not hide the panel.
          // An empty bar has nothing to restore, so Escape hides.
          if (event.key !== "Escape") return;
          if (address === "" && currentAddress === "") return;
          event.preventDefault();
          setAddress(currentAddress);
          event.currentTarget.blur();
        }}
        autoComplete="off"
        spellCheck={false}
      />
      {(busy || state.phase === "pausing" || (paused && !needsYou)) && (
        <span className="browser-address-status" aria-live="polite">
          <span className="browser-address-status-dot" />
          {status}
        </span>
      )}
      {typing && (
        <button
          type="submit"
          className="browser-address-go"
          aria-label={willSearch ? "Search the web" : "Go to website"}
        >
          {willSearch ? "Search" : "Go"}
          <ArrowUpRight size={14} />
        </button>
      )}
    </form>
  );
}

function BrowserMenu({
  blank,
  busy,
  state,
  capture,
  menu,
  setMessage,
  command,
  openImportPicker,
  closeBrowser,
}: BrowserMenuProps) {
  const { addingJob, addJob } = capture;
  const { open: menuOpen, setOpen: setMenuOpen, ref: menuRef } = menu;
  return (
    <div className="browser-menu" ref={menuRef}>
      <button
        type="button"
        aria-label="More browser actions"
        aria-expanded={menuOpen}
        aria-haspopup="menu"
        onClick={() => setMenuOpen((open) => !open)}
      >
        <MoreHorizontal size={17} />
      </button>
      {menuOpen && (
        <div className="browser-menu-list" role="menu">
          <button
            type="button"
            role="menuitem"
            disabled={blank}
            title="Reload this tab using the browser’s original identity. Unsaved entries in this tab may be lost."
            onClick={() => {
              setMenuOpen(false);
              void command({ type: "retry_verification" });
            }}
          >
            <RotateCw size={14} /> Retry site verification
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={blank}
            title="If verification keeps repeating, open the displayed address in your usual browser and apply by hand. Sign-ins and verification do not transfer back to Nestor."
            onClick={() => {
              setMenuOpen(false);
              void command({ type: "open_in_browser" }).then((opened) => {
                if (opened)
                  setMessage(
                    "Continue in your usual browser and apply by hand. Its sign-in and verification do not transfer back to Nestor. Nestor cannot observe or continue work in that browser.",
                  );
              });
            }}
          >
            <ArrowUpRight size={14} /> Open in my browser
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={blank || busy || addingJob}
            onClick={() => void addJob(state.activeTabId)}
          >
            <Plus size={14} /> {addingJob ? "Adding job…" : "Add this job"}
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={state.tabs.length >= 8}
            onClick={() => {
              setMenuOpen(false);
              void command({ type: "new_tab" });
            }}
          >
            <Plus size={14} /> New tab
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMenuOpen(false);
              void command({ type: "close_finished_tabs" });
            }}
          >
            <X size={14} /> Close finished tabs
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => void openImportPicker()}
          >
            <Import size={14} /> Import cookies from another browser…
          </button>
          <span className="browser-menu-separator" />
          <button
            type="button"
            role="menuitem"
            className="is-danger"
            onClick={() => void closeBrowser()}
          >
            <X size={14} /> Close browser
          </button>
          <span className="browser-menu-hint">
            Closes tabs and unsaved forms and stops the agent. Sign-ins and
            saved passwords stay on this device. Use Hide to keep a form open.
          </span>
        </div>
      )}
    </div>
  );
}
