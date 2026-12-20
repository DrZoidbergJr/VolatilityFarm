// Report requests from the site's "Request report" form.
//
// POST /api/request  JSON { companies: [{ name, ticker }] (1-5), email, ack: true, token, website }
//   1. Turnstile token checked against TURNSTILE_SECRET; `website` is a honeypot that real visitors never fill.
//   2. The request is logged to D1 (table `requests`, see migrations/), the log of record.
//   3. desk@ gets an email through Resend (RESEND_API_KEY) with Reply-To set to the requester; the outcome is
//      written back to the row's email_status (sent | failed | skipped when no key is configured), and on
//      failure Resend's reason to email_error.
//   -> { ok: true, id }  or  { error, field? } with a 4xx status.

const MAX_COMPANIES = 5;
const MAX_BODY = 8 * 1024;
const TICKER_RE = /^[A-Z][A-Z0-9]{0,5}([.\-][A-Z0-9]{1,2})?$/;
const EMAIL_RE = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[A-Za-z]{2,}$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/g;

function clean(s, max) {
  return String(s == null ? '' : s).replace(CONTROL_RE, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Returns { companies, email } or { error, field } for the first problem found.
export function validate(body) {
  if (!body || typeof body !== 'object') return { error: 'Invalid request.' };
  const list = Array.isArray(body.companies) ? body.companies : [];
  if (list.length < 1) return { error: 'Add at least one company.', field: 'companies' };
  if (list.length > MAX_COMPANIES) return { error: 'Up to ' + MAX_COMPANIES + ' companies per request.', field: 'companies' };
  const companies = [];
  const seen = new Set();
  for (let i = 0; i < list.length; i++) {
    const c = list[i] || {};
    const name = clean(c.name, 100);
    const ticker = clean(c.ticker, 12).toUpperCase().replace(/^\$/, '');
    if (!name) return { error: 'Enter the company name.', field: 'name-' + i };
    if (!TICKER_RE.test(ticker)) return { error: 'Enter a valid ticker, e.g. MU or NVDA.', field: 'ticker-' + i };
    if (seen.has(ticker)) continue;
    seen.add(ticker);
    companies.push({ name, ticker });
  }
  const email = clean(body.email, 254);
  if (!EMAIL_RE.test(email)) return { error: 'Enter a valid email address.', field: 'email' };
  if (body.ack !== true) return { error: 'Please confirm the reports are for informational purposes only.', field: 'ack' };
  return { companies, email };
}

// The requestable tickers, published by the site (scripts/build_tickers.py). Returns null if the list can't be
// fetched, in which case the format check alone applies rather than turning every request away.
async function trackedTickers(env) {
  try {
    const src = env.SITE + '/assets/data/tickers.json';
    const res = await fetch(src, { cf: { cacheTtl: 300, cacheEverything: true } });
    if (!res.ok) {
      console.warn('[request] ticker list unavailable', res.status, src);
      return null;
    }
    const list = (await res.json()).tickers;
    return Array.isArray(list) && list.length ? new Set(list) : null;
  } catch (err) {
    console.warn('[request] ticker list unavailable', String(err));
    return null;
  }
}

async function verifyTurnstile(env, token, ip) {
  if (!token || typeof token !== 'string' || token.length > 2048) return false;
  const form = new FormData();
  form.append('secret', env.TURNSTILE_SECRET || '');
  form.append('response', token);
  if (ip) form.append('remoteip', ip);
  const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: form });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) console.warn('[request] turnstile siteverify HTTP', res.status, JSON.stringify(out['error-codes'] || []));
  // 'invalid-input-secret' here means TURNSTILE_SECRET is wrong; bad or expired tokens show other codes.
  if (out.success !== true) console.warn('[request] turnstile rejected', JSON.stringify(out['error-codes'] || []));
  return out.success === true;
}

