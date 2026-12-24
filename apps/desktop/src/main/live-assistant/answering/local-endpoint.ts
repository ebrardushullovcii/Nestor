/** Null for any address that isn't a program on this computer. */
export function localEndpoint(address: string) {
  const url = URL.parse(address);
  const local =
    url &&
    ["http:", "https:"].includes(url.protocol) &&
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash &&
    /[/]v1[/]?$/.test(url.pathname);
  return local ? url.href.replace(/[/]$/, "") : null;
}
