/**
 * The page the chat app draws for people search (see src/people-table.ts).
 * One self-contained file: no outside scripts, fonts or pictures, and no build
 * step. It talks to the chat app with the MCP Apps messages (spec 2026-01-26):
 * JSON-RPC over postMessage.
 *
 * Rules it keeps:
 *  - Never a blank box: the HTML itself starts as a loading table with words in
 *    it, and every failure ends in a sentence.
 *  - Every button that spends credits has its cost on it. One look-up at a time.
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
#app { padding: 14px; min-height: 120px; }
header { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 10px; margin-bottom: 10px; }
h1 { font-size: 16px; font-weight: 600; margin: 0; }
.brand { color: var(--brand); font-weight: 700; }
.dim { color: var(--dim); }
.small { font-size: 12px; }
.tag { font-size: 12px; background: var(--soft); color: var(--dim); border-radius: 6px; padding: 1px 7px; }
table { width: 100%; border-collapse: collapse; table-layout: fixed; }
th { text-align: left; font-size: 12px; font-weight: 500; color: var(--dim); padding: 6px 10px 6px 0; border-bottom: 1px solid var(--line); }
td { padding: 10px 10px 10px 0; border-bottom: 1px solid var(--line); vertical-align: middle; overflow-wrap: anywhere; }
th:last-child, td:last-child { padding-right: 0; }
.c1 { width: 25%; } .c2 { width: 17%; } .c3 { width: 17%; }
.name { font-weight: 600; }
.acts { display: flex; flex-wrap: wrap; gap: 6px; }
button, a.btn { font: inherit; font-size: 13px; color: var(--text); background: var(--bg); border: 1px solid var(--line); border-radius: 8px; padding: 6px 10px; cursor: pointer; text-decoration: none; }
button.pay { color: var(--brand); background: var(--brand-soft); border-color: transparent; }
button:disabled { cursor: default; opacity: .55; }
button:focus-visible, a:focus-visible { outline: 2px solid var(--brand); outline-offset: 2px; }
.got { user-select: all; font-weight: 500; }
.line { width: 100%; }
.bad { color: var(--bad); }
footer { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; margin-top: 12px; }
.pager { display: flex; flex-wrap: wrap; gap: 6px; }
.say { background: var(--soft); border-radius: 10px; padding: 16px; }
.say p { margin: 0 0 4px; } .say p:last-child { margin: 0; }
.say .acts { margin-top: 10px; }
.bar { display: block; height: 10px; border-radius: 5px; background: var(--soft); }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
@media (max-width: 560px) {
  thead { display: none; }
  table, tbody, tr, td { display: block; width: auto; }
  tr { border-bottom: 1px solid var(--line); padding: 10px 0; }
  td { border: 0; padding: 0; }
  td.acts-cell { margin-top: 8px; }
  button, a.btn { min-height: 44px; display: inline-flex; align-items: center; }
  .acts > button { flex: 1 1 130px; justify-content: center; }
}
</style>
</head>
<body>
<div id="app">
  <header><h1><span class="brand">PeakAI</span> people</h1><span class="dim" id="wait">Finding people…</span></header>
  <table aria-hidden="true"><tbody>
    <tr><td class="c1"><span class="bar"></span></td><td class="c2"><span class="bar"></span></td><td class="c3"><span class="bar"></span></td><td><span class="bar"></span></td></tr>
    <tr><td><span class="bar"></span></td><td><span class="bar"></span></td><td><span class="bar"></span></td><td><span class="bar"></span></td></tr>
    <tr><td><span class="bar"></span></td><td><span class="bar"></span></td><td><span class="bar"></span></td><td><span class="bar"></span></td></tr>
  </tbody></table>
</div>
<div id="live" class="sr" role="status" aria-live="polite"></div>
<script>
(function () {
  "use strict";
  var app = document.getElementById("app");
  var live = document.getElementById("live");
  var TYPES = [["work_email", "Work email", "work email"], ["phone_no", "Phone", "phone number"]];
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
    else if (m.method === "ui/notifications/tool-cancelled") { if (!pages.length) sayOnly("The search was stopped.", "No table to show."); }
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
  var pages = [], at = 0, credits = null, prices = {}, got = {}, doing = {}, busy = false, note = "", calls = {};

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
    var a = el("a", "btn", text);
    a.href = url; a.target = "_blank"; a.rel = "noopener noreferrer";
    a.onclick = function (ev) {
      if (!host.openLinks) return;
      ev.preventDefault();
      ask("ui/open-link", { url: url }, FREE_WAIT).catch(function () {});
    };
    return a;
  }

  function head(data) {
    var h = add(el("header"), add(el("h1"), el("span", "brand", "PeakAI"), document.createTextNode(" people")));
    if (data && typeof data.total === "number") add(h, el("span", "dim", data.total + (data.total === 1 ? " match" : " matches") + (data.filters ? " for " + data.filters : "")));
    if (data && data.test) add(h, el("span", "tag", "Test data, not real people"));
    return h;
  }

  /** A sentence instead of a table. Used for every state that has no rows. */
  function sayOnly(title, more, extra, data) {
    var box = add(el("div", "say"), el("p", "name", title), more ? el("p", "dim", more) : null);
    if (extra) add(box, add(el("div", "acts"), extra));
    app.replaceChildren(head(data), box);
    live.textContent = title + " " + (more || "");
    size();
  }

  function onResult(res) {
    var d = res.structuredContent;
    if (!d) { try { d = JSON.parse(res.content[0].text); } catch (e) { d = null; } }
    if (d && d.view === "people_table" && d.error) return fail(d);
    if (res.isError) return sayOnly("The search didn't work.", (res.content && res.content[0] && res.content[0].text) || "Ask Claude to try again.");
    if (!d || d.view !== "people_table" || !Array.isArray(d.leads)) return sayOnly("This table couldn't be drawn.", "The people are in Claude's written answer.");
    if (!d.total) return sayOnly("No one matches this search.", "No credits were used. Ask Claude to use fewer or wider filters.", null, d);
    if (!d.leads.length) return sayOnly("There's no one on this page.", "No credits were used.", null, d);
    pages = [d]; at = 0; credits = d.credits; prices = d.prices || {};
    draw();
    restore(d.search_id);
  }
  function fail(d) {
    if (d.error.code === "out_of_credits") return sayOnly("You don't have enough credits for this.", d.error.message, link(d.view_url, "Add credits in PeakAI"), { test: d.test });
    sayOnly("The search didn't work.", d.error.message, null, { test: d.test });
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
    if (busy || doing[key] || key in got) return;
    busy = true; doing[key] = "run"; note = "";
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
    }, function () { doing[key] = "unsure"; }).then(function () { busy = false; draw(); });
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
    if (busy) return;
    if (n < pages.length) { at = n; note = ""; draw(); return; }
    var next = pages[pages.length - 1].next_page;
    if (!next) return;
    busy = true; note = ""; doing.page = "run";
    draw();
    call(calls.page, { search_id: pages[0].search_id, page: next.page }, PAID_WAIT).then(function (res) {
      var d = res.structuredContent || {};
      delete doing.page;
      if (d.credits) credits = d.credits;
      if (d.error) note = d.error.message;
      else if (res.isError || !Array.isArray(d.leads)) doing.page = "unsure";
      else { pages.push(d); at = pages.length - 1; live.textContent = "Page " + d.page; }
    }, function () { doing.page = "unsure"; }).then(function () { busy = false; draw(); });
  }

  function contact(row) {
    var box = el("div", "acts");
    TYPES.forEach(function (t) {
      var key = row.id + ":" + t[0], price = prices[t[0]], d = doing[key];
      if (key in got) add(box, got[key] ? el("span", "line got", got[key]) : el("span", "line dim small", "No " + t[2] + " found. Not charged."));
      else if (d === "unsure") add(box, el("span", "line small", "No answer yet for the " + t[2] + ". It may have been charged."), button("Check, free", "", function () { check(key); }, busy));
      else if (d) add(box, button(d === "check" ? "Checking…" : "Looking…", "pay", null, true));
      else if (!calls.reveal || typeof price !== "number") return;
      else {
        var b = button(t[1] + " · " + cr(price), "pay", function () { reveal(row, t); }, busy || (credits && credits.remaining < price));
        b.setAttribute("aria-label", "Get " + t[2] + " for " + row.name + ", " + cr(price) + " if found");
        add(box, b);
      }
    });
    if (!box.firstChild) add(box, el("span", "dim small", "Ask Claude for a contact."));
    return box;
  }

  function draw() {
    var p = pages[at];
    if (!p) return;
    var table = el("table"), hr = el("tr"), body = el("tbody");
    [["Person", "c1"], ["Company", "c2"], ["Location", "c3"], ["Contact, paid only if found", ""]].forEach(function (h) {
      var th = el("th", h[1], h[0]); th.scope = "col"; add(hr, th);
    });
    p.leads.forEach(function (row) {
      var last = add(el("td", "acts-cell"), contact(row));
      add(body, add(el("tr"),
        add(el("td"), el("div", "name", row.name || "Name not shown"), el("div", "dim small", row.title || "")),
        el("td", "", row.company || ""), el("td", "dim", row.location || ""), last));
    });
    add(table, add(el("thead"), hr), body);

    var left = el("div");
    if (credits) add(left, el("div", "", cr(credits.used) + " used here · " + credits.remaining + " left"));
    var low = TYPES.filter(function (t) { return credits && prices[t[0]] > credits.remaining; }).map(function (t) { return t[2]; });
    if (low.length) add(left, el("div", "small dim", "Not enough left for a " + low.join(" or ") + "."));

    var pager = el("div", "pager"), last = pages[pages.length - 1], next = last.next_page;
    if (at > 0) add(pager, button("Back, free", "", function () { go(at - 1); }, busy));
    if (at < pages.length - 1) add(pager, button("Next, free", "", function () { go(at + 1); }, busy));
    else if (doing.page === "unsure") add(pager, el("span", "small", "The next page didn't arrive. It may have been charged. Ask Claude for your balance."));
    else if (next && calls.page) add(pager, button(doing.page ? "Loading…" : "Next " + next.rows + " people · " + cr(next.cost), "pay", function () { go(pages.length); }, busy || (credits && credits.remaining < next.cost)));
    add(pager, link(p.view_url, "Open in PeakAI"));

    var from = (p.page - 1) * pages[0].count + 1;
    var focus = document.activeElement && document.activeElement.getAttribute && document.activeElement.getAttribute("aria-label");
    app.replaceChildren(head(p), table, add(el("footer"), left, pager), el("div", "dim small", "Showing " + from + " to " + (from + p.leads.length - 1) + " of " + p.total));
    if (note) app.insertBefore(el("div", "bad", note), app.lastChild).setAttribute("role", "alert");
    if (focus) app.querySelectorAll("button").forEach(function (b) { if (b.getAttribute("aria-label") === focus) b.focus(); });
    size();
  }

  // ---- start ----
  window.addEventListener("error", function () { if (!pages.length) sayOnly("This table couldn't be drawn.", "The people are in Claude's written answer."); });
  var slow = setTimeout(function () {
    var w = document.getElementById("wait");
    if (w) w.textContent = "Still looking. Claude's written answer will have the people too.";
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
    if (!pages.length) sayOnly("This app couldn't load the table.", "The people are in Claude's written answer.");
  });
})();
</script>
<noscript>The people are in Claude's written answer.</noscript>
</body>
</html>
`;
