(function () {
  // Drift: the expected raw return after each release for nine windows (enter 1h, 3h or 6h after it; hold 1, 14 or
  // 28 days), each estimated on the full history (F) and on recent data (L). The table ranks releases by their
  // strongest window, using the average of F and L, and flags whether F and L agree in direction there; a row opens
  // the full 3 x 3 grid.
  var ENTRIES = ['1h', '3h', '6h'];
  var HOLDS = ['1d', '14d', '28d'];
  var HOLD_LABEL = { '1d': '1 day', '14d': '14 days', '28d': '28 days' };
  var STRONG = 2;        // % threshold for the "Strong only" filter
  var BAR_FULL = 5;      // % at which the drift bar and cell shading are full

  function parseCSV(text) {
    var lines = text.replace(/\r\n/g, '\n').split('\n').filter(function (l) { return l.length > 0; });
    if (lines.length < 2) return [];
    var header = lines[0].split(',');
    var rows = [];
    for (var i = 1; i < lines.length; i++) {
      var cells = lines[i].split(',');
      var row = {};
      for (var c = 0; c < header.length; c++) {
        row[header[c].trim()] = cells[c] !== undefined ? cells[c].trim() : '';
      }
      rows.push(row);
    }
    return rows;
  }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function num(v) {
    var n = parseFloat(v);
    return isNaN(n) ? null : n;
  }

  function signed(n) {
    return n === null ? '—' : (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n).toFixed(2) + '%';
  }

  // Cell shading: green for positive, red for negative, stronger with size.
  function heat(n) {
    if (n === null || n === 0) return '';
    var a = Math.min(Math.abs(n) / BAR_FULL, 1) * 0.3;
    return 'background:rgba(' + (n > 0 ? '5,150,105' : '220,38,38') + ',' + a.toFixed(3) + ');';
  }

  // The nine windows for a row, each with F, L and their average (or whichever one exists).
  function windows(row) {
    var out = [];
    ENTRIES.forEach(function (e) {
      HOLDS.forEach(function (h) {
        var f = num(row[e + '->' + h + ' F']);
        var l = num(row[e + '->' + h + ' L']);
        var avg = f !== null && l !== null ? (f + l) / 2 : (f !== null ? f : l);
        out.push({ entry: e, hold: h, f: f, l: l, avg: avg });
      });
    });
    return out;
  }

  // Strongest window by |average|; agree = F and L point the same way there (null when one is missing or zero).
  function summarize(row) {
    var best = null;
    windows(row).forEach(function (w) {
      if (w.avg !== null && (!best || Math.abs(w.avg) > Math.abs(best.avg))) best = w;
    });
    var agree = null;
    if (best && best.f !== null && best.l !== null && best.f !== 0 && best.l !== 0) agree = (best.f > 0) === (best.l > 0);
    return { best: best, agree: agree };
  }

  function windowLabel(w) {
    return w ? 'Enter ' + w.entry + ' after · hold ' + HOLD_LABEL[w.hold] : '—';
  }

  // Impact outlook (reports/drag_estimates_probabilities.csv): once a release moves the price sharply, the chance that
  // the move continues, stays range-bound or reverses. Every row of the file gets a card above the table, newest first;
  // releases that are also in the table show it in their row too (chip + pop-up, and in the opened row), and their
  // card links to that row.
  var OUTCOMES = [
    { key: 'continuation', col: 'P continuation', label: 'Continuation', long: 'Probability of continuation' },
    { key: 'range', col: 'P range', label: 'Range bound', long: 'Probability of range bound' },
    { key: 'reversal', col: 'P reversal', label: 'Reversal', long: 'Probability of reversal' }
  ];
  var MONO = "font-family:'IBM Plex Mono',monospace";
  var probByKey = {};   // 'TICKER|YYYY-MM-DD' -> probabilities row

  function outcome(p) {
    var key = String(p['Most likely'] || '').toLowerCase();
    return OUTCOMES.filter(function (o) { return o.key === key; })[0] || null;
  }

  // Colour by the price direction the outcome implies: continuing an up impact is up (green), reversing it is down (red).
  function outcomeColor(key, gap) {
    if (key === 'range') return '#7A6191';
    var up = gap === 'Up';
    return (key === 'continuation' ? up : !up) ? '#047857' : '#B42318';
  }

  function pct(v) {
    var n = parseFloat(v);
    return isNaN(n) ? '—' : Math.round(n * 100) + '%';
  }

  function money(v) {
    var n = parseFloat(v);
    return isNaN(n) ? '—' : '$' + n.toFixed(2);
  }

  function levelsText(p) {
    var up = p.Gap === 'Up';
    return 'Continuation ' + (up ? 'above ' : 'below ') + money(p['Continuation level']) +
      ' · reversal ' + (up ? 'below ' : 'above ') + money(p['Reversal level']);
  }

  function gapText(p) {
    var n = parseFloat(p['Close 30m %']);
    return (p.Gap === 'Up' ? '▲ Impact up' : '▼ Impact down') + (isNaN(n) ? '' : ' · ' + (n > 0 ? '+' : '') + n.toFixed(1) + '% at 30 min');
  }

  function outcomeRows(p) {
    var best = outcome(p);
    return OUTCOMES.map(function (o) {
      var n = parseFloat(p[o.col]);
      var w = isNaN(n) ? 0 : Math.max(0, Math.min(1, n)) * 100;
      var on = best && best.key === o.key;
      return '<div style="display:grid;grid-template-columns:92px minmax(0,1fr) 36px;align-items:center;gap:8px;font-size:12px;' +
        'color:' + (on ? '#2B1240' : '#5A4272') + (on ? ';font-weight:600' : '') + '">' +
        '<span>' + o.label + '</span>' +
        '<span style="height:6px;background:#F1EBFA;border-radius:3px;overflow:hidden"><span style="display:block;height:100%;width:' +
        w.toFixed(1) + '%;background:' + outcomeColor(o.key, p.Gap) + (on ? '' : ';opacity:.55') + '"></span></span>' +
        '<span style="' + MONO + ';text-align:right">' + pct(p[o.col]) + '</span></div>';
    }).join('');
  }

  function cardHTML(p, toTable) {
    var best = outcome(p);
    return '<div class="vf-gap-card" data-ticker="' + esc(p.Ticker) + '" style="border:1px solid #EAE2F6;border-radius:4px;padding:14px 16px;background:#fff;display:flex;flex-direction:column;gap:6px">' +
      '<div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px;flex-wrap:wrap">' +
      '<span style="' + MONO + ';font-weight:600;font-size:15px;color:#2B1240">' + esc(p.Ticker) + '</span>' +
      '<span style="' + MONO + ';font-size:11px;color:' + (p.Gap === 'Up' ? '#047857' : '#B42318') + '" title="Close 30 minutes after the open, against the previous close">' + gapText(p) + '</span></div>' +
      '<div style="font-size:13px;color:#453059;margin-bottom:4px">Most likely: <b style="font-weight:700;color:' +
      (best ? outcomeColor(best.key, p.Gap) : '#2B1240') + '">' + (best ? best.label : '—') + '</b></div>' +
      outcomeRows(p) +
      '<div style="' + MONO + ';font-size:10.5px;line-height:1.5;color:#7A6191;margin-top:6px">' + levelsText(p) + '</div>' +
      (toTable ? '<button type="button" class="vf-gap-totable" data-key="' + esc(p.Ticker + '|' + p.Date) + '">Expected drift in the table ↓</button>' : '') +
      '</div>';
  }

  // All rows of the probabilities file, newest release first; `inTable` marks the ones the drift table also lists.
  function renderGapCards(rows, inTable) {
    var wrap = document.getElementById('drift-gap');
    var cards = document.getElementById('drift-gap-cards');
    if (!wrap || !cards) return;
    if (!rows.length) { wrap.hidden = true; return; }
    cards.innerHTML = rows.map(function (p) { return cardHTML(p, inTable && inTable[p.Ticker + '|' + p.Date]); }).join('');
    var dates = rows.map(function (p) { return p.Date; }).sort();
    var first = dates[0], last = dates[dates.length - 1];
    var model = rows.map(function (p) { return p.Model; }).sort().pop();
    document.getElementById('drift-gap-meta').textContent =
      (first === last ? 'Releases on ' + vfUI.day(last, true) : 'Releases ' + vfUI.day(first, true) + ' – ' + vfUI.day(last, true)) +
      (model ? ' · model run ' + vfUI.day(model, true) : '');
    wrap.hidden = false;
  }

  // A card's "in the table" link opens that release's row, showing all dates first if the row is filtered out.
  function bindCardLinks() {
    var cards = document.getElementById('drift-gap-cards');
    if (!cards) return;
    cards.addEventListener('click', function (e) {
      var b = e.target.closest('.vf-gap-totable');
      if (!b) return;
      var it = items.filter(function (x) { return x.key === b.getAttribute('data-key'); })[0];
      if (!it) return;
      if (it.tr.style.display === 'none') {
        document.getElementById('drift-search').value = '';
        document.getElementById('drift-strong').checked = false;
        document.getElementById('drift-agree').checked = false;
        showAll = true;
        applyFilter();
      }
      setOpen(it, true);
      it.tr.scrollIntoView({ block: 'center' });
      it.tr.focus({ preventScroll: true });
    });
  }

  // One pop-up for every table chip: hover or focus shows it, a tap toggles it (touch has no hover).
  var pop = null;
  var popFor = null;
  var openedAt = 0;
  function showPop(btn) {
    var p = probByKey[btn.getAttribute('data-k')];
    if (!p) return;
    if (!pop) {
      pop = document.createElement('div');
      pop.id = 'drift-gap-pop';
      pop.setAttribute('role', 'tooltip');
      pop.style.cssText = 'position:fixed;z-index:30;width:260px;max-width:calc(100vw - 24px);background:#fff;border:1px solid #DCCEF4;' +
        'border-radius:4px;box-shadow:0 12px 32px rgba(43,18,64,.18);padding:12px 14px;display:none;flex-direction:column;gap:6px;color:#2B1240';
      document.body.appendChild(pop);
    }
    var best = outcome(p);
    pop.innerHTML = '<div style="font-size:13px">Most likely: <b style="color:' + (best ? outcomeColor(best.key, p.Gap) : '#2B1240') + '">' + (best ? best.label : '—') + '</b></div>' +
      OUTCOMES.map(function (o) {
        return '<div style="display:flex;justify-content:space-between;gap:12px;font-size:12px"><span>' + o.long + '</span><span style="' + MONO + '">' + pct(p[o.col]) + '</span></div>';
      }).join('') +
      '<div style="' + MONO + ';font-size:10.5px;color:#7A6191;margin-top:2px">' + gapText(p) + '<br>' + levelsText(p) + '</div>';
    pop.style.display = 'flex';
    btn.setAttribute('aria-describedby', 'drift-gap-pop');
    if (popFor !== btn) openedAt = Date.now();
    popFor = btn;
    placePop();
  }

  // Below the chip (above it near the bottom of the screen); follows it while the page or table scrolls, and closes
  // once the chip is off screen.
  function placePop() {
    if (!popFor) return;
    var r = popFor.getBoundingClientRect();
    if (r.bottom < 0 || r.top > window.innerHeight || r.right < 0 || r.left > window.innerWidth) { hidePop(); return; }
    var left = Math.min(Math.max(12, r.left), window.innerWidth - pop.offsetWidth - 12);
    var top = r.bottom + 6;
    if (top + pop.offsetHeight > window.innerHeight - 8) top = Math.max(8, r.top - pop.offsetHeight - 6);
    pop.style.left = left + 'px';
    pop.style.top = top + 'px';
  }

  function hidePop() {
    if (pop) pop.style.display = 'none';
    if (popFor) popFor.removeAttribute('aria-describedby');
    popFor = null;
  }

  function gapChip(row) {
    var k = row.Ticker + '|' + row.Date;
    var p = probByKey[k];
    if (!p) return '';
    var best = outcome(p);
    var n = best ? pct(p[best.col]) : '';
    return '<button type="button" class="vf-gap-chip" data-k="' + esc(k) + '" aria-label="' + esc(row.Ticker) + ' after the impact: most likely ' +
      (best ? best.label.toLowerCase() + ' ' + n : 'unknown') + '" style="' + MONO + ';font-size:11px;font-weight:600;cursor:help;border:1px solid #DCCEF4;' +
      'border-radius:3px;padding:3px 7px;background:#fff;color:' + (best ? outcomeColor(best.key, p.Gap) : '#2B1240') + '">' +
      (best ? best.label + ' ' + n : '—') + '</button>';
  }

  // --- ranked table ---

  var items = [];        // { row, sum, key, tr, detail } in ranked order
  var hasImpact = false;
  var showAll = false;

  function driftCell(sum) {
    var n = sum.best ? sum.best.avg : null;
    if (n === null) return '—';
    var color = n > 0 ? '#047857' : n < 0 ? '#B42318' : '#2B1240';
    var w = Math.min(Math.abs(n) / BAR_FULL, 1) * 100;
    return '<span style="display:inline-flex;align-items:center;gap:10px"><b class="vf-drift-val" style="' + MONO + ';font-weight:600;color:' + color + '">' +
      (n > 0 ? '▲ ' : n < 0 ? '▼ ' : '') + signed(n) + '</b>' +
      '<span class="vf-drift-bar" aria-hidden="true" style="width:72px;height:6px;background:#F1EBFA;border-radius:3px;overflow:hidden">' +
      '<span style="display:block;height:100%;width:' + w.toFixed(1) + '%;background:' + color + '"></span></span></span>';
  }

  function agreeCell(sum) {
    if (sum.agree === null) return '<span style="color:#7A6191">—</span>';
    return sum.agree ?
      '<span class="vf-agree" title="Full history (F) and recent data (L) point the same way" style="' + MONO + ';font-size:11px;color:#047857;background:#E3F4EA;border-radius:3px;padding:2px 7px">agree</span>' :
      '<span class="vf-agree" title="Full history (F) and recent data (L) point in opposite directions" style="' + MONO + ';font-size:11px;color:#92600A;background:#FFF4DB;border-radius:3px;padding:2px 7px">disagree</span>';
  }

  // The opened row: all nine windows (average large, F and L beneath), the strongest outlined, plus the impact card.
  function detailHTML(it) {
    var ws = windows(it.row);
    var head = '<div></div>' + HOLDS.map(function (h) {
      return '<div class="vf-dg-head">Hold ' + HOLD_LABEL[h] + '</div>';
    }).join('');
    var body = ENTRIES.map(function (e) {
      return '<div class="vf-dg-head vf-dg-row">Enter ' + e + ' after</div>' + HOLDS.map(function (h) {
        var w = ws.filter(function (x) { return x.entry === e && x.hold === h; })[0];
        var best = it.sum.best && it.sum.best.entry === e && it.sum.best.hold === h;
        return '<div class="vf-dg-cell' + (best ? ' vf-dg-best' : '') + '" data-w="' + e + '->' + h + '" style="' + heat(w.avg) + '">' +
          '<b>' + signed(w.avg) + '</b><span>F ' + signed(w.f) + ' · L ' + signed(w.l) + '</span></div>';
      }).join('');
    }).join('');
    var p = probByKey[it.key];
    return '<div class="vf-drift-detail-inner">' +
      '<div><div class="vf-dg" role="group" aria-label="' + esc(it.row.Ticker) + ': expected raw return for every entry and holding period">' + head + body + '</div>' +
      '<div style="' + MONO + ';font-size:10.5px;color:#7A6191;margin-top:8px">Large figure: average of F and L. Outlined: the strongest window, used for the ranking.</div></div>' +
      (p ? '<div style="min-width:240px;max-width:320px">' + cardHTML(p) + '</div>' : '') +
      '</div>';
  }

  function setOpen(it, open) {
    if (open && !it.detail.firstChild.innerHTML) it.detail.firstChild.innerHTML = detailHTML(it);
    it.detail.hidden = !open;
    it.tr.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  function renderTable(rows) {
    var thead = document.getElementById('drift-thead-row');
    var tbody = document.getElementById('drift-tbody');
    if (!thead || !tbody) return;
    hasImpact = rows.some(function (r) { return probByKey[r.Ticker + '|' + r.Date]; });
    var th = function (label, title, extra) {
      return '<th' + (title ? ' title="' + title + '"' : '') + ' style="text-align:left;padding:8px 10px;border-bottom:1px solid #EAE2F6;' +
        "font-family:'IBM Plex Mono',monospace;font-size:10px;letter-spacing:0.06em;text-transform:uppercase;color:#6D28D9;font-weight:500;white-space:nowrap" + (extra || '') + '">' + label + '</th>';
    };
    thead.innerHTML = th('Released') + th('Ticker') +
      th('Expected drift', 'Expected raw return for the strongest window: the average of the full-history (F) and recent-data (L) estimates') +
      th('Best window', 'When to enter after the release, and how long to hold, for the strongest expected move') +
      th('F and L', 'Whether the full-history and recent-data estimates point the same way at that window') +
      (hasImpact ? th('After impact', 'Most likely move after the release impact; hover or tap for the probabilities', ';border-left:1px solid #EAE2F6') : '') +
      '<th aria-hidden="true" style="border-bottom:1px solid #EAE2F6;width:28px"></th>';

    var today = new Date();
    var todayStr = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0');
    var cols = hasImpact ? 7 : 6;
    var td = 'padding:10px;border-bottom:1px solid #EAE2F6;vertical-align:middle;';

    items = rows.map(function (row) { return { row: row, sum: summarize(row), key: row.Ticker + '|' + row.Date }; })
      .sort(function (a, b) {
        var x = a.sum.best ? Math.abs(a.sum.best.avg) : -1, y = b.sum.best ? Math.abs(b.sum.best.avg) : -1;
        return y - x || (a.row.Ticker < b.row.Ticker ? -1 : 1);
      });

    tbody.innerHTML = items.map(function (it, i) {
      var r = it.row;
      var todayTag = r.Date === todayStr ? ' <span style="font-size:10px;color:#fff;background:#6D28D9;border-radius:3px;padding:1px 5px">today</span>' : '';
      return '<tr class="vf-drift-row" data-i="' + i + '" data-ticker="' + esc(r.Ticker) + '" data-date="' + esc(r.Date) + '" tabindex="0" aria-expanded="false">' +
        '<td class="c-date" style="' + td + MONO + ';font-size:12px;color:#5A4272;white-space:nowrap">' + vfUI.day(r.Date) + todayTag + '</td>' +
        '<td class="c-tick" style="' + td + MONO + ';font-size:13px;font-weight:600;color:#2B1240">' + esc(r.Ticker) + '</td>' +
        '<td class="c-drift" style="' + td + 'white-space:nowrap">' + driftCell(it.sum) + '</td>' +
        '<td class="c-win" style="' + td + 'font-size:13px;color:#453059">' + windowLabel(it.sum.best) + '</td>' +
        '<td class="c-agree" style="' + td + '">' + agreeCell(it.sum) + '</td>' +
        (hasImpact ? '<td class="c-imp vf-gap-td" style="' + td + 'border-left:1px solid #EAE2F6">' + gapChip(r) + '</td>' : '') +
        '<td class="c-chev" aria-hidden="true" style="' + td + 'color:#6D28D9;text-align:center"><span class="vf-chev">▸</span></td>' +
        '</tr>' +
        '<tr class="vf-drift-detail" data-i="' + i + '" hidden><td colspan="' + cols + '" style="padding:4px 10px 18px;border-bottom:1px solid #EAE2F6;background:#FCFAFF"></td></tr>';
    }).join('');

    var trs = tbody.querySelectorAll('tr.vf-drift-row');
    var details = tbody.querySelectorAll('tr.vf-drift-detail');
    items.forEach(function (it, i) { it.tr = trs[i]; it.detail = details[i]; });

    tbody.addEventListener('click', function (e) {
      if (e.target.closest('.vf-gap-chip')) return;
      var tr = e.target.closest('tr.vf-drift-row');
      if (!tr) return;
      var it = items[+tr.getAttribute('data-i')];
      setOpen(it, it.detail.hidden);
    });
    tbody.addEventListener('keydown', function (e) {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.classList && e.target.classList.contains('vf-drift-row')) {
        e.preventDefault();
        var it = items[+e.target.getAttribute('data-i')];
        setOpen(it, it.detail.hidden);
      }
    });
  }

  // Default view: the latest release date. A ticker search looks across every date; the two checkboxes narrow it.
  function applyFilter() {
    var q = (document.getElementById('drift-search').value || '').trim().toUpperCase();
    var strong = document.getElementById('drift-strong').checked;
    var agree = document.getElementById('drift-agree').checked;
    var latest = items.reduce(function (m, it) { return it.row.Date > m ? it.row.Date : m; }, '');
    var shown = 0;
    items.forEach(function (it) {
      var visible = q ? it.row.Ticker.toUpperCase().indexOf(q) === 0 : (showAll || it.row.Date === latest);
      if (strong && !(it.sum.best && Math.abs(it.sum.best.avg) >= STRONG)) visible = false;
      if (agree && it.sum.agree !== true) visible = false;
      it.tr.style.display = visible ? '' : 'none';
      if (!visible) setOpen(it, false);
      if (visible) shown++;
    });
    var older = items.filter(function (it) { return it.row.Date !== latest; }).length;
    var more = document.getElementById('drift-more');
    more.hidden = !!q || !older;
    more.textContent = showAll ? 'Latest date only' : 'Show all dates (' + items.length + ' releases)';
    var scope = q ? 'matching ' + q : showAll ? 'on all dates' : 'released ' + vfUI.day(latest);
    document.getElementById('drift-count').textContent = shown + (shown === 1 ? ' release ' : ' releases ') + scope;
    document.getElementById('drift-empty').hidden = shown > 0;
  }

  function bindPop(tbody) {
    tbody.addEventListener('mouseover', function (e) { var b = e.target.closest('.vf-gap-chip'); if (b) showPop(b); });
    tbody.addEventListener('mouseout', function (e) { var b = e.target.closest('.vf-gap-chip'); if (b && !b.contains(e.relatedTarget)) hidePop(); });
    tbody.addEventListener('focusin', function (e) { var b = e.target.closest('.vf-gap-chip'); if (b) showPop(b); });
    tbody.addEventListener('focusout', hidePop);
    tbody.addEventListener('click', function (e) {
      var b = e.target.closest('.vf-gap-chip');
      if (!b) return;
      // A tap fires focus (or mouseover) first, which already opened it; only a later tap closes it.
      if (popFor === b && Date.now() - openedAt > 400) hidePop(); else showPop(b);
    });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') hidePop(); });
    window.addEventListener('scroll', placePop, { passive: true });
    window.addEventListener('resize', placePop);
    document.getElementById('drift-table-wrap').addEventListener('scroll', placePop, { passive: true });
  }

  function showDriftStatus(msg) {
    var status = document.getElementById('drift-status');
    var table = document.getElementById('drift-table');
    if (status) { status.textContent = msg; status.style.display = 'block'; }
    if (table) table.style.display = 'none';
  }

  function showDriftTable() {
    var status = document.getElementById('drift-status');
    var table = document.getElementById('drift-table');
    if (status) status.style.display = 'none';
    if (table) table.style.display = '';
  }

  function loadDrift() {
    if (!document.getElementById('drift-table')) return;
    showDriftStatus(vfUI.message('loading', 'drift data'));
    // Impact probabilities are optional: if the file is missing, rows simply have no impact column and no cards show.
    var probRows = [];
    var probsReady = fetch('reports/drag_estimates_probabilities.csv')
      .then(function (res) { return res.ok ? res.text() : ''; })
      .then(function (text) {
        probRows = parseCSV(text).filter(function (p) { return p.Ticker && p.Date; })
          .sort(function (a, b) { return a.Date < b.Date ? 1 : a.Date > b.Date ? -1 : a.Ticker < b.Ticker ? -1 : 1; });
        probRows.forEach(function (p) { probByKey[p.Ticker + '|' + p.Date] = p; });
      })
      .catch(function (err) { console.warn('[drift] impact probabilities unavailable:', err); });
    fetch('reports/drag_estimates.csv')
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.text();
      })
      .then(function (text) { return probsReady.then(function () { return text; }); })
      .then(function (text) {
        var rows = parseCSV(text).filter(function (r) { return r.Ticker && r.Date; });
        if (rows.length === 0) {
          showDriftStatus(vfUI.message('empty', 'drift data'));
          renderGapCards(probRows);
          return;
        }
        var inTable = {};
        rows.forEach(function (r) { inTable[r.Ticker + '|' + r.Date] = true; });
        renderTable(rows);
        renderGapCards(probRows, inTable);
        bindCardLinks();
        bindPop(document.getElementById('drift-tbody'));
        showDriftTable();
        applyFilter();
        vfUI.asOf('drift-asof', rows.map(function (r) { return r.Date; }));
        document.getElementById('drift-search').addEventListener('input', applyFilter);
        document.getElementById('drift-strong').addEventListener('change', applyFilter);
        document.getElementById('drift-agree').addEventListener('change', applyFilter);
        document.getElementById('drift-more').addEventListener('click', function () { showAll = !showAll; applyFilter(); });
      })
      .catch(function (err) {
        showDriftStatus(vfUI.message('error', 'drift data'));
        probsReady.then(function () { renderGapCards(probRows); });
        console.warn('[drift] failed to load CSV:', err);
      });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', loadDrift);
  } else {
    loadDrift();
  }
})();
