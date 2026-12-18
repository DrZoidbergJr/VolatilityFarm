(function () {
  var DIR = 'reports/cointegration/';
  var HAIR = '#EAE2F6'; var MUTED = '#7A6191'; var INK = '#2B1240';
  var MONO = "'IBM Plex Mono',monospace";
  var DELTA_COLOR = '#4C1D95';
  var SERIES_COLORS = ['#8B5CF6', '#B42318', '#059669', '#D97706', '#0E7490', '#6D28D9'];
  var NON_SERIES = { '': 1, 'Delta': 1, 'forecast': 1 };

  var PAGE = 10;
  var BARS_PER_DAY = 7; // hourly bars, 09:00-15:00

  var entries = [];
  var fileCache = {};
  var charts = [];
  var lastRender = null;
  var selectedFile = '';
  var shown = PAGE;
  var historyOpen = false;

  // Quote-aware split so a quoted field holding commas stays intact.
  function splitLine(line) {
    var out = []; var cur = ''; var q = false;
    for (var i = 0; i < line.length; i++) {
      var ch = line.charAt(i);
      if (ch === '"') { q = !q; }
      else if (ch === ',' && !q) { out.push(cur); cur = ''; }
      else { cur += ch; }
    }
    out.push(cur);
    return out;
  }

  function parseCSV(text) {
    var lines = text.replace(/\r\n/g, '\n').split('\n').filter(function (l) { return l.length > 0; });
    if (lines.length < 2) return { header: [], rows: [] };
    var header = splitLine(lines[0]).map(function (h) { return h.trim(); });
    var rows = [];
    for (var i = 1; i < lines.length; i++) {
      var cells = splitLine(lines[i]);
      var row = {};
      for (var c = 0; c < header.length; c++) { row[header[c]] = cells[c] !== undefined ? cells[c].trim() : ''; }
      rows.push(row);
    }
    return { header: header, rows: rows };
  }

  function escapeHTML(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function setStatus(msg) {
    var el = document.getElementById('delta-status');
    if (!el) return;
    el.textContent = msg || '';
    el.style.display = msg ? 'block' : 'none';
  }

  function strengthOf(e) { return parseFloat(e.Strength) || 0; }
  function absDelta(e) { var v = parseFloat(e.delta_last); return isNaN(v) ? -1 : Math.abs(v); }
  function isStable(e) { return !e.last_status || e.last_status === 'ok'; }

  function populateTickers() {
    var sel = document.getElementById('delta-ticker');
    var counts = {};
    entries.forEach(function (e) { counts[e.Ticker] = (counts[e.Ticker] || 0) + 1; });
    var tickers = Object.keys(counts).sort();
    sel.innerHTML = '<option value="">All tickers</option>' + tickers.map(function (t) {
      return '<option value="' + escapeHTML(t) + '">' + escapeHTML(t) + ' (' + counts[t] + ')</option>';
    }).join('');
  }

  // Strength first, then the largest spread (as the intro text describes); newest first after that.
  function rankCompare(a, b) {
    return strengthOf(b) - strengthOf(a) || absDelta(b) - absDelta(a) ||
      (a.Ticker < b.Ticker ? -1 : a.Ticker > b.Ticker ? 1 : 0) || (a.Date < b.Date ? 1 : a.Date > b.Date ? -1 : 0);
  }

  function filtered() {
    var ticker = document.getElementById('delta-ticker').value;
    var minStrength = parseFloat(document.getElementById('delta-strength').value) || 0;
    var type = document.getElementById('delta-type').value;
    var hideWeak = document.getElementById('delta-hide-weak').checked;
    return entries.filter(function (e) {
      return (!ticker || e.Ticker === ticker) && strengthOf(e) >= minStrength &&
        (!type || e.Relation === type) && (!hideWeak || isStable(e));
    }).sort(rankCompare);
  }

  function formatDelta(v) {
    var n = parseFloat(v);
    if (isNaN(n)) return '—';
    return Math.abs(n) < 1 ? n.toFixed(3) : n.toFixed(2);
  }

  function halfLifeDays(e) {
    var bars = parseFloat(e.hl_spread_bars);
    return isNaN(bars) ? null : bars / BARS_PER_DAY;
  }

  function formatHalfLife(e) {
    var d = halfLifeDays(e);
    if (d === null) return '—';
    if (d < 1) return '<1 day';
    if (d >= 250) return '>1 year';
    return Math.round(d) + (Math.round(d) === 1 ? ' day' : ' days');
  }

  var STATUS_NAMES = { ok: 'ok', unstable: 'unstable', no_mean_reversion: 'no mean rev.' };

  function strengthDots(e) {
    var s = Math.max(0, Math.min(4, Math.round(strengthOf(e))));
    return '<span title="Strength ' + s + ' of 4" style="letter-spacing:2px;color:#6D28D9;white-space:nowrap">' +
      new Array(s + 1).join('●') + '<span style="color:#DCCEF4">' + new Array(5 - s).join('●') + '</span></span>';
  }

  function rowHTML(e) {
    var td = 'padding:10px 8px;border-top:1px solid ' + HAIR + ';vertical-align:baseline';
    var num = td + ';text-align:right;font-family:' + MONO + ';font-variant-numeric:tabular-nums;white-space:nowrap';
    var status = e.last_status || 'ok';
    var bars = parseFloat(e.hl_spread_bars);
    return '<tr class="vf-delta-row" tabindex="0" aria-selected="' + (e.file === selectedFile) + '" data-file="' + escapeHTML(e.file) + '" data-ticker="' + escapeHTML(e.Ticker) + '">' +
      '<td style="' + td + ';padding-left:10px;font-family:' + MONO + ';font-weight:600;color:' + INK + '">' + escapeHTML(e.Ticker) + '</td>' +
      '<td style="' + td + ';color:' + INK + '">' + escapeHTML(e.Basic_ticker.split('|').join(' · ')) + '</td>' +
      '<td style="' + td + '">' + strengthDots(e) + '</td>' +
      '<td class="vf-dt-opt" style="' + td + ';color:#5A4272;white-space:nowrap">' + (RELATION_NAMES[e.Relation] || escapeHTML(e.Relation)) +
        (e.fundamentals === '1' ? ' <span style="color:' + MUTED + '">+ fundm</span>' : '') + '</td>' +
      '<td style="' + num + ';color:' + INK + '">' + formatDelta(e.delta_last) + '</td>' +
      '<td class="vf-dt-opt" style="' + num + ';color:#5A4272"' + (isNaN(bars) ? '' : ' title="' + Math.round(bars) + ' hourly bars"') + '>' + formatHalfLife(e) + '</td>' +
      '<td class="vf-dt-opt2" style="' + td + ';padding-right:4px;font-family:' + MONO + ';font-size:11px;white-space:nowrap;color:' + (status === 'ok' ? MUTED : '#B54708') + '">' +
        escapeHTML(STATUS_NAMES[status] || status) + '</td>' +
      '</tr>';
  }

  // Renders the filtered, ranked list (first `shown` rows) and returns the full filtered list.
  function renderTable() {
    var list = filtered();
    var tbody = document.getElementById('delta-table-tbody');
    var visible = list.slice(0, shown);
    tbody.innerHTML = list.length ? visible.map(rowHTML).join('') :
      '<tr><td colspan="7" style="padding:16px 4px;border-top:1px solid ' + HAIR + ';font-family:' + MONO + ';font-size:12px;color:' + MUTED + '">No relations match these filters.</td></tr>';
    document.getElementById('delta-count').textContent = list.length ?
      'Showing ' + visible.length + ' of ' + list.length + (list.length === 1 ? ' relation' : ' relations') : '';
    var more = document.getElementById('delta-more');
    more.hidden = list.length <= shown;
    more.textContent = 'Show ' + Math.min(PAGE, list.length - shown) + ' more';
    updateNav(list);
    return list;
  }

  // Prev/Next step through the filtered, ranked list; the table grows if the next row isn't listed yet.
  function updateNav(list) {
    list = list || filtered();
    var i = list.map(function (e) { return e.file; }).indexOf(selectedFile);
    document.getElementById('delta-prev').disabled = i <= 0;
    document.getElementById('delta-next').disabled = i < 0 || i >= list.length - 1;
    document.getElementById('delta-pos').textContent = i < 0 ? '' : (i + 1) + ' of ' + list.length;
  }

  function step(dir) {
    var list = filtered();
    var i = list.map(function (e) { return e.file; }).indexOf(selectedFile) + dir;
    if (i < 0 || i >= list.length) return;
    if (i >= shown) shown = Math.ceil((i + 1) / PAGE) * PAGE;
    select(list[i].file);
    renderTable();
  }

  function markSelected() {
    var rows = document.querySelectorAll('#delta-table-tbody .vf-delta-row');
    for (var i = 0; i < rows.length; i++) rows[i].setAttribute('aria-selected', String(rows[i].getAttribute('data-file') === selectedFile));
  }

  function select(file) {
    if (file === selectedFile) return;
    selectedFile = file;
    markSelected();
    updateNav();
    updateHash();
    loadFile();
  }

  // After a filter change: keep the current relation if it is still listed, otherwise open the top row.
  function onFilterChange() {
    shown = PAGE;
    var list = renderTable();
    if (list.length && !list.some(function (e) { return e.file === selectedFile; })) select(list[0].file);
  }

  // Splits a column into actual and forecast datasets; the forecast line starts at the last actual point so the two join.
  function splitForecast(rows, key) {
    var actual = []; var forecast = [];
    var lastActual = -1;
    rows.forEach(function (r, i) {
      var v = parseFloat(r[key]);
      if (isNaN(v)) v = null;
      var isF = r.forecast === '1';
      actual.push(isF ? null : v);
      forecast.push(isF ? v : null);
      if (!isF) lastActual = i;
    });
    if (lastActual >= 0 && lastActual + 1 < rows.length) forecast[lastActual] = actual[lastActual];
    return { actual: actual, forecast: forecast, lastActual: lastActual };
  }

  function formatValue(v) { return v.toFixed(2); }

  // Labels the current value (last non-forecast point) and the final forecast point.
  var pointLabels = {
    id: 'deltaPointLabels',
    afterDatasetsDraw: function (chart, args, opts) {
      var ctx = chart.ctx; var area = chart.chartArea;
      (opts.points || []).forEach(function (p) {
        var el = chart.getDatasetMeta(p.dataset).data[p.index];
        var v = chart.data.datasets[p.dataset].data[p.index];
        if (!el || v === null || v === undefined) return;
        var text = formatValue(v);
        ctx.save();
        var k = opts.scale || 1;
        ctx.font = (10 * k) + 'px ' + MONO;
        var w = ctx.measureText(text).width + 8 * k; var h = 16 * k;
        var x = p.align === 'right' ? el.x - w : el.x - w / 2;
        x = Math.max(area.left, Math.min(x, area.right - w));
        var y = el.y - h - 6 * k;
        if (y < area.top) y = el.y + 6 * k;
        ctx.fillStyle = opts.color;
        ctx.beginPath(); ctx.arc(el.x, el.y, 3 * k, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#fff'; ctx.strokeStyle = opts.color; ctx.lineWidth = k;
        ctx.fillRect(x, y, w, h); ctx.strokeRect(x + .5, y + .5, w - 1, h - 1);
        ctx.fillStyle = INK; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
        ctx.fillText(text, x + 4 * k, y + h / 2 + .5);
        ctx.restore();
      });
    }
  };

  // scale > 1 renders a fixed-size, non-interactive copy with proportionally larger text (used for share images).
  function makeChart(canvas, labels, rows, key, color, showLegend, yTitle, scale) {
    var k = scale || 1;
    var parts = splitForecast(rows, key);
    var datasets = [
      { label: key, data: parts.actual, borderColor: color, backgroundColor: 'transparent', borderWidth: 1.75 * k, pointRadius: 0, pointHoverRadius: 4, tension: .15, spanGaps: false }
    ];
    var points = [];
    if (parts.lastActual >= 0) points.push({ dataset: 0, index: parts.lastActual, align: 'center' });
    if (parts.forecast.some(function (v) { return v !== null; })) {
      datasets.push({ label: key + ' forecast', data: parts.forecast, borderColor: color, backgroundColor: 'transparent', borderWidth: 1.5 * k, borderDash: [5 * k, 4 * k], pointRadius: 0, pointHoverRadius: 4, tension: .15, spanGaps: false });
      for (var i = parts.forecast.length - 1; i > parts.lastActual; i--) {
        if (parts.forecast[i] !== null) { points.push({ dataset: 1, index: i, align: 'right' }); break; }
      }
    }
    return new Chart(canvas, {
      type: 'line',
      data: { labels: labels, datasets: datasets },
      plugins: [pointLabels],
      options: {
        responsive: !scale,
        maintainAspectRatio: false,
        devicePixelRatio: scale ? 1 : undefined,
        events: scale ? [] : undefined,
        animation: false,
        interaction: { mode: 'index', intersect: false },
        layout: { padding: { top: 8 * k } },
        plugins: {
          deltaPointLabels: { points: points, color: color, scale: k },
          legend: { display: showLegend, position: 'top', align: 'end', labels: { color: INK, font: { family: MONO, size: 11 * k }, boxWidth: 12 * k, usePointStyle: true } },
          tooltip: {
            backgroundColor: '#fff', borderColor: HAIR, borderWidth: 1, titleColor: INK, bodyColor: INK,
            titleFont: { family: MONO, size: 10 }, bodyFont: { family: MONO, size: 11 }, padding: 10,
            filter: function (item) { return item.parsed.y !== null; },
            callbacks: { label: function (c) { return ' ' + c.dataset.label + ': ' + c.parsed.y.toFixed(3); } }
          }
        },
        scales: {
          x: { ticks: { color: MUTED, font: { family: MONO, size: 10 * k }, maxRotation: 0, autoSkip: true, maxTicksLimit: 5, callback: function (v) { return this.getLabelForValue(v).slice(5, 10); } }, grid: { color: HAIR, drawTicks: false }, border: { color: HAIR } },
          y: { title: { display: true, text: yTitle, color: MUTED, font: { family: MONO, size: 10 * k } }, ticks: { color: MUTED, font: { family: MONO, size: 10 * k }, precision: 2, callback: function (v) { return formatValue(v); } }, grid: { color: HAIR, drawTicks: false }, border: { color: HAIR } }
        }
      }
    });
  }

  var RELATION_NAMES = { ln: 'relative', level: 'absolute' };
  var YES_NO = { '0': 'no', '1': 'yes' };

  function formatDetail(v) {
    var n = Number(v);
    return v === '' || v === undefined ? '—' : isNaN(n) ? v : String(n);
  }

  function renderDetails(file) {
    var tbody = document.getElementById('delta-details-tbody');
    if (!tbody) return;
    var e = entries.filter(function (x) { return x.file === file; })[0] || {};
    tbody.innerHTML = [
      ['Relation', RELATION_NAMES[e.Relation] || e.Relation],
      ['Strength', e.Strength === '' || e.Strength === undefined ? e.Strength : formatDetail(e.Strength) + ' of 4'],
      ['Including fundamentals', YES_NO[e.fundamentals] || e.fundamentals],
      ['Half-life', e.hl_spread_bars ? formatHalfLife(e) : ''],
      ['Status', STATUS_NAMES[e.last_status] || e.last_status || ''],
      ['Recent earnings', e.Release_date || 'not applicable'],
      ['Updated at', e.Date]
    ].map(function (d) {
      return '<tr><td style="padding:10px 8px 10px 0;border-top:1px solid ' + HAIR + ';color:#5A4272">' + d[0] + '</td><td style="padding:10px 0;border-top:1px solid ' + HAIR + ';text-align:right;font-family:' + MONO + ';color:' + INK + ';font-variant-numeric:tabular-nums">' + escapeHTML(formatDetail(d[1])) + '</td></tr>';
    }).join('');
  }

  function clearCharts() {
    charts.forEach(function (c) { c.destroy(); });
    charts = [];
    lastRender = null;
    var wrap = document.getElementById('delta-series');
    if (wrap) wrap.innerHTML = '';
    var tbody = document.getElementById('delta-weights-tbody');
    if (tbody) tbody.innerHTML = '';
    var btn = document.getElementById('delta-history');
    if (btn) btn.hidden = true;
  }

  function mainCanvas() { return document.getElementById('delta-chart'); }

  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function shortDate(label) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(label || '');
    return m ? (+m[3]) + ' ' + MONTHS[+m[2] - 1] : '';
  }

  // Index of the last forecast row within 30 calendar days of the last actual row (-1 if none).
  function forecastTarget(labels, parts) {
    if (parts.lastActual < 0) return -1;
    var start = Date.parse(labels[parts.lastActual].slice(0, 10));
    var target = -1;
    for (var i = parts.lastActual + 1; i < labels.length; i++) {
      if (parts.forecast[i] === null) continue;
      if (Date.parse(labels[i].slice(0, 10)) - start > 30 * 864e5) break;
      target = i;
    }
    return target;
  }

  // One-line takeaway: current spread, the forecast about 30 days out, and the half-life.
  function renderSummary(e, labels, rows) {
    var el = document.getElementById('delta-summary');
    if (!el) return;
    var parts = splitForecast(rows, 'Delta');
    if (parts.lastActual < 0) { el.textContent = ''; return; }
    var bits = ['Spread <b>' + formatDelta(parts.actual[parts.lastActual]) + '</b> on ' + shortDate(labels[parts.lastActual])];
    var target = forecastTarget(labels, parts);
    if (target > 0) bits.push('expected <b>' + formatDelta(parts.forecast[target]) + '</b> by ' + shortDate(labels[target]));
    if (e.hl_spread_bars) bits.push('half-life ' + formatHalfLife(e));
    if (!isStable(e)) bits.push('<span style="color:#B54708">' + escapeHTML(STATUS_NAMES[e.last_status] || e.last_status) + '</span>');
    el.innerHTML = bits.join(' · ');
  }

  function renderFile(file, parsed) {
    clearCharts();
    var rows = parsed.rows;
    var e = currentEntry() || {};
    document.getElementById('delta-main-title').textContent = 'Delta · ' + e.Ticker + ' vs ' + (e.Basic_ticker || '').split('|').join(' · ');
    if (!rows.length) {
      setStatus('');
      document.getElementById('delta-summary').textContent = '';
      vfUI.chart(mainCanvas(), 'empty', 'delta data');
      return;
    }
    vfUI.chart(mainCanvas(), 'ok');
    var labels = rows.map(function (r) { return (r[parsed.header[0]] || '').slice(0, 16); });
    var seriesKeys = parsed.header.filter(function (h) { return !NON_SERIES[h]; });
    lastRender = { labels: labels, rows: rows, seriesKeys: seriesKeys };
    renderSummary(e, labels, rows);
    renderWeights(e, labels, rows, seriesKeys);
    charts.push(makeChart(document.getElementById('delta-chart'), labels, rows, 'Delta', DELTA_COLOR, true, 'Spread'));

    if (historyOpen) renderHistory();
    setStatus('');
    setShareEnabled(true);
  }

  function formatWeight(v) {
    if (v === null || v === undefined || isNaN(v)) return '—';
    return (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(3);
  }

  // Current weight per basket instrument plus its forecast about 30 days out; the history charts are opt-in.
  function renderWeights(e, labels, rows, seriesKeys) {
    var unit = e.Relation === 'level' ? '$1' : '1%';
    document.getElementById('delta-weights-title').textContent = 'Weights · per ' + unit + ' exposure in ' + e.Ticker;
    var th = 'padding:0 0 8px;font-family:' + MONO + ';font-size:10px;font-weight:400;letter-spacing:0.08em;text-transform:uppercase;color:' + MUTED;
    var td = 'padding:10px 0;border-top:1px solid ' + HAIR;
    var num = td + ';text-align:right;font-family:' + MONO + ';font-variant-numeric:tabular-nums;color:' + INK;
    var target = -1;
    var body = seriesKeys.map(function (k, i) {
      var parts = splitForecast(rows, k);
      if (target < 0) target = forecastTarget(labels, parts);
      var now = parts.lastActual >= 0 ? parts.actual[parts.lastActual] : null;
      var later = target > 0 ? parts.forecast[target] : null;
      return '<tr><td style="' + td + ';color:' + INK + '"><span style="display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:8px;background:' +
        SERIES_COLORS[i % SERIES_COLORS.length] + '"></span>' + escapeHTML(k) + '</td>' +
        '<td style="' + num + '">' + formatWeight(now) + '</td>' +
        '<td style="' + num + ';color:#5A4272">' + formatWeight(later) + '</td></tr>';
    }).join('');
    var later = target > 0 ? 'By ' + shortDate(labels[target]) : 'Forecast';
    document.getElementById('delta-weights-tbody').innerHTML = seriesKeys.length ?
      '<tr><th scope="col" style="' + th + ';text-align:left">Instrument</th><th scope="col" style="' + th + ';text-align:right">Now</th><th scope="col" style="' + th + ';text-align:right">' + later + '</th></tr>' + body :
      '<tr><td style="' + td + ';font-family:' + MONO + ';font-size:12px;color:' + MUTED + '">No weights for this relation.</td></tr>';
    document.getElementById('delta-history').hidden = !seriesKeys.length;
  }

  function renderHistory() {
    if (!lastRender) return;
    var wrap = document.getElementById('delta-series');
    var seriesKeys = lastRender.seriesKeys;
    wrap.innerHTML = seriesKeys.map(function (k, i) {
      return '<div class="delta-series-card" style="background:#fff;border:1px solid #EAE2F6;border-radius:3px;padding:16px;display:flex;flex-direction:column">' +
        '<div style="font-family:' + MONO + ';font-size:10px;letter-spacing:0.08em;text-transform:uppercase;color:#6D28D9;margin-bottom:12px">' + escapeHTML(k) + '</div>' +
        '<div style="position:relative;height:220px"><canvas id="delta-series-' + i + '"></canvas></div></div>';
    }).join('');
    seriesKeys.forEach(function (k, i) {
      charts.push(makeChart(document.getElementById('delta-series-' + i), lastRender.labels, lastRender.rows, k, SERIES_COLORS[i % SERIES_COLORS.length], false, 'Exposures'));
    });
  }

  function toggleHistory() {
    historyOpen = !historyOpen;
    var btn = document.getElementById('delta-history');
    btn.setAttribute('aria-expanded', String(historyOpen));
    btn.textContent = historyOpen ? 'Hide history' : 'Show history';
    var wrap = document.getElementById('delta-series');
    wrap.style.display = historyOpen ? 'grid' : 'none';
    if (historyOpen) { renderHistory(); return; }
    // Drop only the history charts; the main chart (charts[0]) stays.
    charts.slice(1).forEach(function (c) { c.destroy(); });
    charts = charts.slice(0, 1);
    wrap.innerHTML = '';
  }

  // Deep links: #delta/<TICKER>/<FILE-STEM>, FILE-STEM = manifest file name without ".csv".
  function stemOf(file) { return String(file).replace(/\.csv$/i, ''); }

  function parseHash() {
    var m = /^#delta\/([^\/]+)\/([^\/]+)$/.exec(window.location.hash);
    if (!m) return null;
    try { return { ticker: decodeURIComponent(m[1]), stem: decodeURIComponent(m[2]) }; } catch (e) { return null; }
  }

  // Selects the relation named by the hash, filtering the table to that ticker (all strengths and statuses) so the row
  // is listed. Returns false (leaving the table alone) if it doesn't match the manifest.
  function applyHash() {
    var want = parseHash();
    if (!want) return false;
    var entry = entries.filter(function (e) {
      return e.Ticker.toUpperCase() === want.ticker.toUpperCase() && stemOf(e.file) === want.stem;
    })[0];
    if (!entry) return false;
    document.getElementById('delta-ticker').value = entry.Ticker;
    document.getElementById('delta-strength').value = '0';
    document.getElementById('delta-type').value = '';
    document.getElementById('delta-hide-weak').checked = false;
    selectedFile = entry.file;
    var list = filtered();
    var idx = list.indexOf(entry);
    shown = Math.max(PAGE, Math.ceil((idx + 1) / PAGE) * PAGE);
    renderTable();
    return true;
  }

  function updateHash() {
    var e = currentEntry();
    if (!e || !window.history || !window.history.replaceState) return;
    var hash = '#delta/' + encodeURIComponent(e.Ticker) + '/' + encodeURIComponent(stemOf(e.file));
    if (window.location.hash !== hash) window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search + hash);
  }

  function scrollToSection() {
    var el = document.getElementById('delta-controls');
    if (!el) return;
    var header = document.getElementById('site-header');
    var prev = document.documentElement.style.scrollBehavior;
    document.documentElement.style.scrollBehavior = 'auto';
    window.scrollTo(0, el.getBoundingClientRect().top + window.pageYOffset - (header ? header.offsetHeight : 0));
    document.documentElement.style.scrollBehavior = prev;
  }

  // Sharing: renders the current plots to a 1200x630 snapshot and hands it to vfShare (assets/js/share.js), which
  // uploads it and shows the short link whose preview (X, iMessage, Slack, ...) shows that snapshot.
  var SITE = 'https://volatilityfarm.com/';
  var SHARE_W = 1200; var SHARE_H = 630; var PAD = 40;

  function currentEntry() {
    var file = selectedFile;
    return entries.filter(function (e) { return e.file === file; })[0] || null;
  }

  function shareLink(e) {
    return SITE + '#delta/' + encodeURIComponent(e.Ticker) + '/' + encodeURIComponent(stemOf(e.file));
  }

  function drawPanel(ctx, spec, x, y, w, h, title) {
    ctx.fillStyle = '#FAF8FE'; ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = HAIR; ctx.lineWidth = 2; ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
    ctx.fillStyle = '#6D28D9'; ctx.font = '600 14px ' + MONO; ctx.textBaseline = 'top'; ctx.textAlign = 'left';
    ctx.fillText(title.toUpperCase(), x + 14, y + 12);
    var holder = document.createElement('div');
    holder.style.cssText = 'position:fixed;left:-10000px;top:0;width:' + (w - 20) + 'px;height:' + (h - 40) + 'px';
    var cv = document.createElement('canvas'); cv.width = w - 20; cv.height = h - 40;
    holder.appendChild(cv); document.body.appendChild(holder);
    var ch = makeChart(cv, lastRender.labels, lastRender.rows, spec.key, spec.color, spec.legend, spec.yTitle, 1.25);
    ctx.drawImage(cv, x + 10, y + 34);
    ch.destroy(); holder.remove();
  }

  function buildShareCanvas(e) {
    var c = document.createElement('canvas'); c.width = SHARE_W; c.height = SHARE_H;
    var ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, SHARE_W, SHARE_H);
    ctx.fillStyle = '#6D28D9'; ctx.fillRect(0, 0, 8, SHARE_H);
    ctx.textBaseline = 'top'; ctx.textAlign = 'left';
    ctx.fillStyle = INK; ctx.font = "700 20px 'Libre Baskerville',serif"; ctx.fillText('Volatility Farm', PAD, 24);
    ctx.textAlign = 'right'; ctx.fillStyle = MUTED; ctx.font = '15px ' + MONO;
    ctx.fillText('UPDATED ' + (e.Date || ''), SHARE_W - PAD, 28);
    ctx.textAlign = 'left'; ctx.fillStyle = INK; ctx.font = "700 30px 'Libre Baskerville',serif";
    ctx.fillText(e.Ticker + '  vs  ' + e.Basic_ticker.split('|').join(' | '), PAD, 58);
    var meta = ['Relation: ' + (RELATION_NAMES[e.Relation] || e.Relation), 'Strength: ' + formatDetail(e.Strength) + ' of 4',
      'Fundamentals: ' + (YES_NO[e.fundamentals] || e.fundamentals), 'Recent earnings: ' + (e.Release_date || 'not applicable')];
    ctx.fillStyle = '#5A4272'; ctx.font = '15px ' + MONO; ctx.fillText(meta.join('  ·  '), PAD, 102);

    var top = 132; var bottom = SHARE_H - 40; var gap = 14; var inner = SHARE_W - PAD * 2;
    var series = lastRender.seriesKeys;
    var mainH = series.length ? Math.round((bottom - top - gap) * 0.56) : bottom - top;
    drawPanel(ctx, { key: 'Delta', color: DELTA_COLOR, legend: false, yTitle: 'Spread' }, PAD, top, inner, mainH, 'Delta · spread (dashed = forecast)');
    if (series.length) {
      var sy = top + mainH + gap; var sh = bottom - sy;
      var sw = Math.floor((inner - gap * (series.length - 1)) / series.length);
      series.forEach(function (key, i) {
        drawPanel(ctx, { key: key, color: SERIES_COLORS[i % SERIES_COLORS.length], legend: false, yTitle: 'Exposures' }, PAD + i * (sw + gap), sy, sw, sh, key + ' · exposure');
      });
    }
    ctx.fillStyle = '#6D28D9'; ctx.font = '13px ' + MONO; ctx.textAlign = 'left';
    ctx.fillText('volatilityfarm.com · Delta', PAD, SHARE_H - 28);
    return c;
  }

  function setShareEnabled(on) { vfShare.enable(document.getElementById('delta-share'), on); }

  function resetShareNote() { vfShare.resetNote(document.getElementById('delta-share-note')); }

  function shareCurrent() {
    var e = currentEntry();
    if (!e || !charts.length || !lastRender) return;
    var file = e.file;
    vfShare.start({
      button: document.getElementById('delta-share'),
      note: document.getElementById('delta-share-note'),
      kind: 'delta',
      params: { ticker: e.Ticker, stem: stemOf(e.file) },
      canvas: buildShareCanvas(e),
      title: e.Ticker + ' vs ' + e.Basic_ticker.split('|').join(' | ') + ' — Delta · Volatility Farm',
      imgName: 'volatility-farm-delta-' + stemOf(e.file).replace(/^tracked(post)?_/, '').toLowerCase() + '.png',
      fallback: shareLink(e),
      stillValid: function () { return selectedFile === file; }
    });
  }

  function loadFile() {
    setShareEnabled(false);
    resetShareNote();
    var file = selectedFile;
    if (!file) return;
    renderDetails(file);
    if (typeof Chart === 'undefined') { clearCharts(); vfUI.chart(mainCanvas(), 'error', 'delta data'); return; }
    if (fileCache[file]) { renderFile(file, fileCache[file]); return; }
    setStatus('');
    vfUI.chart(mainCanvas(), 'loading', 'delta data');
    fetch(DIR + encodeURIComponent(file))
      .then(function (res) { if (!res.ok) throw new Error('HTTP ' + res.status); return res.text(); })
      .then(function (text) {
        fileCache[file] = parseCSV(text);
        if (selectedFile === file) renderFile(file, fileCache[file]);
      })
      .catch(function (err) {
        console.warn('[delta] failed to load ' + file + ':', err);
        if (selectedFile !== file) return;
        clearCharts();
        vfUI.chart(mainCanvas(), 'error', 'delta data');
      });
  }

  function loadDelta() {
    if (!document.getElementById('delta-chart')) return;
    setStatus(vfUI.message('loading', 'delta relations'));
    vfUI.chart(mainCanvas(), 'loading', 'delta data');
    fetch(DIR + 'manifest.csv')
      .then(function (res) { if (!res.ok) throw new Error('HTTP ' + res.status); return res.text(); })
      .then(function (text) {
        entries = parseCSV(text).rows.filter(function (e) { return e.Ticker && e.Basic_ticker && e.file; });
        if (!entries.length) {
          setStatus(vfUI.message('empty', 'delta relations'));
          vfUI.chart(mainCanvas(), 'empty', 'delta data');
          return;
        }
        setStatus('');
        populateTickers();
        if (!applyHash()) {
          var list = renderTable();
          selectedFile = list.length ? list[0].file : '';
          markSelected();
          updateNav(list);
        }
        ['delta-ticker', 'delta-strength', 'delta-type', 'delta-hide-weak'].forEach(function (id) {
          document.getElementById(id).addEventListener('change', onFilterChange);
        });
        var tbody = document.getElementById('delta-table-tbody');
        tbody.addEventListener('click', function (ev) {
          var row = ev.target.closest('.vf-delta-row');
          if (row) select(row.getAttribute('data-file'));
        });
        tbody.addEventListener('keydown', function (ev) {
          var row = ev.target.closest('.vf-delta-row');
          if (!row || (ev.key !== 'Enter' && ev.key !== ' ')) return;
          ev.preventDefault();
          select(row.getAttribute('data-file'));
        });
        document.getElementById('delta-more').addEventListener('click', function () { shown += PAGE; renderTable(); });
        document.getElementById('delta-prev').addEventListener('click', function () { step(-1); });
        document.getElementById('delta-next').addEventListener('click', function () { step(1); });
        document.getElementById('delta-history').addEventListener('click', toggleHistory);
        document.getElementById('delta-share').addEventListener('click', shareCurrent);
        window.addEventListener('hashchange', function () {
          if (applyHash()) { loadFile(); scrollToSection(); }
        });
        loadFile();
      })
      .catch(function (err) {
        console.warn('[delta] failed to load manifest:', err);
        setStatus(vfUI.message('error', 'delta relations'));
        vfUI.chart(mainCanvas(), 'error', 'delta data');
      });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', loadDelta);
  } else {
    loadDelta();
  }
})();
