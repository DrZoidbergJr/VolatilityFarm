(function () {
  var iframe = document.getElementById('reading-iframe');
  var titleEl = document.getElementById('reading-title');
  var openFullLink = document.getElementById('reading-open-full');
  var readingView = document.getElementById('reading-view');
  var browsingView = document.getElementById('browsing-view');
  var closeBtn = document.getElementById('close-reading-btn');
  var shareBtn = document.getElementById('reading-share');
  var shareNote = document.getElementById('reading-share-note');
  var current = { href: '', title: '' };
  // Phones read a report as its own page: a frame under the site header leaves too little room.
  var phone = window.matchMedia ? window.matchMedia('(max-width: 700px)') : null;

  function openReport(href, title) {
    if (!href || href === '#') return;
    if (phone && phone.matches) {
      // A #reports/... deep link is replaced, so Back doesn't land on the redirect again.
      if (window.location.hash === '#' + href) window.location.replace(href);
      else window.location.href = href;
      return;
    }
    current = { href: href, title: title };
    if (window.vfShare) vfShare.resetNote(shareNote);
    iframe.src = href;
    iframe.title = title;
    titleEl.textContent = title;
    openFullLink.href = href;
    readingView.style.display = 'flex';
    browsingView.style.display = 'none';
    if (window.history && window.history.pushState) {
      window.history.pushState({ dcReport: href }, '', '#' + href);
    }
    window.scrollTo(0, 0);
    fitFrame();
  }

  // The report frame fills the screen below the site header and the reader bar.
  function fitFrame() {
    if (readingView.style.display === 'none') return;
    var top = iframe.getBoundingClientRect().top + window.pageYOffset;
    iframe.style.height = Math.max(560, window.innerHeight - top) + 'px';
  }
  window.addEventListener('resize', fitFrame);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(fitFrame);

  function closeReport() {
    if (window.vfShare) vfShare.resetNote(shareNote);
    readingView.style.display = 'none';
    browsingView.style.display = 'flex';
    if (window.history && window.history.pushState) {
      window.history.pushState({}, '', window.location.pathname + window.location.search);
    }
    window.scrollTo(0, 0);
  }

  document.addEventListener('click', function (e) {
    var a = e.target.closest('a.report-link');
    if (!a || a.target === '_blank') return;
    e.preventDefault();
    openReport(a.getAttribute('href'), a.dataset.title || a.textContent.trim());
  });

  if (closeBtn) closeBtn.addEventListener('click', closeReport);

  // Report share links (/r/<slug> on the share service) preview the report's own card and open in this reader.
  if (shareBtn) shareBtn.addEventListener('click', function () {
    var m = /(?:^|\/)reports\/([a-z0-9\-]+)\.htm$/.exec(current.href);
    if (!m || !window.vfShare) return;
    var slug = m[1];
    vfShare.showLink(shareNote, vfShare.API + '/r/' + slug, current.title + ' — Volatility Farm',
      'volatility-farm-' + slug + '.png', '/assets/og/' + slug + '.png',
      "Share link ready — previews show this report's card and open it here on Volatility Farm.");
  });

  var earlierBtn = document.getElementById('earlier-reports-btn');
  if (earlierBtn) {
    earlierBtn.addEventListener('click', function () {
      var hidden = document.querySelectorAll('.archive-row[hidden]');
      for (var i = 0; i < hidden.length; i++) {
        hidden[i].removeAttribute('hidden');
        hidden[i].style.display = 'grid';
      }
      document.getElementById('earlier-reports-wrap').style.display = 'none';
    });
  }

  // Archive search: matches ticker or company across every row, collapsed ones included. Clearing it
  // restores the collapsed view (rows still carrying `hidden` stay hidden).
  var archiveSearch = document.getElementById('archive-search');
  if (archiveSearch) {
    archiveSearch.addEventListener('input', function () {
      var q = archiveSearch.value.trim().toLowerCase();
      var rows = document.querySelectorAll('.archive-row');
      var shown = 0;
      for (var i = 0; i < rows.length; i++) {
        var match = q ? (rows[i].getAttribute('data-search') || '').indexOf(q) !== -1 : !rows[i].hasAttribute('hidden');
        rows[i].style.display = match ? 'grid' : 'none';
        if (match) shown++;
      }
      var wrap = document.getElementById('earlier-reports-wrap');
      if (wrap) wrap.style.display = q || !document.querySelector('.archive-row[hidden]') ? 'none' : 'flex';
      document.getElementById('archive-count').textContent = q ? shown + (shown === 1 ? ' report' : ' reports') : '';
      document.getElementById('archive-empty').hidden = !q || shown > 0;
    });
  }

  window.__vfCloseReport = closeReport;
  window.__vfReadingOpen = function () { return readingView.style.display !== 'none'; };
})();
