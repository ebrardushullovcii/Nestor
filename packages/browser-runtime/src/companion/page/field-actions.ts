import type {
  ApplyWriteResult,
  ApplyPickerOptions,
  ApplyInspectPickerOptions,
  ApplySelectOptionOptions,
} from "@nestor/contracts";
import { visiblePageText } from "../../page/visible-page-text";
import { dispatchPointer, keyStroke } from "../companion-input";
import { choosePickerOption } from "../companion-picker";

import { clickFacts } from "../network/click-facts";
import type { TabGroup } from "./tab-group";
import { success, tryWrite } from "./try-operations";
import { pickerSource } from "../picker/page-picker";
import type { CompanionTab } from "../companion-tab";

export const readValue = `el=>({
  value:el.type==="password"?"":el.value??el.innerText??"",
  checked:el.checked??(el.getAttribute("aria-checked")==="true"||el.getAttribute("aria-pressed")==="true")
})`;

export async function readFieldState(
  group: TabGroup,
  ref: string,
): Promise<ApplyWriteResult> {
  const state = await group.active.element<{ value: string; checked: boolean }>(
    ref,
    readValue,
  );
  if (group.active.secretRefs.has(ref)) state.value = "";
  return {
    ok: true,
    observedValue: state.value,
    controlState: { present: true, ...state },
  };
}

export async function focusField(
  group: TabGroup,
  ref: string,
  replace = false,
): Promise<void> {
  await group.active.element(
    ref,
    `(el,replace)=>{
      el.focus();
      if(el.getRootNode().activeElement!==el) throw Error("Field could not be focused.");
      if(replace){
        if(typeof el.select==="function") el.select();
        else if(el.isContentEditable) {
          const range=document.createRange(); range.selectNodeContents(el);
          getSelection().removeAllRanges();getSelection().addRange(range);
        }
      }
    }`,
    replace,
  );
}

export function typeText(
  group: TabGroup,
  ref: string,
  value: string,
  settings?: { replace?: boolean },
): Promise<ApplyWriteResult> {
  return tryWrite(group, async () => {
    const replace = settings?.replace !== false;
    await focusField(group, ref, replace);
    if (replace && !value) await keyStroke(group.active, "Backspace");
    for (const char of value) {
      if (char.length > 1)
        await group.active.send("Input.insertText", { text: char });
      else await keyStroke(group.active, char === "\n" ? "Enter" : char);
    }
    return readFieldState(group, ref);
  });
}

export function clickControl(
  group: TabGroup,
  ref: string,
  settings?: { applicationSend: boolean },
): Promise<ApplyWriteResult> {
  return tryWrite(group, async () => {
    const tab = group.active;
    const position = await tab.point(ref);
    const before = await tab.currentUrl();
    const watcher = tab.network.watch({
      send: !!settings?.applicationSend,
      origin: URL.parse(before)?.origin ?? "",
    });
    if (settings?.applicationSend) group.sendTab = tab;
    const sinceMs = tab.markBeforeClick();
    try {
      const background = position.opensTab && !settings?.applicationSend;
      let takeLink: Awaited<ReturnType<typeof captureBackgroundLink>>;
      let destination: string | undefined;
      try {
        await dispatchPointer(
          tab,
          { action: "click", x: position.x, y: position.y },
          background
            ? async () => {
                takeLink = await captureBackgroundLink(tab, ref);
              }
            : undefined,
          background ? (process.platform === "darwin" ? 4 : 2) : 0,
        );
      } finally {
        // A handler can navigate the source, destroying its isolated world.
        // Never replay the click after a navigation or a transport error.
        destination = await takeLink?.().catch(() => undefined);
      }
      if (destination) {
        tab.check();
        await group.popups.openBackground(tab.id, destination);
      }
      if (settings?.applicationSend)
        await tab.waitForPostClickSettle(sinceMs, group.signal);
      else await tab.waitIfActiveAfterClick(sinceMs, group.signal);
      const after = await tab.currentUrl();
      return {
        ...success("Pressed"),
        clickFacts: clickFacts(before, after, await watcher.flush()),
      };
    } finally {
      watcher.stop();
    }
  });
}

