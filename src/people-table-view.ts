/**
 * The page the chat app draws for people search (see src/people-table.ts).
 * One self-contained file: no outside scripts, fonts or pictures, and no build
 * step. It talks to the chat app with the MCP Apps messages (spec 2026-01-26):
 * JSON-RPC over postMessage.
 *
 * Rules it keeps:
 *  - Never a blank box: the HTML itself starts as a loading table with words in
 *    it, and every failure ends in a sentence.
 *  - Every button that spends credits has its cost on it, and closes while its look-up runs.
 *  - Every row has the same height and every button sits in its own column.
 *  - It never retries a paid call. When an answer doesn't arrive it says so and
 *    offers a free check instead.
 *  - Going back a page uses the copy it already has, so it costs nothing.
 *  - Text from the server is only ever added as text, never as HTML.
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
  --brand: #3f4fd8;
  --brand-soft: #eceefc;
  color-scheme: light;
}
:root[data-theme="dark"] {
  --bg: var(--color-background-primary, #2b2b29);
  --soft: var(--color-background-secondary, #353533);
  --text: var(--color-text-primary, #f6f5f1);
  --dim: var(--color-text-secondary, #c2c0b6);
  --line: var(--color-border-tertiary, #4a4945);
  --bad: var(--color-text-danger, #ee8884);
  --brand: #aab4ff;
  --brand-soft: #353a5e;
  color-scheme: dark;
}
* { box-sizing: border-box; }
html, body { margin: 0; background: transparent; }
body { font: 14px/1.4 var(--font-sans, system-ui, sans-serif); color: var(--text); }
#app { padding: 16px; min-height: 120px; }
.top { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; margin-bottom: 12px; }
h1 { font-size: 16px; line-height: 1.4; font-weight: 600; margin: 0; }
p { margin: 2px 0 0; }
.dim { color: var(--dim); }
.small { font-size: 12px; }
.cut { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
table { width: 100%; border-collapse: collapse; table-layout: fixed; }
th { height: 32px; padding: 0 12px 0 0; text-align: left; font-size: 12px; font-weight: 500; color: var(--dim); border-bottom: 1px solid var(--line); }
td { height: 60px; padding: 6px 12px 6px 0; border-bottom: 1px solid var(--line); vertical-align: middle; }
th:last-child, td:last-child { padding-right: 0; }
.w1 { width: 33%; } .w2 { width: 24%; }
.who { display: flex; align-items: center; gap: 10px; }
.who > div { min-width: 0; flex: 1 1 0; }
.face { flex: 0 0 32px; width: 32px; height: 32px; line-height: 32px; border-radius: 50%; text-align: center; font-size: 12px; font-weight: 600; background: var(--soft); color: var(--dim); }
.name { font-weight: 600; }
.on { display: none; }
button { font: inherit; font-size: 13px; color: var(--text); background: var(--bg); border: 1px solid var(--line); border-radius: 8px; height: 32px; padding: 0 10px; cursor: pointer; white-space: nowrap; }
button.get { width: 124px; padding: 0; color: var(--brand); }
button.get:hover:enabled { background: var(--brand-soft); border-color: transparent; }
button.next { color: var(--brand); }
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
  button.get { width: 100%; }
  .end { align-items: center; }
}
</style>
</head>
<body>
<div id="app">
  <div class="top"><div><h1>Finding people…</h1><p class="dim small" id="wait">PeakAI is searching.</p></div></div>
  <table aria-hidden="true"><tbody>
    <tr><td class="w1"><div class="who"><span class="face"></span><div><span class="bar"></span></div></div></td><td class="w2"><span class="bar"></span></td><td><span class="bar"></span></td><td><span class="bar"></span></td></tr>
    <tr><td class="w1"><div class="who"><span class="face"></span><div><span class="bar"></span></div></div></td><td class="w2"><span class="bar"></span></td><td><span class="bar"></span></td><td><span class="bar"></span></td></tr>
    <tr><td class="w1"><div class="who"><span class="face"></span><div><span class="bar"></span></div></div></td><td class="w2"><span class="bar"></span></td><td><span class="bar"></span></td><td><span class="bar"></span></td></tr>
  </tbody></table>
</div>
<div id="live" class="sr" role="status" aria-live="polite"></div>
<script>
(function () {
  "use strict";
  var app = document.getElementById("app");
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
    if (m.method === "ui/notifications/tool-result") onResult(m.params || {});
    else if (m.method === "ui/notifications/tool-cancelled") { if (!pages.length) sayOnly("The search was stopped", "No table to show."); }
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
  var pages = [], at = 0, credits = null, prices = {}, got = {}, doing = {}, running = 0, mixed = false, note = "", calls = {};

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

  /** Title and one quiet line on the left, one link on the right. The same on every screen. */
  function top(title, line, test, url, urlText) {
    return add(el("div", "top"),
      add(el("div"), el("h1", "", title), line ? el("p", "dim", line) : null, test ? el("p", "dim small", "Test data, not real people") : null),
      link(url, urlText));
  }

  /** A sentence instead of a table. Used for every state that has no rows. */
  function sayOnly(title, more, test, url, urlText) {
    app.replaceChildren(top(title, more, test, url, urlText));
    live.textContent = title + " " + (more || "");
    size();
  }

  function onResult(res) {
    var d = res.structuredContent;
    if (!d) { try { d = JSON.parse(res.content[0].text); } catch (e) { d = null; } }
    if (d && d.view === "people_table" && d.error) return fail(d);
    if (res.isError) return sayOnly("The search didn't work", (res.content && res.content[0] && res.content[0].text) || "Ask Claude to try again.");
    if (!d || d.view !== "people_table" || !Array.isArray(d.leads)) return sayOnly("This table couldn't be drawn", "The people are in Claude's written answer.");
    if (!d.total) return sayOnly("No one found", "No credits were used. Ask Claude for a wider search.", d.test);
    if (!d.leads.length) return sayOnly("No one on this page", "No credits were used.", d.test);
    pages = [d]; at = 0; credits = d.credits; prices = d.prices || {};
    draw();
    restore(d.search_id);
  }
  function fail(d) {
    if (d.error.code === "out_of_credits") return sayOnly("Not enough credits", d.error.message.replace("Not enough credits. ", ""), d.test, d.view_url, "Add credits");
    sayOnly("The search didn't work", d.error.message, d.test);
  }

  /** Opened again later: bring back what was already paid for. Free. */
  function restore(id) {
    if (!calls.state) return Promise.resolve(false);
    return call(calls.state, { search_id: id }, FREE_WAIT).then(function (res) {
      var d = res.structuredContent;
      if (res.isError || !d || !d.known) return false;
      Object.keys(d.contacts).forEach(function (lead) {
        Object.keys(d.contacts[lead]).forEach(function (t) { got[lead + ":" + t] = d.contacts[lead][t].value; delete doing[lead + ":" + t]; });
      });
      credits = d.credits;
      draw();
      return d;
    }).catch(function () { return false; });
  }

  function reveal(row, t) {
    var key = row.id + ":" + t[0];
    if (doing[key] || key in got) return;
    doing[key] = "run"; note = ""; running++;
    if (running > 1) mixed = true;
    draw();
    call(calls.reveal, { search_id: pages[0].search_id, lead_id: row.id, type: t[0], price_shown: prices[t[0]] }, PAID_WAIT).then(function (res) {
      var d = res.structuredContent || {};
      delete doing[key];
      if (d.credits) credits = d.credits;
      if (d.prices) prices = d.prices;
      if (d.error) note = d.error.message;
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
      if (!running && mixed) { mixed = false; restore(pages[0].search_id); }
    });
  }

  /** What is left once the look-ups still running are paid. */
  function spare() {
    if (!credits) return Infinity;
    return Object.keys(doing).reduce(function (n, k) { return doing[k] === "run" ? n - (prices[k.split(":")[1]] || 0) : n; }, credits.remaining);
  }

  /** No answer came, so it may or may not be paid. Look, free, before the button opens again. */
  function check(key) {
    doing[key] = "check"; draw();
    restore(pages[0].search_id).then(function (d) {
      if (!(key in got)) {
        if (d && d.running.indexOf(key) < 0) { delete doing[key]; note = "That look-up didn't go through, and you weren't charged."; }
        else doing[key] = "unsure";
      }
      draw();
    });
  }

  /** Lets Claude know what the user has on screen, for the next thing they ask. Sends no message. */
  function tellClaude() {
    if (!host.updateModelContext) return;
    var lines = [];
    pages.forEach(function (p) {
      p.leads.forEach(function (r) {
        TYPES.forEach(function (t) { var v = got[r.id + ":" + t[0]]; if (v) lines.push(r.name + " (" + r.company + "), " + t[2] + ": " + v); });
      });
    });
    ask("ui/update-model-context", { content: [{ type: "text", text: "Contacts the user got on the people table:\\n" + lines.join("\\n") }] }, FREE_WAIT).catch(function () {});
  }

  function go(n) {
    if (n < pages.length) { at = n; note = ""; draw(); return; }
    var next = pages[pages.length - 1].next_page;
    if (!next || doing.page) return;
    note = ""; doing.page = "load";
    draw();
    call(calls.page, { search_id: pages[0].search_id, page: next.page }, PAID_WAIT).then(function (res) {
      var d = res.structuredContent || {};
      delete doing.page;
      if (d.credits) credits = d.credits;
      if (d.error) note = d.error.message;
      else if (res.isError || !Array.isArray(d.leads)) doing.page = "unsure";
      else { pages.push(d); at = pages.length - 1; live.textContent = "Page " + d.page; }
    }, function () { doing.page = "unsure"; }).then(draw);
  }

  /** One contact of one person: a button, the value, or a short word on why not. */
  function cell(row, t) {
    var td = el("td"), key = row.id + ":" + t[0], price = prices[t[0]], d = doing[key];
    if (key in got) return add(td, got[key] ? el("span", "got", got[key]) : el("span", "dim small", "Not found, free"));
    var b;
    if (d === "unsure") {
      add(td, el("div", "small", "May be charged"));
      b = button("Check, free", "get", function () { check(key); });
      b.setAttribute(ARIA, "No answer came for the " + t[2] + " of " + row.name + ", and it may have been charged. Check, free");
    } else if (d) b = button(d === "check" ? "Checking…" : "Looking…", "get", null, true);
    else {
      b = button(t[3] + " · " + cr(price), "get", function () { reveal(row, t); }, spare() < price);
      b.setAttribute(ARIA, "Get " + t[2] + " for " + row.name + ", " + cr(price) + " if found");
    }
    return add(td, b);
  }

  function cutText(cls, text) { var e = el("span", "cut " + cls, text); e.title = text; return e; }
  function initials(name) { return (name || "?").split(/\\s+/).slice(0, 2).map(function (w) { return w.charAt(0); }).join("").toUpperCase(); }

  function draw() {
    var p = pages[at];
    if (!p) return;
    var canGet = Boolean(calls.reveal);
    var table = el("table"), hr = el("tr"), body = el("tbody");
    [["Person", "w1"], ["Company", "w2"]].concat(canGet ? TYPES.map(function (t) { return [t[1], ""]; }) : []).forEach(function (h) {
      var th = el("th", h[1], h[0]); th.scope = "col"; add(hr, th);
    });
    p.leads.forEach(function (row) {
      var face = el("span", "face", initials(row.name));
      face.setAttribute("aria-hidden", "true");
      var job = cutText("dim small", row.title || "");
      // On a phone the company column is hidden and its name joins this line.
      if (row.company) { var co = el("span", "on", (row.title ? ", " : "") + row.company); job.appendChild(co); job.title += (row.title ? ", " : "") + row.company; }
      var tr = add(el("tr"),
        add(el("td", "w1"), add(el("div", "who"), face, add(el("div"), cutText("name", row.name || "Name not shown"), job))),
        add(el("td", "w2 off"), cutText("", row.company || ""), cutText("dim small", row.location || "")));
      if (canGet) TYPES.forEach(function (t) { add(tr, cell(row, t)); });
      add(body, tr);
    });
    add(table, add(el("thead"), hr), body);

    var from = (p.page - 1) * pages[0].count + 1, next = pages[pages.length - 1].next_page;
    var left = add(el("div"), el("div", "", "People " + from + " to " + (from + p.leads.length - 1) + " of " + p.total));
    if (credits) add(left, el("div", "dim small", cr(credits.remaining) + " left, " + credits.used + " used here"));

    var nav = el("div", "pages"), b;
    if (at > 0) { b = button("‹", "", function () { go(at - 1); }); b.setAttribute(ARIA, "Back a page, free"); add(nav, b); }
    if (at < pages.length - 1) { b = button("›", "", function () { go(at + 1); }); b.setAttribute(ARIA, "Next page, free"); add(nav, b); }
    else if (doing.page === "unsure") add(nav, el("span", "small", "The next page didn't arrive, and it may be charged. Ask Claude for your balance."));
    else if (next && calls.page) add(nav, button(doing.page ? "Loading…" : "Next " + next.rows + " · " + cr(next.cost) + " ›", "next", function () { go(pages.length); }, doing.page || spare() < next.cost));

    var msg = note;
    if (!msg && !canGet) msg = "To get an email or phone number, ask Claude.";
    var low = canGet && TYPES.filter(function (t) { return credits && prices[t[0]] > credits.remaining; }).map(function (t) { return t[2]; });
    if (!msg && low && low.length) msg = "Not enough credits left for a " + low.join(" or ") + ".";

    var focus = document.activeElement && document.activeElement.getAttribute && document.activeElement.getAttribute(ARIA);
    app.replaceChildren(top(p.total + (p.total === 1 ? " person" : " people") + " found", p.filters, p.test, p.view_url, "Open in PeakAI"), table);
    if (msg) { var m = el("p", note ? "bad small" : "dim small", msg); m.style.marginTop = "12px"; if (note) m.setAttribute("role", "alert"); app.appendChild(m); }
    app.appendChild(add(el("div", "end"), left, nav));
    if (focus) app.querySelectorAll("button").forEach(function (x) { if (x.getAttribute(ARIA) === focus) x.focus(); });
    size();
  }

  // ---- start ----
  window.addEventListener("error", function () { if (!pages.length) sayOnly("This table couldn't be drawn", "The people are in Claude's written answer."); });
  var slow = setTimeout(function () {
    var w = document.getElementById("wait");
    if (w) w.textContent = "Still searching. The people will also be in Claude's written answer.";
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
    if (host.serverTools) calls = { page: "people_table_test", reveal: "people_table_test_reveal", state: "people_table_test_state" };
    connected = true;
    look(r.hostContext || {});
    post({ method: "ui/notifications/initialized", params: {} });
    size();
  }).catch(function () {
    clearTimeout(slow);
    if (!pages.length) sayOnly("This app couldn't load the table", "The people are in Claude's written answer.");
  });
})();
</script>
<noscript>The people are in Claude's written answer.</noscript>
</body>
</html>
`;
