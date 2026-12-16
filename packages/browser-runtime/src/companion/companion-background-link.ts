import type { CompanionTab } from "./companion-tab";

// Chrome raises its window even for a native Ctrl/Command-click. For an
// ordinary new-tab link in a Companion task, keep the real click (including
// site handlers), but let the extension create its destination inactive.
// The listener and result live on our isolated world's per-document object.
export async function captureBackgroundLink(tab: CompanionTab, ref: string) {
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