export async function inspectPicker(
  group: TabGroup,
  ref: string,
  settings?: ApplyInspectPickerOptions,
): Promise<ApplyPickerOptions> {
  settings?.signal?.throwIfAborted();
  const native = await group.active.element<boolean>(
    ref,
    "el=>el instanceof HTMLSelectElement",
  );
  const opened =
    !native &&
    (await group.active.element<boolean>(
      ref,
      "el=>el.getAttribute('aria-expanded')!=='true'",
    ));
  if (opened) {
    const result = await clickControl(group, ref);
    if (!result.ok) throw new Error(result.error);
  }
  try {
    if (settings?.query && !native) {
      const result = await typeText(group, ref, settings.query);
      if (!result.ok) throw new Error(result.error);
      await group.active.quiet();
    }
    settings?.signal?.throwIfAborted();
    settings?.onProgress?.();
    return await group.active.element<ApplyPickerOptions>(
      ref,
      `el=>{
        const {options,search,native}=(${pickerSource})(el);
        return {options,searchable:!!search,totalCount:native?options.length:null}
      }`,
    );
  } finally {
    if (opened) await keyStroke(group.active, "Escape");
  }
}

export function chooseOption(
  group: TabGroup,
  ref: string,
  label: string,
  settings?: ApplySelectOptionOptions,
): Promise<ApplyWriteResult> {
  return tryWrite(group, () =>
    choosePickerOption(
      group.active,
      ref,
      label,
      (target: string, options?: { applicationSend: boolean }) =>
        clickControl(group, target, options),
      (target) => readFieldState(group, target),
      settings,
    ),
  );
}

export async function readVisiblePageText(
  group: TabGroup,
  linked: boolean,
): Promise<string> {
  const worlds = await group.active.refreshFrames();
  const values = await Promise.all(
    worlds.map((world) =>
      group.active.call<string>(
        world,
        `function(){return (${visiblePageText.toString()})(document.body,{linked:${linked}})}`,
      ),
    ),
  );
  return values.join("\n\n");
}

// Chrome raises its window even for a native Ctrl/Command-click. For an
// ordinary new-tab link in a Companion task, keep the real click (including
// site handlers), but let the extension create its destination inactive.
// The listener and result live on our isolated world's per-document object.
async function captureBackgroundLink(tab: CompanionTab, ref: string) {
  const world = tab.binding(ref);
  if (world.parentId) return;
  const armed = await tab.call<boolean>(
    world,
    `function(ref) {
      const link = this.nodes.get(ref)?.deref()?.closest("a[href]");
      if (!(link instanceof HTMLAnchorElement)) return false;
      const href = link.href;
      const plain = () => link.isConnected && link.href === href &&
        link.target.toLowerCase() === "_blank" &&
        (link.protocol === "https:" || link.protocol === "http:") &&
        !link.username && !link.password && !link.relList.contains("opener") &&
        !link.matches("[download],[ping],[attributionsrc],[referrerpolicy],[onclick]");
      if (!plain()) return false;
      let destination;
      const listener = event => {
        if (!event.isTrusted || !event.cancelable || event.defaultPrevented ||
            event.button !== 0 || !event.composedPath().includes(link) ||
            !(event.ctrlKey || event.metaKey) || !plain()) return;
        event.preventDefault();
        if (event.defaultPrevented) destination = href;
      };
      this.takeLink?.();
      // A detached debugger cannot run the usual finally block.
      const expire = setTimeout(() => this.takeLink?.(), 2000);
      this.takeLink = () => {
        clearTimeout(expire);
        window.removeEventListener("click", listener);
        delete this.takeLink;
        return destination;
      };
      window.addEventListener("click", listener, { once: true, passive: false });
      return true;
    }`,
    [ref],
  );
  if (!armed) return;
  return () =>
    tab.call<string | undefined>(world, "function(){return this.takeLink?.()}");
}
