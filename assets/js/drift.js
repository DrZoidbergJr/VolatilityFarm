(function () {
  var DATE_COL = { key: 'Date', label: 'Date', kind: 'date' };
  var TICKER_COL = { key: 'Ticker', label: 'Ticker', kind: 'text' };

  var GROUPS = [
    { label: '1h entry', cols: [
      { key: '1h->1d F', label: '1d F', kind: 'pct' },
      { key: '1h->1d L', label: '1d L', kind: 'pct' },
      { key: '1h->14d F', label: '14d F', kind: 'pct' },
      { key: '1h->14d L', label: '14d L', kind: 'pct' },
      { key: '1h->28d F', label: '28d F', kind: 'pct' },
      { key: '1h->28d L', label: '28d L', kind: 'pct' }
    ] },
    { label: '3h entry', cols: [
      { key: '3h->1d F', label: '1d F', kind: 'pct' },
      { key: '3h->1d L', label: '1d L', kind: 'pct' },
      { key: '3h->14d F', label: '14d F', kind: 'pct' },
      { key: '3h->14d L', label: '14d L', kind: 'pct' },
      { key: '3h->28d F', label: '28d F', kind: 'pct' },
      { key: '3h->28d L', label: '28d L', kind: 'pct' }
    ] },
    { label: '6h entry', cols: [
      { key: '6h->1d F', label: '1d F', kind: 'pct' },
      { key: '6h->1d L', label: '1d L', kind: 'pct' },
      { key: '6h->14d F', label: '14d F', kind: 'pct' },
      { key: '6h->14d L', label: '14d L', kind: 'pct' },
      { key: '6h->28d F', label: '28d F', kind: 'pct' },
      { key: '6h->28d L', label: '28d L', kind: 'pct' }
    ] }
  ];

  var COLUMNS = [DATE_COL, TICKER_COL].concat(GROUPS.reduce(function (acc, g) {
    return acc.concat(g.cols);
  }, []));

  var GROUP_START_INDEXES = (function () {
    var idx = [];
    var pos = 2;
    for (var g = 0; g < GROUPS.length; g++) {
      idx.push(pos);
      pos += GROUPS[g].cols.length;
    }
    return idx;
  })();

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

  function formatCell(value, kind) {
    if (value === '' || value === undefined || value === null) return '—';
    if (kind === 'pct') {
      var n = parseFloat(value);
      if (isNaN(n)) return value;
      return n.toFixed(2) + '%';
    }
    if (kind === 'date') return vfUI.day(value);
    return value;
  }

  var SIDE_TITLES = { F: 'F: full history, up to 20 years of data', L: 'L: weighted towards recent data' };

  // Cell shading: green for positive, red for negative, stronger with size (full at 5%).
  function heat(value) {
    var n = parseFloat(value);
    if (isNaN(n) || n === 0) return '';
    var a = Math.min(Math.abs(n) / 5, 1) * 0.3;
    return ';background:rgba(' + (n > 0 ? '5,150,105' : '220,38,38') + ',' + a.toFixed(3) + ')';
  }

  // Impact outlook (reports/drag_estimates_probabilities.csv): once a release moves the price sharply, the chance that the move
  // continues, stays range-bound or reverses. Shown as cards above the table, and as a chip with a pop-up on any
  // table row with the same ticker and date.
  var OUTCOMES = [
    { key: 'continuation', col: 'P continuation', label: 'Continuation', long: 'Probability of continuation' },
    { key: 'range', col: 'P range', label: 'Range bound', long: 'Probability of range bound' },
    { key: 'reversal', col: 'P reversal', label: 'Reversal', long: 'Probability of reversal' }
  ];
  var MONO = "font-family:'IBM Plex Mono',monospace";
  var probByKey = {};   // 'TICKER|YYYY-MM-DD' -> probabilities row

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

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

  function renderGapCards(rows) {
    var wrap = document.getElementById('drift-gap');
    var cards = document.getElementById('drift-gap-cards');
    if (!wrap || !cards) return;
    if (!rows.length) { wrap.hidden = true; return; }
    cards.innerHTML = rows.map(function (p) {
      var best = outcome(p);
      return '<div class="vf-gap-card" data-ticker="' + esc(p.Ticker) + '" style="border:1px solid #EAE2F6;border-radius:4px;padding:14px 16px;background:#fff;display:flex;flex-direction:column;gap:6px">' +
        '<div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px;flex-wrap:wrap">' +
        '<span style="' + MONO + ';font-weight:600;font-size:15px;color:#2B1240">' + esc(p.Ticker) + '</span>' +
        '<span style="' + MONO + ';font-size:11px;color:' + (p.Gap === 'Up' ? '#047857' : '#B42318') + '" title="Close 30 minutes after the open, against the previous close">' + gapText(p) + '</span></div>' +
        '<div style="font-size:13px;color:#453059;margin-bottom:4px">Most likely: <b style="font-weight:700;color:' +
        (best ? outcomeColor(best.key, p.Gap) : '#2B1240') + '">' + (best ? best.label : '—') + '</b></div>' +
        outcomeRows(p) +
        '<div style="' + MONO + ';font-size:10.5px;line-height:1.5;color:#7A6191;margin-top:6px">' + levelsText(p) + '</div>' +
        '</div>';
    }).join('');
    var released = rows.map(function (p) { return p.Date; }).sort().pop();
    var model = rows.map(function (p) { return p.Model; }).sort().pop();
    document.getElementById('drift-gap-meta').textContent = 'Releases on ' + vfUI.day(released, true) + (model ? ' · model run ' + vfUI.day(model, true) : '');
    wrap.hidden = false;
  }

  // One pop-up for every table chip: hover or focus shows it, a tap toggles it (touch has no hover).
  var pop = null;
  var popFor = null;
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
  var openedAt = 0;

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

  function gapCell(row, rowBg) {
    var k = row.Ticker + '|' + row.Date;
    var p = probByKey[k];
    var inner = '—';
    if (p) {
      var best = outcome(p);
      var n = best ? pct(p[best.col]) : '';
      inner = '<button type="button" class="vf-gap-chip" data-k="' + esc(k) + '" aria-label="' + esc(row.Ticker) + ' after the impact: most likely ' +
        (best ? best.label.toLowerCase() + ' ' + n : 'unknown') + '" style="' + MONO + ';font-size:11px;font-weight:600;cursor:help;border:1px solid #DCCEF4;' +
        'border-radius:3px;padding:3px 7px;background:#fff;color:' + (best ? outcomeColor(best.key, p.Gap) : '#2B1240') + '">' +
        (best ? best.label + ' ' + n : '—') + '</button>';
    }
    return '<td class="vf-gap-td" style="text-align:center;padding:4px 6px;border-bottom:1px solid #EAE2F6;border-left:1px solid #EAE2F6;' +
      'white-space:nowrap;font-family:\'IBM Plex Mono\',monospace;font-size:11px;color:#7A6191' + (rowBg ? ';background:' + rowBg : '') + '">' + inner + '</td>';
  }

  var allRows = [];
  var showAll = false;

  // Default view: the latest release date only. A search looks across every date.
  function applyFilter() {
    var q = (document.getElementById('drift-search').value || '').trim().toUpperCase();
    var trs = document.querySelectorAll('#drift-tbody tr');
    var latest = allRows.length ? allRows[0].Date : '';
    var shown = 0;
    for (var i = 0; i < trs.length; i++) {
      var row = allRows[i];
      var visible = q ? row.Ticker.toUpperCase().indexOf(q) === 0 : (showAll || row.Date === latest);
      trs[i].style.display = visible ? '' : 'none';
      if (visible) shown++;
    }
    var older = allRows.filter(function (r) { return r.Date !== latest; }).length;
    var more = document.getElementById('drift-more');
    more.hidden = !!q || !older;
    more.textContent = showAll ? 'Latest date only' : 'Show all dates (' + allRows.length + ' releases)';
    document.getElementById('drift-count').textContent = q ?
      shown + (shown === 1 ? ' release matches' : ' releases match') :
      showAll ? 'All ' + allRows.length + ' releases' : 'Releases on ' + vfUI.day(latest) + ' (' + shown + ')';
  }

  function renderDriftTable(rows) {
    var groupRow = document.getElementById('drift-thead-group-row');
    var subRow = document.getElementById('drift-thead-row');
    var tbody = document.getElementById('drift-tbody');
    if (!groupRow || !subRow || !tbody) return;

    var groupThStyle = 'text-align:center;padding:6px 4px 4px;border-bottom:1px solid #EAE2F6;' +
      'font-family:\'IBM Plex Mono\',monospace;font-size:9px;letter-spacing:0.04em;text-transform:uppercase;' +
      'color:#4C1D95;white-space:nowrap';
    var subThStyle = 'text-align:center;padding:4px 4px 8px;border-bottom:1px solid #EAE2F6;' +
      'font-family:\'IBM Plex Mono\',monospace;font-size:9px;letter-spacing:0.03em;text-transform:uppercase;' +
      'color:#6D28D9;white-space:nowrap';

    // The "After impact" column only appears when some row has impact probabilities (same ticker and date).
    var hasGap = rows.some(function (r) { return probByKey[r.Ticker + '|' + r.Date]; });
    var groupHtml = '<th rowspan="2" class="vf-sticky1" style="' + groupThStyle + ';background:#fff">' + DATE_COL.label + '</th>' +
      '<th rowspan="2" class="vf-sticky2" style="' + groupThStyle + ';background:#fff">' + TICKER_COL.label + '</th>' +
      (hasGap ? '<th rowspan="2" class="vf-gap-td" style="' + groupThStyle + ';border-left:1px solid #EAE2F6" title="Most likely move after the release impact; hover or tap for the probabilities">After impact</th>' : '');
    var subHtml = '';
    for (var g = 0; g < GROUPS.length; g++) {
      var grp = GROUPS[g];
      groupHtml += '<th colspan="' + grp.cols.length + '" style="' + groupThStyle +
        ';border-left:1px solid #EAE2F6;white-space:normal;max-width:76px" title="Enter ' + grp.label.split(' ')[0] + ' after the release">' + grp.label + '</th>';
      for (var c = 0; c < grp.cols.length; c++) {
        var borderLeft = c === 0 ? ';border-left:1px solid #EAE2F6' : '';
        var parts = grp.cols[c].label.split(' ');
        var title = 'Exit ' + parts[0] + ' after entry. ' + SIDE_TITLES[parts[1]];
        subHtml += '<th style="' + subThStyle + borderLeft + ';cursor:help" title="' + title + '">' + grp.cols[c].label + '</th>';
      }
    }
    groupRow.innerHTML = groupHtml;
    subRow.innerHTML = subHtml;

    function todayStr() {
      var d = new Date();
      var m = String(d.getMonth() + 1).padStart(2, '0');
      var day = String(d.getDate()).padStart(2, '0');
      return d.getFullYear() + '-' + m + '-' + day;
    }
    var today = todayStr();
    var bodyHtml = '';
    for (var r = 0; r < rows.length; r++) {
      var isToday = rows[r]['Date'] === today;
      var maxDrift = 0;
      for (var dc = 2; dc < COLUMNS.length; dc++) {
        if (COLUMNS[dc].key.indexOf('->28d') !== -1) continue;
        var dn = parseFloat(rows[r][COLUMNS[dc].key]);
        if (!isNaN(dn) && Math.abs(dn) > Math.abs(maxDrift)) maxDrift = dn;
      }
      var driftBg = maxDrift >= 5 ? '#059669' : (maxDrift <= -5 ? '#DC2626' : '');
      var rowBg = driftBg || (isToday ? '#DCCEF4' : '');
      var ink = driftBg ? '#fff' : '#2B1240';
      bodyHtml += '<tr' + (rowBg ? ' style="background:' + rowBg + '"' : '') + '>';
      for (var c = 0; c < COLUMNS.length; c++) {
        var col = COLUMNS[c];
        var raw = rows[r][col.key];
        var isGroupStart = GROUP_START_INDEXES.indexOf(c) !== -1;
        var tdBorder = isGroupStart ? ';border-left:1px solid #EAE2F6' : '';
        var sticky = c < 2 ? ' class="vf-sticky' + (c + 1) + '"' : '';
        var cellBg = c < 2 ? ';background:' + (rowBg || '#fff') : (driftBg || col.kind !== 'pct' ? '' : heat(raw));
        var cellText = formatCell(raw, col.kind);
        bodyHtml += '<td' + sticky + ' style="text-align:center;padding:6px 4px;border-bottom:1px solid #EAE2F6;' +
          'font-family:\'IBM Plex Mono\',monospace;font-size:11px;color:' + ink + ';white-space:nowrap' + tdBorder + cellBg + '">' +
          cellText + '</td>';
        if (c === 1 && hasGap) bodyHtml += gapCell(rows[r], rowBg);
      }
      bodyHtml += '</tr>';
    }
    tbody.innerHTML = bodyHtml;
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
    if (table) table.style.display = 'table';
  }

  function loadDrift() {
    if (!document.getElementById('drift-table')) return;
    showDriftStatus(vfUI.message('loading', 'drift data'));
    // Impact probabilities are optional: if the file is missing the cards stay hidden and the table renders as before.
    var probsReady = fetch('reports/drag_estimates_probabilities.csv')
      .then(function (res) { return res.ok ? res.text() : ''; })
      .then(function (text) {
        var rows = parseCSV(text).filter(function (p) { return p.Ticker && p.Date; })
          .sort(function (a, b) { return a.Date < b.Date ? 1 : a.Date > b.Date ? -1 : a.Ticker < b.Ticker ? -1 : 1; });
        rows.forEach(function (p) { probByKey[p.Ticker + '|' + p.Date] = p; });
        renderGapCards(rows);
      })
      .catch(function (err) { console.warn('[drift] impact probabilities unavailable:', err); });
    fetch('reports/drag_estimates.csv')
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.text();
      })
      .then(function (text) { return probsReady.then(function () { return text; }); })
      .then(function (text) {
        var rows = parseCSV(text);
        if (rows.length === 0) {
          showDriftStatus(vfUI.message('empty', 'drift data'));
          return;
        }
        rows = rows.map(function (row, i) { return { row: row, i: i }; })
          .sort(function (a, b) {
            var da = a.row['Date'] || '', db = b.row['Date'] || '';
            return da < db ? 1 : (da > db ? -1 : a.i - b.i);
          })
          .map(function (x) { return x.row; });
        allRows = rows;
        renderDriftTable(rows);
        bindPop(document.getElementById('drift-tbody'));
        showDriftTable();
        applyFilter();
        vfUI.asOf('drift-asof', rows.map(function (r) { return r.Date; }));
        document.getElementById('drift-search').addEventListener('input', applyFilter);
        document.getElementById('drift-more').addEventListener('click', function () { showAll = !showAll; applyFilter(); });
      })
      .catch(function (err) {
        showDriftStatus(vfUI.message('error', 'drift data'));
        console.warn('[drift] failed to load CSV:', err);
      });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', loadDrift);
  } else {
    loadDrift();
  }
})();
