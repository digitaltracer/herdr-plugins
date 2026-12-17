// Dollars spent this month across every coding agent ccusage finds (Claude Code, Codex, ...), priced from their
// local logs. The month up to yesterday is read once a day; after that only today's logs, which is cheaper.

import { exec } from "herdr";

export const SPEND_EVERY = 5 * 60_000;

const ymd = (d) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;

async function scan(range) {
  const r = await exec("npx", ["--yes", "ccusage@latest", "daily", "--json", "--by-agent", ...range], { timeout: 120_000 });
  if (r.code !== 0) throw new Error(r.stderr.trim().split("\n").pop() || `ccusage exited ${r.code}`);
  const out = { total: 0, agents: {} };
  for (const row of JSON.parse(r.stdout).daily ?? []) {
    out.total += row.totalCost ?? 0;
    for (const a of row.agents ?? []) out.agents[a.agent] = (out.agents[a.agent] ?? 0) + (a.totalCost ?? 0);
  }
  return out;
}

// prev: the last result, whose `before` (the month up to yesterday) is kept for the rest of its day.
export async function spend(prev) {
  const now = new Date(), day = ymd(now), from = ymd(new Date(now.getFullYear(), now.getMonth(), 1));
  const before = prev?.day === day && prev.from === from && prev.before ? prev.before
    : now.getDate() === 1 ? { total: 0, agents: {} }
    : await scan(["--since", from, "--until", ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))]);
  return { day, from, before, today: await scan(["--since", day]), at: Date.now(), error: null };
}
