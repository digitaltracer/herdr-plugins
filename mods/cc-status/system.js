// This computer's CPU and memory (macOS), from two small system tools: no shell, nothing kept running.

import { exec } from "herdr";

// Seconds each CPU reading averages over; the status bar samples a little less often than this.
export const WINDOW = 4;

// Busy share of all cores: iostat's second row covers the WINDOW seconds it waited (us sy id ...).
async function cpu() {
  const r = await exec("iostat", ["-n", "0", "-c", "2", "-w", String(WINDOW)], { timeout: (WINDOW + 5) * 1000 });
  const idle = Number(r.stdout.trim().split("\n").pop().trim().split(/\s+/)[2]);
  if (r.code !== 0 || !Number.isFinite(idle)) throw new Error("iostat gave no reading");
  return 100 - idle;
}

// In use as Activity Monitor counts it: app memory, wired and compressed. `pressure` is the kernel's own
// verdict: 1 normal, 2 warning, 4 critical.
async function memory() {
  const r = await exec("sysctl", ["-n", "hw.memsize", "vm.pagesize", "vm.page_pageable_internal_count", "vm.page_purgeable_count",
    "vm.page_wired_count", "vm.compressor_bytes_used", "kern.memorystatus_vm_pressure_level"], { timeout: 5000 });
  const [total, page, app, purgeable, wired, compressed, pressure] = r.stdout.trim().split("\n").map(Number);
  if (r.code !== 0 || !total || !page) throw new Error("sysctl gave no reading");
  return { used: (app - purgeable + wired) * page + compressed, total, pressure };
}

export async function sample() {
  const [busy, mem] = await Promise.all([cpu(), memory()]);
  return { cpu: Math.round(busy), ram: Math.round((mem.used / mem.total) * 100), usedGb: mem.used / 2 ** 30, totalGb: mem.total / 2 ** 30, pressure: mem.pressure };
}
