// Spaces with their agents and terminals in one list. A space's row ends in one square per agent, colored by state, then an arrow;
// a space with an agent that is waiting, finished or working shows what's in it under it (agents, then tabs with no agent), and the squares or the arrow fold it.
// A changed copy of Herdr's shipped `spaces` mod (avatars, git tail, worktrees under their checkout, machines,
// drag to reorder) with agent names, helpers and the rail from its `agents` mod. Herdr is Apache-2.0: see LICENSE and NOTICE here.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { spaces, machines, panes, agents, terminals, setAgentOrder, run, openOverlay, exec, hc, theme, shared, setShared, watchFolder, window, layout } from "herdr";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

// Where a space is now: its first terminal's live folder, else where it was made.
// `ps`: panes(), read once by the caller (each read copies every pane).
function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}
const rowHeight = ({ tree }) => (tree ? 28 : 30);
const RAIL_CELL = 32;
// A space's name and its git tail never shrink below this, so a short one ("api")
// stays readable instead of turning into an ellipsis next to a long branch.
const SIDE_MIN = 48;
const railCell = (el) => h_flex().flex_none().justify_center().child(el);
const where = (s, ps) => JSON.stringify([s.machine ?? null, place(s, ps)]);
const base = (path) => path.replace(/\/+$/, "").split("/").pop();
// A repo's name from its git folder: the folder holding .git, a bare repo's own
// name, or the folder holding a hidden bare repo (<project>/.bare).
const repoName = (common) => {
  if (common.endsWith("/.git")) return base(common.slice(0, -5));
  const own = base(common);
  return own === ".bare" ? base(common.slice(0, -own.length - 1)) : own.replace(/\.git$/, "");
};
// Changes made outside Herdr (an editor's save, a commit in another app): looked
// for this often, in repos the list shows, while the window is in front.
const FALLBACK = 60000;
// Places looked at together (two git runs each). All at once, a few hundred spaces
// run out of the app's open files (256 when started from the Dock on macOS) or
// past a machine core's 16 running execs, and those spaces wait for FALLBACK.
const AT_ONCE = 6;

// Both runs, finished: a place isn't done while one of its runs still holds a slot.
async function both(a, b) {
  const done = await Promise.allSettled([a, b]);
  const failed = done.find((d) => d.status === "rejected");
  if (failed) throw failed.reason;
  return done.map((d) => d.value);
}

// What a stored color name looks like on an avatar (the same in every mod
// that draws space avatars): one strong color per hue, light and dark alike.
const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };

// Keep the whole leading emoji in the avatar (same rule in spaces and picker).
// Newer pictographs such as 🖥 may be drawn as emoji without VS16. A trailing
// selector, modifier or joiner can signal that we matched only part of a glyph.
const EMOJI = /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|(?=[\u{1F000}-\u{1FFFF}])\p{Extended_Pictographic}|\p{Extended_Pictographic}(?=\uFE0F)|\p{Emoji_Modifier_Base}(?=\p{Emoji_Modifier}))\uFE0F?[\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)(?![\p{Grapheme_Extend}\p{Emoji_Modifier}\u200D])/u;
function spaceAvatar(name) {
  return EMOJI.exec(name)?.[0] ?? ([...name][0]?.toUpperCase() ?? "?");
}

// To the rail (on macOS wide enough for the traffic lights), or back to the width it had.
function toggleSidebar() {
  const width = find(layout(), "sidebar")?.size?.px;
  if (!narrow()) setShared("sidebar.width", width);
  setShared("sidebar.collapsed", !narrow());
  run("layout.resize", { id: "sidebar", px: narrow() ? (shared("sidebar.width") ?? 268) : window()?.platform === "macos" ? 76 : 44 });
}

