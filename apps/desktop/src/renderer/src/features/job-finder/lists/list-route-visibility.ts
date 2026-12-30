export function isInHiddenKeptRoute(node: Element | null): boolean {
  return node?.closest('[data-kept-route="hidden"]') !== null && node !== null;
}
