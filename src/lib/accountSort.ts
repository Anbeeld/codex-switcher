import type { AccountWithUsage, UsageInfo } from "../types";

export const ACCOUNT_SORT_OPTIONS = [
  { value: "deadline_asc", label: "Reset: earliest to latest" },
  { value: "deadline_desc", label: "Reset: latest to earliest" },
  { value: "remaining_desc", label: "% remaining: highest to lowest" },
  { value: "remaining_asc", label: "% remaining: lowest to highest" },
  { value: "subscription_asc", label: "Expiry: earliest to latest" },
  { value: "subscription_desc", label: "Expiry: latest to earliest" },
  { value: "created_asc", label: "Date added: oldest to newest" },
  { value: "created_desc", label: "Date added: newest to oldest" },
] as const;

export type AccountSort = typeof ACCOUNT_SORT_OPTIONS[number]["value"];

const ACCOUNT_SORT_STORAGE_KEY = "other-accounts-sort";

export function readAccountSort(storage?: Pick<Storage, "getItem">): AccountSort {
  try {
    const value = (storage ?? window.localStorage).getItem(ACCOUNT_SORT_STORAGE_KEY);
    return ACCOUNT_SORT_OPTIONS.find(option => option.value === value)?.value ?? "deadline_asc";
  } catch {
    return "deadline_asc";
  }
}

export function writeAccountSort(value: AccountSort, storage?: Pick<Storage, "setItem">): void {
  (storage ?? window.localStorage).setItem(ACCOUNT_SORT_STORAGE_KEY, value);
}

function compareOptionalNumber(a: number | null, b: number | null, descending: boolean): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return descending ? b - a : a - b;
}

function dateTimestamp(date: string | null): number | null {
  if (!date) return null;
  const timestamp = Date.parse(date);
  return Number.isFinite(timestamp) ? timestamp : null;
}

function remainingPercent(used: number | null | undefined): number | null {
  return used != null && Number.isFinite(used) ? Math.max(0, 100 - used) : null;
}

function comparableRemainingPercent(used: number | null | undefined): number | null {
  const remaining = remainingPercent(used);
  return remaining !== null && remaining >= 99 ? 100 : remaining;
}

function resetDeadline(usage?: UsageInfo): number {
  return usage?.primary_resets_at ?? usage?.secondary_resets_at ?? Number.POSITIVE_INFINITY;
}

function preferredRemainingPercent(usage?: UsageInfo): number | null {
  return remainingPercent(usage?.primary_used_percent ?? usage?.secondary_used_percent);
}

export function sortAccounts(accounts: readonly AccountWithUsage[], sort: AccountSort): AccountWithUsage[] {
  return [...accounts].sort((a, b) => {
    if (sort === "created_asc" || sort === "created_desc") {
      return compareOptionalNumber(dateTimestamp(a.created_at), dateTimestamp(b.created_at), sort === "created_desc");
    }

    if (sort === "subscription_asc" || sort === "subscription_desc") {
      const expiryDiff = compareOptionalNumber(
        dateTimestamp(a.subscription_expires_at), dateTimestamp(b.subscription_expires_at), sort === "subscription_desc",
      );
      if (expiryDiff !== 0) return expiryDiff;
    }

    const sortsByRemaining = sort === "remaining_asc" || sort === "remaining_desc";
    if (sortsByRemaining) {
      const primaryDiff = compareOptionalNumber(
        comparableRemainingPercent(a.usage?.primary_used_percent),
        comparableRemainingPercent(b.usage?.primary_used_percent),
        sort === "remaining_desc",
      );
      if (primaryDiff !== 0) return primaryDiff;
      const secondaryDiff = compareOptionalNumber(
        comparableRemainingPercent(a.usage?.secondary_used_percent),
        comparableRemainingPercent(b.usage?.secondary_used_percent),
        sort === "remaining_desc",
      );
      if (secondaryDiff !== 0) return secondaryDiff;
    }

    const aReset = resetDeadline(a.usage);
    const bReset = resetDeadline(b.usage);
    if (aReset !== bReset) return sort === "deadline_desc" ? bReset - aReset : aReset - bReset;

    if (!sortsByRemaining) {
      if (aReset === Number.POSITIVE_INFINITY) return 0;
      const aRemaining = preferredRemainingPercent(a.usage);
      const bRemaining = preferredRemainingPercent(b.usage);
      if (aRemaining === null && bRemaining === null) return 0;
      const remainingDiff = compareOptionalNumber(aRemaining, bRemaining, true);
      if (remainingDiff !== 0) return remainingDiff;
    }
    return a.name.localeCompare(b.name);
  });
}
