/**
 * Tips for the pin windows, which load no React. A native tooltip opens behind
 * a window that stays on top, so this one is drawn inside it from `data-tip`.
 */
export function installTips() {
  const tip = document.createElement("div");
  tip.setAttribute("role", "tooltip");
  tip.hidden = true;
  tip.className =
    "pointer-events-none fixed z-[70] max-w-[calc(100vw-1rem)] rounded-(--radius-field) border border-(--control-border) bg-popover px-3 py-2 text-(length:--text-small) leading-5 text-popover-foreground shadow-(--select-shadow)";
  document.body.append(tip);
  const hide = () => {
    tip.hidden = true;
  };
  const show = ({ target }: Event) => {
    const source =
      target instanceof Element && target.closest<HTMLElement>("[data-tip]");
    if (!source) return hide();
    tip.textContent = source.dataset.tip!;
    tip.hidden = false;
    const at = source.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = tip;
    const left = Math.min(at.left, innerWidth - width - 8);
    const below = at.bottom + 6;
    const top = below + height > innerHeight ? at.top - height - 6 : below;
    tip.style.left = Math.max(8, left) + "px";
    tip.style.top = Math.max(8, top) + "px";
  };
  document.addEventListener("pointerover", show);
  document.addEventListener("focusin", show);
  document.addEventListener("pointerdown", hide);
  document.addEventListener("focusout", hide);
  document.documentElement.addEventListener("pointerleave", hide);
}
