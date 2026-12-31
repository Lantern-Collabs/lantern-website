// "Talk to our agent": a live voice call with the Lantern website agent,
// in the browser. A floating button on every page (and any link to
// #talk-to-agent) opens a panel; "Start call" asks for the microphone, gets a
// short-lived token from the voice server and connects with the Twilio Voice
// SDK (self-hosted in /vendor, loaded only when someone starts a call).
// Anything that stops a call (no mic, busy, limit reached, error) offers the
// Book a call form instead (contact.js).
// The page bundle replaces <html> after load, so the button is re-added if it
// disappears and listeners live on window.
(function () {
  var TOKEN_URL = 'https://voice.lanterncollabs.com/web-call/token';
  var AGENT = 'lantern-website';
  var SDK_SRC = '/vendor/twilio-voice-2.19.1.min.js';

  var CSS = [
    '#lc-talk-btn{position:fixed;right:24px;bottom:24px;z-index:900;display:inline-flex;align-items:center;gap:10px;',
    'padding:12px 20px;border:1px solid var(--ink,#000);border-radius:var(--radius-md,8px);background:var(--terracotta,#d17e5c);color:var(--ink,#000);',
    'font-family:var(--font-serif,"Crimson Pro",Georgia,serif);font-size:18px;line-height:24px;font-weight:600;cursor:pointer;}',
    '#lc-talk-btn:hover{background:var(--ink,#000);color:var(--paper,#f6f1ea);}',
    '#lc-talk-btn:focus-visible{outline:2px solid var(--ink,#000);outline-offset:3px;}',
    '#lc-talk-btn .lct-dot{width:10px;height:10px;border-radius:50%;background:currentColor;}',
    '@media (max-width:520px){#lc-talk-btn{right:16px;bottom:16px;padding:10px 16px;font-size:16px;}}',
    '#lc-talk{border:1px solid var(--ink,#000);border-radius:var(--radius-md,8px);background:var(--paper,#f6f1ea);color:var(--ink,#000);',
    'padding:0;width:min(440px,calc(100vw - 32px));font-family:var(--font-serif,"Crimson Pro",Georgia,serif);}',
    '#lc-talk::backdrop{background:rgba(0,0,0,.45);}',
    '#lc-talk .lct-inner{padding:var(--space-6,32px);position:relative;}',
    '#lc-talk h2{font-size:32px;line-height:36px;font-weight:700;margin:0 0 var(--space-2,8px);}',
    '#lc-talk p{font-size:16px;line-height:24px;margin:0 0 var(--space-4,16px);}',
    '#lc-talk .lct-muted{color:var(--ink-muted,#6b625a);}',
    '#lc-talk .lct-small{font-size:14px;line-height:20px;}',
    '#lc-talk .lct-close{position:absolute;top:var(--space-3,12px);right:var(--space-3,12px);width:40px;height:40px;border:0;background:transparent;',
    'font-size:28px;line-height:1;cursor:pointer;color:var(--ink,#000);border-radius:var(--radius-sm,6px);}',
    '#lc-talk .lct-close:hover{background:var(--sand,#e5e0da);}',
    '#lc-talk .lct-status{font-size:11px;line-height:14px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;margin:0 0 var(--space-3,12px);}',
    '#lc-talk .lct-meter{display:flex;align-items:flex-end;gap:6px;height:48px;margin:0 0 var(--space-5,24px);border-bottom:1px solid var(--rule,#857c73);padding-bottom:var(--space-2,8px);}',
    '#lc-talk .lct-meter span{flex:1;background:var(--ink,#000);height:4px;transition:height .08s linear;}',
    '#lc-talk .lct-meter.is-agent span{background:var(--terracotta,#d17e5c);}',
    '#lc-talk .lct-actions{display:flex;gap:var(--space-3,12px);flex-wrap:wrap;align-items:center;}',
    '#lc-talk .lct-actions button{cursor:pointer;font-family:inherit;}',
    '#lc-talk .lct-actions button[disabled]{opacity:.6;cursor:default;}',
    '#lc-talk .lct-time{margin-left:auto;font-variant-numeric:tabular-nums;}',
    '#lc-talk [hidden]{display:none !important;}'
  ].join('');

  var dialog, els = {}, device = null, call = null, timer = null, endsAt = 0, sdkPromise = null;

  function loadSdk() {
    if (window.Twilio && window.Twilio.Device) return Promise.resolve();
    if (sdkPromise) return sdkPromise;
    sdkPromise = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = SDK_SRC;
      s.onload = function () { resolve(); };
      s.onerror = function () { sdkPromise = null; reject(new Error('sdk')); };
      document.head.appendChild(s);
    });
    return sdkPromise;
  }

  function build() {
    var d = document.createElement('dialog');
    d.id = 'lc-talk';
    d.setAttribute('aria-labelledby', 'lct-title');
    var bars = '';
    for (var i = 0; i < 16; i++) bars += '<span></span>';
    d.innerHTML =
      '<div class="lct-inner">' +
      '<button type="button" class="lct-close" aria-label="Close">×</button>' +
      '<h2 id="lct-title">Talk to our agent</h2>' +
      '<p class="lct-intro">This is a live AI agent, the kind we build for businesses. Ask what we do, or have it book you an intro call.</p>' +
      '<p class="lct-status" role="status" aria-live="polite">Ready</p>' +
      '<div class="lct-meter" aria-hidden="true">' + bars + '</div>' +
      '<p class="lct-msg" hidden></p>' +
      '<div class="lct-actions">' +
      '<button type="button" class="lc-button lc-button--primary lc-button--lg body lct-start">Start call</button>' +
      '<button type="button" class="lc-button lc-button--secondary lc-button--lg body lct-mute" hidden>Mute</button>' +
      '<button type="button" class="lc-button lc-button--primary lc-button--lg body lct-end" hidden>End call</button>' +
      '<a href="#book-a-call" class="lc-button lc-button--secondary lc-button--lg body lct-book" hidden>Book a call instead</a>' +
      '<span class="lct-time lct-muted" hidden></span>' +
      '</div>' +
      '<p class="lct-muted lct-small" style="margin:var(--space-5,24px) 0 0">Uses your microphone. Calls last up to 5 minutes. We don’t record the call; if you book, your name and email go into our calendar so we can send the invite.</p>' +
      '</div>';
    els = {
      status: d.querySelector('.lct-status'),
      meter: d.querySelector('.lct-meter'),
      bars: d.querySelectorAll('.lct-meter span'),
      msg: d.querySelector('.lct-msg'),
      start: d.querySelector('.lct-start'),
      mute: d.querySelector('.lct-mute'),
      end: d.querySelector('.lct-end'),
      book: d.querySelector('.lct-book'),
      time: d.querySelector('.lct-time')
    };
    d.querySelector('.lct-close').addEventListener('click', function () { d.close(); });
    d.addEventListener('click', function (e) { if (e.target === d) d.close(); });
    d.addEventListener('close', hangUp);
    els.start.addEventListener('click', startCall);
    els.end.addEventListener('click', hangUp);
    els.mute.addEventListener('click', function () {
      if (!call) return;
      var muted = !call.isMuted();
      call.mute(muted);
      els.mute.textContent = muted ? 'Unmute' : 'Mute';
    });
    // The Book a call link is handled by contact.js; close this first.
    els.book.addEventListener('click', function () { d.close(); });
    return d;
  }

  function setState(state, message) {
    var labels = { ready: 'Ready', connecting: 'Connecting…', live: 'Connected · speak any time', ended: 'Call ended', error: 'Not available right now' };
    els.status.textContent = labels[state] || state;
    var inCall = state === 'connecting' || state === 'live';
    els.start.hidden = inCall;
    els.start.disabled = false;
    els.start.textContent = state === 'ended' ? 'Call again' : 'Start call';
    els.end.hidden = !inCall;
    els.mute.hidden = state !== 'live';
    els.time.hidden = state !== 'live';
    els.book.hidden = !(state === 'error' || state === 'ended');
    if (state === 'error') els.start.hidden = true;
    els.msg.hidden = !message;
    els.msg.textContent = message || '';
    if (!inCall) levels(0, 0);
  }

  function levels(input, output) {
    var agent = output > input;
    var v = Math.max(input, output);
    els.meter.classList.toggle('is-agent', agent);
    for (var i = 0; i < els.bars.length; i++) {
      var shape = 0.5 + 0.5 * Math.sin((i / els.bars.length) * Math.PI);
      var h = 4 + Math.min(44, v * 160 * shape * (0.7 + Math.random() * 0.6));
      els.bars[i].style.height = h + 'px';
    }
  }

  function tick() {
    var left = Math.max(0, Math.round((endsAt - Date.now()) / 1000));
    els.time.textContent = Math.floor(left / 60) + ':' + ('0' + (left % 60)).slice(-2) + ' left';
  }

  var ERRORS = {
    busy: 'Our agent has taken all the demo calls it can for today. Book a call and we’ll show you live.',
    limit: 'You’ve reached today’s limit for demo calls. Book a call and we’ll show you live.',
    mic: 'We couldn’t use your microphone. Check your browser’s permission for this site, or book a call instead.',
    other: 'Sorry, the agent isn’t available right now. Book a call and we’ll show you live.'
  };

  function startCall() {
    els.start.disabled = true;
    setState('connecting');
    var stream;
    // Ask for the mic first so a refusal gets a clear message.
    navigator.mediaDevices.getUserMedia({ audio: true }).then(function (s) {
      stream = s;
      return loadSdk();
    }, function () { throw new Error('mic'); }).then(function () {
      // Give up after 10 seconds rather than leave "Connecting…" up forever.
      var ctrl = window.AbortController ? new AbortController() : null;
      if (ctrl) setTimeout(function () { ctrl.abort(); }, 10000);
      return fetch(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agent: AGENT }), signal: ctrl ? ctrl.signal : undefined });
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (body) {
        if (!res.ok || !body.token) throw new Error(body.error === 'busy' || body.error === 'limit' ? body.error : 'other');
        return body;
      });
    }).then(function (body) {
      if (stream) stream.getTracks().forEach(function (t) { t.stop(); });
      device = new window.Twilio.Device(body.token, { closeProtection: true, logLevel: 'error' });
      var d = device;
      // Without this listener the SDK throws device errors as uncaught. Once a
      // call is live, a device error (e.g. an expired token) doesn't end it: if
      // the call itself fails, its own 'error' or 'disconnect' handler runs.
      d.on('error', function (e) {
        if (window.console) console.warn('[talk] device error', e && e.code, e && e.message);
        if (d !== device || timer) return;
        cleanup();
        setState('error', ERRORS.other);
      });
      return d.connect({ params: { agent: AGENT } }).then(function (c) {
        // Ended or failed while still connecting.
        if (d !== device) { try { c.disconnect(); } catch (e) {} return; }
        call = c;
        call.on('accept', function () {
          endsAt = Date.now() + (body.max_seconds || 300) * 1000;
          setState('live');
          tick();
          timer = setInterval(tick, 1000);
        });
        call.on('volume', levels);
        call.on('disconnect', function () { cleanup(); setState('ended', 'Thanks for trying our agent. Want to talk to the team? Book a call.'); });
        call.on('cancel', function () { cleanup(); setState('ended'); });
        call.on('error', function () { cleanup(); setState('error', ERRORS.other); });
      });
    }).catch(function (e) {
      if (stream) stream.getTracks().forEach(function (t) { t.stop(); });
      cleanup();
      setState('error', ERRORS[e && e.message] || ERRORS.other);
    });
  }

  function cleanup() {
    if (timer) { clearInterval(timer); timer = null; }
    if (device) { try { device.destroy(); } catch (e) {} device = null; }
    call = null;
  }

  function hangUp() {
    if (call) { try { call.disconnect(); } catch (e) {} }
    cleanup();
    if (els.status && dialog && dialog.open) setState('ended');
  }

  function open() {
    if (!dialog || !document.body.contains(dialog)) { dialog = build(); document.body.appendChild(dialog); setState('ready'); }
    if (!dialog.open) dialog.showModal();
    if (!call) setState('ready');
    els.start.focus();
  }

  function ensureButton() {
    if (!document.body || document.getElementById('lc-talk-btn')) return;
    if (!document.getElementById('lc-talk-style')) {
      var st = document.createElement('style');
      st.id = 'lc-talk-style';
      st.textContent = CSS;
      document.head.appendChild(st);
    }
    var b = document.createElement('button');
    b.id = 'lc-talk-btn';
    b.type = 'button';
    b.innerHTML = '<span class="lct-dot" aria-hidden="true"></span>Talk to our agent';
    b.addEventListener('click', open);
    document.body.appendChild(b);
  }
  // Browsers without mic access via getUserMedia get no button.
  if (!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)) return;
  ensureButton();
  setInterval(ensureButton, 1000);

  window.addEventListener('click', function (e) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var a = e.target.closest && e.target.closest('a[href$="#talk-to-agent"]');
    if (!a) return;
    e.preventDefault();
    open();
  }, true);

  window.lanternOpenTalk = open;

  // Arriving on a #talk-to-agent URL (e.g. the QR code on our printed
  // material) opens the panel once the page bundle has finished unpacking;
  // the call itself still starts only when the visitor taps "Start call".
  if (location.hash === '#talk-to-agent') {
    var tries = 0;
    var waitForPage = setInterval(function () {
      tries += 1;
      var unpacked = document.body && !document.getElementById('__bundler_loading');
      if (!unpacked && tries < 50) return;
      clearInterval(waitForPage);
      ensureButton();
      open();
      history.replaceState(null, '', location.pathname + location.search);
    }, 200);
  }
})();
