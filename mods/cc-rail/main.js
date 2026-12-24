// The side-panel buttons, as a rail on the window's right edge beside where the panel opens.
// cc-tabs owns the panels: a click here sends it the same command its keys do.
// It runs the window's full height but for the bars above and below, so it also measures the window: shared "cc.window.height".

import { View, div, svg } from "gpui-kit";
import { v_flex } from "gpui-base";
import { agents, run, theme, shared, setShared, layout } from "herdr";

const PANELS = [
  { id: "inbox", label: "Inbox", icon: "mods/cc-tabs/inbox.svg" },
  { id: "linear", label: "Linear", icon: "mods/cc-tabs/linear.svg" },
  { id: "tasks", label: "Tasks", icon: "mods/cc-tabs/tasks.svg" },
  { id: "files", label: "Files", icon: "mods/files/file.svg" },
  { id: "changes", label: "Changes", icon: "mods/changes/changes.svg" },
];

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// Keep in step with cc-inbox's sections.
const inboxCount = () =>
  agents().filter((a) => a.status === "blocked" || (a.status === "done" && shared("cc.inbox.dismissed")?.[a.address] !== (a.since ?? a.seq))).length +
  (shared("cc.github")?.prs ?? []).filter((p) => p.ci === "fail").length +
  (shared("cc.github")?.reviews ?? []).length +
  (shared("cc.settings")?.slack?.enabled === false ? 0 : (shared("cc.slack")?.items ?? []).filter((s) => s.kind === "ask" && !s.ticked).length);

export default class Rail extends View {
  render() {
    const t = theme();
    const root = layout(), panel = find(root, "panel"), body = find(root, "panel-body");
    const count = inboxCount();
    const button = ({ id, label, icon }) => {
      const on = panel && !panel.hidden && body?.active === id;
      const counted = id === "inbox" && count > 0;
      const name = counted ? `${label}: ${count} waiting` : label;
      return v_flex().id(`rail-${id}`).w(30).py(7).gap(3).flex_none().items_center().rounded(6)
        .bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted).hover(s => s.bg(t.hover))
        .tooltip(name).accessibility_label(name)
        .on_click(() => run(`cc-tabs.${id}`))
        .child(svg(icon).size(16))
        .when(counted, el => el.child(div().text_size(10.5).font_semibold().text_color(t.blocked).child(String(count))));
    };
    return v_flex().id("cc-rail").size_full().pt(8).gap(4).items_center().bg(t.chrome).border_l(1).border_color(t.border)
      // To the nearest 10 px: mods that size themselves by it (the usage bars) redraw on each change.
      .on_size_change((size, cx) => {
        const bars = (find(layout(), "work")?.children ?? []).filter((c) => c.id !== "work-row").reduce((n, c) => n + (c.size?.px ?? 0), 0);
        const height = Math.round((size.height + bars) / 10) * 10;
        if (height !== shared("cc.window.height")) cx.spawn(async () => { setShared("cc.window.height", height); });
      })
      // "I don't use Linear" (settings) hides its button.
      .children(PANELS.filter((p) => p.id !== "linear" || shared("cc.settings")?.linear?.enabled !== false).map(button));
  }
}
