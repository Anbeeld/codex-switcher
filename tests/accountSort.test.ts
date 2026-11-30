import assert from "node:assert/strict";
import test from "node:test";
import { ACCOUNT_SORT_OPTIONS, readAccountSort, sortAccounts, writeAccountSort } from "../src/lib/accountSort.ts";
import type { AccountWithUsage, UsageInfo } from "../src/types/index.ts";

function account(id: string, createdAt: string, session: number | null, weekly: number | null): AccountWithUsage {
  return {
    id,
    name: id,
    created_at: createdAt,
    usage: { primary_used_percent: session, secondary_used_percent: weekly } as UsageInfo,
  } as AccountWithUsage;
}

test("Date added options come last and use the saved account creation dates", () => {
  const first = account("first", "2026-01-01T00:00:00Z", 0, 0);
  const second = account("second", "2026-02-01T00:00:00Z", 0, 0);
  const third = account("third", "2026-03-01T00:00:00Z", 0, 0);
  const accounts = [second, third, first];

  assert.deepEqual(ACCOUNT_SORT_OPTIONS.slice(-2).map(option => option.value), ["created_asc", "created_desc"]);
  assert.deepEqual(sortAccounts(accounts, "created_asc"), [first, second, third]);
  assert.deepEqual(sortAccounts(accounts, "created_desc"), [third, second, first]);
  assert.deepEqual(accounts, [second, third, first]);
});

test("remaining quota compares 5h then 7d and groups 99% with 100% in both windows", () => {
  const accountWithQuota = (name: string, session: number | null, weekly: number | null) =>
    account(name, "2026-01-01T00:00:00Z", session, weekly);
  const highSessionHighWeek = accountWithQuota("a", 1, 1);
  const highSessionHighWeekTie = accountWithQuota("b", 1, 0);
  const highSessionLowWeek = accountWithQuota("c", 0, 20);
  const lowSessionHighWeek = accountWithQuota("d", 2, 0);
  const weeklyOnly = accountWithQuota("e", null, 0);
  const weeklyOnlyLower = accountWithQuota("f", null, 15);
  const accounts = [weeklyOnly, highSessionLowWeek, lowSessionHighWeek, highSessionHighWeekTie, weeklyOnlyLower, highSessionHighWeek];

  assert.deepEqual(sortAccounts(accounts, "remaining_desc"), [
    highSessionHighWeek, highSessionHighWeekTie, highSessionLowWeek, lowSessionHighWeek, weeklyOnly, weeklyOnlyLower,
  ]);
  assert.deepEqual(sortAccounts(accounts, "remaining_asc"), [
    lowSessionHighWeek, highSessionLowWeek, highSessionHighWeek, highSessionHighWeekTie, weeklyOnlyLower, weeklyOnly,
  ]);
});

test("restores the selected sort and falls back to earliest reset for invalid storage", () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
  assert.equal(readAccountSort(storage), "deadline_asc");
  writeAccountSort("created_desc", storage);
  assert.equal(readAccountSort(storage), "created_desc");
  assert.equal(readAccountSort({ getItem: () => "unsupported" }), "deadline_asc");
});
