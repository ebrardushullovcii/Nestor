import type {
  AssistantAttachment,
  AssistantContextReference,
  AssistantEntityRef,
} from "@nestor/contracts";
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useLocation } from "react-router-dom";
import { type AssistantContextPatch } from "./assistant-context-capture";
import { useEffectWhileKeptRouteShown } from "../layout/kept-route-visibility";
import {
  useAssistantContextCapture,
  useAssistantContextSources,
} from "./use-assistant-context-capture";

export const ASSISTANT_SIDEBAR_MIN_WIDTH = 320;
export const ASSISTANT_SIDEBAR_MAX_WIDTH = 480;
const ASSISTANT_SIDEBAR_DEFAULT_WIDTH = 400;
const STORAGE_KEY = "nestor.assistant-sidebar.v1";

interface StoredState {
  open: boolean;
  width: number;
}

function readStored(): StoredState {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { open: false, width: ASSISTANT_SIDEBAR_DEFAULT_WIDTH };
    const parsed = JSON.parse(raw) as Partial<StoredState>;
    return {
      open: parsed.open === true,
      width: clampWidth(
        typeof parsed.width === "number"
          ? parsed.width
          : ASSISTANT_SIDEBAR_DEFAULT_WIDTH,
      ),
    };
  } catch {
    return { open: false, width: ASSISTANT_SIDEBAR_DEFAULT_WIDTH };
  }
}

function clampWidth(width: number): number {
  return Math.round(
    Math.min(
      ASSISTANT_SIDEBAR_MAX_WIDTH,
      Math.max(ASSISTANT_SIDEBAR_MIN_WIDTH, width),
    ),
  );
}

export interface AssistantPrefill {
  text: string;
  mentions: AssistantEntityRef[];
  sendNow: boolean;
}

interface AssistantProviderValue {
  open: boolean;
  setOpen: (open: boolean) => void;
  toggle: () => void;
  width: number;
  setWidth: (width: number) => void;
  /** Narrow windows switch between the page and the chat instead of squeezing. */
  narrowView: "page" | "chat";
  setNarrowView: (view: "page" | "chat") => void;
  working: boolean;
  setWorking: (working: boolean) => void;
  focusRequest: number;
  prefill: AssistantPrefill | null;
  consumePrefill: () => AssistantPrefill | null;
  /** Opens the sidebar with an optional message, mention or both. */
  openWith: (options?: {
    text?: string;
    mention?: AssistantEntityRef;
    mentions?: AssistantEntityRef[];
    sendNow?: boolean;
  }) => void;
  registerContext: (
    id: string,
    getter: () => AssistantContextPatch | null,
    priority?: number,
  ) => () => void;
  captureContext: (extra: {
    mentions: AssistantEntityRef[];
    attachments: AssistantAttachment[];
  }) => Promise<AssistantContextReference>;
  /** The record the screen would send as "this" right now, if any. */
  peekFocus: () => AssistantEntityRef | null;
}

const AssistantContext = createContext<AssistantProviderValue | null>(null);

export function AssistantProvider(props: { children: ReactNode }) {
  const location = useLocation();
  const stored = useMemo(readStored, []);
  const [open, setOpenState] = useState(stored.open);
  const [width, setWidthState] = useState(stored.width);
  const [narrowView, setNarrowView] = useState<"page" | "chat">("chat");
  const [working, setWorking] = useState(false);
  const [focusRequest, setFocusRequest] = useState(0);
  const [prefill, setPrefill] = useState<AssistantPrefill | null>(null);

  const context = useAssistantContextSources(location);
  const persist = useCallback((next: StoredState) => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Remembering the sidebar is a convenience only.
    }
  }, []);

  const setOpen = useCallback(
    (next: boolean) => {
      setOpenState(next);
      if (next) {
        setNarrowView("chat");
        setFocusRequest((value) => value + 1);
      }
      persist({ open: next, width });
    },
    [persist, width],
  );
  const toggle = useCallback(() => setOpen(!open), [open, setOpen]);
  const setWidth = useCallback(
    (next: number) => {
      const clamped = clampWidth(next);
      setWidthState(clamped);
      persist({ open, width: clamped });
    },
    [open, persist],
  );

  const { registerContext, captureContext, peekFocus } =
    useAssistantContextCapture(context);
  const openWith = useCallback<AssistantProviderValue["openWith"]>(
    (options) => {
      if (options?.text || options?.mention || options?.mentions?.length) {
        setPrefill({
          text: options.text ?? "",
          mentions: [
            ...(options.mention ? [options.mention] : []),
            ...(options.mentions ?? []),
          ],
          sendNow: options.sendNow === true,
        });
      }
      setOpen(true);
    },
    [setOpen],
  );

  const consumePrefill = useCallback(() => {
    const current = prefill;
    setPrefill(null);
    return current;
  }, [prefill]);

  const value = useMemo<AssistantProviderValue>(
    () => ({
      open,
      setOpen,
      toggle,
      width,
      setWidth,
      narrowView,
      setNarrowView,
      working,
      setWorking,
      focusRequest,
      prefill,
      consumePrefill,
      openWith,
      registerContext,
      captureContext,
      peekFocus,
    }),
    [
      open,
      setOpen,
      toggle,
      width,
      setWidth,
      narrowView,
      working,
      focusRequest,
      prefill,
      consumePrefill,
      openWith,
      registerContext,
      captureContext,
      peekFocus,
    ],
  );

  return (
    <AssistantContext.Provider value={value}>
      {props.children}
    </AssistantContext.Provider>
  );
}

export function useAssistant(): AssistantProviderValue | null {
  return useContext(AssistantContext);
}

/**
 * Publishes what the current screen means by "this". The getter runs when a
 * message is sent; keep it cheap and bounded.
 */
export function useAssistantContextSource(
  id: string,
  getter: () => AssistantContextPatch | null,
  options: { priority?: number } = {},
): void {
  const assistant = useAssistant();
  const priority = options.priority ?? 0;
  const getterRef = useRef(getter);
  getterRef.current = getter;
  const registerContext = assistant?.registerContext;
  // A screen kept mounted behind the one shown is not what the person sees.
  useEffectWhileKeptRouteShown(() => {
    if (!registerContext) return undefined;
    return registerContext(id, () => getterRef.current(), priority);
    // The registry holds a stable wrapper; only the id and priority matter.
  }, [registerContext, id, priority]);
}
