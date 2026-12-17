// Every tab of the shown space, opened from the tab bar's "+N" when some don't fit: click or Enter goes there, × closes.
// props { tabs: { [id]: { name, icon, tint, issue, hidden } } } as cc-tabs drew them; order, status and selection are live.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { spaces, run, props, closeOverlay, theme } from "herdr";

const STATUS = { blocked: "needs you", working: "working", done: "done" };

export default class TabList extends View {
  init(_props, cx) {
    this.at = 0;
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  // Tabs left out of the bar first: they are what the list was opened for.
  rows() {
    const drawn = props()?.tabs ?? {};
    const tabs = (spaces().find((s) => s.active)?.tabs ?? []).filter((c) => drawn[c.id]).map((c) => ({ ...c, ...drawn[c.id] }));
    return [...tabs.filter((c) => c.hidden), ...tabs.filter((c) => !c.hidden)];
  }

  go(c) {
    closeOverlay(props().overlay);
    run("tab.select", { id: c.id });
    run("layout.select", { stack: "center", child: "main" });
  }

  render() {
    const t = theme(), rows = this.rows();
    if (this.at >= rows.length) this.at = Math.max(0, rows.length - 1);
    const firstShown = rows.findIndex((c) => !c.hidden);
    const head = (text) => div().px(9).pt(7).pb(4).flex_none().text_size(11).text_color(t.dim).child(text);
    const row = (c, i) => h_flex().id(`tl-${c.id}`).h(31).px(9).gap(9).rounded(7).items_center().flex_none()
      .text_color(c.active ? t.foreground : t.muted).when(i === this.at, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
      .on_click(() => this.go(c))
      .when(Boolean(c.icon), el => el.child(c.tint ? svg(c.icon).size(14).flex_none().text_color(t.muted) : image(c.icon).size(14).flex_none()))
      .child(div().flex_1().min_w(0).truncate().child(c.name))
      .when(Boolean(c.issue), el => el.child(div().flex_none().text_size(11).text_color(t.accent).child(c.issue)))
      .when(Boolean(STATUS[c.status]), el => el.child(div().flex_none().text_size(11).text_color(t[c.status]).child(STATUS[c.status])))
      .child(div().id(`tl-close-${c.id}`).flex_none().p(3).rounded(4).text_color(t.dim).hover(s => s.text_color(t.foreground)).tooltip(`Close ${c.name}`)
        .on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); })
        .child(svg("mods/pane/close.svg").size(12)));
    return v_flex().id("cc-tablist").track_focus(this.handle).size_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .on_key_down((e, cx) => {
        if (!rows.length) return;
        if (e.key === "down") this.at = (this.at + 1) % rows.length;
        else if (e.key === "up") this.at = (this.at + rows.length - 1) % rows.length;
        else if (e.key === "enter") this.go(rows[this.at]);
        else return;
        cx.notify();
      })
      .child(v_flex().flex_1().min_h(0).overflow_y_scrollbar()
        .children(rows.flatMap((c, i) => [
          i === 0 && c.hidden ? head("Not in the bar") : null,
          i === firstShown ? head("In the bar") : null,
          row(c, i),
        ].filter(Boolean))));
  }
}
