/**
 * The page the chat app draws for people search, for an export, and for a bulk
 * look-up of a pasted list (see src/people-table.ts). One table for all three.
 * One self-contained file: no outside scripts, fonts or pictures, and no build
 * step. It talks to the chat app with the MCP Apps messages (spec 2026-01-26):
 * JSON-RPC over postMessage.
 *
 * Rules it keeps:
 *  - Never a blank box: the HTML itself starts as a loading table with words in
 *    it, and every failure ends in a sentence.
 *  - Every button that spends credits has its cost on it, and closes while its look-up runs.
 *  - Every row has the same height and every button sits in its own column.
 *  - Ticked people are looked up 5 at a time, so one lost answer never hides more
 *    than 5 and "Stop" works. A total on a button leaves out what is already paid for.
 *  - It never retries a paid call by itself. When an answer doesn't arrive it
 *    says so and offers a free check. The server charges once either way.
 *  - No price, no button: prices come from the server, free, when it opens.
 *  - Paging through people it already has costs nothing.
 *  - Text from the server is only ever added as text, never as HTML.
 *
 *  - The logo is the website's own (peakai: public/brand/peakai-logo.svg and
 *    peakai-logo-on-dark.svg, the same shapes, only the word's colour differs).
 *    It is in the HTML itself, so it is there from the first moment, on every screen.
 *
 * Inside the script below, write no backticks and no dollar-brace: the whole
 * page is one template string.
 */
