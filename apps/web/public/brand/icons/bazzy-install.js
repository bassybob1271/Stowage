// Bazzy "Install app" button: one script for every Bazzy app.
// Put <span data-bazzy-install></span> where the button should sit (menu bar, next to About).
// Computers without that slot get a small pill at the bottom right, which can be closed.
// Phones and tablets get a message along the bottom of the home page ("Add Bazzy to your home screen") that
// stays until it's closed, then keeps away for 30 days. data-every-page on the script tag: not just the home page.
// - Chrome / Edge (Windows, Mac, Android, ChromeOS): opens the browser's own install prompt.
// - iPhone / iPad Safari: shows the two steps (Share → Add to Home Screen).
// - Mac Safari: shows File → Add to Dock.
// - Already installed (opened from the icon): shows nothing.
// - Inside Instagram's or Facebook's own browser (sign-ins often fail there, and nothing can be installed): every page
//   shows "Open this in Safari/your browser" with the steps and a Copy link button instead. Closing it lasts for the visit.
(function () {
  if (window.__bazzyInstall) return; window.__bazzyInstall = true;
  var everyPage = !!(document.currentScript && document.currentScript.hasAttribute('data-every-page'));
  var installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  if (installed) return;
  var ua = navigator.userAgent, deferred = null;
  var ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  var safari = /Safari/.test(ua) && !/Chrome|CriOS|FxiOS|EdgiOS|Edg\//.test(ua);
  var macSafari = !ios && /Macintosh/.test(ua) && safari;
  var phone = ios || /Android/.test(ua);   // phones and tablets say "Add this app to home screen"
  var inApp = /Instagram/.test(ua) ? 'Instagram' : /FBAN|FBAV|FB_IAB/.test(ua) ? 'Facebook' : '';
  var browser = ios ? 'Safari' : 'your browser';
  var tipClosed = false; try { tipClosed = sessionStorage.getItem('bz-inapp-closed') === '1'; } catch (e) {}
  var store = { get: function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
                set: function (k, v) { try { localStorage.setItem(k, v); } catch (e) {} } };
  var theme = (document.querySelector('meta[name=theme-color]') || {}).content || '#e0216f';
  var name = (document.querySelector('meta[name=apple-mobile-web-app-title]') || {}).content || document.title || 'Bazzy';
  if (!/^Bazzy/.test(name)) name = 'Bazzy ' + name;   // "Live" under the icon, "Bazzy Live" in a sentence

  var css = document.createElement('style');
  css.textContent =
    '.bz-inst{display:inline-flex;align-items:center;gap:6px;font:500 13px/1 system-ui,sans-serif;color:#fff;background:' + theme +
    ';border:0;border-radius:999px;padding:8px 14px;cursor:pointer;white-space:nowrap}' +
    '.bz-inst:hover{filter:brightness(1.12)}.bz-inst svg{width:14px;height:14px}' +
    '.bz-pill{position:fixed;right:16px;bottom:16px;z-index:9999;display:flex;align-items:center;gap:4px}' +
    '.bz-x{background:#0009;color:#fff;border:0;border-radius:999px;width:26px;height:26px;cursor:pointer;font:14px system-ui}' +
    '.bz-sheet{position:fixed;inset:0;z-index:10000;background:#000a;display:flex;align-items:flex-end;justify-content:center}' +
    '.bz-card{background:#15151b;color:#eee;font:15px/1.5 system-ui,sans-serif;border-radius:18px 18px 0 0;padding:22px 22px 30px;max-width:460px;width:100%;border-top:3px solid ' + theme + '}' +
    '.bz-card h3{margin:0 0 10px;font-size:18px;color:#fff}.bz-card ol{margin:0 0 16px;padding-left:20px}.bz-card b{color:#fff}' +
    '.bz-card button{background:' + theme + ';color:#fff;border:0;border-radius:10px;padding:10px 16px;font:500 14px system-ui;cursor:pointer;width:100%}';
  css.textContent +=
    '.bz-msg{position:fixed;left:10px;right:10px;z-index:58;display:flex;align-items:center;gap:10px;max-width:520px;margin:0 auto;padding:10px 8px 10px 12px;' +
    'background:#1d1d26;color:#fff;border:1px solid #ffffff2e;border-radius:14px;box-shadow:0 8px 30px #000b;font:500 14px/1.3 system-ui,sans-serif}' +
    '.bz-msg img{width:34px;height:34px;border-radius:8px;flex:none}.bz-msg span{flex:1;min-width:0}' +
    '.bz-msg button{font:600 14px/1 system-ui,sans-serif;border:0;cursor:pointer;flex:none;min-height:40px}' +
    '.bz-msg .go{background:#fff;color:#111;border-radius:999px;padding:0 16px}.bz-msg .no{background:none;color:#fff;opacity:.75;font-size:20px;width:36px}';
  document.head.appendChild(css);

  var icon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>';
  function sheet(title, steps) {
    var s = document.createElement('div'); s.className = 'bz-sheet';
    s.innerHTML = '<div class="bz-card" role="dialog" aria-modal="true"><h3></h3><ol></ol><button type="button">Got it</button></div>';
    s.querySelector('h3').textContent = title;
    var ol = s.querySelector('ol');
    steps.forEach(function (t) { var li = document.createElement('li'); li.innerHTML = t; ol.appendChild(li); });
    s.addEventListener('click', function (e) { if (e.target === s || e.target.tagName === 'BUTTON') s.remove(); });
    document.body.appendChild(s);
  }
  // A clean address to paste: without the tracking tags Instagram and Facebook add.
  function cleanLink() {
    var u = new URL(location.href);
    ['fbclid', 'igsh', 'igshid'].forEach(function (k) { u.searchParams.delete(k); });
    return u.href;
  }
  function copyLink(btn) {
    var link = cleanLink();
    function done() { btn.textContent = 'Link copied'; }
    function byHand() {   // older in-app browsers: no clipboard access, so copy from a text box, or leave it there to hold and copy
      var t = document.createElement('input'); t.readOnly = true; t.value = link; t.setAttribute('aria-label', 'Link to this page');
      t.style.cssText = 'width:100%;box-sizing:border-box;margin:0 0 10px;padding:10px;border-radius:10px;border:1px solid #fff4;background:#000;color:#fff;font:16px system-ui';
      btn.parentNode.insertBefore(t, btn); t.focus(); t.setSelectionRange(0, link.length);
      var ok = false; try { ok = document.execCommand('copy'); } catch (e) {}
      if (ok) { t.remove(); done(); } else btn.textContent = 'Hold the link above to copy it';
    }
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(link).then(done, byHand); else byHand();
  }
  function inAppHelp() {
    sheet('Open Bazzy in ' + browser, ['Tap <b>•••</b> or <b>⋮</b> at the top of the screen.', 'Tap <b>Open in external browser</b> (or <b>Open in browser</b>).', 'Don\'t see it? Copy the link below and paste it into ' + browser + '.']);
    var card = document.querySelector('.bz-sheet:last-child .bz-card'), got = card.querySelector('button');
    var c = document.createElement('button'); c.type = 'button'; c.textContent = 'Copy link'; c.style.cssText = 'background:#fff;color:#111;margin-bottom:10px';
    c.onclick = function (e) { e.stopPropagation(); copyLink(c); };
    card.insertBefore(c, got);
  }
  function click() {
    if (inApp) return inAppHelp();
    if (deferred) { deferred.prompt(); deferred.userChoice.then(function () { deferred = null; }); return; }
    if (ios) return sheet('Add ' + name + ' to your home screen', ['Tap the <b>Share</b> button (the square with the arrow). Don\'t see it? Tap <b>•••</b> first.', 'Scroll down and tap <b>Add to Home Screen</b>.', 'Tap <b>Add</b>. ' + name + ' opens full screen from its icon.']);
    if (/Android/.test(ua)) return sheet('Add ' + name + ' to your home screen', ['Open your browser\'s menu (<b>⋮</b> or <b>☰</b>).', 'Tap <b>Add to Home screen</b> or <b>Install app</b>.', 'Tap <b>Add</b> or <b>Install</b>.']);
    if (/Ddg\//.test(ua)) return sheet('Install ' + name, ['The DuckDuckGo browser can\'t install apps.', 'Open <b>' + location.host + '</b> in <b>Safari</b> (File → Add to Dock) or <b>Chrome</b> (⋮ menu → Cast, save and share → Install page as app).']);
    if (macSafari) return sheet('Install ' + name, ['In Safari\'s menu bar at the very top of the screen, click <b>File</b>.', 'Choose <b>Add to Dock…</b>, then click <b>Add</b>.', name + ' goes in your Applications folder with its own window and Dock icon.', '<span style="opacity:.7">No <b>Add to Dock</b> in the File menu? It needs Safari 17 (macOS Sonoma) or later, and must be the Safari app itself, not a browser inside another app.</span>']);
    var edge = /Edg\//.test(ua), chrome = /Chrome\//.test(ua) && !edge, firefox = /Firefox\//.test(ua);
    if (chrome) return sheet('Install ' + name, ['Click the <b>⋮</b> menu at the top right of Chrome.', 'Choose <b>Cast, save and share → Install page as app…</b> (or <b>Open in ' + name + '</b> if it\'s already installed).', 'Click <b>Install</b>. ' + name + ' goes in your Applications folder with its own window and Dock icon.']);
    if (edge) return sheet('Install ' + name, ['Click the <b>…</b> menu at the top right of Edge.', 'Choose <b>Apps → Install this site as an app</b>.', 'Click <b>Install</b>.']);
    if (firefox) return sheet('Install ' + name, ['Firefox can\'t install web apps.', 'Open this page in <b>Safari</b> (File → Add to Dock) or <b>Chrome</b>, and install it from there.']);
    sheet('Install ' + name, ['Open this page in <b>Safari</b> or <b>Chrome</b>.', 'Safari: <b>File → Add to Dock</b>. Chrome: <b>⋮ menu → Cast, save and share → Install page as app</b>.']);
  }
  function button() { var b = document.createElement('button'); b.type = 'button'; b.className = 'bz-inst'; b.innerHTML = icon + '<span>' + (inApp ? 'Open in ' + browser : phone ? 'Add this app to home screen' : 'Install app') + '</span>'; b.onclick = click; return b; }

  // ── Phones and tablets: the home page message ──
  var msg = null, DAYS30 = 30 * 864e5;
  function lift() {   // sit above whatever is already pinned to the bottom (music player, sponsor strip)
    if (!msg) return;
    var h = 0;
    document.querySelectorAll('.fixed.bottom-0.left-0.right-0').forEach(function (el) { h = Math.max(h, el.offsetHeight); });
    var b = 'calc(' + (h + 10) + 'px + env(safe-area-inset-bottom, 0px))';
    if (msg.dataset.b !== b) { msg.dataset.b = b; msg.style.bottom = b; }
  }
  function message() {
    if (/^(switcher|cut)\./.test(location.hostname) || /^\/switcher/.test(location.pathname)) return;   // control tools: never cover their buttons
    var want = inApp ? !tipClosed : (everyPage || location.pathname === '/') && Date.now() - (+store.get('bz-msg-closed') || 0) > DAYS30;
    if (!want) { if (msg) { msg.remove(); msg = null; } return; }
    if (msg && msg.isConnected) return lift();
    msg = document.createElement('div'); msg.className = 'bz-msg'; msg.setAttribute('role', 'region'); msg.setAttribute('aria-label', 'Add to home screen');
    msg.innerHTML = '<img alt=""><span></span><button type="button" class="go">Add</button><button type="button" class="no" aria-label="Close">×</button>';
    msg.querySelector('img').src = '/brand/icons/icon-192.png';
    msg.querySelector('span').textContent = 'Add ' + name + ' to your home screen';
    msg.querySelector('.go').onclick = click;
    msg.querySelector('.no').onclick = function () { store.set('bz-msg-closed', String(Date.now())); message(); };
    if (inApp) {
      msg.setAttribute('aria-label', 'Open in ' + browser);
      msg.querySelector('span').textContent = 'You\'re inside ' + inApp + '. Open Bazzy in ' + browser + ' to sign in.';
      msg.querySelector('.go').textContent = 'Show me';
      msg.querySelector('.no').onclick = function () { tipClosed = true; try { sessionStorage.setItem('bz-inapp-closed', '1'); } catch (e) {} message(); };
    }
    document.body.appendChild(msg); lift();
  }

  function mount() {
    var slots = document.querySelectorAll('[data-bazzy-install]'), seen = false;
    slots.forEach(function (s) { if (!s.firstChild) s.appendChild(button()); if (s.offsetParent !== null) seen = true; });
    if (phone || inApp) return message();
    if (seen) return;   // a slot shows on screen (menu bar); otherwise add the corner pill
    // Computers: a small pill, once per visit, that slides away by itself after 10 s.
    var seenThisVisit = false; try { seenThisVisit = sessionStorage.getItem('bz-pill') === '1'; sessionStorage.setItem('bz-pill', '1'); } catch (e) {}
    if (seenThisVisit || store.get('bz-install-closed') || document.querySelector('.bz-pill')) return;
    var p = document.createElement('div'); p.className = 'bz-pill';
    var x = document.createElement('button'); x.className = 'bz-x'; x.type = 'button'; x.setAttribute('aria-label', 'Close'); x.textContent = '×';
    x.onclick = function () { store.set('bz-install-closed', '1'); p.remove(); };
    var pb = button(); pb.lastChild.textContent = 'Install app';
    p.appendChild(pb); p.appendChild(x); document.body.appendChild(p);
    setTimeout(function () { p.style.transition = 'opacity .4s'; p.style.opacity = '0'; setTimeout(function () { p.remove(); }, 450); }, 10000);
  }
  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); deferred = e; });
  window.addEventListener('appinstalled', function () { store.set('bz-msg-closed', String(Date.now())); document.querySelectorAll('.bz-inst,.bz-pill,.bz-msg').forEach(function (el) { el.remove(); }); });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
  // single-page apps redraw their header: put the button back in any new slot
  new MutationObserver(function () { document.querySelectorAll('[data-bazzy-install]:empty').forEach(function (s) { s.appendChild(button()); }); if ((phone || inApp) && document.body) message(); })
    .observe(document.documentElement, { childList: true, subtree: true });
})();