// Drops what an agent puts before its title: a status glyph or spinner and the separator
// after it ("✦  Working", "⠋ - Thinking"), and Codex's blinking "[ ! ] " / "[ . ] " mark.
const clean = (s) => (s ?? "").replace(/^(?:\[ [!.] \] |[✋⏳]\uFE0F?(?=\s)|(?!(?:\p{Emoji}\uFE0F|[#*]\u20E3))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u, "").trim();

// Each tab's lead pane: its first agent, else its focused terminal, else its first terminal.
function leadPanes(all) {
  const leads = new Map();
  for (const p of all) {
    if (!p.terminal) continue;
    const current = leads.get(p.tab);
    if (!current || (!current.program?.agent && (p.program?.agent || (!current.focused && p.focused)))) leads.set(p.tab, p);
  }
  return leads;
}

// What a row calls its agent: the tab's name when someone named it, else the agent's own title when it says something.
function title(tab, l) {
  const prog = l?.program?.name;
  const live = clean(l?.title);
  const path = /^[~/]|^[A-Za-z]:\\/.test((l?.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== (l?.terminal ?? l?.address) && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== l?.program?.key;
  return (tab.name === prog || !tab.named) && telling ? live : tab.name;
}

const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };
const STATE = { 4: "blocked", 3: "done", 2: "working", 1: "idle" };
const SAY = { blocked: "waiting", done: "done", working: "working", idle: "idle" };
// A helper without a pane isn't in agents(): its raw word, error counting as blocked. It's never
// done: it reports to its parent, and the parent's done is the news.
const kidStatus = (k, listed) => {
  if (listed.has(k.address)) return listed.get(k.address);
  const s = k.status;
  return s === "error" ? "blocked" : s === "done" ? "idle" : s;
};
// More agents than this in one space: the rest are a number after the squares.
const SQUARES = 8;

function duration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// A space speaks up only when something in it needs you.
export function glyph(status) {
  return status === "blocked" || status === "done" ? "●" : "·";
}

export function tone(t, status) {
  return t[status] ?? t.unknown;
}

export default class Spaces extends View {
  init(_props, cx) {
    this.git = {}; // where() -> { name, branch, ahead, behind, repo, linked }, null: not a repo
    this.checked = {}; // where() -> when it was last looked at
    this.unsure = new Set(); // where()s git couldn't answer for (a machine away)
    this.pending = new Set(); // where()s to look at next
    this.busy = {}; // pane -> an agent working or a program in front of its shell
    this.ready = {}; // machine -> its layout was readable at the last look
    this.at = {}; // space -> its where() at the last look
    this.watching = new Map(); // local repos' pending folder watches
    // Spaces made while this runs wait (at most a moment) for their git, so a
    // worktree appears under its repo instead of jumping there.
    this.shown = new Set(spaces().map((s) => s.id));
    this.born = {};
    this.pressed = null;
    this.over = null;
    this.scroll = ScrollHandle.new(); // the list's position: the active space is brought into view through it
    this.activeAt = -1; // the active space's place among the list's children (headers and rows), -1 when not drawn
    this.machines = [];
    try {
      this.reconnecting = JSON.parse(localStorage.getItem("machines.reconnecting") ?? "{}");
      if (!this.reconnecting || typeof this.reconnecting !== "object" || Array.isArray(this.reconnecting)) this.reconnecting = {};
      for (const state of Object.values(this.reconnecting)) state.busy = false;
    } catch { this.reconnecting = {}; }
    try { this.folded = new Set(JSON.parse(localStorage.getItem("machines.folded") ?? "[]")); } catch { this.folded = new Set(); }
    try { this.fold = JSON.parse(localStorage.getItem("fold") ?? "{}"); } catch { this.fold = {}; } // space -> "open" | "closed", set by hand
    if (!this.fold || typeof this.fold !== "object" || Array.isArray(this.fold)) this.fold = {};
    this.live = {}; // space -> it had an agent waiting, finished or working at the last look
    this.waiting = {}; // space -> how many of its agents were waiting at the last look
    this.idleShown = new Set(); // spaces whose idle agents show beside the live ones
    this.kids = new Set(); // agents whose helpers show
    this.pressedAt = 0; // when a space row was last pressed
    this.squaresAt = -1; // when a row's squares were last pressed: the same moment means that press was on them
    cx.timer.every(30000, (cx) => cx.notify()); // the rows' ages
    this.refreshMachines(cx);
    cx.timer.every(15000, cx => this.refreshMachines(cx));
    // Refresh only when the refs could have changed (see `due`).
    cx.timer.every(250, (cx) => this.checkNew(cx));
  }

  checkNew(cx) {
    const now = Date.now();
    const sp = spaces();
    for (const s of sp) if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    const due = this.due(now, sp, panes());
    if (due.size) this.refreshGit(due, cx);
    if (sp.some((s) => !this.shown.has(s.id)) || this.orderingDue(now)) cx.notify();
  }

  // Places whose git could have changed: new ones (a new space, a cd), where a
  // command or an agent's turn just ended (a checkout, a commit, edits), those on
  // a machine that is back, and repos in view whose fallback is due.
  due(now, sp, ps) {
    // Moved there: what it knew of that place may be old.
    const at = {};
    for (const s of sp) at[s.id] = where(s, ps);
    const keys = new Set(Object.values(at).filter((k) => JSON.parse(k)[1]));
    for (const k of Object.keys(this.git)) if (!keys.has(k)) {
      delete this.git[k];
      delete this.checked[k];
      this.unsure.delete(k);
    }
    const repos = new Set(Object.values(this.git).filter(Boolean).map((g) => g.repo));
    for (const [repo, pending] of this.watching) if (!repos.has(JSON.stringify([null, repo]))) {
      this.watching.delete(repo);
      pending.cancel();
    }
    const due = new Set([...keys].filter((k) => !(k in this.git)));
    for (const [id, k] of Object.entries(at)) if (this.at[id] && this.at[id] !== k && keys.has(k)) due.add(k);
    this.at = at;
    const spaceOf = {};
    for (const s of sp) for (const t of s.tabs ?? []) spaceOf[t.id] = s;
    const busy = {};
    for (const p of ps) {
      if (!p.terminal || !spaceOf[p.tab]) continue;
      busy[p.pane] = p.status === "working" || !(p.program?.shell || p.program?.agent);
      if (this.busy[p.pane] && !busy[p.pane]) this.sameRepo(at[spaceOf[p.tab].id], keys).forEach((k) => due.add(k));
    }
    this.busy = busy;
    for (const m of machines()) {
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false) for (const k of keys) if (JSON.parse(k)[0] === m.name) due.add(k);
      this.ready[m.name] = ready;
    }
    if (window().active) {
      for (const k of keys) {
        const asks = this.git[k] || this.unsure.has(k);
        if (asks && !this.folded.has(JSON.parse(k)[0]) && now - (this.checked[k] ?? 0) > FALLBACK) due.add(k);
      }
    }
    return due;
  }

  // `key` and the other places in its repo (a commit there moves their ahead/behind).
  sameRepo(key, keys) {
    const repo = this.git[key]?.repo;
    return [key, ...(repo ? [...keys].filter((k) => this.git[k]?.repo === repo) : [])];
  }

  refreshMachines(cx) {
    cx.spawn(async cx => {
      try { const r = await hc(["machine", "ls", "--json"]); if (r.code === 0) this.machines = (JSON.parse(r.stdout).machines ?? []).filter((m) => !m.temporary); } catch {}
      cx.notify();
    });
  }

  rebuilt(machine) {
    return machine?.state === "unreachable" && /^a different core answers there \("[^"]+"\)$/.test(machine.why ?? "");
  }

  reconnect(machine, cx) {
    const name = machine.name;
    if (this.reconnecting[name]?.busy) return;
    const state = this.reconnecting[name] ??= { machine, removed: false };
    state.busy = true;
    state.error = null;
    localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
    cx.notify();
    cx.spawn(async cx => {
      try {
        const ask = async args => {
          const r = await hc([...args, "--json"]);
          if (r.code !== 0) {
            let error;
            try { error = JSON.parse(r.stdout || r.stderr).error?.message; } catch {}
            throw new Error(error || r.stderr || r.stdout || "Couldn't connect.");
          }
        };
        if (!state.removed) {
          await ask(["machine", "rm", name]);
          state.removed = true;
          localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
        }
        const args = ["machine", "add"];
        if (machine.via) args.push("--via", machine.target);
        else args.push(machine.target);
        args.push("--name", name);
        if (machine.session) args.push("--session", machine.session);
        if (machine.temporary) args.push("--temp");
        await ask(args);
        this.folded.delete(name);
        localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
        delete this.reconnecting[name];
      } catch (e) {
        state.error = String(e.message ?? e);
        state.busy = false;
      }
      localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
      this.refreshMachines(cx);
      cx.notify();
    });
  }

  // One look at a time, each place once however often it was asked for meanwhile.
  refreshGit(keys, cx) {
    for (const k of keys) this.pending.add(k);
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      while (this.pending.size) {
        const keys = [...this.pending];
        this.pending.clear();
        let next = 0;
        await Promise.all(Array.from({ length: Math.min(AT_ONCE, keys.length) }, async () => {
          while (next < keys.length) await this.check(keys[next++], cx);
        }));
      }
      this.refreshing = false;
      cx.notify();
    });
  }

  // One place's git: branch, ahead/behind, its repo.
  async check(key, cx) {
    const [on, cwd] = JSON.parse(key);
    this.checked[key] = Date.now();
    this.unsure.delete(key);
    try {
      // Ref-only reads avoid scanning the worktree or waking its index watch.
      // Two reads: a folder name may itself contain a newline.
      const [r, common] = await both(
        exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel"], { cwd, on }),
        exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on }),
      );
      if (r.code !== 0 || common.code !== 0) {
        // Only git's own "no" is remembered as no repo; anything else is asked again.
        if (!/not a git repository/i.test(r.code !== 0 ? r.stderr : common.stderr)) {
          this.unsure.add(key);
          this.git[key] ??= null;
        } else this.git[key] = null;
        return;
      }
      // The repo's own .git folder names it; a worktree's top differs from it.
      const top = r.stdout.replace(/\n$/, ""), repo = common.stdout.replace(/\n$/, "");
      const [branch, counts] = await both(
        exec("git", ["symbolic-ref", "-q", "HEAD"], { cwd, on }),
        exec("git", ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"], { cwd, on }),
      );
      const name = repoName(repo);
      const [ahead, behind] = counts.code === 0 ? counts.stdout.trim().split(/\s+/).map(Number) : [0, 0];
      const info = { name, branch: branch.code === 0 ? branch.stdout.trim().replace(/^refs\/heads\//, "") : "(detached)", ahead, behind, repo: JSON.stringify([on, repo]), linked: repo !== `${top}/.git` };
      this.git[key] = info;
      if (!on) this.watch(repo, cx);
    } catch {
      // Couldn't ask (the machine is away): keep what it showed, look again later.
      this.git[key] ??= null;
      this.unsure.add(key);
    }
  }

  watch(repo, cx) {
    if (this.watching.has(repo)) return;
    const pending = watchFolder(repo);
    this.watching.set(repo, pending);
    cx.spawn(async (cx) => {
      let current = pending;
      try {
        for (;;) {
          await current;
          if (this.watching.get(repo) !== current) return;
          const mine = JSON.stringify([null, repo]);
          const keys = Object.keys(this.git).filter((k) => this.git[k]?.repo === mine);
          if (!keys.length) break;
          this.refreshGit(keys, cx);
          current = watchFolder(repo);
          this.watching.set(repo, current);
        }
      } catch {}
      if (this.watching.get(repo) === current) this.watching.delete(repo);
    });
  }

  menu(w) {
    // A popup is as tall as its items; height is only the most.
    openOverlay({ mod: "menu", kind: "popup", width: 200, height: 260, props: { tab: "space", target: { id: w.id } } });
  }

  orderingDue(now) {
    return this.ordering && now - this.ordering.at >= 1000
      && this.ordering.machines.every(name => machines().some(m => m.name === name && m.layout === "ready"));
  }

  // Spaces in order, each worktree space moved under its main checkout's.
  ordered() {
    const sp = spaces(), ps = panes();
    const ready = (w) => this.shown.has(w.id) || where(w, ps) in this.git || Date.now() - (this.born[w.id] ??= Date.now()) > 1500;
    for (const w of sp) if (!this.shown.has(w.id) && ready(w)) this.shown.add(w.id);
    const list = sp.map((w, i) => ({ w, i, g: this.git[where(w, ps)] ?? null }));
    const mains = new Set(list.filter((r) => r.g && !r.g.linked).map((r) => r.g.repo));
    const nested = (r) => r.g?.linked && mains.has(r.g.repo);
    const out = [];
    const placed = new Set(); // repos whose worktrees are listed (under the first of its spaces)
    for (const r of list) {
      if (nested(r)) continue;
      out.push({ ...r, tree: null });
      if (!r.g || r.g.linked || placed.has(r.g.repo)) continue;
      placed.add(r.g.repo);
      const kids = list.filter((k) => nested(k) && k.g.repo === r.g.repo);
      kids.forEach((k, n) => out.push({ ...k, tree: n === kids.length - 1 ? "└─" : "├─" }));
    }
    // Simulate the batch so later indexes include earlier moves. An attempted
    // write can lose a sync conflict: allow the echo to settle before retrying.
    const order = sp.map(w => w.id);
    const target = out.map(r => r.w.id);
    const key = JSON.stringify([order, target, machines()]);
    if (order.every((id, i) => id === target[i])) {
      this.ordering = null;
    } else if (this.ordering?.key !== key || this.orderingDue(Date.now())) {
      const moved = new Set();
      this.ordering = { key, at: Date.now(), machines: [] };
      for (let i = 0; i < out.length; i++) {
        const from = order.indexOf(out[i].w.id);
        if (from === i) continue;
        run("space.move", { id: out[i].w.id, index: i + 1 });
        moved.add(out[i].w.machine ?? null);
        order.splice(i, 0, order.splice(from, 1)[0]);
      }
      this.ordering.machines = [...moved];
    }
    return out.filter(r => this.shown.has(r.w.id));
  }

  // The rows, under a header per machine once one isn't this computer.
  grouped(t, collapsed) {
    const rows = this.ordered();
    // A space's row and the rows under it.
    const now = Date.now();
    const blocks = rows.map((r) => {
      this.order.push(...(this.model.bySpace.get(r.w.id) ?? []).map((x) => x.a));
      return { r, els: collapsed ? [this.compact(r, t)] : this.block(r, t, now) };
    });
    const flat = (mine) => mine.flatMap((b) => b.els);
    const activeIn = (mine) => {
      let n = 0;
      for (const b of mine) { if (b.r.w.active) return n; n += b.els.length; }
      return -1;
    };
    // Where the active space's row lands among the children this returns: the list scrolls by its direct
    // children, and agent rows, machine headers, login notes and loading rows count too.
    this.activeAt = -1;
    let before = 0;
    const remote = [...new Set([...rows.map(r => r.w.machine).filter(Boolean), ...this.machines.map(m => m.name), ...Object.keys(this.reconnecting)])].sort();
    const loading = m => {
      const layout = machines().find(k => k.name === m)?.layout;
      return layout === "loading" || (!layout && this.machines.some(k => k.name === m && k.state === "connected"))
        || spaces().some(s => (s.machine ?? null) === m && !this.shown.has(s.id));
    };
    const loadingRow = m => h_flex().id(`machine-loading-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).items_center().when(collapsed, el => el.justify_center()).text_size(12).text_color(t.dim).child(collapsed ? "…" : "Loading…");
    if (!remote.length) {
      if (loading(null) && !rows.length) return [loadingRow(null)];
      this.activeAt = activeIn(blocks);
      return flat(blocks);
    }
    const machineNames = [null, ...remote];
    return machineNames.flatMap((m) => {
      const mine = blocks.filter((b) => (b.r.w.machine ?? null) === m);
      const repair = this.reconnecting[m];
      const machine = this.machines.find(k => k.name === m) ?? repair?.machine;
      const connected = !m || machine?.state === "connected";
      const rebuilt = this.rebuilt(machine) || !!repair;
      const login = machine?.state === "needs_login" ? `hc machine login ${m}` : null;
      const folded = this.folded.has(m);
      const icon = svg(`mods/workspace-chrome/${m ? "server" : "monitor"}.svg`).size(13).flex_none();
      const badge = div().absolute().right(-3).bottom(-2).size(6).rounded(3).border_1().border_color(t.chrome).bg(connected ? t.ansi2 : t.dim);
      const head = h_flex().id(`machine-${m ?? "local"}`).h(26).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().text_size(11).text_color(t.dim)
        .when(collapsed, el => el.mt(4).w(RAIL_CELL).justify_center().rounded(6).tooltip(login ? `${m} needs a login: run ${login}. Click for Copy.` : m ? `${m} · ${connected ? "connected" : (machine?.state ?? "asleep").replace(/_/g, " ")}` : "This computer"))
        .cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => {
          if (collapsed && login) { run("app.settings", { section: "machines" }); return; }
          folded ? this.folded.delete(m) : this.folded.add(m);
          localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
          cx.notify();
        })
        .when(machine?.keeps_running_after_logout === false, el => el.child(div().id(`machine-logout-${m}`)
          .flex_none().text_color(t.blocked).tooltip("Agents stop when you disconnect. Click for the fix.")
          .on_click((_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "machine-add", kind: "dialog", width: 560 }); }).child("⚠")))
        .when(!collapsed, el => el.child(icon))
        .when(collapsed, el => el.child(div().relative().flex_none().child(icon).when(Boolean(m), el => el.child(badge))))
        .when(!collapsed, el => el.child(div().flex_1().truncate().child(m ?? "This computer"))
          .when(!connected && !rebuilt && !login, el => el.child(div().flex_none().child((machine?.state ?? "asleep").replace(/_/g, " "))))
          .when(rebuilt, el => el.child(h_flex().flex_none().gap(3).items_center()
            .child(div().max_w(140).truncate().child(repair?.error || "rebuilt ·"))
            .child(div().id(`machine-connect-${m}`).text_color(repair?.error ? t.blocked : t.muted)
              .hover(s => s.text_color(t.foreground))
              .tooltip(repair?.error || "This machine was rebuilt or replaced. Click to connect to the new one.")
              .on_click((_e, cx) => { cx.stop_propagation(); this.reconnect(machine, cx); })
              .child(repair?.busy ? "Connecting…" : "Connect"))))
          .when(connected, el => el.child(div().id(`machine-add-${m ?? "local"}`).flex_none().px(4).rounded(4).hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => { cx.stop_propagation(); run("space.new", { machine: m ?? "" }); }).child("+")))
          .child(div().size(6).rounded(3).flex_none().bg(connected ? t.ansi2 : t.dim))
          .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none()));
      const empty = h_flex().id(`machine-new-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().rounded(7)
        .text_size(12).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => run("space.new", { machine: m ?? "" }))
        .when(collapsed, el => el.w(RAIL_CELL).rounded(6).justify_center().tooltip(`New space on ${m ?? "this computer"}`)
          .child(h_flex().size(18).rounded(5).border_1().border_color(t.dim).items_center().justify_center()
            .child(svg("mods/workspace-chrome/plus.svg").size(10))))
        .when(!collapsed, el => el.child(svg("mods/workspace-chrome/plus.svg").size(12)).child("New space there"));
      if (!collapsed && rebuilt) { before += 1; return [head]; }
      const cell = collapsed ? railCell : (el) => el;
      const guidance = !collapsed && login ? [v_flex().px(8).pb(6).gap(3).flex_none()
        .child(div().text_size(11).text_color(t.blocked).child("needs a login: run"))
        .child(h_flex().gap(5).items_center()
          .child(div().flex_1().min_w(0).truncate().tooltip(login).text_size(11).text_color(t.muted).child(login))
          .child(div().id(`machine-login-copy-${m}`).flex_none().px(5).py(2).rounded(4)
            .text_size(11).text_color(t.foreground).bg(t.raised).cursor_pointer().hover(s => s.bg(t.hover))
            .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(login); this.copiedLogin = login; cx.notify(); })
            .child(this.copiedLogin === login ? "Copied" : "Copy")))] : [];
      const items = [cell(head), ...guidance, ...(folded ? [] : mine.length ? flat(mine) : [loading(m) ? loadingRow(m) : cell(empty)])];
      const first = folded ? -1 : activeIn(mine);
      if (first >= 0) this.activeAt = before + 1 + guidance.length + first;
      before += items.length;
      return items;
    });
  }

  // Only what's unusual, after the name: "herdr \u00b7 spike \u21912 \u21931". The repo or
  // branch goes when the name already says it (a worktree is named after its branch),
  // and master/main go: nearly every space is on one. When the row is full, the name
  // keeps its width and this gives way, down to its counts.
  gitTail(g, tree, name, t) {
    const raw = g.branch ?? "detached";
    const fullName = name.toLowerCase();
    const emoji = EMOJI.exec(name)?.[0];
    const label = emoji ? name.slice(emoji.length).trim().toLowerCase() : fullName;
    const same = (a) => {
      const text = a.toLowerCase();
      return text === fullName || text === label;
    };
    const branch = same(raw) || raw === "master" || raw === "main" ? "" : raw;
    const repo = tree || same(g.name) ? "" : g.name;
    const where = [repo, branch].filter(Boolean).join(" \u00b7 ");
    return h_flex()
      .flex_1()
      .min_w((g.ahead > 0 ? 24 : 0) + (g.behind > 0 ? 24 : 0))
      .gap(5)
      .justify_end()
      .items_center()
      .text_size(11.5)
      .text_color(t.dim)
      .when(Boolean(where), (el) => el.child(div().min_w(0).truncate().child(where)))
      .when(g.ahead > 0, (el) => el.child(div().flex_none().text_color(t.ansi2).child(`\u2191${g.ahead}`)))
      .when(g.behind > 0, (el) => el.child(div().flex_none().text_color(t.ansi1).child(`\u2193${g.behind}`)));
  }

  // info: the space's agents (rows), whether it has agents or terminals (has), whether they show (open), and whether one of
  // the shown rows is the focused agent or the terminal on screen (lit).
  row({ w, i, g, tree }, t, info) {
    const on = w.active;
    const fromIndex = this.pressed === null ? -1 : spaces().findIndex(s => s.id === this.pressed);
    const colors = shared("space.colors") ?? {};
    const color = colors[w.id] ?? "ansi6";
    const fill = color.startsWith("#") ? color : (MARK[color] ?? t[color]);
    return v_flex()
      .relative()
      .id(`space-${w.id}`)
      .px(8)
      .h(rowHeight({ tree }))
      .flex_none()
      .justify_center()
      .rounded(8)
      // The focused agent's row carries the highlight when it shows; else its space does.
      .when(on && !info.lit, (el) => el.bg(t.selected))
      .when(!on || info.lit, (el) => el.hover((s) => s.bg(t.hover)))
      .when(this.pressed === w.id && this.over !== w.id, (el) => el.opacity(0.5))
      .when(this.pressed !== null && this.over === w.id && this.pressed !== w.id, (el) => el.child(
        div().absolute().left(0).right(0).h(2).bg(t.accent)
          .when(fromIndex < i, line => line.bottom(0))
          .when(fromIndex > i, line => line.top(0)),
      ))
      .on_mouse_down("left", () => {
        this.pressedAt = Date.now();
        this.pressed = w.id;
        this.over = w.id;
      })
      .on_mouse_move((_e, cx) => {
        const source = spaces().find(s => s.id === this.pressed);
        const over = source && (source.machine ?? null) === (w.machine ?? null) ? w.id : null;
        if (this.pressed !== null && this.over !== over) {
          this.over = over;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        const from = this.pressed;
        const over = this.over;
        this.pressed = null;
        this.over = null;
        if (from !== null && over === w.id && from !== w.id) {
          const index = spaces().findIndex(s => s.id === w.id);
          if (index !== -1) run("space.move", { id: from, index: index + 1 });
        } else if (from === w.id) {
          // A press on the squares or the arrow folds or unfolds; anywhere else on the row goes to the space.
          if (Math.abs(this.squaresAt - this.pressedAt) < 50) this.toggle(w.id, info.open);
          else run("space.select", { id: w.id });
        }
        cx.notify();
      })
      .on_mouse_down("right", () => this.menu(w))
      .child(
        h_flex()
          .gap(9)
          .items_center()
          .when(Boolean(tree), el => el.pl(22).child(svg("mods/workspace-chrome/branch.svg").size(13).flex_none().text_color(t.dim)))
          .when(!tree, el => el.child(h_flex().size(18).flex_none().rounded(5).bg(fill).items_center().justify_center().text_size(10.5).font_bold().text_color("#ffffff").child(spaceAvatar(w.name))))
          .child(div().flex_initial().min_w(SIDE_MIN).truncate().text_color(t.foreground).when(on, (el) => el.font_semibold()).child(w.name))
          .child(g ? this.gitTail(g, tree, w.name, t) : div().flex_1())
          .when(info.rows.length > 0, (el) => el.child(this.squares(w, info, t)))
          .when(info.has, (el) => el.child(this.chevron(w, info, t))),
      );
  }

  saveFold() {
    const ids = new Set(spaces().map((s) => s.id));
    for (const id of Object.keys(this.fold)) if (!ids.has(id)) delete this.fold[id];
    localStorage.setItem("fold", JSON.stringify(this.fold));
  }

  toggle(id, open) {
    this.fold[id] = open ? "closed" : "open";
    if (open) this.idleShown.delete(id);
    this.saveFold();
  }

  // Live helpers of `addr`, depth first, each with the tree lines in front of it.
  tree(all, addr, lead = []) {
    const kids = all.filter((k) => k.parent === addr && k.state === "live");
    return kids.flatMap((k, i) => {
      const last = i === kids.length - 1;
      return [
        { t: k, lines: [...lead, last ? "└" : "├"] },
        ...this.tree(all, k.address, [...lead, last ? "" : "│"]),
      ];
    });
  }

  // Every space's agents, most urgent first, with what each row calls its agent.
  herd() {
    let list = agents();
    const all = terminals();
    const listed = new Map(list.map((a) => [a.address, a.status]));
    const trees = new Map(list.map((a) => [a.address, this.tree(all, a.address)]));
    // A kept helper (one with a pane) is in agents() too: its agent's rows show it, unless it's pinned.
    const nested = new Set([...trees.values()].flatMap((subs) => subs.map((s) => s.t.address)));
    list = list.filter((a) => a.pinned || !nested.has(a.address));
    const leads = leadPanes(panes());
    const tabs = new Map(spaces().flatMap((s) => s.tabs).map((tab) => [tab.id, tab]));
    const perTab = new Map();
    for (const a of list) perTab.set(a.tab, (perTab.get(a.tab) ?? 0) + 1);
    const bySpace = new Map();
    for (const a of list) {
      const tab = tabs.get(a.tab);
      const many = perTab.get(a.tab) > 1;
      const label = tab ? title(many ? { ...tab, named: false } : tab, many ? a : leads.get(a.tab)) : (a.title || a.program?.name || "");
      const subs = trees.get(a.address);
      // A helper that needs you makes its agent need you; a helper's done is its own row's news.
      const rank = Math.max(RANK[a.status] ?? 0, ...subs.map((s) => { const st = kidStatus(s.t, listed); return RANK[st === "done" ? "idle" : st] ?? 0; }));
      if (!bySpace.has(a.space)) bySpace.set(a.space, []);
      bySpace.get(a.space).push({ a, subs, rank, state: STATE[rank] ?? "idle", label, program: a.program });
    }
    // An automatic tab number says nothing: the program's name instead, with the number when two rows would read the same.
    const name = (rows) => {
      const numbered = rows.filter((x) => /^\d+$/.test(x.label)).length;
      for (const x of rows) x.name = !/^\d+$/.test(x.label) || !x.program?.name ? x.label : numbered === 1 ? x.program.name : `${x.program.name} ${x.label}`;
    };
    for (const rows of bySpace.values()) {
      name(rows);
      rows.sort((x, y) => y.rank - x.rank || (y.a.since ?? 0) - (x.a.since ?? 0) || y.a.seq - x.a.seq);
    }
    // A space's tabs with no agent in them, in tab order: one row each. Tabs put away (tab.settle) stay out.
    const withAgent = new Set(agents().map((a) => a.tab));
    const terms = new Map();
    for (const s of spaces()) {
      const rows = (s.tabs ?? []).filter((tab) => !tab.settled && !withAgent.has(tab.id) && leads.has(tab.id))
        .map((tab) => ({ tab, lead: leads.get(tab.id), program: leads.get(tab.id).program, label: title(tab, leads.get(tab.id)) }));
      name(rows);
      if (rows.length) terms.set(s.id, rows);
    }
    return { bySpace, listed, terms };
  }

  // Open while an agent in it is waiting, finished or working. A fold or an open by hand lasts until
  // that changes; an agent that starts waiting opens a space folded by hand. Terminals never open one.
  isOpen(id, rows, terms) {
    const live = rows.some((x) => x.rank > RANK.idle);
    const waiting = rows.filter((x) => x.rank === RANK.blocked).length;
    const flipped = id in this.live && this.live[id] !== live;
    const asked = this.fold[id] === "closed" && id in this.waiting && waiting > this.waiting[id];
    this.live[id] = live;
    this.waiting[id] = waiting;
    if (this.fold[id] && (flipped || asked)) { delete this.fold[id]; this.saveFold(); }
    return (rows.length > 0 || terms > 0) && (this.fold[id] ? this.fold[id] === "open" : live);
  }

  kidsOpen(x) {
    return x.subs.length > 0 && (this.kids.has(x.a.address) || x.subs.some((s) => kidStatus(s.t, this.model.listed) === "blocked"));
  }

  // A space's row, then what shows of it: the live agents, the idle ones behind a count, then its terminals.
  block(r, t, now) {
    const { w, tree } = r;
    const rows = this.model.bySpace.get(w.id) ?? [];
    const terms = this.model.terms.get(w.id) ?? [];
    const open = this.isOpen(w.id, rows, terms.length);
    // A terminal's row is lit while its tab is the one on screen.
    const shows = (x) => w.active && x.tab.active;
    const live = rows.filter((x) => x.rank > RANK.idle);
    const idle = rows.filter((x) => x.rank <= RANK.idle);
    const withIdle = !live.length || this.idleShown.has(w.id);
    const shown = open ? [...live, ...(withIdle ? idle : [])] : [];
    const indent = tree ? 17 : 0;
    const els = [this.row(r, t, { rows, open, has: rows.length + terms.length > 0, lit: shown.some((x) => x.a.focused) || (open && terms.some(shows)) })];
    if (!open && live.length) els.push(this.headline(w, live, t, now, indent));
    const add = (x) => {
      els.push(this.agentRow(x, t, now, indent));
      if (this.kidsOpen(x)) els.push(...x.subs.map((s) => this.subRow(s, t, indent)));
    };
    shown.filter((x) => x.rank > RANK.idle).forEach(add);
    // Beside live agents the idle ones sit behind this row: an arrow where they have their mark, right while
    // they're hidden, down while they show. It stays above them, so it opens and closes in one place.
    if (open && live.length && idle.length) els.push(h_flex().id(`idle-${w.id}`).h(26).flex_none().pl(8 + indent).pr(8).gap(9).rounded(7).items_center()
      .text_size(12).text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => { withIdle ? this.idleShown.delete(w.id) : this.idleShown.add(w.id); cx.notify(); })
      .child(h_flex().w(18).flex_none().items_center().justify_center()
        .child(svg(`mods/workspace-chrome/chevron-${withIdle ? "down" : "right"}.svg`).size(11).flex_none().text_color(t.dim)))
      .child(`${idle.length} idle`));
    shown.filter((x) => x.rank <= RANK.idle).forEach(add);
    if (open) els.push(...terms.map((x) => this.termRow(x, shows(x), t, indent)));
    if (els.length > 1) els.push(div().h(6).flex_none());
    if (open) this.opened.push(w.id);
    return els;
  }

  tint(t, state) {
    return state === "idle" ? (t.idle ?? t.dim) + "80" : (t[state] ?? t.dim);
  }

  // One square per agent, most urgent first. They and the arrow after them fold and unfold the space; the rest of the row goes to it.
  squares(w, { rows, open }, t) {
    const count = {};
    for (const x of rows) count[x.state] = (count[x.state] ?? 0) + 1;
    const says = ["blocked", "done", "working", "idle"].filter((s) => count[s]).map((s) => `${count[s]} ${SAY[s]}`).join(", ");
    return h_flex().id(`squares-${w.id}`).flex_none().h(20).px(4).ml(-6).mr(-4).gap(3).items_center().rounded(5)
      .hover((s) => s.bg(t.raised))
      .tooltip(`${says}. Click to ${open ? "fold" : "show"}.`)
      .on_mouse_down("left", () => { this.squaresAt = Date.now(); })
      .children(rows.slice(0, SQUARES).map((x) => div().size(6).flex_none().rounded(2).bg(this.tint(t, x.state))))
      .when(rows.length > SQUARES, (el) => el.child(div().text_size(10).text_color(t.dim).child(`+${rows.length - SQUARES}`)));
  }

  // The arrow after the squares: it folds and unfolds like them, and says the row can.
  chevron(w, { open }, t) {
    return h_flex().id(`chevron-${w.id}`).size(20).flex_none().ml(-5).mr(-5).items_center().justify_center().rounded(5).text_color(t.dim)
      .hover((s) => s.bg(t.raised).text_color(t.foreground))
      .tooltip(open ? "Fold" : "Show its agents and terminals")
      .on_mouse_down("left", () => { this.squaresAt = Date.now(); })
      .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).flex_none());
  }

  // First in a row: what runs there, from the app's program table (a one-color glyph or a picture).
  icon(p, color, fallback) {
    const path = p?.icon ?? fallback;
    return h_flex().w(18).flex_none().items_center().justify_center()
      .child(p?.icon && !p.tint ? image(path).w(14).h(14).flex_none() : svg(path).size(14).flex_none().text_color(color));
  }

  // An agent's state: a spinner while it works, ! when it waits for you, a dot when it finished, a ring when idle.
  status(t, status, width = 18) {
    const mark = status === "working" ? svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)
      : status === "blocked" ? div().size(14).flex_none().rounded(4).bg(t.blocked + "26").text_size(10.5).font_bold().text_color(t.blocked).flex().items_center().justify_center().child("!")
      : status === "done" ? div().size(7).flex_none().rounded(4).bg(t.done)
      : div().size(7).flex_none().rounded(4).border(1.5).border_color(t.idle ?? t.dim);
    return h_flex().w(width).flex_none().items_center().justify_center().child(mark);
  }

  pill(t, text) {
    return div().flex_none().px(5).h(16).rounded(4).bg(t.raised).text_size(10.5).text_color(t.muted).flex().items_center().child(text);
  }

  // A folded space with live agents keeps its most urgent one in sight; a click goes to that agent.
  headline(w, live, t, now, indent) {
    const top = live[0];
    return h_flex().id(`head-${w.id}`).h(24).flex_none().pl(8 + indent).pr(8).gap(9).items_center().rounded(7).text_size(11.5).cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click(() => run("pane.focus", { pane: top.a.pane }))
      .child(this.icon(top.a.program, t.muted, "icons/agent.svg"))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(top.name))
      .when(live.length > 1, (el) => el.child(this.pill(t, `+${live.length - 1}`)))
      .when(Boolean(top.a.since), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(duration(now - top.a.since))))
      .child(this.status(t, top.state, 14));
  }

  agentRow(x, t, now, indent) {
    const a = x.a;
    const kids = x.subs.length;
    const open = this.kidsOpen(x);
    return h_flex().id(`ag-${a.address}`).pl(8 + indent).pr(8).h(28).flex_none().rounded(8).items_center().gap(9).cursor_pointer()
      .when(a.focused, (el) => el.bg(t.selected))
      .hover((s) => s.bg(t.hover))
      .on_click(() => run("pane.focus", { pane: a.pane }))
      .child(this.icon(a.program, t.foreground, "icons/agent.svg").when(a.status === "idle" && !a.focused, (el) => el.opacity(0.6)))
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(a.status === "idle" && !a.focused ? t.muted : t.foreground).child(x.name))
      .when(kids > 0, (el) => el.child(this.pill(t, `+${kids}`).id(`kids-${a.address}`).cursor_pointer()
        .hover((s) => s.text_color(t.foreground))
        .tooltip(open ? "Hide its helpers" : `Show its ${kids} helper${kids > 1 ? "s" : ""}`)
        .on_click((_e, cx) => {
          cx.stop_propagation();
          this.kids.has(a.address) ? this.kids.delete(a.address) : this.kids.add(a.address);
          cx.notify();
        })))
      .when(Boolean(a.since), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(duration(now - a.since))))
      // Last, under the squares and the arrow: its state, and nothing while it's idle.
      .child(a.status === "idle" ? div().w(14).flex_none() : this.status(t, a.status, 14));
  }

  // A tab with no agent in it: what runs there and its name. A click goes to it.
  termRow(x, on, t, indent) {
    return h_flex().id(`term-${x.tab.id}`).pl(8 + indent).pr(8).h(26).flex_none().rounded(8).items_center().gap(9).cursor_pointer()
      .when(on, (el) => el.bg(t.selected))
      .hover((s) => s.bg(t.hover))
      .on_click(() => run("pane.focus", { pane: x.lead.pane }))
      // A plain shell gets this mod's boxed prompt: Herdr's bare one reads like the fold arrows above it.
      .child(this.icon(x.program?.shell ? null : x.program, t.dim, "mods/cc-spaces/shell.svg"))
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(on ? t.foreground : t.muted).child(x.name));
  }

  // A helper under its agent. One with a pane is gone to; one without is peeked at.
  subRow(s, t, indent) {
    const k = s.t;
    return h_flex().id(`sub-${k.address}`).pl(39 + indent).pr(8).rounded(8).h(26).flex_none().items_center().text_size(12.5).cursor_pointer()
      .hover((h) => h.bg(t.hover))
      .on_click(() => (this.model.listed.has(k.address) ? run("pane.focus", { terminal: k.address }) : run("terminal.peek", { terminal: k.address })))
      .children(s.lines.map((l) => div().self_start().mt(-4).w(9).h(17).mr(4).flex_none()
        .when(Boolean(l), (el) => el.border_l(1.5).border_color(t.input))
        .when(l === "└" || l === "├", (el) => el.border_b(1.5).rounded_bl(6))))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(k.name || k.template || k.program?.name || k.address))
      .child(this.status(t, kidStatus(k, this.model.listed), 14));
  }

  // On the rail: its place in the order (agent.select's number) and its state.
  railAgent(a, i, t) {
    return h_flex().id(`ag-${a.address}`).h(26).mx(6).px(2).rounded(6).flex_none().items_center().gap(4)
      .when(a.focused, (el) => el.bg(t.selected))
      .hover((s) => s.bg(t.hover))
      .on_click(() => run("pane.focus", { pane: a.pane }))
      .child(div().flex_1().min_w(0).whitespace_nowrap().text_right().text_color(a.focused ? t.foreground : t.muted).child(String(i + 1)))
      .child(this.status(t, a.status, 14));
  }

  compact({ w, i }, t) {
    return railCell(h_flex()
      .id(`space-${w.id}`)
      .relative()
      .w(RAIL_CELL)
      .h(26)
      .rounded(6)
      .justify_center()
      .items_center()
      .when(w.active, (el) => el.bg(t.selected))
      .when(!w.active, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click(() => run("space.select", { id: w.id }))
      .child(div().text_color(w.active ? t.foreground : t.muted).child(String(i + 1)))
      .child(div().absolute().right(5).text_color(tone(t, w.status)).child(glyph(w.status))));
  }

  render() {
    const t = theme();
    const collapsed = narrow();
    const palette = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];
    const sp = spaces();
    const ids = new Set(sp.map(p => p.id));
    const kept = Object.fromEntries(Object.entries(shared("space.colors") ?? {}).filter(([id]) => ids.has(id)));
    let changed = Object.keys(kept).length !== Object.keys(shared("space.colors") ?? {}).length;
    for (const p of sp) {
      if (kept[p.id] || p.name === "~") continue;
      const uses = c => Object.values(kept).filter(v => v === c).length;
      kept[p.id] = palette.reduce((best, c) => uses(c) < uses(best) ? c : best);
      changed = true;
    }
    if (changed) setShared("space.colors", kept);
    this.model = this.herd();
    this.order = []; // agents as the list shows them: agent.next, agent.prev and agent.select follow it
    this.opened = []; // spaces whose agents show
    const list = this.grouped(t, collapsed);
    setAgentOrder(this.order.map((a) => a.address));
    const opened = this.opened;
    const count = {};
    for (const rows of this.model.bySpace.values()) for (const x of rows) count[x.state] = (count[x.state] ?? 0) + 1;
    const key = ["blocked", "done", "working", "idle"].filter((s) => count[s]);
    // Bring the active space into view when it changes, or once its row is first drawn. Agent rows come and go above
    // it all day, so its place moving is no reason to scroll.
    const active = sp.find(p => p.active)?.id;
    const drawn = this.activeAt >= 0;
    if (drawn && (active !== this.revealed || !this.wasDrawn)) {
      this.revealed = active;
      this.scroll.scroll_to_item(this.activeAt);
    }
    this.wasDrawn = drawn;
    return v_flex().size_full().min_h(0).bg(t.chrome).text_size(13)
      .child(h_flex().h(31).flex_none().pl(16).pr(10).gap(2).items_center().text_size(11.5).text_color(t.dim)
        .when(collapsed, el => el.pl(0).pr(0).justify_center())
        .when(!collapsed, el => el.child(div().flex_1().child("Spaces")))
        .when(!collapsed && (key.length > 0 || opened.length > 0), el => el.child(div().id("fold-all").size(26).flex_none().flex().items_center().justify_center().rounded(6)
          .hover(s => s.bg(t.hover).text_color(t.foreground))
          .tooltip(opened.length ? "Fold every space" : "Show the spaces with live agents")
          .on_click((_e, cx) => {
            if (opened.length) for (const id of opened) this.fold[id] = "closed";
            else this.fold = {};
            this.idleShown.clear();
            this.saveFold();
            cx.notify();
          })
          .child(svg(`mods/cc-spaces/${opened.length ? "fold" : "unfold"}.svg`).size(14))))
        .child(div().id("space-new").size(26).flex_none().flex().items_center().justify_center().rounded(6).hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click(() => run("space.new")).child(svg("mods/workspace-chrome/plus.svg").size(14))))
      // What the squares' colors mean, and how many agents are in each state.
      .when(!collapsed && key.length > 0, el => el.child(h_flex().h(22).flex_none().px(16).pb(4).gap(10).items_center().text_size(10.5).text_color(t.muted)
        .children(key.map((s) => h_flex().flex_none().gap(4).items_center()
          .child(div().size(6).flex_none().rounded(2).bg(this.tint(t, s)))
          .child(`${count[s]} ${SAY[s]}`)))))
      .child(v_flex().flex_1().min_h(0).px(collapsed ? 0 : 8).pb(14).overflow_y_scrollbar().mode("always").track_scroll(this.scroll)
        // A block above (another mod's) growing, or the window resizing, shrinks this list and can push the active space out.
        .on_size_change((_size, cx) => { if (this.activeAt >= 0) { this.scroll.scroll_to_item(this.activeAt); cx.notify(); } })
        .on_mouse_up("left", (_e, cx) => { this.pressed = null; cx.notify(); })
        .children(list)
        // On the rail the agents follow the spaces, numbered in the list's order.
        .when(collapsed && this.order.length > 0, el => el
          .child(div().h(1).my(6).mx(10).flex_none().bg(t.border))
          .children(this.order.map((a, i) => this.railAgent(a, i, t)))))
      .when(collapsed, el => el.child(h_flex().h(28).flex_none().items_center().justify_center()
        .child(div().id("collapse").text_size(13).text_color(t.dim).hover(s => s.text_color(t.foreground)).on_click(toggleSidebar).child("»"))));
  }
}
