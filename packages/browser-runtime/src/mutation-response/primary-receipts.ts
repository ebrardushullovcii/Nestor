import type { Page } from "playwright";

interface PrimaryConsumedReceipt {
  id: string;
  method: string;
  url: string;
  status: number;
  text: string;
  resolvedAt: number;
}

const primaryConsumedReceipts = new WeakMap<Page, PrimaryConsumedReceipt[]>();

const MAX_PRIMARY_RECEIPTS_PER_PAGE = 64;

export function recordPrimaryConsumedReceipt(
  page: Page,
  receipt: PrimaryConsumedReceipt,
): void {
  let list = primaryConsumedReceipts.get(page);
  if (!list) {
    list = [];
    primaryConsumedReceipts.set(page, list);
  }
  list.push(receipt);
  if (list.length > MAX_PRIMARY_RECEIPTS_PER_PAGE) {
    list.splice(0, list.length - MAX_PRIMARY_RECEIPTS_PER_PAGE);
  }
}

export function getPrimaryConsumedReceipts(
  page: Page,
  method: string,
  url: string,
): PrimaryConsumedReceipt[] {
  const list = primaryConsumedReceipts.get(page);
  if (!list?.length) return [];
  const cutoff = Date.now() - 15_000;
  return list.filter(
    (item) =>
      item.method === method && item.url === url && item.resolvedAt >= cutoff,
  );
}
