/** Keep a small nonzero share, or a share short of all, visible in Home. */
export function formatHomePercent(count: number, total: number): string {
  if (total === 0) return "0%";
  if (total < 20) {
    const rounded = Math.round((count / total) * 100);
    if (rounded === 0 && count > 0) return "<1%";
    if (rounded === 100 && count < total) return ">99%";
    return `${rounded}%`;
  }
  const percent = Math.round((count / total) * 1_000) / 10;
  if (percent === 0 && count > 0) return "<0.1%";
  if (percent === 100 && count < total) return ">99.9%";
  return `${percent}%`;
}