function newId() {
  const t = Date.now().toString(36).toUpperCase();
  const rnd = crypto.getRandomValues(new Uint8Array(4));
  return 'R' + t + Array.from(rnd, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
}

function composeEmail(row, companies) {
  const tickers = companies.map((c) => c.ticker).join(', ');
  const subject = 'Report request: ' + tickers;
  const lines = companies.map((c) => '  ' + c.ticker.padEnd(8) + c.name);
  const text = [
    'New report request ' + row.id,
    '',
    'Companies:',
    ...lines,
    '',
    'Deliver to: ' + row.email,
    'Received:   ' + row.created_at.replace('T', ' ').slice(0, 16) + ' UTC' + (row.country ? ' (' + row.country + ')' : ''),
    '',
    'Reply to this email to answer the requester directly.'
  ].join('\n');
  const rows = companies.map((c) => '<tr><td style="padding:4px 16px 4px 0;font-family:monospace;font-weight:600">' + esc(c.ticker) +
    '</td><td style="padding:4px 0">' + esc(c.name) + '</td></tr>').join('');
  const html = '<div style="font-family:system-ui,sans-serif;color:#2B1240;font-size:14px;line-height:1.5">' +
    '<p style="margin:0 0 12px">New report request <span style="font-family:monospace">' + esc(row.id) + '</span></p>' +
    '<table style="border-collapse:collapse;margin:0 0 12px">' + rows + '</table>' +
    '<p style="margin:0">Deliver to: <a href="mailto:' + esc(row.email) + '">' + esc(row.email) + '</a><br>' +
    'Received: ' + esc(row.created_at.replace('T', ' ').slice(0, 16)) + ' UTC' + (row.country ? ' (' + esc(row.country) + ')' : '') + '</p>' +
    '<p style="margin:12px 0 0;color:#7A6191;font-size:12px">Reply to this email to answer the requester directly.</p></div>';
  return { subject, text, html };
}

// Returns { status: 'sent' | 'failed' | 'skipped', error? }.
async function sendEmail(env, row, companies) {
  const mail = composeEmail(row, companies);
  if (!env.RESEND_API_KEY) {
    console.log('[request] RESEND_API_KEY not set; email not sent:\n' + mail.subject + '\n' + mail.text);
    return { status: 'skipped' };
  }
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + env.RESEND_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: env.MAIL_FROM,
      to: [env.DESK_EMAIL],
      reply_to: row.email,
      subject: mail.subject,
      text: mail.text,
      html: mail.html
    })
  });
  if (!res.ok) {
    const error = 'HTTP ' + res.status + ': ' + (await res.text()).slice(0, 500);
    console.error('[request] Resend failed', error);
    return { status: 'failed', error };
  }
  return { status: 'sent' };
}

export async function handleRequest(request, env, cors, json) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (request.method !== 'POST') return json({ error: 'method' }, 405, cors);

  const ip = request.headers.get('CF-Connecting-IP') || '';
  if (env.REQUEST_LIMITER) {
    const { success } = await env.REQUEST_LIMITER.limit({ key: ip || 'unknown' });
    if (!success) return json({ error: 'Too many requests, please wait a minute and try again.' }, 429, cors);
  }

  const raw = await request.text();
  if (raw.length > MAX_BODY) return json({ error: 'Request too large.' }, 413, cors);
  let body;
  try { body = JSON.parse(raw); } catch (e) { return json({ error: 'Invalid request.' }, 400, cors); }

  // Honeypot filled: answer like a success so bots learn nothing, but log and send nothing.
  if (body && body.website) return json({ ok: true, id: newId() }, 200, cors);

  const v = validate(body);
  if (v.error) return json(v, 400, cors);
  const tracked = await trackedTickers(env);
  if (tracked) {
    const i = v.companies.findIndex((c) => !tracked.has(c.ticker));
    if (i !== -1) {
      return json({ error: 'We don’t track ' + v.companies[i].ticker + ', so it can’t be requested.', field: 'ticker-' + i }, 400, cors);
    }
  }
  if (!(await verifyTurnstile(env, body.token, ip))) {
    return json({ error: 'The spam check expired or failed. Please try again.', field: 'captcha' }, 400, cors);
  }

  const row = {
    id: newId(),
    created_at: new Date().toISOString(),
    email: v.email,
    tickers: v.companies.map((c) => c.ticker).join(', '),
    companies: JSON.stringify(v.companies),
    country: (request.cf && request.cf.country) || request.headers.get('CF-IPCountry') || ''
  };
  await env.REQUESTS.prepare(
    'INSERT INTO requests (id, created_at, email, tickers, companies, country, email_status) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).bind(row.id, row.created_at, row.email, row.tickers, row.companies, row.country, 'pending').run();

  let sent;
  try { sent = await sendEmail(env, row, v.companies); } catch (err) {
    console.error('[request] email error', err);
    sent = { status: 'failed', error: String(err).slice(0, 500) };
  }
  await env.REQUESTS.prepare('UPDATE requests SET email_status = ?, email_error = ? WHERE id = ?')
    .bind(sent.status, sent.error || null, row.id).run();

  return json({ ok: true, id: row.id }, 201, cors);
}
