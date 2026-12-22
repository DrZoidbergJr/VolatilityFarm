// Desk back office for "Request report" submissions.
//
// GET  /ukis               login form, or the requests dashboard once signed in
// POST /ukis/login         form fields `password` (ADMIN_PASSWORD secret) and `code`, a 6-digit authenticator code
//                          (TOTP, RFC 6238, from the ADMIN_TOTP_SECRET secret); throttled per IP
// POST /ukis/logout
// POST /ukis/api/update    JSON { id, status?, delivered_url?, notes? }
// POST /ukis/api/delete    JSON { id }
// GET  /ukis/requests.csv  every request, for a spreadsheet
//
// The session is an HMAC-signed expiry in an HttpOnly, SameSite=Strict cookie; the signing key is derived from both
// secrets, so changing either signs everyone out. Each authenticator code works once (admin_state.totp_step).
// API calls also need the X-VF-Admin header, which a cross-site form cannot send.

const COOKIE = 'vf_admin';
const SESSION_DAYS = 14;
const STATUSES = ['new', 'accepted', 'declined', 'delivered'];
const ID_RE = /^R[A-Z0-9]{8,24}$/;
const enc = new TextEncoder();

function b64url(bytes) {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// Delivered links must point at the site itself (volatilityfarm.com or www.), or at this Worker's share links
// (/r/<report slug>, /s/<snapshot id>); always https, with no login part or custom port.
const SITE_HOSTS = ['volatilityfarm.com', 'www.volatilityfarm.com'];
const SHARE_HOST = 'vf-share.volatilityfarm.workers.dev';
const SHARE_PATH_RE = /^\/(r\/[a-z0-9-]+(\.htm)?|s\/[A-Za-z0-9]+(\.png)?)$/;
function siteLink(u) {
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
  return SITE_HOSTS.includes(u.hostname) || (u.hostname === SHARE_HOST && SHARE_PATH_RE.test(u.pathname));
}

function configured(env) { return !!(env.ADMIN_PASSWORD && env.ADMIN_TOTP_SECRET); }

async function sessionKey(env) {
  const raw = await crypto.subtle.digest('SHA-256', enc.encode('vf-admin-session|' + env.ADMIN_PASSWORD + '|' + env.ADMIN_TOTP_SECRET));
  return crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}

function base32(s) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = String(s).toUpperCase().replace(/[\s=]/g, '');
  const out = [];
  let bits = 0, value = 0;
  for (const ch of clean) {
    const i = alphabet.indexOf(ch);
    if (i === -1) throw new Error('bad base32');
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return new Uint8Array(out);
}

async function totpAt(key, step) {
  const msg = new Uint8Array(8);
  let n = step;
  for (let i = 7; i >= 0; i--) { msg[i] = n & 255; n = Math.floor(n / 256); }
  const h = new Uint8Array(await crypto.subtle.sign('HMAC', key, msg));
  const o = h[19] & 15;
  const bin = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(bin % 1000000).padStart(6, '0');
}

// The 30-second time step the code belongs to (allowing one step of clock drift either way), or null.
async function totpStep(secret, code) {
  if (!/^\d{6}$/.test(code)) return null;
  let raw;
  try { raw = base32(secret); } catch (e) { console.error('[admin] ADMIN_TOTP_SECRET is not valid base32'); return null; }
  const key = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const now = Math.floor(Date.now() / 30000);
  let found = null;
  for (const step of [now - 1, now, now + 1]) {
    if ((await sameBytes(code, await totpAt(key, step))) && found === null) found = step;
  }
  return found;
}

// Records `step` as used; false if it, or a later step, was already used (a replayed or older code).
async function claimStep(env, step) {
  const res = await env.REQUESTS.prepare(
    "INSERT INTO admin_state (key, value) VALUES ('totp_step', ?1) ON CONFLICT(key) DO UPDATE SET value = ?1 WHERE ?1 > admin_state.value"
  ).bind(step).run();
  return res.meta.changes === 1;
}

async function sign(env, exp) {
  return b64url(await crypto.subtle.sign('HMAC', await sessionKey(env), enc.encode('vf-admin|' + exp)));
}

async function sameBytes(a, b) {
  const [x, y] = await Promise.all([crypto.subtle.digest('SHA-256', enc.encode(a)), crypto.subtle.digest('SHA-256', enc.encode(b))]);
  return crypto.subtle.timingSafeEqual(x, y);
}

async function signedIn(request, env) {
  if (!configured(env)) return false;
  const m = new RegExp('(?:^|;\\s*)' + COOKIE + '=(\\d+)\\.([A-Za-z0-9_-]+)').exec(request.headers.get('Cookie') || '');
  if (!m || Number(m[1]) < Date.now()) return false;
  return sameBytes(m[2], await sign(env, m[1]));
}

function page(body, status, nonce, extraHeaders) {
  const csp = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; form-action 'self'; " +
    "frame-ancestors 'none'; base-uri 'none'" + (nonce ? "; script-src 'nonce-" + nonce + "'" : '');
  return new Response(body, {
    status: status || 200,
    headers: Object.assign({
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow',
      'content-security-policy': csp, 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff'
    }, extraHeaders || {})
  });
}

function apiJson(body, status) {
  return new Response(JSON.stringify(body), { status: status || 200, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
}

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const STYLE = `
*{box-sizing:border-box}body{margin:0;background:#FAF8FE;color:#2B1240;font:14px/1.5 system-ui,-apple-system,'Segoe UI',sans-serif}
.mono{font-family:ui-monospace,'IBM Plex Mono',Consolas,monospace}a{color:#6D28D9}
.k{font-family:ui-monospace,'IBM Plex Mono',Consolas,monospace;font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:#6D28D9}
button,select,input{font:inherit;color:inherit}
.btn{font-family:ui-monospace,'IBM Plex Mono',Consolas,monospace;font-size:11px;letter-spacing:.08em;text-transform:uppercase;border-radius:3px;padding:8px 12px;cursor:pointer;border:1px solid #DCCEF4;background:#fff;color:#6D28D9;text-decoration:none;display:inline-block}
.btn.primary{background:#4C1D95;border-color:#4C1D95;color:#fff}.btn:hover{border-color:#8B5CF6}
.field{width:100%;border:1px solid #DCCEF4;border-radius:3px;padding:9px 11px;background:#fff;min-height:40px}
.field:focus,.btn:focus-visible{outline:2px solid #8B5CF6;outline-offset:1px}
`;

function loginPage(error, configured) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Desk sign-in · Volatility Farm</title><style>${STYLE}
.box{max-width:360px;margin:12vh auto 0;padding:28px;background:#fff;border:1px solid #EAE2F6;border-radius:4px}</style></head><body>
<form class="box" method="post" action="/ukis/login">
<div class="k">Volatility Farm desk</div>
<h1 style="font:700 21px/1.3 Georgia,serif;margin:6px 0 20px">Report requests</h1>
${configured ? '' : '<p style="color:#B42318">Sign-in is not set up yet: the ADMIN_PASSWORD or ADMIN_TOTP_SECRET secret is missing.</p>'}
<label class="k" for="pw" style="display:block;margin-bottom:6px">Password</label>
<input class="field" id="pw" name="password" type="password" autocomplete="current-password" required autofocus>
<label class="k" for="code" style="display:block;margin:14px 0 6px">Authenticator code</label>
<input class="field mono" id="code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,7}" maxlength="7" placeholder="123 456" required style="letter-spacing:.2em">
${error ? '<p style="color:#B42318;margin:10px 0 0">' + esc(error) + '</p>' : ''}
<button class="btn primary" type="submit" style="margin-top:16px;width:100%">Sign in</button>
</form></body></html>`;
}

// Latest reports per ticker from the public manifest, for "has this been covered?".
async function coverage(env) {
  const res = await fetch(env.SITE + '/reports/manifest.json', { cf: { cacheTtl: 300, cacheEverything: true } });
  if (!res.ok) return {};
  const out = {};
  for (const r of (await res.json()).reports || []) {
    const t = String(r.ticker || '').toUpperCase();
    if (!t) continue;
    (out[t] = out[t] || []).push({ date: r.date, company: r.company, url: env.SITE + '/#' + (r.href || 'reports/' + r.slug + '.htm') });
  }
  for (const t in out) out[t].sort((a, b) => (a.date < b.date ? 1 : -1));
  return out;
}

async function dashboard(env) {
  const [{ results }, reports] = await Promise.all([
    env.REQUESTS.prepare('SELECT id, created_at, email, tickers, companies, country, email_status, email_error, status, delivered_url, notes FROM requests ORDER BY created_at DESC LIMIT 2000').all(),
    coverage(env)
  ]);
  const nonce = b64url(crypto.getRandomValues(new Uint8Array(16)));
  const data = JSON.stringify({ requests: results, reports, statuses: STATUSES }).replace(/</g, '\\u003c');
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Report requests · Volatility Farm desk</title><style>${STYLE}
header{display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;padding:18px clamp(16px,4vw,40px);background:#fff;border-bottom:1px solid #EAE2F6}
main{padding:20px clamp(16px,4vw,40px) 48px}
.tiles{display:flex;flex-wrap:wrap;gap:10px;margin-bottom:18px}
.tile{background:#fff;border:1px solid #EAE2F6;border-radius:4px;padding:10px 14px;min-width:120px;cursor:pointer;text-align:left}
.tile b{display:block;font-size:22px;line-height:1.2}.tile.on{border-color:#6D28D9;box-shadow:inset 0 0 0 1px #6D28D9}
.bar{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-bottom:12px}.bar .field{width:auto;min-width:160px}
.wrap{overflow-x:auto;background:#fff;border:1px solid #EAE2F6;border-radius:4px}
table{border-collapse:collapse;width:100%;min-width:1180px}
th{text-align:left;font-family:ui-monospace,'IBM Plex Mono',Consolas,monospace;font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:#7A6191;font-weight:500;padding:10px 12px;border-bottom:1px solid #EAE2F6;white-space:nowrap}
td{padding:10px 12px;border-top:1px solid #F1EBFA;vertical-align:top}
tr.st-declined td{color:#7A6191}tr.st-delivered td{background:#F6FBF8}
.chip{display:inline-block;font-family:ui-monospace,'IBM Plex Mono',Consolas,monospace;font-size:12px;font-weight:600;padding:2px 7px;border-radius:3px;margin:0 4px 4px 0;text-decoration:none}
.c-after{background:#E3F4EA;color:#047857}.c-before{background:#FFF4DB;color:#92600A}.c-none{background:#F1EBFA;color:#4C1D95}
.sub{font-size:12px;color:#7A6191}.err{color:#B42318}
.cov{font-size:12px;font-weight:600;white-space:nowrap}
select.field,input.field{min-height:34px;padding:6px 8px}
.x{border:0;background:none;color:#B42318;cursor:pointer;font-size:12px;padding:4px}
.empty{padding:28px;text-align:center;color:#7A6191}
.fst{display:block;min-height:17px;margin-top:4px;font-size:12px;color:#7A6191}
.fst.ok{color:#047857}.fst.bad{color:#B42318}.fst.dirty{color:#92600A}
.toast{position:fixed;right:20px;bottom:20px;z-index:50;max-width:min(440px,calc(100vw - 40px));padding:12px 16px;border-radius:4px;
  background:#2B1240;color:#fff;font-size:14px;line-height:1.45;box-shadow:0 8px 28px rgba(43,18,64,.25);
  opacity:0;transform:translateY(8px);transition:opacity .2s,transform .2s;pointer-events:none}
.toast.show{opacity:1;transform:none}.toast.bad{background:#B42318}
</style></head><body>
<header><div><div class="k">Volatility Farm desk</div><div style="font:700 20px/1.3 Georgia,serif">Report requests</div></div>
<div style="display:flex;gap:8px;align-items:center"><a class="btn" href="/ukis/requests.csv">Export CSV</a>
<form method="post" action="/ukis/logout" style="margin:0"><button class="btn" type="submit">Sign out</button></form></div></header>
<main>
<div class="tiles" id="tiles"></div>
<div class="bar">
<input class="field" id="q" type="search" placeholder="Search ticker, company or email" style="min-width:260px">
<select class="field" id="fs"><option value="">Any status</option></select>
<select class="field" id="fc"><option value="">Any coverage</option><option value="none">Not covered</option><option value="partial">Partly covered</option><option value="after">Covered</option></select>
<span class="sub" id="count"></span>
</div>
<div class="wrap"><table><thead><tr><th>Received</th><th>Companies</th><th>Coverage</th><th>Deliver to</th><th>Desk email</th><th>Status</th><th>Delivered URL</th><th>Notes</th><th></th></tr></thead>
<tbody id="rows"></tbody></table><div class="empty" id="empty" hidden>No requests match.</div></div>
<p class="sub" style="margin-top:12px">A request is covered once every ticker has a report dated on or after the day it came in. Ticker colours: <span class="chip c-after">new report</span>
<span class="chip c-before">earlier report only</span> <span class="chip c-none">no report</span>. Status, delivered URL and notes save as you change them;
delivered URLs must be volatilityfarm.com links or its share links, and pasting one also marks a new or accepted request as delivered.</p>
</main>
<div class="toast" id="toast" role="status" aria-live="polite"></div>
<script type="application/json" id="data">${data}</script>
<script nonce="${nonce}">
(function () {
  var D = JSON.parse(document.getElementById('data').textContent);
  var MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  // A request counts as covered by reports published on or after the day it came in; older reports are context only.
  var LABEL = { after: 'Covered', partial: 'Partly covered', none: 'Not covered' };
  var COLOR = { after: '#047857', partial: '#92600A', none: '#4C1D95' };
  var filter = { q: '', status: '', cov: '' };
  var rows = D.requests.map(function (r) {
    var companies = []; try { companies = JSON.parse(r.companies); } catch (e) {}
    var day = r.created_at.slice(0, 10);
    var cov = companies.map(function (c) {
      var list = D.reports[c.ticker] || [];
      var after = list.filter(function (x) { return x.date >= day; })[0];
      var ref = after || list[0];
      return { ticker: c.ticker, name: c.name, kind: after ? 'after' : (list.length ? 'before' : 'none'), report: ref };
    });
    var kinds = cov.map(function (c) { return c.kind; });
    var overall = kinds.every(function (k) { return k === 'after'; }) ? 'after' : kinds.indexOf('after') !== -1 ? 'partial' : 'none';
    return { r: r, cov: cov, overall: overall,
      search: (r.email + ' ' + companies.map(function (c) { return c.ticker + ' ' + c.name; }).join(' ')).toLowerCase() };
  });

  function el(tag, attrs, text) {
    var e = document.createElement(tag);
    for (var k in attrs || {}) { if (k === 'class') e.className = attrs[k]; else e.setAttribute(k, attrs[k]); }
    if (text != null) e.textContent = text;
    return e;
  }
  function when(iso) {
    var d = new Date(iso);
    return d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear() + ', ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }
  function api(path, body) {
    return fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-VF-Admin': '1' }, body: JSON.stringify(body) })
      .then(function (res) {
        if (res.status === 401) { location.reload(); throw new Error('signed out'); }
        if (!res.ok) return res.json().catch(function () { return {}; }).then(function (j) { throw new Error(j.error || 'HTTP ' + res.status); });
        return res.json();
      });
  }

  // Save feedback: a message in the corner, plus a line under the field that stays until the next edit.
  var toastTimer;
  function toast(msg, bad) {
    var t = document.getElementById('toast');
    t.textContent = msg;
    t.className = 'toast show' + (bad ? ' bad' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.className = 'toast' + (bad ? ' bad' : ''); }, bad ? 6000 : 3000);
  }
  function hhmm() {
    var d = new Date();
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }
  var BORDER = { ok: '#047857', bad: '#B42318', dirty: '#D9A43A' };
  function fieldState(input, line, state, text) {
    line.className = 'fst' + (state ? ' ' + state : '');
    line.textContent = text || '';
    input.style.borderColor = BORDER[state] || '';
  }
  // Fields save on change (Enter or leaving the field); until then, say so.
  function watchUnsaved(input, line, saved) {
    input.addEventListener('input', function () {
      if (input.value.trim() !== (saved() || '')) fieldState(input, line, 'dirty', 'Not saved yet: press Enter or click away');
      else fieldState(input, line, '', '');
    });
  }

  D.statuses.forEach(function (s) { document.getElementById('fs').appendChild(el('option', { value: s }, s[0].toUpperCase() + s.slice(1))); });

  function tiles() {
    var t = document.getElementById('tiles'); t.innerHTML = '';
    var defs = [['All requests', '', ''], ['New', 'new', ''], ['Not covered', '', 'none'], ['Covered', '', 'after'], ['Delivered', 'delivered', '']];
    defs.forEach(function (d) {
      var n = rows.filter(function (x) { return (!d[1] || x.r.status === d[1]) && (!d[2] || x.overall === d[2]); }).length;
      var b = el('button', { type: 'button', class: 'tile' + (filter.status === d[1] && filter.cov === d[2] && !filter.q ? ' on' : '') });
      b.appendChild(el('b', null, String(n))); b.appendChild(el('span', { class: 'sub' }, d[0]));
      b.addEventListener('click', function () { filter = { q: '', status: d[1], cov: d[2] }; sync(); render(); });
      t.appendChild(b);
    });
  }
  function sync() {
    document.getElementById('q').value = filter.q; document.getElementById('fs').value = filter.status; document.getElementById('fc').value = filter.cov;
  }

  function render() {
    var tb = document.getElementById('rows'); tb.innerHTML = '';
    var shown = rows.filter(function (x) {
      return (!filter.q || x.search.indexOf(filter.q) !== -1) && (!filter.status || x.r.status === filter.status) &&
        (!filter.cov || x.overall === filter.cov);
    });
    shown.forEach(function (x) {
      var r = x.r; var tr = el('tr', { class: 'st-' + r.status });
      var who = r.id + ' (' + x.cov.map(function (c) { return c.ticker; }).join(', ') + ')';
      var td = el('td'); td.appendChild(el('div', null, when(r.created_at))); td.appendChild(el('div', { class: 'sub mono' }, r.id + (r.country ? ' · ' + r.country : ''))); tr.appendChild(td);
      td = el('td');
      x.cov.forEach(function (c) {
        var line = el('div');
        var chip = c.report ? el('a', { class: 'chip c-' + c.kind, href: c.report.url, target: '_blank', rel: 'noopener', title: 'Report ' + c.report.date }, c.ticker)
          : el('span', { class: 'chip c-none' }, c.ticker);
        line.appendChild(chip); line.appendChild(document.createTextNode(c.name)); td.appendChild(line);
      });
      tr.appendChild(td);
      td = el('td'); td.appendChild(el('span', { class: 'cov', style: 'color:' + COLOR[x.overall] }, LABEL[x.overall]));
      x.cov.filter(function (c) { return c.report; }).forEach(function (c) {
        td.appendChild(el('div', { class: 'sub' }, c.ticker + ': ' + (c.kind === 'after' ? 'report ' : 'earlier report ') + c.report.date));
      });
      tr.appendChild(td);
      td = el('td'); td.appendChild(el('a', { href: 'mailto:' + r.email }, r.email)); tr.appendChild(td);
      td = el('td'); td.appendChild(el('span', { class: r.email_status === 'sent' ? '' : 'err' }, r.email_status));
      if (r.email_error) td.appendChild(el('div', { class: 'sub err', title: r.email_error }, r.email_error.slice(0, 60)));
      tr.appendChild(td);
      td = el('td'); var sel = el('select', { class: 'field', 'aria-label': 'Status for ' + r.id, style: 'min-width:124px' });
      D.statuses.forEach(function (s) { var o = el('option', { value: s }, s[0].toUpperCase() + s.slice(1)); if (s === r.status) o.selected = true; sel.appendChild(o); });
      sel.addEventListener('change', function () {
        var prev = r.status; r.status = sel.value; tr.className = 'st-' + r.status;
        api('/ukis/api/update', { id: r.id, status: r.status }).then(function () {
          tiles();
          toast('Status of ' + who + ' set to ' + sel.options[sel.selectedIndex].text + '.');
        }).catch(function (err) {
          r.status = prev; sel.value = prev; tr.className = 'st-' + prev;
          toast('Could not save the status of ' + who + '. ' + err.message, true);
        });
      });
      td.appendChild(sel); tr.appendChild(td);
      td = el('td');
      var link = el('input', { class: 'field', type: 'url', maxlength: '1000', placeholder: 'https://volatilityfarm.com/…', 'aria-label': 'Delivered URL for ' + r.id, style: 'min-width:220px' });
      link.value = r.delivered_url || '';
      var open = el('a', { class: 'sub', target: '_blank', rel: 'noopener noreferrer' }, 'Open link');
      // No backslashes in this script: it lives in a template literal, which would drop them.
      // Same rule as siteLink() on the server.
      function isLink(v) {
        var u;
        try { u = new URL(String(v || '')); } catch (e) { return false; }
        if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
        if (u.hostname === 'volatilityfarm.com' || u.hostname === 'www.volatilityfarm.com') return true;
        var share = u.pathname.indexOf('/r/') === 0 || u.pathname.indexOf('/s/') === 0;
        return u.hostname === 'vf-share.volatilityfarm.workers.dev' && share && u.pathname.length > 3;
      }
      function showOpen() {
        var ok = isLink(r.delivered_url);
        open.hidden = !ok;
        if (ok) open.href = r.delivered_url;
      }
      showOpen();
      var linkSt = el('span', { class: 'fst' });
      watchUnsaved(link, linkSt, function () { return r.delivered_url; });
      link.addEventListener('change', function () {
        var v = link.value.trim();
        if (v === (r.delivered_url || '')) { fieldState(link, linkSt, '', ''); return; }
        if (v && !isLink(v)) {
          fieldState(link, linkSt, 'bad', 'Not saved: only volatilityfarm.com links and its share links');
          toast('Not saved: the delivered URL must be a volatilityfarm.com link or a share link (vf-share…/r/ or /s/).', true);
          return;
        }
        var body = { id: r.id, delivered_url: v };
        // A delivered link on a request still in progress means it's done.
        if (v && (r.status === 'new' || r.status === 'accepted')) body.status = 'delivered';
        fieldState(link, linkSt, '', 'Saving…');
        api('/ukis/api/update', body).then(function () {
          r.delivered_url = v || null;
          if (body.status) { r.status = body.status; sel.value = body.status; tr.className = 'st-' + r.status; tiles(); }
          showOpen();
          fieldState(link, linkSt, 'ok', (v ? 'Saved ' : 'Removed ') + hhmm());
          toast(v ? 'Delivered URL saved for ' + who + (body.status ? ' and marked Delivered.' : '.') : 'Delivered URL removed for ' + who + '.');
        }).catch(function (err) {
          fieldState(link, linkSt, 'bad', 'Not saved: ' + err.message);
          toast('Could not save the delivered URL for ' + who + '. ' + err.message, true);
        });
      });
      td.appendChild(link); td.appendChild(linkSt); td.appendChild(open); tr.appendChild(td);
      td = el('td'); var notes = el('input', { class: 'field', type: 'text', maxlength: '500', placeholder: 'Add a note', 'aria-label': 'Notes for ' + r.id, style: 'min-width:180px' });
      notes.value = r.notes || '';
      var notesSt = el('span', { class: 'fst' });
      watchUnsaved(notes, notesSt, function () { return r.notes; });
      notes.addEventListener('change', function () {
        var v = notes.value.trim();
        if (v === (r.notes || '')) { fieldState(notes, notesSt, '', ''); return; }
        fieldState(notes, notesSt, '', 'Saving…');
        api('/ukis/api/update', { id: r.id, notes: v }).then(function () {
          r.notes = v || null;
          fieldState(notes, notesSt, 'ok', (v ? 'Saved ' : 'Cleared ') + hhmm());
          toast((v ? 'Note saved for ' : 'Note cleared for ') + who + '.');
        }).catch(function (err) {
          fieldState(notes, notesSt, 'bad', 'Not saved: ' + err.message);
          toast('Could not save the note for ' + who + '. ' + err.message, true);
        });
      });
      td.appendChild(notes); td.appendChild(notesSt); tr.appendChild(td);
      td = el('td'); var del = el('button', { type: 'button', class: 'x', title: 'Delete this request' }, 'Delete');
      del.addEventListener('click', function () {
        if (!confirm('Delete request ' + who + '? This cannot be undone.')) return;
        api('/ukis/api/delete', { id: r.id }).then(function () {
          rows = rows.filter(function (y) { return y !== x; }); tiles(); render();
          toast('Deleted request ' + who + '.');
        }).catch(function (err) { toast('Could not delete request ' + who + '. ' + err.message, true); });
      });
      td.appendChild(del); tr.appendChild(td);
      tb.appendChild(tr);
    });
    document.getElementById('empty').hidden = shown.length > 0;
    document.getElementById('count').textContent = shown.length + ' of ' + rows.length + ' requests';
    tiles();
  }

  document.getElementById('q').addEventListener('input', function (e) { filter.q = e.target.value.trim().toLowerCase(); render(); });
  document.getElementById('fs').addEventListener('change', function (e) { filter.status = e.target.value; render(); });
  document.getElementById('fc').addEventListener('change', function (e) { filter.cov = e.target.value; render(); });
  render();
})();
</script></body></html>`;
  return page(html, 200, nonce);
}

function csvCell(v) {
  const s = String(v == null ? '' : v);
  // Leading = + - @ would run as a formula in a spreadsheet.
  const safe = /^[=+\-@]/.test(s) ? "'" + s : s;
  return /[",\n\r]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
}

export async function handleAdmin(request, env, url) {
  const path = url.pathname.replace(/\/+$/, '') || '/ukis';
  const secure = url.protocol === 'https:' ? '; Secure' : '';

  if (path === '/ukis/login' && request.method === 'POST') {
    if (env.ADMIN_LIMITER) {
      const { success } = await env.ADMIN_LIMITER.limit({ key: request.headers.get('CF-Connecting-IP') || 'unknown' });
      if (!success) return page(loginPage('Too many attempts. Wait a minute and try again.', configured(env)), 429);
    }
    const form = await request.formData();
    const pw = String(form.get('password') || '');
    const code = String(form.get('code') || '').replace(/\s+/g, '');
    if (!configured(env)) return page(loginPage('', false), 503);
    // Check both before answering, and give one message, so a wrong guess doesn't reveal which half was right.
    const pwOk = await sameBytes(pw, env.ADMIN_PASSWORD);
    const step = await totpStep(env.ADMIN_TOTP_SECRET, code);
    if (!pwOk || step === null) return page(loginPage('Wrong password or code.', true), 401);
    if (!(await claimStep(env, step))) return page(loginPage('That code was already used. Wait for the next one.', true), 401);
    const exp = String(Date.now() + SESSION_DAYS * 86400000);
    return new Response(null, { status: 303, headers: {
      Location: '/ukis', 'cache-control': 'no-store',
      'Set-Cookie': COOKIE + '=' + exp + '.' + (await sign(env, exp)) + '; Path=/ukis; HttpOnly; SameSite=Strict; Max-Age=' + SESSION_DAYS * 86400 + secure
    } });
  }
  if (path === '/ukis/logout' && request.method === 'POST') {
    return new Response(null, { status: 303, headers: { Location: '/ukis', 'Set-Cookie': COOKIE + '=; Path=/ukis; HttpOnly; SameSite=Strict; Max-Age=0' + secure } });
  }

  const ok = await signedIn(request, env);
  if (path === '/ukis' && request.method === 'GET') {
    return ok ? dashboard(env) : page(loginPage('', configured(env)), 200);
  }
  if (!ok) return apiJson({ error: 'Sign in again.' }, 401);

  if (path === '/ukis/requests.csv' && request.method === 'GET') {
    const { results } = await env.REQUESTS.prepare('SELECT * FROM requests ORDER BY created_at DESC').all();
    const cols = ['id', 'created_at', 'tickers', 'companies', 'email', 'country', 'status', 'delivered_url', 'notes', 'email_status', 'email_error'];
    const lines = [cols.join(',')].concat(results.map((r) => cols.map((c) => csvCell(r[c])).join(',')));
    return new Response(lines.join('\r\n') + '\r\n', { headers: {
      'content-type': 'text/csv; charset=utf-8', 'cache-control': 'no-store',
      'content-disposition': 'attachment; filename="report-requests-' + new Date().toISOString().slice(0, 10) + '.csv"'
    } });
  }

  if (request.method === 'POST' && (path === '/ukis/api/update' || path === '/ukis/api/delete')) {
    if (request.headers.get('X-VF-Admin') !== '1') return apiJson({ error: 'Forbidden' }, 403);
    let body;
    try { body = await request.json(); } catch (e) { return apiJson({ error: 'Invalid request.' }, 400); }
    if (!body || !ID_RE.test(String(body.id || ''))) return apiJson({ error: 'Unknown request.' }, 400);
    if (path === '/ukis/api/delete') {
      await env.REQUESTS.prepare('DELETE FROM requests WHERE id = ?').bind(body.id).run();
      return apiJson({ ok: true });
    }
    // Check everything before writing anything, so a bad link doesn't leave the status half-updated.
    if (body.status !== undefined && !STATUSES.includes(body.status)) return apiJson({ error: 'Unknown status.' }, 400);
    let link = null;
    if (body.delivered_url !== undefined) {
      const raw = String(body.delivered_url || '').trim();
      if (raw) {
        try { link = new URL(raw); } catch (e) { return apiJson({ error: 'That is not a valid URL.' }, 400); }
        if (!siteLink(link) || raw.length > 1000) return apiJson({ error: 'Only volatilityfarm.com links and its share links can be saved.' }, 400);
      }
    }
    if (body.status !== undefined) {
      await env.REQUESTS.prepare('UPDATE requests SET status = ? WHERE id = ?').bind(body.status, body.id).run();
    }
    if (body.delivered_url !== undefined) {
      await env.REQUESTS.prepare('UPDATE requests SET delivered_url = ? WHERE id = ?').bind(link ? link.href : null, body.id).run();
    }
    if (body.notes !== undefined) {
      const notes = String(body.notes).slice(0, 500);
      await env.REQUESTS.prepare('UPDATE requests SET notes = ? WHERE id = ?').bind(notes || null, body.id).run();
    }
    return apiJson({ ok: true });
  }
  return apiJson({ error: 'Not found' }, 404);
}
