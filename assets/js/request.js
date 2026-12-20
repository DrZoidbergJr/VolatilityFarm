// "Request report" dialog: up to five companies, a delivery email, an acknowledgement and a Turnstile spam check.
// Submits JSON to the vf-share Worker (POST /api/request), which logs the request and emails desk@.
// #request in the URL opens the dialog, so the form can be linked to directly.
(function () {
  var MAX = 5;
  var LOCAL = /^(localhost|127\.0\.0\.1)$/.test(window.location.hostname);
  var API = (LOCAL ? 'http://127.0.0.1:8787' : 'https://vf-share.volatilityfarm.workers.dev') + '/api/request';
  // Cloudflare's always-pass test key locally; the production key is public and safe to keep here.
  var SITEKEY = LOCAL ? '1x00000000000000000000AA' : '0x4AAAAAAG4vl9lPRaiJOics';
  var TICKER_RE = /^[A-Z][A-Z0-9]{0,5}([.\-][A-Z0-9]{1,2})?$/;
  var EMAIL_RE = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[A-Za-z]{2,}$/;
  var DESK = 'desk@volatilityfarm.com';

  var dialog = document.getElementById('request-dialog');
  if (!dialog || typeof dialog.showModal !== 'function') return;
  var form = document.getElementById('request-form');
  var rowsEl = document.getElementById('request-rows');
  var addBtn = document.getElementById('request-add');
  var countEl = document.getElementById('request-count');
  var emailEl = document.getElementById('request-email');
  var ackEl = document.getElementById('request-ack');
  var errorEl = document.getElementById('request-error');
  var submitBtn = document.getElementById('request-submit');
  var doneEl = document.getElementById('request-done');
  var token = '';
  var widgetId = null;
  var turnstileLoading = false;
  var reports = {};   // ticker -> { company, href, date } for companies we have already covered
  var universe = null; // ticker -> true for every ticker we hold data for (assets/data/tickers.json)
  var rowSeq = 0;

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function normTicker(v) { return String(v || '').trim().toUpperCase().replace(/^\$/, ''); }

  // Latest report per ticker, to point people at coverage that already exists.
  fetch('reports/manifest.json')
    .then(function (res) { return res.ok ? res.json() : { reports: [] }; })
    .then(function (m) {
      (m.reports || []).forEach(function (r) {
        var t = normTicker(r.ticker);
        if (t && (!reports[t] || r.date > reports[t].date)) reports[t] = { company: r.company, href: r.href || ('reports/' + r.slug + '.htm'), date: r.date };
      });
    })
    .catch(function () {});

  // Requestable tickers (built by scripts/build_tickers.py), loaded on first open. They also feed the Ticker boxes'
  // suggestions. If the list can't load, the form falls back to the format check and the Worker still enforces it.
  var universeLoading = false;
  function loadUniverse() {
    if (universe || universeLoading) return;
    universeLoading = true;
    fetch('assets/data/tickers.json')
      .then(function (res) { if (!res.ok) throw new Error('HTTP ' + res.status); return res.json(); })
      .then(function (d) {
        var map = {};
        var opts = '';
        (d.tickers || []).forEach(function (t) { map[t] = true; opts += '<option value="' + t + '">'; });
        var list = document.createElement('datalist');
        list.id = 'request-tickers';
        list.innerHTML = opts;
        dialog.appendChild(list);
        universe = map;
        var r = rows();
        for (var i = 0; i < r.length; i++) checkUniverse(r[i]);
      })
      .catch(function (err) { universeLoading = false; console.warn('[request] ticker list unavailable:', err); });
  }

  function notTracked(t) {
    return 'We don’t track ' + t + ', so it can’t be requested. Pick a ticker from the suggestions.';
  }

  // Flag a finished ticker that isn't in the list straight away, rather than at submit.
  function checkUniverse(row) {
    var tickerEl = row.children[1];
    var t = normTicker(tickerEl.value);
    if (universe && TICKER_RE.test(t) && !universe[t]) markInvalid(tickerEl, row.children[3], notTracked(t));
  }

  // --- rows ---

  function rows() { return rowsEl.querySelectorAll('.vf-req-row'); }

  function addRow(name, ticker, focus) {
    if (rows().length >= MAX) return null;
    var n = ++rowSeq;
    var row = document.createElement('div');
    row.className = 'vf-req-row';
    row.innerHTML =
      '<input class="vf-req-input vf-req-name" type="text" maxlength="100" autocomplete="off" placeholder="Company name" aria-label="Name of the company ' + n + '">' +
      '<input class="vf-req-input vf-req-ticker" type="text" list="request-tickers" maxlength="10" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="Ticker" aria-label="Ticker of the company ' + n + '">' +
      '<button type="button" class="vf-req-x" aria-label="Remove this company">&times;</button>' +
      '<div class="vf-req-hint" aria-live="polite"></div>';
    var nameEl = row.children[0]; var tickerEl = row.children[1];
    nameEl.value = name || ''; tickerEl.value = ticker || '';
    row.children[2].addEventListener('click', function () { removeRow(row); });
    tickerEl.addEventListener('input', function () { clearInvalid(tickerEl, row); updateHint(row); });
    tickerEl.addEventListener('blur', function () { tickerEl.value = normTicker(tickerEl.value); fillName(row); updateHint(row); checkUniverse(row); });
    tickerEl.addEventListener('paste', function (e) { onPaste(e, row); });
    nameEl.addEventListener('input', function () { clearInvalid(nameEl, row); });
    rowsEl.appendChild(row);
    if (ticker) updateHint(row);
    syncRows();
    if (focus) nameEl.focus();
    return row;
  }

  function removeRow(row) {
    var list = rows();
    var i = Array.prototype.indexOf.call(list, row);
    row.parentNode.removeChild(row);
    syncRows();
    list = rows();
    var next = list[Math.min(i, list.length - 1)];
    (next ? next.children[0] : addBtn).focus();
  }

  function syncRows() {
    var list = rows();
    for (var i = 0; i < list.length; i++) list[i].children[2].disabled = list.length === 1;
    addBtn.disabled = list.length >= MAX;
    addBtn.textContent = list.length >= MAX ? 'Maximum of ' + MAX + ' companies' : '+ Add another company';
    countEl.textContent = list.length + ' of ' + MAX;
  }

  // Pasting "AAPL, MSFT NVDA" into a ticker box spreads the tickers over rows (existing empty rows first).
  function onPaste(e, row) {
    var text = (e.clipboardData || window.clipboardData).getData('text') || '';
    var parts = text.split(/[\s,;|\/]+/).map(normTicker).filter(function (t) { return t; });
    if (parts.length < 2) return;
    e.preventDefault();
    var target = row;
    parts.forEach(function (t) {
      if (!target) {
        var list = rows();
        for (var i = 0; i < list.length && !target; i++) if (!list[i].children[1].value && !list[i].children[0].value) target = list[i];
      }
      if (!target) target = addRow('', '', false);
      if (!target) return;
      target.children[1].value = t;
      clearInvalid(target.children[1], target);
      fillName(target);
      if (target.children[0].value) clearInvalid(target.children[0], target);
      updateHint(target);
      checkUniverse(target);
      target = null;
    });
    if (parts.length > MAX) setError('Only the first ' + MAX + ' tickers fit in one request.');
  }

  function fillName(row) {
    var r = reports[normTicker(row.children[1].value)];
    if (r && !row.children[0].value.trim()) row.children[0].value = r.company;
  }

  function updateHint(row) {
    var hint = row.children[3];
    if (hint.classList.contains('vf-req-err')) return;
    var t = normTicker(row.children[1].value);
    var r = reports[t];
    hint.innerHTML = r ? 'We published ' + esc(t) + ' on ' + esc(window.vfUI ? vfUI.day(r.date, true) : r.date) +
      ': <a class="report-link" href="' + esc(r.href) + '" data-title="' + esc(r.company) + '">read it</a>. You can still request a fresh look.' : '';
  }

  // --- validation ---

  function markInvalid(el, hint, msg) {
    el.setAttribute('aria-invalid', 'true');
    if (hint) { hint.classList.add('vf-req-err'); hint.textContent = msg; }
  }

  function clearInvalid(el, row) {
    el.removeAttribute('aria-invalid');
    var hint = row ? row.children[3] : null;
    if (hint && hint.classList.contains('vf-req-err')) { hint.classList.remove('vf-req-err'); hint.textContent = ''; updateHint(row); }
  }

  function setError(msg, html) {
    if (html) errorEl.innerHTML = msg; else errorEl.textContent = msg || '';
  }

  // Returns the payload, or null after marking every problem and focusing the first.
  function collect() {
    setError('');
    var first = null;
    var companies = [];
    var seen = {};
    var list = rows();
    for (var i = 0; i < list.length; i++) {
      var row = list[i]; var nameEl = row.children[0]; var tickerEl = row.children[1]; var hint = row.children[3];
      var name = nameEl.value.trim(); var t = normTicker(tickerEl.value);
      tickerEl.value = t;
      clearInvalid(nameEl, row); clearInvalid(tickerEl, row);
      if (!name && !t && list.length > 1) continue;   // blank extra rows are ignored
      if (!name && !t) {
        markInvalid(nameEl, hint, 'Enter the company name and ticker.'); markInvalid(tickerEl);
        first = first || nameEl;
        continue;
      }
      if (!name) { markInvalid(nameEl, hint, 'Enter the company name.'); first = first || nameEl; }
      if (!TICKER_RE.test(t)) {
        markInvalid(tickerEl, hint, t ? 'That doesn’t look like a U.S. ticker (e.g. MU, NVDA).' : 'Enter the ticker.');
        first = first || tickerEl;
      } else if (universe && !universe[t]) {
        markInvalid(tickerEl, hint, notTracked(t));
        first = first || tickerEl;
      } else if (seen[t]) {
        markInvalid(tickerEl, hint, t + ' is already in this request.');
        first = first || tickerEl;
      }
      seen[t] = true;
      if (name && TICKER_RE.test(t) && (!universe || universe[t])) companies.push({ name: name, ticker: t });
    }
    if (!companies.length && !first) {
      markInvalid(list[0].children[0], list[0].children[3], 'Enter the company name and ticker.'); markInvalid(list[0].children[1]);
      first = list[0].children[0];
    }
    var email = emailEl.value.trim();
    var emailHint = document.getElementById('request-email-hint');
    emailEl.removeAttribute('aria-invalid'); emailHint.classList.remove('vf-req-err'); emailHint.textContent = 'Used only to reply to this request.';
    if (!EMAIL_RE.test(email)) { markInvalid(emailEl, emailHint, email ? 'Check the email address.' : 'Enter the email to deliver to.'); first = first || emailEl; }
    var ackHint = document.getElementById('request-ack-hint');
    ackHint.textContent = '';
    if (!ackEl.checked) { ackHint.textContent = 'Please tick to confirm.'; first = first || ackEl; }
    if (first) { first.focus(); return null; }
    if (!token) { setError(SITEKEY ? 'Please complete the spam check above.' : 'Requests are not open yet. Please email ' + DESK + '.'); return null; }
    return { companies: companies, email: email, ack: true, token: token, website: document.getElementById('request-website').value };
  }

  // --- Turnstile ---

  function renderCaptcha() {
    if (!SITEKEY) return;
    if (window.turnstile) {
      if (widgetId === null) {
        widgetId = turnstile.render('#request-captcha', {
          sitekey: SITEKEY, action: 'request', theme: 'light', size: 'flexible',
          callback: function (t) { token = t; if (/spam check/.test(errorEl.textContent)) setError(''); },
          'expired-callback': function () { token = ''; },
          'error-callback': function () { token = ''; setError('The spam check could not load. Check your connection and try again.'); }
        });
      }
      return;
    }
    if (turnstileLoading) return;
    turnstileLoading = true;
    window.vfTurnstileReady = renderCaptcha;
    var s = document.createElement('script');
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=vfTurnstileReady';
    s.async = true; s.defer = true;
    s.onerror = function () { turnstileLoading = false; setError('The spam check could not load. Check your connection or ad blocker and try again.'); };
    document.head.appendChild(s);
  }

  function resetCaptcha() {
    token = '';
    if (window.turnstile && widgetId !== null) turnstile.reset(widgetId);
  }

  // --- open / close / submit ---

  function open() {
    if (dialog.open) return;
    loadUniverse();
    showForm();
    if (!rows().length) addRow('', '', false);
    dialog.showModal();
    document.documentElement.classList.add('vf-modal-open');
    rows()[0].children[0].focus();
    renderCaptcha();
  }

  function close() { if (dialog.open) dialog.close(); }

  dialog.addEventListener('close', function () {
    document.documentElement.classList.remove('vf-modal-open');
    if (window.location.hash === '#request' && window.history.replaceState) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
    if (!doneEl.hidden) reset();
  });

  // A click on the backdrop lands on the <dialog> element itself.
  dialog.addEventListener('click', function (e) { if (e.target === dialog) close(); });
  // Report links in coverage hints open in the site's reader, so leave the dialog first.
  rowsEl.addEventListener('click', function (e) { if (e.target.closest('a.report-link')) close(); });

  function showForm() { form.hidden = false; doneEl.hidden = true; }

  function reset() {
    form.reset();
    rowsEl.innerHTML = '';
    rowSeq = 0;
    addRow('', '', false);
    setError('');
    document.getElementById('request-ack-hint').textContent = '';
    resetCaptcha();
    showForm();
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var payload = collect();
    if (!payload) return;
    submitBtn.disabled = true;
    submitBtn.textContent = 'Sending…';
    fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
      .then(function (res) { return res.json().catch(function () { return {}; }).then(function (body) { return { ok: res.ok, body: body }; }); })
      .then(function (r) {
        if (!r.ok || !r.body.ok) {
          if (r.body.field === 'captcha') resetCaptcha();
          throw new Error(r.body.error || 'Something went wrong.');
        }
        var tickers = payload.companies.map(function (c) { return c.ticker; });
        document.getElementById('request-done-text').innerHTML =
          '<span style="display:block;font-family:\'Libre Baskerville\',serif;font-size:19px;font-weight:700;color:#2B1240;margin-bottom:8px">Request received</span>' +
          'Thanks. We’ve logged your request for <b style="font-weight:600">' + esc(tickers.join(', ')) + '</b> and will reply to <b style="font-weight:600">' + esc(payload.email) + '</b>.';
        form.hidden = true;
        doneEl.hidden = false;
        document.getElementById('request-finish').focus();
      })
      .catch(function (err) {
        var subject = encodeURIComponent('Report request: ' + payload.companies.map(function (c) { return c.ticker; }).join(', '));
        setError(esc(err.message && err.message !== 'Failed to fetch' ? err.message : 'Could not send the request.') +
          ' You can also email <a href="mailto:' + DESK + '?subject=' + subject + '">' + DESK + '</a>.', true);
        resetCaptcha();
      })
      .then(function () { submitBtn.disabled = false; submitBtn.textContent = 'Send request'; });
  });

  addBtn.addEventListener('click', function () { addRow('', '', true); });
  emailEl.addEventListener('input', function () { emailEl.removeAttribute('aria-invalid'); });
  ackEl.addEventListener('change', function () { if (ackEl.checked) document.getElementById('request-ack-hint').textContent = ''; });
  var openers = document.querySelectorAll('[data-request-open]');
  for (var i = 0; i < openers.length; i++) openers[i].addEventListener('click', open);
  document.getElementById('request-close').addEventListener('click', close);
  document.getElementById('request-cancel').addEventListener('click', close);
  document.getElementById('request-finish').addEventListener('click', close);
  document.getElementById('request-again').addEventListener('click', function () { reset(); rows()[0].children[0].focus(); });

  function fromHash() { if (window.location.hash === '#request') open(); }
  window.addEventListener('hashchange', fromHash);
  fromHash();
})();
