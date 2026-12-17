import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, panes, run, openOverlay, theme, window, shared, layout, settings, nextCommand } from "herdr";

// Cloned from Herdr's `tabs` (0.1.15). The side panels are ours: cc-rail draws their buttons and sends clicks here.
const PANELS = ["inbox", "linear", "tasks", "files", "changes"];
const GAP = 3, MORE = 44;
// When tabs don't fit, the ones that need you leave the bar last: then finished, working, idle.
const KEEP = { blocked: 0, done: 1, working: 2 };

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The Linear issue a tab works on, by its panes' branch (as cc-linear links them).
function issueOf(tabId, issues, allPanes) {
  const branches = allPanes.filter((p) => p.tab === tabId && p.branch).map((p) => p.branch.toLowerCase());
  return issues.find((i) => branches.some((b) => b === (i.branchName ?? "").toLowerCase() || b.includes(i.identifier.toLowerCase())))?.identifier ?? null;
}

function togglePanel(id) {
  const root = layout(), panel = find(root, "panel"), body = find(root, "panel-body");
  if (panel && !panel.hidden && body?.active === id) run("layout.hide", { id: "panel" });
  else { run("layout.select", { stack: "panel-body", child: id }); run("layout.show", { id: "panel" }); }
}

export default class Tabs extends View {
  init(_props, cx) {
    this.pressed = null;
    this.widths = {};
    this.stripWidth = 0;
    this.panels = JSON.parse(localStorage.getItem("panels") ?? "{}");
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (PANELS.includes(c)) togglePanel(c);
        if (c === "terminals") run("layout.select", { stack: "center", child: "main" });
        if (c === "board") run("layout.select", { stack: "center", child: "board" });
        cx.notify();
      }
    });
  }

  // The side panel is remembered per space: switching shows that space's choice
  // (closed if it never had one), and opening or closing it records it.
  syncPanel(space, panel, body, enabled) {
    if (!space || !panel) return;
    const now = panel.hidden ? null : body?.active ?? null;
    if (space.id !== this.space) {
      const first = this.space === undefined;
      this.space = space.id; this.pending = null;
      if (!(first && !(space.id in this.panels))) {
        const stored = this.panels[space.id] ?? null, want = enabled.includes(stored) ? stored : null;
        if (want !== now) {
          this.pending = { want, until: Date.now() + 1000 };
          if (want) { run("layout.select", { stack: "panel-body", child: want }); run("layout.show", { id: "panel" }); }
          else run("layout.hide", { id: "panel" });
          return;
        }
      }
    }
    // Until the restore lands (or something else won), the old state isn't a choice.
    if (this.pending) {
      if (this.pending.want !== now && Date.now() < this.pending.until) return;
      this.pending = null;
    }
    if (this.panels[space.id] === now) return;
    this.panels[space.id] = now;
    localStorage.setItem("panels", JSON.stringify(this.panels));
  }

  // Tabs that don't fit the bar, by each tab's measured width (a guess until it has been drawn once).
  // The selected tab always stays; the rest go idle first and from the right.
  overflow(tabs, drawn) {
    const hidden = new Set();
    if (!this.stripWidth) return hidden;
    const width = (c) => this.widths[c.id]
      ?? 45 + Math.min(170, drawn[c.id].name.length * 6.6) + (drawn[c.id].issue ? 52 : 0) + (c.status && c.status !== "idle" ? 19 : 0) + (c.active ? 19 : 0);
    const need = () => tabs.reduce((sum, c) => (hidden.has(c.id) ? sum : sum + width(c) + GAP), -GAP);
    if (need() <= this.stripWidth) return hidden;
    const room = this.stripWidth - MORE - GAP;
    const leaving = tabs.map((c, i) => ({ c, i })).filter((x) => !x.c.active)
      .sort((a, b) => ((KEEP[b.c.status] ?? 3) - (KEEP[a.c.status] ?? 3)) || (b.i - a.i));
    for (const { c } of leaving) {
      if (need() <= room) break;
      hidden.add(c.id);
    }
    return hidden;
  }

  render() {
    const t = theme();
    const space = spaces().find(p => p.active);
    const shown = space?.tabs ?? [];
    const stop = (_e, cx) => cx.stop_propagation();
    const issues = shared("cc.linear")?.issues ?? [], allPanes = panes();
    // What each tab shows, for the bar and for the list of tabs that don't fit.
    const drawn = Object.fromEntries(shown.map((c) => {
      const program = allPanes.find(p => p.tab === c.id && p.program?.agent)?.program ?? allPanes.find(p => p.tab === c.id)?.program;
      return [c.id, { name: /^tb\d+$/.test(c.name) ? program?.name ?? "Terminal" : c.name, icon: program?.icon ?? null, tint: Boolean(program?.tint), issue: issueOf(c.id, issues, allPanes) }];
    }));
    for (const id of Object.keys(this.widths)) if (!drawn[id]) delete this.widths[id];
    const hidden = this.overflow(shown, drawn);
    const waiting = shown.filter((c) => hidden.has(c.id) && c.status === "blocked").length;
    const button = (id, label, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop).on_click(action).child(label);
    const item = (c) => {
      const { name, icon, tint, issue } = drawn[c.id];
      return h_flex().id(`tab-${c.id}`).h(29).px(10).gap(7).rounded(7).items_center().flex_none().text_size(12.8)
        .on_size_change((size, cx) => { if (this.widths[c.id] !== size.width) { this.widths[c.id] = size.width; cx.notify(); } })
        .border(1).border_color(c.active ? t.border : t.chrome).bg(c.active ? t.raised : t.chrome).text_color(c.active ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover))
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = c.id; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (from !== null && from !== c.id) run("tab.move", { id: from, index: shown.findIndex(x => x.id === c.id) + 1 });
          else { run("tab.select", { id: c.id }); run("layout.select", { stack: "center", child: "main" }); }
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(icon), el => el.child(tint ? svg(icon).size(14).text_color(t.muted) : image(icon).size(14)))
        .child(div().max_w(170).truncate().child(c.zoomed ? `${name} Z` : name))
        .when(Boolean(issue), el => el.child(div().text_size(11).text_color(t.accent).child(issue)))
        .when(c.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(c.status === "blocked" || c.status === "done", el => el.child(div().size(6).rounded(3).bg(t[c.status])))
        .when(c.active, el => el.child(div().id(`close-${c.id}`).text_color(t.dim).on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); }).child(svg("mods/pane/close.svg").size(12))));
    };
    // "+N": the tabs left out, in a list with every tab's full name. Red while one of them needs you.
    const more = () => {
      const label = `${hidden.size} more ${hidden.size === 1 ? "tab" : "tabs"}${waiting ? `, ${waiting} ${waiting === 1 ? "needs" : "need"} you` : ""}`;
      return h_flex().id("tab-more").h(26).w(MORE).flex_none().gap(2).items_center().justify_center().rounded(6).text_size(11.5).font_semibold()
        .text_color(waiting ? t.blocked : t.muted).hover(s => s.bg(t.hover)).tooltip(label).accessibility_label(label)
        .on_mouse_down("left", stop)
        .on_click(() => openOverlay({ mod: "cc-tablist", kind: "popup", width: 300, height: Math.min(460, 68 + shown.length * 31),
          props: { tabs: Object.fromEntries(shown.map((c) => [c.id, { ...drawn[c.id], hidden: hidden.has(c.id) }])) } }))
        .child(svg("mods/cc-tabs/more.svg").size(12)).child(`+${hidden.size}`);
    };
    const root = layout(), sidebar = find(root, "sidebar"), w = window();
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(10, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 10;
    this.syncPanel(space, find(root, "panel"), find(root, "panel-body"), PANELS);
    const center = find(root, "center")?.active ?? "main";
    const seg = (id, label, icon) => h_flex().id(`center-${id}`).h(24).px(9).gap(5).items_center().rounded(5).text_size(12)
      .bg(center === id ? t.selected : t.chrome).text_color(center === id ? t.foreground : t.muted)
      .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
      .on_click(() => run("layout.select", { stack: "center", child: id }))
      .child(svg(icon).size(13)).child(label);
    return h_flex().size_full().min_w(0).px(10).pl(lightsPadding).gap(3).items_center().bg(t.chrome).border_b(1).border_color(t.border)
      .on_mouse_up("left", () => { this.pressed = null; })
      .on_scroll_wheel(e => { if (Math.abs(e.delta.y) >= 1) run(e.delta.y > 0 ? "tab.prev" : "tab.next"); })
      .when(Boolean(find(root, "center")), el => el
        .child(h_flex().flex_none().p(2).gap(2).rounded(7).border_1().border_color(t.border)
          .child(seg("main", "Terminals", "mods/workspace-chrome/terminal.svg"))
          .child(seg("board", "Board", "mods/cc-tabs/board.svg")))
        .child(div().w(1).h(18).mx(5).bg(t.border)))
      .child(h_flex().id("tab-strip").flex_1().min_w(0).h_full().items_center().gap(GAP).overflow_hidden()
        .on_size_change((size, cx) => { if (this.stripWidth !== size.width) { this.stripWidth = size.width; cx.notify(); } })
        .children(shown.filter((c) => !hidden.has(c.id)).map(item))
        .when(hidden.size > 0, el => el.child(more())))
      .child(button("tab-new", "+", () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 })))
      .when(w?.buttons, el => el.child(button("minimize", w.platform === "windows" ? svg("mods/tabs/win-min.svg").size(16) : "−", () => run("window.minimize")))
        .child(button("maximize", w.platform === "windows" ? svg(`mods/tabs/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", () => run("window.maximize")))
        .child(button("close-window", w.platform === "windows" ? svg("mods/tabs/win-close.svg").size(16) : svg("mods/pane/close.svg").size(13), () => run("window.close"))));
  }
}
