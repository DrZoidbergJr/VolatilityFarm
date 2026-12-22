// Shared behaviour for every report page, linked by scripts/build_site.py: the site header's Share
// button, and side-scrolling for tables too wide for a phone.
(function () {
  var API = /^(localhost|127\.0\.0\.1)$/.test(window.location.hostname) ? 'http://127.0.0.1:8787' : 'https://vf-share.volatilityfarm.workers.dev';
  var slug = /\/reports\/([a-z0-9\-]+)\.htm$/.exec(window.location.pathname);
  var btn = document.getElementById('vf-rm-share');
  var note = document.getElementById('vf-rm-note');

  // Same /r/<slug> link the homepage reader shares: previews show the report's card.
  if (btn && note && slug) {
    var link = API + '/r/' + slug[1];
    var title = (document.querySelector('h1') || {}).textContent || document.title;
    btn.hidden = false;
    btn.addEventListener('click', function () {
      var touch = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
      if (touch && navigator.share) {
        navigator.share({ title: title.trim(), url: link }).catch(function () {});
        return;
      }
      note.innerHTML = '';
      var msg = document.createElement('span');
      var a = document.createElement('a');
      a.href = link;
      a.textContent = link;
      note.appendChild(msg);
      note.appendChild(a);
      note.hidden = false;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(link).then(function () { msg.textContent = 'Link copied: '; },
          function () { msg.textContent = 'Share link: '; });
      } else {
        msg.textContent = 'Share link: ';
      }
    });
  }

  // Section links (the report's own .toc): mark the section being read, or "↑ Top" above the first one.
  var topLink = document.querySelector('.toc a[href="#top"]');
  var tocLinks = [].slice.call(document.querySelectorAll('.toc a[href^="#"]:not([href="#top"])'));
  var targets = tocLinks.map(function (a) { return document.getElementById(a.getAttribute('href').slice(1)); });
  if (tocLinks.length) {
    var current = null, queued = false;
    var mark = function () {
      queued = false;
      var line = window.innerHeight * 0.3, on = null;
      for (var k = 0; k < targets.length; k++) {
        if (targets[k] && targets[k].getBoundingClientRect().top <= line) on = tocLinks[k];
      }
      on = on || topLink;
      if (on === current) return;
      if (current) current.classList.remove('on');
      if (on) on.classList.add('on');
      current = on;
    };
    window.addEventListener('scroll', function () {
      if (!queued) { queued = true; window.requestAnimationFrame(mark); }
    }, { passive: true });
    mark();
  }

  // Wrap each table so a narrow screen scrolls it sideways instead of crushing its columns; tables
  // with four or more columns keep a readable minimum width.
  var tables = document.querySelectorAll('.page table');
  for (var i = 0; i < tables.length; i++) {
    var t = tables[i];
    if (t.parentNode.classList.contains('vf-tscroll')) continue;
    var cols = 0;
    for (var r = 0; r < t.rows.length; r++) {
      var n = 0;
      for (var c = 0; c < t.rows[r].cells.length; c++) n += t.rows[r].cells[c].colSpan || 1;
      if (n > cols) cols = n;
    }
    var wrap = document.createElement('div');
    wrap.className = 'vf-tscroll';
    t.parentNode.insertBefore(wrap, t);
    wrap.appendChild(t);
    if (cols >= 4) t.style.minWidth = Math.min(cols * 104, 900) + 'px';
  }
})();
