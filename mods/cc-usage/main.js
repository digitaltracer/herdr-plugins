// Claude Code and Codex plan usage at the foot of the sidebar, in the form the window's height has room for:
// a bar per limit with its reset time in a tall window, one line per limit in a medium one, one row of
// percentages in a short one. A limit at 70% or more always gets its bar and reset time.
// Reads shared "cc.usage" (cc-status fetches it) and "cc.window.height" (cc-rail measures it); a click asks for fresh numbers.

import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { shared, setShared, theme, run, layout } from "herdr";

const AGENTS = [{ key: "claude", name: "Claude" }, { key: "codex", name: "Codex" }];
const ROW = 44, HEAD = 22, PAD = 20, GAP = 8, BAR_GAP = 6;
const LINE = 22, LINE_GAP = 2, CHIP = 20, CHIPS_PAD = 12, CHIP_GAP = 8;
// About how wide a character of the one-row form is (px): how many limits fit on a row is worked out, not measured.
const CHAR = 6.6;
// Window heights (px): one line per limit from MEDIUM, the full bars from TALL.
const MEDIUM = 800, TALL = 1200;
const HOT = 70;

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// "full", "lines" or "row". The sidebar's rail, and a window nobody has measured yet, keep the full bars.
function form() {
  const height = shared("cc.window.height");
  if (!height || height >= TALL || (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160) return "full";
  return height >= MEDIUM ? "lines" : "row";
}

// A plan's own window ("Weekly", "5-hour"), not a model's ("Fable weekly").
const plain = (w) => /^(weekly|5-hour|\d+h|limit)$/i.test(w.label);
// A limit's name once it stands without its agent's heading: "Claude weekly", "Fable weekly".
const named = (a, w) => (plain(w) ? `${a.name} ${w.label.toLowerCase()}` : w.label);
// And at its shortest: "Claude", "Fable"; "Claude wk" and "Claude 5h" when the plan has both.
const brief = (a, w, both) => (!plain(w) ? w.label.replace(/ weekly$/i, "") : /^weekly$/i.test(w.label) ? (both ? `${a.name} wk` : a.name) : `${a.name} ${w.label.replace(/-hour$/i, "h")}`);

// "resets in 25m", "resets at 14:20" (today), "resets on Mon 02:29" (another day).
function resets(at) {
  if (!at) return "";
  const m = Math.round((at - Date.now()) / 60_000);
  if (m <= 0) return "resetting now";
  if (m < 60) return `resets in ${m}m`;
  const d = new Date(at), time = d.toTimeString().slice(0, 5);
  if (d.toDateString() === new Date().toDateString()) return `resets at ${time}`;
  return `resets on ${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getDay()]} ${time}`;
}

export default class Usage extends View {
  init(_props, cx) {
    this.height = 0;
    cx.timer.every(60_000, (cx) => cx.notify());
  }

  render(cx) {
    const t = theme();
    const data = shared("cc.usage") ?? {};
    const shown = AGENTS.filter((a) => data[a.key]?.windows?.length || data[a.key]?.error);
    const kind = form();
    const tone = (w) => (w.used >= 90 ? t.blocked : w.used >= HOT ? t.working : t.muted);

    // Name and percentage (what you glance at), the bar, then when it frees up.
    const bar = (w, key, label = w.label) => v_flex().id(key).h(ROW).flex_none().justify_center().gap(4)
      .child(h_flex().justify_between().text_size(11.5)
        .child(div().text_color(t.muted).child(label))
        .child(div().font_medium().text_color(w.used >= HOT ? tone(w) : t.foreground).child(`${Math.round(w.used)}%`)))
      .child(div().h(5).w_full().rounded(3).bg(t.raised)
        .child(div().h(5).rounded(3).bg(tone(w)).w(`${Math.max(2, w.used)}%`)))
      .when(Boolean(w.resetsAt), (el) => el.child(div().text_size(10.5).text_color(t.dim).truncate().child(resets(w.resetsAt))));
    // The same on one line; the reset time is the tooltip.
    const line = (w, key, label) => h_flex().id(key).h(LINE).flex_none().items_center().gap(10).text_size(11.5)
      .when(Boolean(w.resetsAt), (el) => el.tooltip(`${label} ${resets(w.resetsAt)}`))
      .child(div().w(84).flex_none().truncate().text_color(t.muted).child(label))
      .child(div().flex_1().h(4).rounded(2).bg(t.raised).child(div().h(4).rounded(2).bg(tone(w)).w(`${Math.max(2, w.used)}%`)))
      .child(div().w(30).flex_none().text_right().child(`${Math.round(w.used)}%`));
    const short = (x) => brief(x.a, x.w, (data[x.a.key].windows ?? []).filter(plain).length > 1);
    const chip = (x) => h_flex().id(x.key).flex_none().gap(4).text_size(11.5)
      .when(Boolean(x.w.resetsAt), (el) => el.tooltip(`${named(x.a, x.w)} ${resets(x.w.resetsAt)}`))
      .child(div().text_color(t.muted).child(short(x)))
      .child(`${Math.round(x.w.used)}%`);
    const chipWidth = (x) => (short(x).length + `${Math.round(x.w.used)}%`.length) * CHAR + 4;

    // rows: what the block shows, top to bottom, each with its height; the block is as tall as they are.
    const rows = [];
    let pad = PAD, gap = LINE_GAP;
    if (kind === "full") {
      gap = GAP;
      for (const a of shown) {
        const bars = data[a.key].windows ?? [];
        rows.push({ h: HEAD + bars.length * ROW + Math.max(0, bars.length - 1) * BAR_GAP, el: v_flex().flex_none()
          .child(h_flex().h(HEAD).items_center().gap(6).text_size(11.5)
            .child(div().font_medium().text_color(t.foreground).child(a.name))
            .when(Boolean(data[a.key].error), (el) => el.child(div().flex_1().min_w(0).truncate().text_size(10.5).text_color(t.blocked).child(data[a.key].error))))
          .child(v_flex().gap(BAR_GAP).children(bars.map((w, n) => bar(w, `${a.key}-${n}`)))) });
      }
    } else {
      const all = shown.flatMap((a) => (data[a.key].windows ?? []).map((w, n) => ({ a, w, key: `${a.key}-${n}` })));
      for (const a of shown) if (data[a.key].error) rows.push({ h: LINE, el: h_flex().h(LINE).flex_none().items_center().gap(6).text_size(11.5)
        .child(div().flex_none().text_color(t.muted).child(a.name))
        .child(div().flex_1().min_w(0).truncate().text_size(10.5).text_color(t.blocked).child(data[a.key].error)) });
      // A limit that is running out says when it frees up, whatever the window's height.
      for (const x of all.filter((x) => x.w.used >= HOT)) rows.push({ h: ROW + 4, el: bar(x.w, x.key, named(x.a, x.w)).mb(4) });
      const calm = all.filter((x) => x.w.used < HOT);
      if (kind === "lines") for (const x of calm) rows.push({ h: LINE, el: line(x.w, x.key, named(x.a, x.w)) });
      else {
        if (calm.length === all.length) pad = CHIPS_PAD;
        // As many to a row as fit the sidebar's width; a full row spreads to both edges.
        const room = (find(layout(), "sidebar")?.size?.px ?? 268) - 28;
        const lines = [];
        for (const x of calm) {
          const last = lines.at(-1);
          if (last && last.width + CHIP_GAP + chipWidth(x) <= room) { last.some.push(x); last.width += CHIP_GAP + chipWidth(x); }
          else lines.push({ some: [x], width: chipWidth(x) });
        }
        lines.forEach(({ some }, i) => rows.push({ h: CHIP, el: h_flex().h(CHIP).flex_none().items_center().gap(CHIP_GAP)
          .when(some.length > 2 || (lines.length > 1 && i < lines.length - 1), (el) => el.justify_between()).children(some.map(chip)) }));
      }
    }

    // The block fits its rows: grow or shrink it when the form or the limits change.
    const height = rows.length ? pad + rows.reduce((h, r) => h + r.h, 0) + gap * (rows.length - 1) : 0;
    if (height !== this.height) {
      this.height = height;
      cx.spawn(async () => { run("layout.resize", { id: "usage", px: Math.max(height, 1) }); });
    }

    return v_flex().id("cc-usage").size_full().px(14).py(pad / 2).gap(gap).bg(t.chrome).border_t(1).border_color(t.border)
      .on_click(() => setShared("cc.usage.request", Date.now()))
      .children(rows.map((r) => r.el));
  }
}