export const PEOPLE_TABLE_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>PeakAI people</title>
<style>
:root {
  --bg: var(--color-background-primary, #ffffff);
  --soft: var(--color-background-secondary, #f4f4f2);
  --text: var(--color-text-primary, #191917);
  --dim: var(--color-text-secondary, #4d4d49);
  --line: var(--color-border-tertiary, #dddcd6);
  --bad: var(--color-text-danger, #7f2c28);
  --brand: #7a2fcc;
  --brand-soft: #f4ecfc;
  --word: #111827;
  color-scheme: light;
}
:root[data-theme="dark"] {
  --bg: var(--color-background-primary, #2b2b29);
  --soft: var(--color-background-secondary, #353533);
  --text: var(--color-text-primary, #f6f5f1);
  --dim: var(--color-text-secondary, #c2c0b6);
  --line: var(--color-border-tertiary, #4a4945);
  --bad: var(--color-text-danger, #ee8884);
  --brand: #d3adf7;
  --brand-soft: #46345c;
  --word: #ffffff;
  color-scheme: dark;
}
* { box-sizing: border-box; }
html, body { margin: 0; background: transparent; }
body { font: 14px/1.4 var(--font-sans, system-ui, sans-serif); color: var(--text); }
#app { padding: 16px; min-height: 120px; }
.brand { display: flex; align-items: center; justify-content: space-between; gap: 16px; min-height: 32px; margin-bottom: 14px; }
.logo { display: block; flex: none; height: 32px; width: 100px; }
.word { fill: var(--word); }
.top { margin-bottom: 8px; }
h1 { font-size: 16px; line-height: 1.4; font-weight: 600; margin: 0; }
p { margin: 2px 0 0; }
.dim { color: var(--dim); }
.small { font-size: 12px; }
.cut { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
table { width: 100%; border-collapse: collapse; table-layout: fixed; }
th { height: 32px; padding: 0 12px 0 0; text-align: left; font-size: 12px; font-weight: 500; color: var(--dim); border-bottom: 1px solid var(--line); }
td { height: 56px; padding: 4px 12px 4px 0; border-bottom: 1px solid var(--line); vertical-align: middle; }
td > div.small { line-height: 15px; }
th:last-child, td:last-child { padding-right: 0; }
.w1 { width: 36%; } .w2 { width: 22%; }
.who { display: flex; align-items: center; gap: 10px; }
.who > div { min-width: 0; flex: 1 1 0; }
.face { flex: 0 0 32px; width: 32px; height: 32px; line-height: 32px; border-radius: 50%; text-align: center; font-size: 12px; font-weight: 600; background: var(--soft); color: var(--dim); }
.name { font-weight: 600; }
.tick { flex: none; display: flex; align-items: center; gap: 10px; cursor: pointer; white-space: nowrap; }
.tick > * { flex: none; }
.tick input { width: 18px; height: 18px; margin: 0; accent-color: var(--brand); cursor: inherit; }
.many { display: flex; align-items: center; justify-content: space-between; gap: 8px 16px; min-height: 32px; margin: 12px 0 8px; }
.many + p { margin: 0 0 8px; }
.many .acts { white-space: nowrap; }
.many .acts button + button { margin-left: 8px; }
.on { display: none; }
button { font: inherit; font-size: 13px; color: var(--text); background: var(--bg); border: 1px solid var(--line); border-radius: 8px; height: 32px; padding: 0 10px; cursor: pointer; white-space: nowrap; }
button.get { width: 124px; padding: 0; color: var(--brand); }
button.get:hover:enabled { background: var(--brand-soft); border-color: transparent; }
button.next, button.all { color: var(--brand); }
button.all:hover:enabled { background: var(--brand-soft); border-color: transparent; }
button:disabled { cursor: default; opacity: .5; }
a { color: var(--dim); font-size: 13px; text-decoration: none; white-space: nowrap; }
a:hover { text-decoration: underline; }
button:focus-visible, a:focus-visible { outline: 2px solid var(--brand); outline-offset: 2px; }
.got { user-select: all; font-size: 13px; font-weight: 500; overflow-wrap: anywhere; }
.bad { color: var(--bad); }
.end { display: flex; align-items: center; justify-content: space-between; gap: 16px; min-height: 32px; margin-top: 12px; }
.pages { white-space: nowrap; text-align: right; }
.pages > * + * { margin-left: 8px; }
.pages > span { white-space: normal; }
.bar { display: block; height: 10px; border-radius: 5px; background: var(--soft); }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
@media (max-width: 560px) {
  thead, .off { display: none; }
  .on { display: inline; }
  table, tbody { display: block; }
  tr { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 12px 0; border-bottom: 1px solid var(--line); }
  td { display: block; height: auto; border: 0; padding: 0; flex: 1 1 0; min-width: 0; }
  td.w1 { flex: 0 0 100%; width: 100%; }
  button, button.get { height: 44px; }
  .tick { min-width: 28px; min-height: 44px; }
  .many { flex-wrap: wrap; min-height: 44px; margin: 4px 0 0; }
  .many .acts { flex: 1 1 100%; }
  .many + p { margin: 8px 0 0; }
  .many .acts button { display: block; width: 100%; }
  .many .acts button + button { margin: 8px 0 0; }
  button.get { width: 100%; }
  .end { align-items: center; }
}
</style>
</head>
<body>
<div id="app">
  <div class="brand"><svg class="logo" viewBox="0 0 100.01 32" role="img" aria-label="PeakAI"><defs><linearGradient id="pk" x1="0" y1="0" x2="32" y2="32" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#B261F2"/><stop offset="1" stop-color="#7A2FCC"/></linearGradient></defs><path d="M7.5 0 L24.5 0 C28.64225 0 32 3.3577500000000002 32 7.5 L32 24.5 C32 28.64225 28.64225 32 24.5 32 L7.5 32 C3.3577500000000002 32 0 28.64225 0 24.5 L0 7.5 C0 3.3577500000000002 3.3577500000000002 0 7.5 0 Z" fill="url(#pk)"/><path d="M19.15 4.75 L8.35 18.25 L15.1 18.25 L12.85 27.25 L23.65 13.75 L16.9 13.75 Z" fill="#fff"/><path d="M42.91 22.52L45.25 22.52L45.25 18.11L47.75 18.11C50.76 18.11 52.38 16.30 52.38 13.79C52.38 11.31 50.79 9.48 47.79 9.48L42.91 9.48ZM45.25 16.18L45.25 11.44L47.43 11.44C49.21 11.44 49.99 12.40 49.99 13.79C49.99 15.19 49.21 16.18 47.45 16.18ZM58.24 22.72C60.42 22.72 61.94 21.68 62.41 20.09L60.32 19.67C60.02 20.50 59.26 20.94 58.27 20.94C56.81 20.94 55.82 20.01 55.76 18.27L62.56 18.27L62.56 17.55C62.56 14.12 60.48 12.61 58.09 12.61C55.29 12.61 53.49 14.68 53.49 17.69C53.49 20.75 55.29 22.72 58.24 22.72ZM55.76 16.72C55.87 15.41 56.71 14.40 58.10 14.40C59.46 14.40 60.22 15.32 60.35 16.72ZM66.80 22.72C68.32 22.72 69.25 22.01 69.68 21.17L69.76 21.17L69.76 22.52L71.94 22.52L71.94 15.98C71.94 13.38 69.79 12.61 67.95 12.61C65.99 12.61 64.38 13.45 63.80 15.17L65.91 15.60C66.15 14.95 66.82 14.36 67.96 14.36C69.07 14.36 69.67 14.92 69.67 15.88L69.67 15.92C69.67 16.59 68.95 16.62 67.25 16.80C65.36 17.01 63.52 17.57 63.52 19.77C63.52 21.70 64.93 22.72 66.80 22.72ZM67.38 21.03C66.42 21.03 65.73 20.59 65.73 19.75C65.73 18.85 66.50 18.48 67.52 18.34C68.11 18.26 69.38 18.10 69.68 17.86L69.68 19.01C69.68 20.09 68.78 21.03 67.38 21.03ZM73.91 22.52L76.18 22.52L76.18 19.23L77.02 18.33L80.04 22.52L82.77 22.52L78.76 16.96L82.54 12.74L79.88 12.74L76.35 16.68L76.18 16.68L76.18 9.48L73.91 9.48ZM82.89 22.52L85.45 22.52L86.52 19.29L91.39 19.29L92.50 22.52L95.06 22.52L90.41 9.48L87.44 9.48ZM87.14 17.41L87.69 15.75C88.05 14.58 88.44 13.12 88.90 11.30C89.39 13.10 89.80 14.55 90.18 15.75L90.75 17.41ZM98.69 9.48L96.36 9.48L96.36 22.52L98.69 22.52Z" class="word"/></svg><span id="open"></span></div>
  <div id="view">
  <div class="top"><h1>Finding people…</h1><p class="dim" id="wait">One moment.</p></div>
  <table aria-hidden="true"><tbody>
    <tr><td class="w1"><div class="who"><span class="face"></span><div><span class="bar"></span></div></div></td><td class="w2"><span class="bar"></span></td><td><span class="bar"></span></td><td><span class="bar"></span></td></tr>
    <tr><td class="w1"><div class="who"><span class="face"></span><div><span class="bar"></span></div></div></td><td class="w2"><span class="bar"></span></td><td><span class="bar"></span></td><td><span class="bar"></span></td></tr>
    <tr><td class="w1"><div class="who"><span class="face"></span><div><span class="bar"></span></div></div></td><td class="w2"><span class="bar"></span></td><td><span class="bar"></span></td><td><span class="bar"></span></td></tr>
  </tbody></table>
  </div>
</div>
<div id="live" class="sr" role="status" aria-live="polite"></div>
<script>
(function () {
  "use strict";
  var app = document.getElementById("app"), view = document.getElementById("view");
  var live = document.getElementById("live");
  var TYPES = [["work_email", "Work email", "work email", "Email"], ["phone_no", "Phone", "phone number", "Phone"]];
  var ARIA = "aria-label";
  var PAID_WAIT = 90000, FREE_WAIT = 20000;

  // ---- talking to the chat app ----
  var nextId = 1, waiting = {}, host = {}, connected = false;
  function post(msg) { msg.jsonrpc = "2.0"; window.parent.postMessage(msg, "*"); }
  function ask(method, params, ms) {
    return new Promise(function (resolve, reject) {
      var id = nextId++;
      var timer = setTimeout(function () { delete waiting[id]; reject(new Error("no answer")); }, ms);
      waiting[id] = { ok: resolve, no: reject, timer: timer };
      post({ id: id, method: method, params: params });
    });
  }
  function call(name, args, ms) { return ask("tools/call", { name: name, arguments: args }, ms); }

  window.addEventListener("message", function (ev) {
    var m = ev.data;
    if (ev.source !== window.parent || !m || m.jsonrpc !== "2.0") return;
    if (m.method === undefined) {
      var w = waiting[m.id];
      if (!w) return;
      delete waiting[m.id];
      clearTimeout(w.timer);
      if (m.error) w.no(new Error(m.error.message || "refused")); else w.ok(m.result || {});
      return;
    }
    if (m.id !== undefined) {
      if (m.method === "ping" || m.method === "ui/resource-teardown") post({ id: m.id, result: {} });
      else post({ id: m.id, error: { code: -32601, message: "Method not found" } });
      return;
    }
    if (m.method === "ui/notifications/tool-input") onInput((m.params && m.params.arguments) || {});
    else if (m.method === "ui/notifications/tool-result") onResult(m.params || {});
    else if (m.method === "ui/notifications/tool-cancelled") { if (!rows.length) sayOnly("This was stopped", "No table to show."); }
    else if (m.method === "ui/notifications/host-context-changed") look(m.params || {});
  });

  function look(ctx) {
    var root = document.documentElement;
    if (ctx.theme) root.setAttribute("data-theme", ctx.theme);
    var vars = (ctx.styles && ctx.styles.variables) || {};
    Object.keys(vars).forEach(function (k) { if (vars[k] && k.slice(0, 2) === "--") root.style.setProperty(k, vars[k]); });
    var s = ctx.safeAreaInsets;
    if (s) app.style.padding = [s.top, s.right, s.bottom, s.left].map(function (n) { return 14 + (n || 0) + "px"; }).join(" ");
  }

  var lastH = 0;
  function size() {
    if (!connected) return;
    var h = Math.ceil(app.getBoundingClientRect().height);
    if (h > 0 && h !== lastH) { lastH = h; post({ method: "ui/notifications/size-changed", params: { height: h } }); }
  }

  // ---- what is on the table ----
  // rows: everyone loaded so far. next: the next people and their price, or null. got: contact values, null = not found.
  var SHOW = 10;
  var rows = [], first = [], at = 0, start = 1, total = 0, search = "", line = "", url = "", next = null, credits = null, prices = null;
  var got = {}, doing = {}, running = 0, mixed = false, note = "", calls = {}, loading = false;
  // kind: "search", "export" or "list". asked: what the tool was asked for. ticked: people chosen for one press.
  // many: the run for ticked people. cols: the contact columns. bad: list rows with no answer, and why.
  var kind = "search", asked = {}, ticked = {}, many = null, cols = TYPES, bad = {}, foot = "", exported = 0;
  var AT_ONCE = 5;

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }
  function add(parent) { for (var i = 1; i < arguments.length; i++) if (arguments[i]) parent.appendChild(arguments[i]); return parent; }
  function cr(n) { return n + (n === 1 ? " credit" : " credits"); }
  function button(text, cls, fn, off) { var b = el("button", cls, text); b.type = "button"; b.disabled = !!off; b.onclick = fn; return b; }

  function link(url, text) {
    if (!/^https:\\/\\//.test(url || "")) return null;
    var a = el("a", "", text + " ↗");
    a.href = url; a.target = "_blank"; a.rel = "noopener noreferrer";
    a.onclick = function (ev) {
      if (!host.openLinks) return;
      ev.preventDefault();
      ask("ui/open-link", { url: url }, FREE_WAIT).catch(function () {});
    };
    return a;
  }

  /** Title and one quiet line, under the logo. The link sits beside the logo. The same on every screen. */
  function top(title, more, href) {
    document.getElementById("open").replaceChildren.apply(document.getElementById("open"), [link(href, "Open in PeakAI")].filter(Boolean));
    return add(el("div", "top"), el("h1", "", title), more ? el("p", "dim", more) : null);
  }

  /** A sentence instead of a table. Used for every state that has no rows. */
  function sayOnly(title, more, href) {
    view.replaceChildren(top(title, more, href));
    live.textContent = title + " " + (more || "");
    size();
  }

  function plural(n, one, more) { return n + " " + (n === 1 ? one : more || one + "s"); }

  /** What the tool was asked for. It comes before the answer, so the wait can say what is being done. */
  function onInput(args) {
    asked = args;
    if (rows.length || !document.getElementById("wait")) return;
    var n = (args.profile_urls || args.lead_ids || []).length, h = view.querySelector("h1");
    if (args.profile_urls) h.textContent = "Looking up " + plural(n, "person", "people") + "…";
    else if (args.lead_ids) h.textContent = "Getting " + plural(n, "person", "people") + "…";
  }

  /** The tool's answer, the same text every app gets. */
  function onResult(res) {
    var text = (res.content && res.content[0] && res.content[0].text) || "", d = null;
    if (res.isError) {
      text = text.replace(/^Error: /, "");
      return sayOnly(/not enough credits/i.test(text) ? "Not enough credits" : asked.profile_urls || asked.lead_ids ? "This didn't work" : "The search didn't work", text.replace(/^Not enough credits\\. ?/, "") || "Ask Claude to try again.");
    }
    try { d = JSON.parse(text); } catch (e) { d = null; }
    if (d && Array.isArray(d.results) && LIST[d.type]) return onList(d);
    if (d && d.found && typeof d.exported === "number") return onExport(d);
    if (!d || !Array.isArray(d.leads) || !d.search_id) return sayOnly("This table couldn't be drawn", "The people are in Claude's written answer.");
    if (!d.leads.length) return sayOnly(d.total ? "No one on this page" : "No one found", "No credits were used." + (d.total ? "" : " Ask Claude for a wider search."));
    rows = d.leads; at = 0; start = d.page || 1; total = d.total || rows.length; search = d.search_id; url = d.view_url;
    first = rows.map(function (r) { return r.id; });
    load();
  }

  /** A pasted list: who was found, in the order it was given. Nothing here costs more, so there are no paid buttons. */
  var LIST = { work_email: "Work email", phone_no: "Phone", email: "Personal email" };
  function onList(d) {
    if (!d.results.length) return sayOnly("No one was looked up", /credit/.test(d.aborted || "") ? "Not enough credits. No credits were used." : "No credits were used.");
    var t = [d.type, LIST[d.type]], what = { work_email: "work email", phone_no: "phone number", email: "personal email" }[d.type];
    kind = "list"; cols = [t]; at = 0;
    rows = d.results.map(function (r, i) {
      var id = "p" + i;
      if (r.status === "found") got[id + ":" + t[0]] = Array.isArray(r.value) ? r.value.join(", ") : String(r.value);
      else if (r.status === "not_found") got[id + ":" + t[0]] = null;
      else bad[id] = r.message || "No answer";
      return { id: id, name: handle(r.profile_url) };
    });
    total = rows.length;
    line = d.found + " of " + plural(total, "person", "people") + " found" + (d.not_found ? ". Not found is free" : "") + ".";
    foot = "Charged " + cr(d.credits_charged_total || 0);
    if (typeof d.credits_remaining === "number") credits = d.credits_remaining;
    var left = d.requested - d.duplicates_removed - d.processed;
    if (d.aborted === "out_of_credits") note = "Your credits ran out" + (left > 0 ? ", so " + plural(left, "person was", "people were") + " not looked up." : ".");
    else if (d.aborted) note = Object.keys(bad).map(function (k) { return bad[k]; })[0] || "";
    live.textContent = d.found + " " + what + (d.found === 1 ? "" : "s") + " found";
    draw();
  }

  /** The name part of a profile address. It is not turned into a person's name, because that would be a guess. */
  function handle(u) {
    var m = /\\/in\\/([^/?#]+)/.exec(u || ""), s = m ? m[1] : String(u || "");
    try { return decodeURIComponent(s); } catch (e) { return s; }
  }

  /** An export: the answer holds only counts, so the people are read from the search, free. */
  function onExport(d) {
    var ids = (asked.lead_ids || []).filter(function (x, i, a) { return typeof x === "string" && a.indexOf(x) === i; });
    var people = plural(d.exported, "person", "people") + " exported";
    var counts = TYPES.concat([["email", "", "personal email"]]).filter(function (t) { return d.found[t[0]]; }).map(function (t) { return plural(d.found[t[0]], t[2]); }).join(", ");
    var plain = (counts ? "With " + counts + "." : "No contacts on them yet.") + " The full list is in your PeakAI history.";
    if (!ids.length || !asked.search_id || !calls.state) return sayOnly(people, plain);
    kind = "export"; exported = d.exported; first = ids; search = asked.search_id; rows = [];
    load().then(function () { if (!rows.length) sayOnly(people, plain); });
  }

  /** Prices, balance, and what was already paid for. Free. Also how a table that is opened again gets everything back. */
  function load() {
    if (!calls.state) { draw(); return Promise.resolve(null); }
    loading = true; draw();
    return call(calls.state, { search_id: search, lead_ids: first, only: kind === "export" }, FREE_WAIT).then(function (res) {
      var d = res.structuredContent;
      if (res.isError || !d || !d.people) { note = (d && d.error && d.error.message) || ""; return null; }
      if (d.people.length >= rows.length) rows = d.people;
      Object.keys(d.contacts).forEach(function (k) { got[k] = d.contacts[k]; delete doing[k]; });
      d.running.forEach(function (k) { if (!doing[k]) doing[k] = "unsure"; });
      credits = d.credits; prices = d.prices; next = d.next; line = d.filters || line; total = d.total || total; url = d.view_url || url;
      return d;
    }).catch(function () { return null; }).then(function (d) { loading = false; draw(); return d; });
  }

  function reveal(row, t) {
    var key = row.id + ":" + t[0];
    if (doing[key] || key in got) return;
    doing[key] = "run"; note = ""; running++;
    if (running > 1) mixed = true;
    draw();
    call(calls.contact, { search_id: search, lead_id: row.id, type: t[0], price_shown: prices[t[0]] }, PAID_WAIT).then(function (res) {
      var d = res.structuredContent || {};
      delete doing[key];
      if (typeof d.credits === "number") credits = d.credits;
      if (d.prices) prices = d.prices;
      if (d.error && d.error.code !== "unsure" && d.error.code !== "running") note = d.error.message;
      else if (res.isError || !("value" in d)) doing[key] = "unsure";
      else {
        got[key] = d.value;
        live.textContent = d.value ? row.name + ", " + t[2] + ": " + d.value : "No " + t[2] + " found for " + row.name + ". Not charged.";
        tellClaude();
      }
    }, function () { doing[key] = "unsure"; }).then(function () {
      running--;
      draw();
      // Several ran side by side, so their balances may have come back out of order. Read the true one, free.
      if (!running && mixed) { mixed = false; load(); }
    });
  }

  // ---- ticked people, one press ----

  /** The ticked people whose contact of this type is not there yet and not being looked up. */
  function open(t) {
    return rows.filter(function (r) { var k = r.id + ":" + t[0]; return ticked[r.id] && !(k in got) && !doing[k]; });
  }

  function getMany(t) {
    var list = open(t);
    if (many || !list.length) return;
    list.forEach(function (r) { doing[r.id + ":" + t[0]] = "wait"; });
    many = { t: t, all: list.length, done: 0, found: 0, left: list, stop: "" };
    note = "";
    step();
  }

  /** The next 5. Each person is charged once at the server, so a lost answer or a second table can't pay twice. */
  function step() {
    var t = many.t, part = many.stop ? [] : many.left.splice(0, AT_ONCE);
    if (!part.length) return endMany();
    part.forEach(function (r) { doing[r.id + ":" + t[0]] = "run"; });
    running++;
    if (running > 1) mixed = true;
    draw();
    call(calls.contact, { search_id: search, lead_ids: part.map(function (r) { return r.id; }), type: t[0], price_shown: prices[t[0]] }, PAID_WAIT).then(function (res) {
      var d = res.structuredContent || {}, by = {}, no = 0, why = "";
      if (!Array.isArray(d.results)) { if (d.error && d.error.code !== "unsure") { part.forEach(function (r) { delete doing[r.id + ":" + t[0]]; }); many.stop = d.error.message; return; } throw new Error("no answer"); }
      d.results.forEach(function (x) { by[x.lead_id] = x; });
      if (typeof d.credits === "number") credits = d.credits;
      if (d.prices) prices = d.prices;
      part.forEach(function (r) {
        var key = r.id + ":" + t[0], x = by[r.id] || { error: { code: "unsure" } };
        delete doing[key];
        if ("value" in x) { got[key] = x.value; if (x.value) many.found++; many.done++; return; }
        no++;
        if (x.error.code === "unsure" || x.error.code === "running") doing[key] = "unsure";
        else why = x.error.message;
        if (x.error.code === "out_of_credits" || x.error.code === "price_changed") many.stop = x.error.message;
      });
      if (why) many.why = why;
      if (no === part.length && !many.stop) many.stop = why || "No clear answer came, so I stopped there.";
      tellClaude();
    }).catch(function () {
      part.forEach(function (r) { doing[r.id + ":" + t[0]] = "unsure"; });
      many.stop = "An answer got lost, so I stopped there. Nothing is charged twice.";
      many.lost = true;
    }).then(function () {
      running--;
      step();
    });
  }

  function endMany() {
    var m = many, n = m.left.length;
    m.left.forEach(function (r) { delete doing[r.id + ":" + m.t[0]]; });
    many = null;
    // Those not reached stay ticked. The others are done with.
    var keep = {};
    m.left.forEach(function (r) { keep[r.id] = true; });
    ticked = keep;
    note = m.stop && m.stop !== "user" ? m.stop + (n ? " " + plural(n, "person was", "people were") + " not looked up." : "") : m.why || "";
    live.textContent = plural(m.found, m.t[2]) + " found for " + plural(m.done, "person", "people") + ". " + note;
    draw();
    if (running) return;
    // A lost answer: look, free, what did arrive. Also reads the true balance when presses ran side by side.
    if (m.lost || mixed) {
      var was = note;
      mixed = false;
      load().then(function (d) {
        if (d && m.lost) Object.keys(doing).forEach(function (k) { if (doing[k] === "unsure" && d.running.indexOf(k) < 0) delete doing[k]; });
        if (m.lost) tellClaude();
        note = was; draw();
      });
    }
  }

  function tickBox(label, on, off, fn) {
    var b = el("input"); b.type = "checkbox"; b.checked = on; b.disabled = off; b.setAttribute(ARIA, label);
    b.onchange = function () { note = ""; fn(b.checked); draw(); };
    return b;
  }

  /** The line above the table: tick everyone shown, and a button per contact type with the most it can cost. */
  function manyLine(page) {
    var line = el("div", "many"), n = Object.keys(ticked).length;
    if (many) {
      var b = button(many.stop ? "Stopping…" : "Stop", "", function () { many.stop = "user"; draw(); }, Boolean(many.stop) || !many.left.length);
      b.setAttribute(ARIA, "Stop after the ones being looked up now");
      return [add(line, el("span", "", "Getting " + many.t[2] + "s, " + (many.all - many.left.length) + " of " + many.all + "…"), add(el("div", "acts"), b))];
    }
    var can = page.filter(canTick), all = can.length > 0 && can.every(function (r) { return ticked[r.id]; });
    var box = tickBox("Tick everyone shown", all, !can.length, function (on) { can.forEach(function (r) { if (on) ticked[r.id] = true; else delete ticked[r.id]; }); });
    add(line, add(el("label", "tick"), box, el("span", n ? "" : "dim", n ? n + " ticked" : "Tick all " + page.length)));
    var acts = el("div", "acts"), short = [];
    if (n && prices) TYPES.forEach(function (t) {
      var k = open(t).length, cost = k * prices[t[0]];
      if (!k || typeof prices[t[0]] !== "number") return;
      var no = spare() < cost, b = button("Get " + plural(k, t[0] === "phone_no" ? "phone" : "email") + " · up to " + cr(cost), "all", function () { getMany(t); }, no);
      b.setAttribute(ARIA, "Get " + plural(k, t[2]) + ", up to " + cr(cost));
      add(acts, b);
      if (no) short.push(plural(k, t[2]) + " can cost up to " + cr(cost));
    });
    if (acts.childNodes.length) add(line, acts);
    return [line, short.length ? el("p", "dim small", short.join(", and ") + ". You have " + spare() + ". Untick some to go on.") : null];
  }
  function canTick(r) { return TYPES.some(function (t) { return !((r.id + ":" + t[0]) in got); }); }

  /** What is left once the look-ups still running, or waiting their turn, are paid. */
  function spare() {
    if (credits === null) return Infinity;
    return Object.keys(doing).reduce(function (n, k) { return doing[k] === "run" || doing[k] === "wait" ? n - ((prices && prices[k.split(":")[1]]) || 0) : n; }, credits);
  }

  /** No answer came, so it may or may not be paid. Look, free, before the button opens again. */
  function check(key) {
    doing[key] = "check"; note = "";
    load().then(function (d) {
      if (key in got) { tellClaude(); return; }
      if (d && d.running.indexOf(key) < 0) { delete doing[key]; note = "That look-up gave no answer. You can press again. It is never charged twice."; }
      else { doing[key] = "unsure"; note = "No answer yet. Check again in a minute, free."; }
      draw();
    });
  }

  /** Lets Claude know what the user has on screen, for the next thing they ask. Sends no message. */
  function tellClaude() {
    if (!host.updateModelContext) return;
    var lines = [], more = rows.filter(function (r) { return first.indexOf(r.id) < 0; });
    rows.forEach(function (r) {
      TYPES.forEach(function (t) { var v = got[r.id + ":" + t[0]]; if (v) lines.push(r.name + " (" + r.company + "), " + t[2] + ": " + v); });
    });
    var text = [];
    if (lines.length) text.push("Contacts the user got on the people table, already paid for:\\n" + lines.join("\\n"));
    if (more.length) text.push("More people the user loaded on the table (search_id " + search + "), already paid for:\\n" + more.map(function (r) { return r.name + ", " + (r.title || "") + ", " + (r.company || "") + ", lead id " + r.id; }).join("\\n"));
    if (text.length) ask("ui/update-model-context", { content: [{ type: "text", text: text.join("\\n\\n") }] }, FREE_WAIT).catch(function () {});
  }

  function more() {
    if (!next || doing.page) return;
    note = ""; doing.page = "run";
    draw();
    call(calls.next, { search_id: search, last_lead_id: rows[rows.length - 1].id, price_shown: next.cost }, PAID_WAIT).then(function (res) {
      var d = res.structuredContent || {};
      delete doing.page;
      if (typeof d.credits === "number") credits = d.credits;
      if (d.prices) prices = d.prices;
      if (d.next !== undefined) next = d.next;
      if (d.error) note = d.error.message;
      else if (res.isError || !Array.isArray(d.people)) note = "The next people didn't arrive. You can press again. They are never charged twice.";
      else if (!d.people.length) note = "No one new on that page, so it was free.";
      else {
        at = Math.floor(rows.length / SHOW);
        rows = rows.concat(d.people);
        if (d.total) total = d.total;
        Object.keys(d.contacts || {}).forEach(function (k) { got[k] = d.contacts[k]; });
        live.textContent = d.people.length + " more people";
        tellClaude();
      }
    }, function () { delete doing.page; note = "The next people didn't arrive. You can press again. They are never charged twice."; }).then(draw);
  }

  /** One contact of one person: a button, the value, or a short word on why not. */
  function cell(row, t) {
    if (bad[row.id]) { var no = el("span", "dim small", "No answer"); no.title = bad[row.id]; return add(el("td"), no); }
    var td = el("td"), key = row.id + ":" + t[0], price = prices ? prices[t[0]] : undefined, d = doing[key];
    if (key in got) return add(td, got[key] ? el("span", "got", got[key]) : el("span", "dim small", "Not found, free"));
    var b;
    if (d === "unsure") {
      add(td, el("div", "small", "May be charged"));
      b = button("Check, free", "get", function () { check(key); });
      b.setAttribute(ARIA, "No answer came for the " + t[2] + " of " + row.name + ", and it may have been charged. Check, free");
    } else if (d) b = button(d === "check" ? "Checking…" : d === "wait" ? "Waiting…" : "Looking…", "get", null, true);
    else if (typeof price !== "number") {
      if (!loading) return add(td, el("span", "dim small", "Price not loaded"));
      b = button(t[3] + " · …", "get", null, true);
    } else {
      // The export looked for it and it isn't there.
      if (kind === "export" && (asked.types || []).indexOf(t[0]) >= 0) add(td, el("div", "dim small", "Not found yet"));
      b = button(t[3] + " · " + cr(price), "get", function () { reveal(row, t); }, spare() < price);
      b.setAttribute(ARIA, "Get " + t[2] + " for " + row.name + ", " + cr(price) + " if found");
    }
    return add(td, b);
  }

  function cutText(cls, text) { var e = el("span", "cut " + cls, text); e.title = text; return e; }
  function initials(name) { return (name || "?").split(/\\s+/).slice(0, 2).map(function (w) { return w.charAt(0); }).join("").toUpperCase(); }

  function draw() {
    if (!rows.length) return;
    var list = kind === "list", canGet = Boolean(calls.contact) && !list, page = rows.slice(at * SHOW, (at + 1) * SHOW);
    var table = el("table"), hr = el("tr"), body = el("tbody");
    [["Person", "w1"]].concat(list ? [] : [["Company", "w2"]], canGet || list ? cols.map(function (t) { return [t[1], ""]; }) : []).forEach(function (h) {
      var th = el("th", h[1], h[0]); th.scope = "col"; add(hr, th);
    });
    page.forEach(function (row) {
      var face = el("span", "face", initials(row.name));
      face.setAttribute("aria-hidden", "true");
      var job = cutText("dim small", row.title || "");
      // On a phone the company column is hidden and its name joins this line.
      if (row.company) { var co = el("span", "on", (row.title ? ", " : "") + row.company); job.appendChild(co); job.title += (row.title ? ", " : "") + row.company; }
      var who = el("div", "who");
      if (canGet && prices) add(who, add(el("label", "tick"), tickBox("Tick " + row.name, Boolean(ticked[row.id]), Boolean(many) || !canTick(row), function (on) { if (on) ticked[row.id] = true; else delete ticked[row.id]; })));
      add(who, face, add(el("div"), cutText("name", row.name || "Name not shown"), list ? null : job));
      var tr = add(el("tr"), add(el("td", "w1"), who), list ? null : add(el("td", "w2 off"), cutText("", row.company || ""), cutText("dim small", row.location || "")));
      if (canGet || list) cols.forEach(function (t) { add(tr, cell(row, t)); });
      add(body, tr);
    });
    add(table, add(el("thead"), hr), body);

    var from = at * SHOW + 1;
    var left = add(el("div"), el("div", "", start > 1 ? "Page " + start + " of the search, " + rows.length + " people" : "People " + from + " to " + (from + page.length - 1) + " of " + Math.max(total, rows.length)));
    var money = [foot, credits !== null ? cr(credits) + " left" : ""].filter(Boolean).join(" · ");
    if (money) add(left, el("div", "dim small", money));

    var nav = el("div", "pages"), b, rest = total - rows.length;
    if (at > 0) { b = button("‹", "", function () { at--; note = ""; draw(); }); b.setAttribute(ARIA, "Back a page, free"); add(nav, b); }
    if (rows.length > (at + 1) * SHOW) { b = button("›", "", function () { at++; note = ""; draw(); }); b.setAttribute(ARIA, "Next page, free"); add(nav, b); }
    else if (next && calls.next) {
      b = button(doing.page ? "Loading…" : "Next " + next.rows + " · " + cr(next.cost) + " ›", "next", more, doing.page || spare() < next.cost);
      b.setAttribute(ARIA, doing.page ? "Loading the next people" : "Next " + next.rows + " people, " + cr(next.cost));
      add(nav, b);
    } else if (rest > 0 && !loading && start === 1 && kind === "search") add(nav, el("span", "dim small", "Ask Claude for the other " + rest));

    var msg = note;
    if (!msg && !canGet && !list) msg = "To get an email or phone number, ask Claude.";
    var low = prices && credits !== null ? TYPES.filter(function (t) { return prices[t[0]] > credits && page.some(function (r) { return !((r.id + ":" + t[0]) in got); }); }).map(function (t) { return t[2]; }) : [];
    var wants = Object.keys(ticked).length;
    if (!msg && !wants && low.length) msg = "Not enough credits left for a " + low.join(" or ") + ".";

    var focus = document.activeElement && document.activeElement.getAttribute && document.activeElement.getAttribute(ARIA);
    if (!msg && kind === "export" && (asked.types || []).indexOf("email") >= 0) msg = "Personal emails are on the full list in PeakAI.";
    if (!msg && kind === "export" && exported > rows.length) msg = "This table shows the first " + rows.length + ". Everyone is on the full list in PeakAI.";
    var title = list ? LIST[cols[0][0]] + "s for your list" : plural(kind === "export" ? exported : total, "person", "people") + (kind === "export" ? " exported" : " found");
    view.replaceChildren(top(title, line, url));
    if (canGet && prices) add.apply(null, [view].concat(manyLine(page)));
    view.appendChild(table);
    if (msg) { var m = el("p", note ? "bad small" : "dim small", msg); m.style.marginTop = "12px"; if (note) m.setAttribute("role", "alert"); view.appendChild(m); }
    if (canGet && !prices && !loading) view.appendChild(button("Load prices, free", "", function () { note = ""; load(); }));
    view.appendChild(add(el("div", "end"), left, nav));
    if (focus) app.querySelectorAll("button, input").forEach(function (x) { if (x.getAttribute(ARIA) === focus) x.focus(); });
    size();
  }

  // ---- start ----
  window.addEventListener("error", function () { if (!rows.length) sayOnly("This table couldn't be drawn", "The people are in Claude's written answer."); });
  var slow = setTimeout(function () {
    var w = document.getElementById("wait");
    if (w) w.textContent = "Still working on it. Claude's written answer comes too.";
    size();
  }, 15000);
  if (window.ResizeObserver) new ResizeObserver(size).observe(app);

  ask("ui/initialize", {
    appInfo: { name: "PeakAI people table", version: "1" },
    appCapabilities: { availableDisplayModes: ["inline"] },
    protocolVersion: "2026-01-26"
  }, 10000).then(function (r) {
    host = r.hostCapabilities || {};
    // Some apps draw the page but don't let it call tools. Then no buttons, and the table says to ask Claude.
    if (host.serverTools) calls = { next: "people_table_next", contact: "people_table_contact", state: "people_table_state" };
    connected = true;
    look(r.hostContext || {});
    post({ method: "ui/notifications/initialized", params: {} });
    size();
  }).catch(function () {
    clearTimeout(slow);
    if (!rows.length) sayOnly("This app couldn't load the table", "The people are in Claude's written answer.");
  });
})();
</script>
<noscript>The people are in Claude's written answer.</noscript>
</body>
</html>
`;
