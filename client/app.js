(function () {
  'use strict';

  var settingsStore = Host.load('settings');
  var pinterest = Host.load('pinterest');
  var updater = Host.load('updater');
  var settings = settingsStore.load();
  var downloader = Host.load('downloader').createDownloader(function () { return settings; }, Host.root);

  var $ = function (id) { return document.getElementById(id); };
  var grid = $('grid');
  var state = {
    query: '', type: settings.lastType || 'all', orientation: settings.lastOrientation || 'any',
    bookmark: null, loading: false, seq: 0, seen: {}, shown: 0, dryPages: 0,
  };
  // Stop auto-fetching after this many pages in a row that add nothing to the grid.
  var MAX_DRY_PAGES = 4;

  // ---------- helpers ----------
  function toast(msg, kind, ms) {
    var el = document.createElement('div');
    el.className = 'toast ' + (kind || '');
    el.textContent = msg;
    $('toasts').appendChild(el);
    setTimeout(function () { el.remove(); }, ms || 3500);
  }

  function fmtBytes(b) {
    if (b < 1024 * 1024) return Math.round(b / 1024) + ' KB';
    if (b < 1024 * 1024 * 1024) return (b / 1024 / 1024).toFixed(1) + ' MB';
    return (b / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  }

  function fmtDur(s) {
    var m = Math.floor(s / 60);
    var r = s % 60;
    return m + ':' + (r < 10 ? '0' : '') + r;
  }

  // Number of clips on the active sequence's video tracks, or null if unknown.
  function clipCount() {
    return Host.evalScript('PDL.videoClipCount()').then(function (r) {
      return r.indexOf('OK|') === 0 ? parseInt(r.slice(3), 10) : null;
    });
  }

  function placeInPremiere(file) {
    return Host.evalScript('PDL.importAndPlace(' + JSON.stringify(file) + ',' +
      JSON.stringify(settings.binName || '') + ',' + JSON.stringify(settings.placeMode) + ',true)');
  }

  // dragend reports where the drop happened, relative to this panel.
  function droppedOutside(e) {
    var x = e.clientX;
    var y = e.clientY;
    if (x === 0 && y === 0) return e.screenX !== 0 || e.screenY !== 0;
    return x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight;
  }

  // CEP's browser doesn't always allow navigator.clipboard on file:// pages; execCommand does.
  function copyText(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) {}
    ta.remove();
    if (ok) return Promise.resolve();
    if (navigator.clipboard) return navigator.clipboard.writeText(text);
    return Promise.reject(new Error('Clipboard not available'));
  }

  function saveSettings() { settingsStore.save(settings); refreshStatus(); }

  function refreshStatus() {
    var s = downloader.stats();
    var dir = settings.downloadDir.replace(/\\/g, '/').split('/').slice(-2).join('\\');
    $('status').textContent = s.count + ' file' + (s.count === 1 ? '' : 's') + ' · ' + fmtBytes(s.bytes) + ' in ' + dir;
    $('status').title = settings.downloadDir;
    $('setStats').textContent = s.count + ' files, ' + fmtBytes(s.bytes);
  }

  // ---------- search ----------
  function markActive(groupId, value) {
    Array.prototype.forEach.call(document.querySelectorAll('#' + groupId + ' button'), function (b) {
      var on = b.getAttribute('data-value') === value;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    });
  }

  function setType(t) {
    state.type = t;
    settings.lastType = t;
    settingsStore.save(settings);
    markActive('typeFilter', t);
  }

  function setOrientation(o) {
    state.orientation = o;
    settings.lastOrientation = o;
    settingsStore.save(settings);
    markActive('orientFilter', o);
  }

  function filterLabel() {
    var kind = { all: 'results', video: 'videos', image: 'images' }[state.type];
    return state.orientation === 'any' ? kind : state.orientation + ' ' + kind;
  }

  function newSearch() {
    var q = $('q').value.trim();
    if (!q) return;
    state.query = q;
    state.bookmark = null;
    state.seen = {};
    state.shown = 0;
    state.dryPages = 0;
    state.seq++;
    grid.innerHTML = '';
    $('empty').hidden = true;
    $('endNote').hidden = true;
    $('results').scrollTop = 0;
    loadMore(true);
  }

  function loadMore(first) {
    if (state.loading || (!first && !state.bookmark)) return;
    var seq = state.seq;
    state.loading = true;
    $('loadingMore').hidden = false;
    $('endNote').hidden = true;
    pinterest.search(state.query, state.type, state.bookmark, state.orientation).then(function (res) {
      if (seq !== state.seq) return;
      state.bookmark = res.bookmark;
      var added = 0;
      res.pins.forEach(function (pin) {
        if (state.seen[pin.fileKey]) return;
        state.seen[pin.fileKey] = true;
        grid.appendChild(renderCard(pin));
        added++;
      });
      state.shown += added;
      state.dryPages = added ? 0 : state.dryPages + 1;
    }).catch(function (e) {
      if (seq !== state.seq) return;
      state.bookmark = null;
      toast('Search failed: ' + e.message, 'error', 6000);
    }).then(function () {
      if (seq !== state.seq) return;
      state.loading = false;
      $('loadingMore').hidden = true;
      // Filters can leave a page short, so keep filling the screen, but give up after a
      // few pages in a row with no matches rather than paging through Pinterest forever.
      var gaveUp = state.dryPages >= MAX_DRY_PAGES;
      if (state.bookmark && !gaveUp) {
        if (isNearBottom()) loadMore(false);
        return;
      }
      if (!state.shown) {
        $('empty').hidden = false;
        $('empty').innerHTML = '<p>No ' + escapeHtml(filterLabel()) + ' for “' + escapeHtml(state.query) + '”.</p>' +
          (state.orientation !== 'any' || state.type !== 'all'
            ? '<p class="muted">Try another search, or loosen the filters.</p>' : '');
      } else {
        $('endNote').textContent = gaveUp ? 'No more ' + filterLabel() + ' found for this search.' : 'End of results.';
        $('endNote').hidden = false;
      }
    });
  }

  function isNearBottom() {
    var r = $('results');
    return r.scrollHeight - r.scrollTop - r.clientHeight < 600;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // ---------- cards ----------
  var ICONS = {
    plus: '<svg viewBox="0 0 16 16"><path d="M8 3v10M3 8h10"/></svg>',
    copy: '<svg viewBox="0 0 16 16"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5V4A1.5 1.5 0 0 0 9 2.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5"/></svg>',
    tick: '<svg viewBox="0 0 16 16"><path d="M3.5 8.5l3 3 6-7"/></svg>',
    state: '<svg class="ring" viewBox="0 0 20 20"><circle class="track" cx="10" cy="10" r="8"/><circle class="bar" cx="10" cy="10" r="8"/></svg>' +
      '<svg class="tick" viewBox="0 0 16 16"><path d="M3.5 8.5l3 3 6-7"/></svg>' +
      '<svg class="bang" viewBox="0 0 16 16"><path d="M8 3.5v6M8 12.5v.01"/></svg>',
  };

  function renderCard(pin) {
    var card = document.createElement('div');
    card.className = 'card';
    card.draggable = true;

    var media = document.createElement('div');
    media.className = 'media';
    media.style.paddingTop = Math.max(50, Math.min(200, pin.aspect * 100)) + '%';
    media.style.background = pin.color;
    var img = document.createElement('img');
    img.loading = 'lazy';
    img.src = pin.thumb;
    img.alt = '';
    media.appendChild(img);
    card.appendChild(media);

    if (pin.title) {
      var t = document.createElement('div');
      t.className = 'title';
      t.textContent = pin.title;
      card.appendChild(t);
    }
    if (pin.kind === 'video') {
      var b = document.createElement('span');
      b.className = 'badge';
      b.textContent = pin.video.duration ? fmtDur(pin.video.duration) : 'Video';
      card.appendChild(b);
    }

    var actions = document.createElement('div');
    actions.className = 'actions-top';
    var creditLine = pinterest.creditText(pin.credit);
    var copy = document.createElement('button');
    copy.className = 'act copy';
    copy.title = 'Copy credit\n' + creditLine;
    copy.setAttribute('aria-label', 'Copy credit');
    copy.innerHTML = ICONS.copy;
    var add = document.createElement('button');
    add.className = 'act add';
    add.title = 'Download and add at playhead';
    add.setAttribute('aria-label', 'Add at playhead');
    add.innerHTML = ICONS.plus;
    actions.appendChild(copy);
    actions.appendChild(add);
    card.appendChild(actions);

    var copyTimer = null;
    copy.addEventListener('click', function (e) {
      e.stopPropagation();
      copyText(creditLine).then(function () {
        copy.innerHTML = ICONS.tick;
        copy.classList.add('done');
        clearTimeout(copyTimer);
        copyTimer = setTimeout(function () { copy.innerHTML = ICONS.copy; copy.classList.remove('done'); }, 1500);
        toast('Copied · ' + creditLine, 'ok', 2500);
      }, function () { toast('Could not copy. Credit: ' + creditLine, 'error', 8000); });
    });
    copy.addEventListener('dblclick', function (e) { e.stopPropagation(); });
    add.addEventListener('dblclick', function (e) { e.stopPropagation(); });

    var st = document.createElement('div');
    st.className = 'state';
    st.innerHTML = ICONS.state;
    card.appendChild(st);

    // Full-card overlay while downloading: big ring + percentage.
    var busy = document.createElement('div');
    busy.className = 'busy';
    busy.innerHTML = '<svg class="big-ring" viewBox="0 0 40 40"><circle class="track" cx="20" cy="20" r="16"/>' +
      '<circle class="bar" cx="20" cy="20" r="16"/></svg><span class="pct"></span><span class="what">Downloading</span>';
    card.appendChild(busy);
    var bar = busy.querySelector('.bar');
    var pct = busy.querySelector('.pct');
    var what = busy.querySelector('.what');

    var localPath = downloader.existing(pin);
    if (localPath) card.classList.add('ready');

    var RING = 100.53; // circumference of r=16
    function setProgress(f) {
      if (!f) { card.classList.add('indeterminate'); pct.textContent = ''; return; }
      card.classList.remove('indeterminate');
      bar.style.strokeDashoffset = String(RING * (1 - f));
      pct.textContent = Math.round(f * 100) + '%';
    }

    function fetchFile(label) {
      if (localPath) return Promise.resolve(localPath);
      what.textContent = label || 'Downloading';
      card.classList.remove('error');
      card.classList.add('loading');
      return downloader.ensure(pin, setProgress).then(function (p) {
        localPath = p;
        card.classList.remove('loading', 'indeterminate');
        card.classList.add('ready');
        refreshStatus();
        return p;
      }, function (e) {
        card.classList.remove('loading', 'indeterminate');
        card.classList.add('error');
        st.title = e.message;
        throw e;
      });
    }

    // Hover: prefetch after a short pause, and preview videos.
    var hoverTimer = null;
    var preview = null;
    card.addEventListener('mouseenter', function () {
      if (settings.prefetchOnHover && !localPath) {
        hoverTimer = setTimeout(function () { fetchFile().catch(function () {}); }, 250);
      }
      if (pin.kind === 'video' && !preview) {
        var src = localPath ? 'file:///' + localPath.replace(/\\/g, '/') : pin.video.mp4[0];
        if (src) {
          preview = document.createElement('video');
          preview.muted = true;
          preview.loop = true;
          preview.autoplay = true;
          preview.playsInline = true;
          preview.src = src;
          preview.onerror = function () { if (preview) { preview.remove(); preview = null; } };
          media.appendChild(preview);
        }
      }
    });
    card.addEventListener('mouseleave', function () {
      clearTimeout(hoverTimer);
      if (preview) { preview.pause(); preview.removeAttribute('src'); preview.remove(); preview = null; }
    });

    // Drag to Premiere.
    // - File already downloaded: hand Premiere the real file, so it lands exactly where you
    //   drop it and goes into the project like any file dragged from Explorer.
    // - Not downloaded yet: Premiere can't accept a file that doesn't exist, so the card shows
    //   the download, then the clip is imported and placed at the playhead.
    // If Premiere ignores the drop (some versions do), the same playhead fallback kicks in.
    var drag = null;
    card.addEventListener('dragstart', function (e) {
      clearTimeout(hoverTimer);
      e.dataTransfer.effectAllowed = 'copy';
      e.dataTransfer.setDragImage(img, 20, 20);
      drag = { ready: !!localPath, before: clipCount() };
      if (localPath) {
        e.dataTransfer.setData('com.adobe.cep.dnd.file.0', localPath);
        e.dataTransfer.setData('text/uri-list', 'file:///' + localPath.replace(/\\/g, '/'));
      } else {
        e.dataTransfer.setData('text/plain', pin.title || 'PinDrop clip');
        fetchFile().catch(function () {});
      }
    });

    card.addEventListener('dragend', function (e) {
      var d = drag;
      drag = null;
      if (!d || !droppedOutside(e)) return;
      if (d.ready && e.dataTransfer.dropEffect === 'copy') return; // Premiere took the file
      setTimeout(function () {
        Promise.all([d.before, clipCount()]).then(function (n) {
          // A clip appeared on the timeline: Premiere handled the drop itself.
          if (d.ready && n[0] !== null && n[1] !== null && n[1] > n[0]) return;
          addToTimeline('Adding to timeline');
        });
      }, d.ready ? 1200 : 0);
    });

    function addToTimeline(label) {
      fetchFile(label).then(function (p) {
        return placeInPremiere(p);
      }).then(function (res) {
        if (res.indexOf('OK') === 0) toast('Added to timeline at the playhead', 'ok', 1800);
        else toast(res.replace(/^ERR\|/, '') || 'Premiere did not respond', 'error', 6000);
      }).catch(function (e) { toast(e.message, 'error', 6000); });
    }

    add.addEventListener('click', function (e) { e.stopPropagation(); addToTimeline(); });
    card.addEventListener('dblclick', function () { addToTimeline(); });
    return card;
  }

  // ---------- settings ----------
  function openSettings() {
    $('setDir').value = settings.downloadDir;
    $('setMode').value = settings.placeMode;
    $('setBin').value = settings.binName;
    $('setPrefetch').checked = !!settings.prefetchOnHover;
    $('setFfmpeg').value = settings.ffmpegPath;
    try { $('setVersion').textContent = 'v' + updater.installedVersion(Host.root); } catch (e) {}
    refreshStatus();
    $('settings').hidden = false;
  }

  function bindSettings() {
    $('settingsBtn').onclick = openSettings;
    $('closeSettings').onclick = function () { $('settings').hidden = true; };
    $('setDir').onchange = function () {
      var v = this.value.trim();
      if (v) { settings.downloadDir = v; saveSettings(); }
    };
    $('browseDir').onclick = function () {
      var picked = Host.pickFolder('Choose download folder', settings.downloadDir);
      if (picked) { settings.downloadDir = picked; $('setDir').value = picked; saveSettings(); }
    };
    $('setMode').onchange = function () { settings.placeMode = this.value; saveSettings(); };
    $('setBin').onchange = function () { settings.binName = this.value.trim(); saveSettings(); };
    $('setPrefetch').onchange = function () { settings.prefetchOnHover = this.checked; saveSettings(); };
    $('setFfmpeg').onchange = function () { settings.ffmpegPath = this.value.trim(); saveSettings(); };
    $('clearBtn').onclick = function () {
      var s = downloader.stats();
      if (!s.count) return toast('Nothing to clear.');
      if (!window.confirm('Delete ' + s.count + ' downloaded files (' + fmtBytes(s.bytes) + ')?\n\n' +
        'Clips that use them will show as Media Offline in your projects.')) return;
      var n = downloader.clear();
      Array.prototype.forEach.call(grid.querySelectorAll('.card.ready'), function (c) { c.classList.remove('ready'); });
      refreshStatus();
      toast('Deleted ' + n + ' files.', 'ok');
      // Cards cache their local path; re-run the search so they re-check the disk.
      if (state.query) newSearch();
    };
    $('checkUpdateBtn').onclick = function () { checkForUpdate(true); };
    $('openFolderBtn').onclick = function () { Host.openFolder(downloader.dir()); };
  }

  // ---------- updates ----------
  var pendingUpdate = null;

  function checkForUpdate(manual) {
    if (manual) $('checkUpdateBtn').disabled = true;
    updater.check(Host.root).then(function (info) {
      if (!info.available) {
        if (manual) toast('You have the latest version (v' + info.current + ').', 'ok');
        return;
      }
      if (!manual && settings.skippedVersion === info.latest) return;
      showUpdate(info);
    }).catch(function (e) {
      if (manual) toast('Could not check for updates: ' + e.message, 'error', 6000);
    }).then(function () { $('checkUpdateBtn').disabled = false; });
  }

  function showUpdate(info) {
    pendingUpdate = info;
    $('updVersions').textContent = 'v' + info.current + ' → v' + info.latest;
    $('updNotes').textContent = info.notes.trim();
    $('updProgress').hidden = true;
    $('updNow').disabled = false;
    $('updNow').textContent = 'Update now';
    $('updateModal').hidden = false;
  }

  function bindUpdate() {
    $('updLater').onclick = function () { $('updateModal').hidden = true; };
    $('updSkip').onclick = function () {
      settings.skippedVersion = pendingUpdate.latest;
      settingsStore.save(settings);
      $('updateModal').hidden = true;
    };
    $('updNow').onclick = function () {
      var btn = this;
      btn.disabled = true;
      btn.textContent = 'Updating…';
      $('updLater').disabled = true;
      $('updProgress').hidden = false;
      var fill = $('updProgress').firstElementChild;
      updater.install(pendingUpdate, Host.root, function (f) { fill.style.width = Math.round(f * 100) + '%'; })
        .then(function (v) {
          fill.style.width = '100%';
          btn.textContent = 'Updated to v' + v;
          setTimeout(function () { location.reload(); }, 700);
        })
        .catch(function (e) {
          btn.disabled = false;
          btn.textContent = 'Retry';
          $('updLater').disabled = false;
          toast('Update failed: ' + e.message, 'error', 8000);
        });
    };
  }

  // ---------- boot ----------
  function init() {
    setType(state.type);
    setOrientation(state.orientation);
    [['typeFilter', setType], ['orientFilter', setOrientation]].forEach(function (g) {
      Array.prototype.forEach.call(document.querySelectorAll('#' + g[0] + ' button'), function (b) {
        b.onclick = function () {
          if (b.classList.contains('active')) return;
          g[1](b.getAttribute('data-value'));
          if (state.query) newSearch();
        };
      });
    });
    $('searchForm').onsubmit = function (e) { e.preventDefault(); newSearch(); };
    new IntersectionObserver(function (entries) {
      if (entries[0].isIntersecting && state.query) loadMore(false);
    }, { root: $('results'), rootMargin: '600px' }).observe($('sentinel'));

    bindSettings();
    bindUpdate();
    refreshStatus();
    $('q').focus();

    if (Host.inPremiere) Host.loadHostScript();
    setTimeout(function () { checkForUpdate(false); }, 1500);
  }

  init();
})();
