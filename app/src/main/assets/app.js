/*
 * My Solar Project - screen logic.
 * Map (Google Maps JavaScript API, satellite view), roof analysis with the Google Solar API,
 * manual roof tracing, results, settings. Network, geocoding, location and storage go through
 * the Android bridge (window.Android); in a desktop browser a few of these are simply missing.
 */
(function () {
  'use strict';

  var S = window.Solar;
  var native = window.Android || null;
  var $ = function (id) { return document.getElementById(id); };

  var FACE_COLOURS = ['#FFB020', '#4DD4FF', '#7CFF6B', '#FF6BD6', '#B48CFF', '#FF8A4D', '#FFE066', '#5CFFC8'];
  var CONSOLE = 'https://console.cloud.google.com/';

  /* ------------------------------------------------------------------ bridge */

  var pending = {}, seq = 0;
  window.__native = function (id, ok, data) {
    var p = pending[id];
    if (!p) return;
    delete pending[id];
    if (ok) p.resolve(data); else p.reject(new Error(data || 'failed'));
  };

  function nativeCall(method, arg) {
    return new Promise(function (resolve, reject) {
      if (!native || typeof native[method] !== 'function') { reject(new Error('only works inside the Android app')); return; }
      var id = 'c' + (++seq);
      pending[id] = { resolve: resolve, reject: reject };
      try { if (arg === undefined) native[method](id); else native[method](id, arg); }
      catch (e) { delete pending[id]; reject(e); }
    });
  }

  function httpGet(url) {
    return nativeCall('http', url).then(function (raw) {
      var r = JSON.parse(raw);
      var json = null;
      try { json = JSON.parse(r.body); } catch (e) { /* not JSON */ }
      return { status: r.status, body: r.body, json: json };
    });
  }

  function getPref(name) {
    try { if (native && native.getPref) return native.getPref(name) || ''; } catch (e) { /* ignore */ }
    try { return localStorage.getItem(name) || ''; } catch (e) { return ''; }
  }
  function setPref(name, value) {
    try { if (native && native.setPref) { native.setPref(name, value); return; } } catch (e) { /* ignore */ }
    try { localStorage.setItem(name, value); } catch (e) { /* ignore */ }
  }
  function openLink(url) {
    try { if (native && native.open) { native.open(url); return; } } catch (e) { /* ignore */ }
    window.open(url, '_blank');
  }
  function apiKey() {
    var k = getPref('apiKey');
    if (!k) { try { k = (native && native.buildKey && native.buildKey()) || ''; } catch (e) { k = ''; } }
    return (k || '').trim();
  }

  /* ------------------------------------------------------------------ state */

  /* Two levels. Standard: typical UK figures (Ofgem typical use and price cap, MCS install prices, a 440 W
     panel), only the design and the battery choice are the user's. Advanced: the user's own figures
     (energy use, car, heat pump, tariff, costs, panels), kept separately so switching back and forth loses nothing. */
  var level = getPref('level') || (getPref('settings') ? 'advanced' : 'standard');
  // Standard keeps the battery and the electric car (its charger and battery size); everything else is typical UK figures.
  var STANDARD_KEEP = ['batteryKwh', 'car', 'carKwh', 'carCharges', 'carSolar', 'carBatteryCap'];
  function standardSettings() {
    var s = Object.assign({}, S.DEFAULTS), saved = {};
    try { saved = JSON.parse(getPref('settingsStd') || '{}') || {}; } catch (e) { saved = {}; }
    STANDARD_KEEP.forEach(function (k) { if (saved[k] != null) s[k] = saved[k]; });
    s.v = 2;
    return s;
  }
  function advancedLevel() { return level === 'advanced'; }
  var settings = advancedLevel() ? loadSettings() : standardSettings();
  var map = null, mapsReady = false, gm = null, mapTimer = null, maxImageryZoom = 20, tilesOk = false, tileTimer = null;
  var state = {
    mode: 'idle',         // idle | picked | loading | drawing | face | results
    pick: null,           // {lat, lng, label}
    source: null,         // 'google' | 'manual'
    google: null,         // parsed buildingInsights
    faces: [],            // manual faces {points, pitch, azimuth, colour, layout}
    editing: -1,          // index of face being edited
    drawPts: [],
    n: 0,                 // panels selected
    pvgis: {},            // key -> {annual, monthly} per kWp, or {error}
    pvgisBusy: {},
    shift: { e: 0, n: 0 }, // metres Google's outlines are moved to sit on the photo
    clip: null,           // outline of the user's own roof, or null
    drawTarget: 'face',   // what the corner taps are for: 'face', 'clip', 'obstacle' (an area), 'dot', 'match' (a photo outline found on the map) or 'adjust'
    photoDraft: null,     // a zone outlined on a photo, waiting to be found on the map
    dotRadius: 0.35       // clear radius for the next obstacle dot, m
  };
  var layers = { pick: [], draw: [], google: [], faces: [], clip: [] };

  function loadSettings() {
    var s = Object.assign({}, S.DEFAULTS), saved = {};
    try { saved = JSON.parse(getPref('settings') || '{}') || {}; } catch (e) { saved = {}; }
    Object.assign(s, saved);
    if (!saved.v && saved.setback === 0.4) s.setback = 0.3;   // the old default edge gap
    // before v3 the inverter was inside the fixed cost (old default £1,800); it is now its own cost
    if ((saved.v || 0) < 3 && saved.fixedCost === 1800) s.fixedCost = S.DEFAULTS.fixedCost;
    delete s.inverterReplace;
    s.v = 3;
    return s;
  }
  function saveSettings() {
    if (advancedLevel()) { setPref('settings', JSON.stringify(settings)); return; }
    var keep = {};
    STANDARD_KEEP.forEach(function (k) { keep[k] = settings[k]; });
    setPref('settingsStd', JSON.stringify(keep));
  }

  /* ------------------------------------------------------------------ helpers */

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmt(n, dp) {
    if (n == null || !isFinite(n)) return '–';
    return Number(n).toLocaleString('en-GB', { minimumFractionDigits: dp || 0, maximumFractionDigits: dp || 0 });
  }
  function money(n) { return (n < 0 ? '−£' : '£') + fmt(Math.abs(n)); }
  function plural(n, one, many) { return fmt(n) + ' ' + (n === 1 ? one : (many || one + 's')); }

  var toastTimer = null;
  function toast(msg, ms) {
    var t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('show'); }, ms || 3200);
  }

  function sheet(html, opts) {
    var el = $('sheet');
    el.classList.remove('hidden', 'stepping');
    if (opts && opts.collapse) el.classList.add('collapsed');
    else if (!(opts && opts.keepCollapsed)) el.classList.remove('collapsed');
    updateGrab();
    showCross(state.mode === 'drawing');
    $('sheetBody').innerHTML = html;
    if (!(opts && opts.keepScroll)) $('sheetBody').scrollTop = 0;
    updateSteps();
  }
  function hideSheet() { $('sheet').classList.add('hidden'); showCross(false); updateSteps(); }
  $('grab').addEventListener('click', function () {
    var el = $('sheet');
    el.classList.toggle('collapsed');
    updateGrab();
    if (state.mode === 'results' || state.mode === 'face') setTimeout(fitRoof, 260);
  });
  function updateGrab() {
    var collapsed = $('sheet').classList.contains('collapsed');
    var roofView = state.mode === 'results' || state.mode === 'face' || state.mode === 'align';
    $('grab').setAttribute('data-label', !roofView ? '' : (collapsed ? 'Show details ▲' : 'Show the roof ▼'));
  }
  function collapseSheet() { $('sheet').classList.add('collapsed'); updateGrab(); }

  function on(id, ev, fn) { var el = $(id); if (el) el.addEventListener(ev, fn); }

  function ll(p) { return { lat: p.lat, lng: p.lng }; }
  function fromEvent(e) { return { lat: e.latLng.lat(), lng: e.latLng.lng() }; }

  function clearLayer(name) {
    layers[name].forEach(function (o) { try { o.setMap(null); } catch (e) { /* ignore */ } });
    layers[name] = [];
  }

  /* ------------------------------------------------------------------ setup / maps loading */

  /* Small line icons (24×24, drawn in the colour of the text around them). */
  var ICONS = {
    panels: '<rect x="3" y="5" width="18" height="14" rx="1.5"/><path d="M3 12h18M9 5v14M15 5v14"/>',
    money: '<path d="M16.5 7.5A4 4 0 0 0 9 9.5V19"/><path d="M6 13h8M6 19h12"/>',
    battery: '<rect x="2.5" y="7" width="17" height="10" rx="2"/><path d="M22 11v2M6.5 10v4M10 10v4"/>',
    report: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/>',
    map: '<path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2z"/><path d="M9 4v14M15 6v14"/>',
    photo: '<path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13.5" r="3.5"/>',
    house: '<path d="M3 11.5 12 4l9 7.5"/><path d="M5.5 10v10h13V10"/><path d="M10 20v-5.5h4V20"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
    check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
    undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
    close: '<path d="M6 6l12 12M18 6 6 18"/>',
    flip: '<path d="M7 20V4M3.5 7.5 7 4l3.5 3.5M17 4v16M13.5 16.5 17 20l3.5-3.5"/>',
    move: '<path d="M12 3v18M3 12h18M9.5 5.5 12 3l2.5 2.5M9.5 18.5 12 21l2.5-2.5M5.5 9.5 3 12l2.5 2.5M18.5 9.5 21 12l-2.5 2.5"/>',
    trash: '<path d="M4 7h16M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>',
    bolt: '<path d="M13 2.5 4.5 14H11l-1 7.5L18.5 10H12z"/>',
    chart: '<path d="M3 20.5h18M6 17v-6M10.5 17V6M15 17v-4M19.5 17V8"/>',
    car: '<path d="M3.5 16.5V13l2-5a2 2 0 0 1 1.9-1.3h9.2a2 2 0 0 1 1.9 1.3l2 5v3.5z"/><path d="M3.5 13h17"/><circle cx="7.5" cy="16.5" r="1.8"/><circle cx="16.5" cy="16.5" r="1.8"/>',
    zone: '<path d="M4 18.5 7.5 6l10 2.5 2.5 10z"/>'
  };
  function ico(name, cls) {
    return '<svg class="ico' + (cls ? ' ' + cls : '') + '" viewBox="0 0 24 24" aria-hidden="true">' + (ICONS[name] || '') + '</svg>';
  }

  /* Where the user is in the steps: a small bar under the search bar (touches go through to the map). */
  var STEP_NAMES = ['Corners', 'Gutter', 'Obstacles', 'EV charger', 'Battery', 'Results'];
  function currentStep() {
    var m = state.mode, t = state.drawTarget;
    if (m === 'drawing' && (t === 'face' || t === 'match')) return 1;
    if (m === 'drawing' && (t === 'obstacle' || t === 'dot')) return state.step ? 3 : -1;
    if (state.step) return { gutter: 2, obstacles: 3, more: 3, ev: 4, battery: 5 }[state.step] || -1;
    if (m === 'results' || m === 'paywall') return 6;
    if (m === 'picked') return 1;
    if (m === 'idle' || m === 'loading') return 0;
    return -1;   // changing a slope from the results
  }
  function updateSteps() {
    var el = $('steps');
    if (!el) return;
    var k = currentStep();
    if (k === 0) { el.innerHTML = '<span class="s on">Find your house</span>'; el.hidden = false; return; }
    el.innerHTML = STEP_NAMES.map(function (t, i) {
      var n = i + 1, done = k === -1 || n < k, on = n === k;
      return (i ? '<span class="sep"></span>' : '') + '<span class="s' + (done ? ' done' : on ? ' on' : '') + '"><i>' + (done ? '✓' : n) + '</i>' + (on ? t : '') + '</span>';
    }).join('') + (k === -1 ? '<span class="s on" style="margin-left:4px">Change a slope</span>' : '');
    el.hidden = false;
  }

  /* The app's logo (a black house in front of a yellow sun, a solar panel on its roof), inline so it needs no file. */
  function logo(size) {
    return '<svg width="' + size + '" height="' + size + '" viewBox="16 16 76 76" style="flex:none;display:block" aria-hidden="true">' +
      '<rect x="16" y="16" width="76" height="76" rx="17" fill="#0A0A0A"/>' +
      '<circle cx="54" cy="50" r="25" fill="#FACC15"/><path d="M32,62L54,42L76,62L70,62L70,80L38,80L38,62Z" fill="#0A0A0A"/><path d="M50,66h8v12h-8zM57.60,49.20L60.72,52.03L56.92,55.63L53.80,52.80ZM61.68,52.90L64.32,55.30L60.52,58.90L57.88,56.50ZM65.28,56.17L68.40,59.00L64.60,62.60L61.48,59.77Z" fill="#FACC15"/></svg>';
  }

  function showSetup(problem, fixLink) {
    var key = apiKey();
    $('overlay').hidden = false;
    $('overlayBody').innerHTML =
      '<div class="row" style="gap:12px;align-items:center;margin-bottom:6px">' + logo(44) + '<div><div class="muted small">My Solar Project</div><h2 style="margin:2px 0 0">Connect Google Maps</h2></div></div>' +
      (problem ? '<div class="notice err">' + esc(problem) +
        (fixLink ? '<div style="margin-top:8px"><span class="a" data-link="' + fixLink + '">Open the Google Cloud page to fix it</span></div>' : '') +
        '</div>' : '') +
      '<p class="muted">The app needs a Google Cloud API key with two APIs turned on. Google asks for a card, but personal use stays inside the free monthly allowance. Each link opens in your browser.</p>' +
      '<ol class="steps">' +
      '<li><span class="a" data-link="' + CONSOLE + 'projectcreate">Create a project</span> called <b>My Solar Project</b>.</li>' +
      '<li><span class="a" data-link="' + CONSOLE + 'billing">Turn on billing</span> for that project.</li>' +
      '<li>Enable <span class="a" data-link="' + CONSOLE + 'apis/library/maps-backend.googleapis.com">Maps JavaScript API</span> and <span class="a" data-link="' + CONSOLE + 'apis/library/solar.googleapis.com">Solar API</span>.</li>' +
      '<li>Go to <span class="a" data-link="' + CONSOLE + 'apis/credentials">Credentials</span> → <b>Create credentials</b> → <b>API key</b>, then copy it.</li>' +
      '<li>Recommended: edit the key. Under <b>Website restrictions</b> add <span class="key">https://appassets.androidplatform.net/*</span>. Under <b>API restrictions</b> pick the two APIs above.</li>' +
      '</ol>' +
      '<label class="f"><span>Paste your API key</span><input id="keyIn" type="text" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="AIza…" value="' + esc(getPref('apiKey')) + '"></label>' +
      '<button class="btn primary block" id="keySave">Save and open the map</button>' +
      (key && mapsReady ? '<button class="btn ghost block" id="keyClose">Cancel</button>' : '');
    Array.prototype.forEach.call(document.querySelectorAll('[data-link]'), function (a) {
      a.addEventListener('click', function () { openLink(a.getAttribute('data-link')); });
    });
    on('keySave', 'click', function () {
      var v = $('keyIn').value.trim();
      if (!/^[A-Za-z0-9_\-]{30,}$/.test(v)) { toast('That does not look like a Google API key'); return; }
      var changed = v !== getPref('apiKey');
      setPref('apiKey', v);
      $('overlay').hidden = true;
      if (reportedCode || (mapsReady && changed)) { location.reload(); return; }
      if (!mapsReady) loadMaps(v);
    });
    on('keyClose', 'click', function () { $('overlay').hidden = true; });
  }

  /* Google Maps reports key and setup problems only in the console, as "...MapError" codes. */
  var mapErrors = [];
  var MAP_ERROR_HELP = {
    ApiNotActivatedMapError: 'The Maps JavaScript API is not turned on for this key\'s project. Open the link below and tap Enable.',
    ApiTargetBlockedMapError: 'The key\'s API restrictions leave out the Maps JavaScript API. Edit the key and tick Maps JavaScript API.',
    RefererNotAllowedMapError: 'The key\'s website restriction does not match the app. Set it to exactly https://appassets.androidplatform.net/*',
    BillingNotEnabledMapError: 'Billing is not turned on for this key\'s project.',
    InvalidKeyMapError: 'Google says the key is not valid. Copy it again from the Credentials page.',
    MissingKeyMapError: 'No API key was sent.',
    ExpiredKeyMapError: 'The key has expired. Create a new one on the Credentials page.',
    DeletedApiProjectMapError: 'The key\'s project has been deleted.',
    ProjectDeniedMapError: 'Google has blocked this project.'
  };
  function noteConsole(args) {
    var text = Array.prototype.map.call(args, function (a) { return a && a.message ? a.message : String(a); }).join(' ');
    if (!/Google Maps|MapError|maps\.googleapis/i.test(text)) return;
    mapErrors.push(text.slice(0, 400));
    var code = (text.match(/([A-Za-z]+MapError)/) || [])[1];
    if (code) reportMapError(code);
  }
  ['error', 'warn'].forEach(function (k) {
    var orig = console[k];
    console[k] = function () { try { noteConsole(arguments); } catch (e) { /* ignore */ } return orig.apply(console, arguments); };
  });

  var reportedCode = null;
  function reportMapError(code) {
    if (reportedCode === code) return;
    reportedCode = code;
    var help = MAP_ERROR_HELP[code] || 'Google Maps reported a problem with the key or project.';
    var link = code === 'ApiNotActivatedMapError' ? CONSOLE + 'apis/library/maps-backend.googleapis.com' : CONSOLE + 'apis/credentials';
    showSetup(help + ' (Google error: ' + code + ')', link);
  }

  window.gm_authFailure = function () {
    mapsReady = false;
    setTimeout(function () {
      if (!reportedCode) showSetup('Google rejected the API key for the map. Check that the Maps JavaScript API is enabled, billing is on, and any website restriction is exactly https://appassets.androidplatform.net/*', CONSOLE + 'apis/credentials');
    }, 400);
  };

  function loadMaps(key) {
    clearTimeout(mapTimer);
    mapTimer = setTimeout(function () {
      if (!mapsReady) mapProblem('Google Maps did not load within 25 seconds. Check the phone is online.');
    }, 25000);
    if (window.google && window.google.maps) { window.__initMap(); return; }
    var s = document.createElement('script');
    s.src = 'https://maps.googleapis.com/maps/api/js?key=' + encodeURIComponent(key) + '&v=weekly&loading=async&callback=__initMap';
    s.async = true;
    s.onerror = function () { mapProblem('Could not reach Google Maps. Check the phone is online.'); };
    document.head.appendChild(s);
  }

  /* With loading=async the map classes only exist once their libraries are imported. */
  window.__initMap = function () {
    var g = window.google && window.google.maps;
    if (!g) { mapProblem('Google Maps did not load.'); return; }
    var names = ['core', 'maps', 'geocoding'];
    var load = typeof g.importLibrary === 'function'
      ? Promise.all(names.map(function (n) {
          return g.importLibrary(n).catch(function (e) { if (n === 'geocoding') return {}; throw e; });
        }))
      : Promise.resolve([]);
    load.then(function (libs) {
      gm = Object.assign({}, g);
      libs.forEach(function (lib) { if (lib) Object.keys(lib).forEach(function (k) { gm[k] = lib[k]; }); });
      if (typeof gm.Map !== 'function') throw new Error('the map library is missing');
      initMap();
    }).catch(function (e) { mapProblem('The map could not start: ' + (e && e.message ? e.message : e)); });
  };

  function diagnostics() {
    var el = $('map'), ua = navigator.userAgent;
    var chrome = (ua.match(/Chrome\/([\d.]+)/) || [])[1] || '?';
    var android = (ua.match(/Android ([\d.]+)/) || [])[1] || '?';
    var lines = [
      'App ' + appVersion() + ' · Android ' + android + ' · WebView ' + chrome,
      (gm && gm.native ? 'Native Google map (Maps SDK for Android) · status ' + nativeStatus()
        : 'Maps API ' + ((window.google && google.maps && google.maps.version) || 'not loaded')) + ' · ready ' + mapsReady + ' · tiles ' + tilesOk,
      'Map area ' + el.clientWidth + '×' + el.clientHeight + ' · type ' + (map ? map.getMapTypeId() : '-') + ' · zoom ' + (map ? map.getZoom() : '-'),
      'Online ' + navigator.onLine + ' · key ' + (apiKey() ? apiKey().slice(0, 8) + '…' : 'none')
    ];
    if (gm && gm.native) {
      var log = '';
      try { log = (native.mapLog && native.mapLog()) || ''; } catch (e) { log = ''; }
      try { lines.push('Shapes: page ' + window.NativeMaps.liveCount() + ' · map ' + ((native.mapShapes && native.mapShapes()) || '?')); } catch (e) { /* ignore */ }
      if (log) lines.push('Map log:\n' + log.trim());
    }
    return lines.concat(mapErrors.slice(-3)).join('\n');
  }

  function nativeStatus() {
    try { return (native.mapStatus && native.mapStatus()) || '?'; } catch (e) { return '?'; }
  }

  function tileProblem() {
    sheet('<h2>The satellite picture has not loaded</h2>' +
      '<div class="notice warn">The map started, but Google sent no picture within 15 seconds.' +
      (gm && gm.native ? ' For the built-in Android map, check that <b>Maps SDK for Android</b> is enabled for your key, and that any app restriction on the key lists package <span class="key">uk.solarroof.app</span> with this app\'s SHA-1.' : '') + '</div>' +
      '<p class="small">Take a screenshot of this and send it to Claude. You can also try the street map to see if any map loads.</p>' +
      '<div class="diag">' + esc(diagnostics()) + '</div>' +
      '<div class="row" style="margin-top:10px"><button class="btn grow" id="tryRoad">Try the street map</button>' +
      '<button class="btn primary grow" id="mapRetry">Try again</button></div>' +
      '<button class="btn block ghost" id="mapKey">Check the API key</button>');
    on('tryRoad', 'click', function () { setMapType('roadmap'); tilesOk = false; hideSheet(); tileTimer = setTimeout(function () { if (!tilesOk) tileProblem(); }, 15000); });
    on('mapRetry', 'click', function () { location.reload(); });
    on('mapKey', 'click', function () { showSetup(null); });
  }

  /* Only satellite or satellite-with-names is remembered; the street map is just a test. */
  function setMapType(t) {
    if (!map) return;
    map.setMapTypeId(t);
    if (t === 'satellite' || t === 'hybrid') setPref('mapType', t);
  }

  function mapProblem(msg) {
    clearTimeout(mapTimer);
    if (mapsReady) return;
    $('overlay').hidden = true;
    sheet('<h2>Map problem</h2><div class="notice err">' + esc(msg) + '</div>' +
      '<p class="muted small">If this keeps happening, take a screenshot and send it to Claude.</p>' +
      '<div class="diag">' + esc(diagnostics()) + '</div>' +
      '<button class="btn primary block" id="mapRetry">Try again</button>' +
      '<button class="btn block ghost" id="mapKey">Check the API key</button>');
    on('mapRetry', 'click', function () { location.reload(); });
    on('mapKey', 'click', function () { showSetup(null); });
  }

  window.addEventListener('error', function (e) {
    if (e && e.message) toast('Error: ' + e.message, 6000);
  });

  function initMap() {
    clearTimeout(mapTimer);
    var view = null;
    try { view = JSON.parse(getPref('view') || 'null'); } catch (e) { view = null; }
    var mapOpts = {
      center: view ? { lat: view.lat, lng: view.lng } : { lat: 52.6, lng: -1.6 },
      zoom: view ? Math.min(view.zoom, 20) : 6,
      mapTypeId: getPref('mapType') === 'hybrid' ? 'hybrid' : 'satellite',
      tilt: 0,
      heading: 0,
      disableDefaultUI: true,
      gestureHandling: 'greedy',
      clickableIcons: false,
      keyboardShortcuts: false
    };
    if (gm.RenderingType && gm.RenderingType.RASTER) mapOpts.renderingType = gm.RenderingType.RASTER;
    map = new gm.Map($('map'), mapOpts);
    mapsReady = true;
    hideSheet();
    map.addListener('tilesloaded', function () { tilesOk = true; clearTimeout(tileTimer); });
    tileTimer = setTimeout(function () { if (!tilesOk && !reportedCode) tileProblem(); }, 15000);
    map.addListener('click', function (e) { onMapTap(fromEvent(e)); });
    var rubberQueued = false;
    map.addListener('center_changed', function () {
      if (state.mode !== 'drawing' || rubberQueued) return;
      rubberQueued = true;
      requestAnimationFrame(function () { rubberQueued = false; updateRubber(); });
    });
    map.addListener('idle', function () {
      var c = map.getCenter();
      if (c) setPref('view', JSON.stringify({ lat: c.lat(), lng: c.lng(), zoom: map.getZoom() }));
    });
    toast(view ? 'Tap a house to look at its roof' : 'Search an address, or zoom in and tap a house', 4500);
  }

  /* ------------------------------------------------------------------ search + location */

  on('searchForm', 'submit', function (e) {
    e.preventDefault();
    var q = $('q').value.trim();
    $('q').blur();
    if (!q || !mapsReady) return;
    toast('Searching…');
    nativeCall('geocode', q).then(function (raw) {
      var list = JSON.parse(raw);
      if (!list.length) { toast('No match. Try a full postcode.'); return; }
      if (list.length === 1) { goTo(list[0]); return; }
      sheet('<h2>Which one?</h2>' + list.map(function (r, i) {
        return '<button class="btn block ghost" style="text-align:left;font-weight:500" data-i="' + i + '">' + esc(r.label) + '</button>';
      }).join(''));
      Array.prototype.forEach.call(document.querySelectorAll('[data-i]'), function (b) {
        b.addEventListener('click', function () { goTo(list[+b.getAttribute('data-i')]); });
      });
    }).catch(function () { geocodeWithGoogle(q); });
  });

  function geocodeWithGoogle(q) {
    try {
      new gm.Geocoder().geocode({ address: q, region: 'uk' }, function (res, status) {
        if (status === 'OK' && res.length) {
          var loc = res[0].geometry.location;
          goTo({ lat: loc.lat(), lng: loc.lng(), label: res[0].formatted_address });
        } else {
          toast('Search is not available on this phone. Zoom in and tap the house instead.', 5000);
        }
      });
    } catch (e) { toast('Search is not available on this phone. Zoom in and tap the house instead.', 5000); }
  }

  function goTo(r) {
    map.setCenter({ lat: r.lat, lng: r.lng });
    map.setZoom(20);
    pick({ lat: r.lat, lng: r.lng }, r.label);
    toast('Not the right roof? Tap the house itself');
  }

  on('locBtn', 'click', function () {
    if (!mapsReady) return;
    toast('Finding you…');
    nativeCall('locate').then(function (raw) {
      var p = JSON.parse(raw);
      map.setCenter({ lat: p.lat, lng: p.lng });
      map.setZoom(19);
      toast('Tap the house you want to check');
    }).catch(function (e) { toast('Location unavailable: ' + e.message); });
  });

  on('setBtn', 'click', showSettings);
  on('typeBtn', 'click', function () {
    if (!map) return;
    var next = map.getMapTypeId() === 'satellite' ? 'hybrid' : 'satellite';
    setMapType(next);
    toast(next === 'hybrid' ? 'Satellite with street names' : 'Satellite only');
  });

  /* ------------------------------------------------------------------ map taps */

  var CROSS_TIP = 'Tap the corner on the map, or press and hold for a magnifier';
  function onMapTap(p) {
    if (state.mode === 'drawing') { placeAt(p, false); return; }
    if (state.mode === 'loading') return;
    if (state.mode === 'align') { toast('Use the arrows to move the outlines'); return; }
    if (state.mode === 'guide') { toast('Carry on with the step below. You can change the slopes from the results.'); return; }
    if (state.mode === 'face' && state.step === 'obstacles') { toast('Tap + Area or + Dot below, then mark it on the map'); return; }
    if (state.mode === 'face') {
      var ef = state.faces[state.editing];
      if (ef && !ef.auto && setGutterAt(ef, p)) return;
      toast('Tap an edge of the zone to make it the gutter, or tap another zone to change it.');
      return;
    }
    if (state.mode === 'results') {
      toast('Tap a zone to change or remove it. To check another house, tap New search.');
      return;
    }
    pick(p, null);
  }

  /* Zone editor: a tap on (or close to) an edge of the zone makes that edge the gutter; the arrow then points down across it. */
  function setGutterAt(f, p) {
    if (!f.points || f.points.length < 3) return false;
    var e = S.nearestEdge(f.points, p);
    var mpp = 156543.03392 * Math.cos(p.lat * Math.PI / 180) / Math.pow(2, (map && map.getZoom()) || 20);   // metres per screen pixel
    if (e.i < 0 || e.d > Math.max(0.8, 26 * mpp)) return false;
    f.azimuth = Math.round(S.edgeOutwardAzimuth(f.points, e.i)) % 360;
    f.dirSet = true;
    refreshFace();
    toast('Gutter set: slopes down to ' + f.azimuth + '° ' + S.compassName(f.azimuth).toLowerCase());
    return true;
  }

  /* A small compass with the zone's arrow (pointing downhill). */
  function compassDial(az) {
    return '<svg class="dial" viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="21.5"/>' +
      '<text x="24" y="11.5">N</text><path class="tk" d="M45.5 24h-3M24 45.5v-3M2.5 24h3"/>' +
      '<g transform="rotate(' + Math.round(az) + ' 24 24)"><path class="ar" d="M24 33V15"/><path class="hd" d="M24 9.5l-5 7.5h10z"/></g></svg>';
  }

  function pick(p, label) {
    resetAnalysis();
    state.pick = { lat: p.lat, lng: p.lng, label: label };
    state.address = label || '';
    state.mode = 'picked';
    lookUpAddress(p);
    layers.pick.push(new gm.Circle({
      map: map, center: ll(p), radius: 1.2, strokeColor: '#FFFFFF', strokeWeight: 3, fillColor: '#FFB020', fillOpacity: 1, clickable: false
    }));
    sheet(
      '<h2>Check this roof</h2>' +
      '<p class="muted small" id="pickAddr">' + (label ? esc(label) : 'Finding the address… (' + fmt(p.lat, 5) + ', ' + fmt(p.lng, 5) + ')') + '</p>' +
      '<div class="row"><button class="btn primary grow" id="goManual">' + ico('map') + 'Draw on the map</button><button class="btn grow" id="goPhoto">' + ico('photo') + 'Draw on a photo</button></div>' +
      '<p class="muted small" style="margin-top:10px">Draw each slope of the roof, on the satellite map or on a photo of the roof from the street or garden. Either way the zone is placed on both, so you see the panels on the map and on your photo.</p>'
    );
    on('goManual', 'click', startTrace);
    on('goPhoto', 'click', startFromPhoto);
  }

  /* The address of the house tapped, from the phone's geocoder (the search text is kept if there was one). */
  function lookUpAddress(p) {
    var at = state.pick;
    nativeCall('reverseGeocode', JSON.stringify({ lat: p.lat, lng: p.lng })).then(function (json) {
      var r = JSON.parse(json);
      if (state.pick !== at) return;
      state.addressFound = r.label;
      if (!at.label) state.address = r.label;
      var el = $('pickAddr');
      if (el && !at.label) el.textContent = r.label;
    }).catch(function () {
      var el = $('pickAddr');
      if (el && !at.label && state.pick === at) el.textContent = fmt(p.lat, 5) + ', ' + fmt(p.lng, 5) + ' (no address found)';
    });
  }

  function resetAnalysis() {
    clearLayer('pick'); clearLayer('draw'); clearLayer('faces'); clearLayer('clip');
    state.google = null; state.faces = []; state.drawPts = []; state.source = null; state.editing = -1; state.n = 0; state.nEdit = false; state.rTab = 'panels';
    state.step = null; state.setupDone = false; state.afterPay = null;
    state.shift = { e: 0, n: 0 }; state.clip = null; state.drawTarget = 'face'; state.paidPlace = null;
  }

  /* Highest zoom with satellite imagery here (often 20 or 21 in UK towns). */
  function lookUpMaxZoom(p) {
    maxImageryZoom = 20;
    try {
      if (!gm.MaxZoomService || !p) return;
      new gm.MaxZoomService().getMaxZoomAtLatLng(p, function (r) {
        if (r && r.status === 'OK' && r.zoom) { maxImageryZoom = Math.min(r.zoom, 21); fitRoof(); }
      });
    } catch (e) { /* keep 20 */ }
  }

  /* Zooms so the roof and its panels fill the part of the screen not covered by the sheet. */
  function fitRoof(onlyFace) {
    if (!map) return;
    var pts = [];
    if (onlyFace) pts = onlyFace.points.slice();
    else if (state.clip && state.mode !== 'align') pts = state.clip.slice();
    else state.faces.forEach(function (f) { pts = pts.concat(f.points); });
    if (!pts.length) return;
    var b = new gm.LatLngBounds();
    pts.forEach(function (p) { b.extend(p); });
    var sh = $('sheet'), covered = sh.classList.contains('hidden') ? 0 : sh.getBoundingClientRect().height;
    var safeTop = (window.__safe && window.__safe.top) || 0;
    map.fitBounds(b, { top: 76 + safeTop, bottom: Math.round(covered) + 16, left: 24, right: 24 });
    var once = gm.event && gm.event.addListenerOnce ? gm.event.addListenerOnce : null;
    var clamp = function () { if (map.getZoom() > maxImageryZoom) map.setZoom(maxImageryZoom); };
    if (once) once(map, 'idle', clamp); else setTimeout(clamp, 300);
  }

  /* ------------------------------------------------------------------ roof faces: layout and drawing */

  function prepFace(f) {
    f.layout = null; f.overlay = null; f.panelPolys = [];
    return f;
  }

  function panelColour(t) {
    // t = 0 (weakest) .. 1 (strongest): orange-red -> amber -> yellow
    var a = [232, 89, 12], b = [255, 176, 32], c = [255, 236, 120], r;
    t = Math.max(0, Math.min(1, t));
    if (t < 0.5) { r = mix(a, b, t * 2); } else { r = mix(b, c, (t - 0.5) * 2); }
    return 'rgb(' + r.join(',') + ')';
    function mix(x, y, k) { return [0, 1, 2].map(function (i) { return Math.round(x[i] + (y[i] - x[i]) * k); }); }
  }

  function faceFactor(f) {
    var c = S.centroidLL(f.points);
    return builtInYield(c.lat, f.pitch, f.azimuth).annual / S.bestOrientation(c.lat, settings.systemLoss).annual;
  }

  /* Expected DC kWh per kWp a year: decides which face keeps panels where two faces meet. */
  function faceScore(f) {
    if (f.googleDcPerKwp) return f.googleDcPerKwp;
    var c = S.centroidLL(f.points);
    return builtInYield(c.lat, f.pitch, f.azimuth).annual / (1 - settings.systemLoss / 100);
  }

  function relayoutAll() {
    var opts = Object.assign({}, settings, { clip: state.clip });
    state.faces.forEach(function (f) { f.layout = S.layoutFace(f, zoneOpts(f, opts)); });
    var order = state.faces.slice().sort(function (a, b) { return faceScore(b) - faceScore(a); });
    S.removeOverlaps(order, settings.minPanels);
    drawFaces();
  }

  function drawFaces() {
    clearLayer('faces');
    // while obstacles are being marked the panels are hidden, so the roof can be seen
    var hidePanels = state.step === 'obstacles' || (state.mode === 'drawing' && (state.drawTarget === 'obstacle' || state.drawTarget === 'dot'));
    state.faces.forEach(function (f, idx) {
      f.colour = panelColour((faceFactor(f) - 0.55) / 0.43);
      f.panelPolys = [];
      var editing = state.mode === 'face' && state.editing === idx;
      var tap = function (e) { onFaceTap(f, e); };
      var through = drawingTaps || editing;   // taps on the zone being edited go to the map: tap an edge to set the gutter
      f.overlay = new gm.Polygon({
        map: map, paths: f.points, clickable: !through,
        strokeColor: editing ? '#FFFFFF' : f.colour, strokeWeight: editing ? 3 : 1.5, strokeOpacity: 0.9,
        fillColor: f.colour, fillOpacity: editing ? 0.2 : 0.06
      });
      f.overlay.addListener('click', tap);
      layers.faces.push(f.overlay);
      if (!f.auto || editing) {
        var c = S.centroidLL(f.points), pr = S.projection(c.lat, c.lng), A = f.azimuth * Math.PI / 180;
        var at = function (along, side) {
          return pr.toLL({ x: Math.sin(A) * along + Math.cos(A) * side, y: Math.cos(A) * along - Math.sin(A) * side });
        };
        layers.faces.push(new gm.Polyline({
          map: map, path: [c, at(1.9, 0)], clickable: false, strokeColor: '#FFFFFF', strokeWeight: 2, zIndex: 5
        }));
        layers.faces.push(new gm.Polygon({
          map: map, paths: [at(2.7, 0), at(1.8, 0.45), at(1.8, -0.45)], clickable: false, zIndex: 5,
          strokeColor: '#FFFFFF', strokeWeight: 1, fillColor: '#FFFFFF', fillOpacity: 1
        }));
      }
      if (editing && !f.auto && f.points.length >= 3) {
        var gi = S.gutterEdge(f.points, f.azimuth), gn = f.points.length;
        layers.faces.push(new gm.Polyline({
          map: map, path: [f.points[gi], f.points[(gi + 1) % gn]], clickable: false, zIndex: 6, strokeColor: '#4DD4FF', strokeWeight: 6, strokeOpacity: 1
        }));
      }
      (hidePanels || !f.layout ? [] : f.layout.panels).forEach(function (p) {
        var poly = new gm.Polygon({
          map: map, paths: p.corners, clickable: !through, zIndex: 2,
          strokeColor: '#0B0F1A', strokeWeight: 0.8, fillColor: f.colour, fillOpacity: 0.9
        });
        poly.addListener('click', tap);
        f.panelPolys.push(poly);
        layers.faces.push(poly);
      });
      (f.obstacles || []).forEach(function (o, oi) {
        var shape = new gm.Polygon({
          map: map, paths: o.type === 'dot' ? dotRing(f, o) : o.points, clickable: !drawingTaps, zIndex: 4,
          strokeColor: '#FF5C6C', strokeWeight: 2, fillColor: '#FF5C6C', fillOpacity: 0.45
        });
        shape.addListener('click', function () { onObstacleTap(f, oi); });
        layers.faces.push(shape);
      });
    });
  }

  /* A dot's clear circle on the roof, as seen from above (shorter up the slope). */
  function dotRing(f, o) {
    var pr = S.projection(o.point.lat, o.point.lng), A = f.azimuth * Math.PI / 180, k = Math.cos((f.pitch || 0) * Math.PI / 180);
    var out = [];
    for (var i = 0; i < 20; i++) {
      var t = i / 20 * 2 * Math.PI, a = o.radius * Math.cos(t), b = o.radius * Math.sin(t) * k;
      out.push(pr.toLL({ x: Math.cos(A) * a + Math.sin(A) * b, y: -Math.sin(A) * a + Math.cos(A) * b }));
    }
    return out;
  }

  /* ------------------------------------------------------------------ lining up with the photo */

  /* Google's roof data is a true top-down view; the satellite photo is slightly angled, so
     roofs in it can sit a metre or two away. These move Google's outlines onto the photo. */
  function moveAutoFaces(dE, dN) {
    state.faces.forEach(function (f) {
      if (!f.auto) return;
      f.points = f.points.map(function (p) { return S.shiftLL(p, dE, dN); });
      f.regions = f.regions.map(function (q) { return q.map(function (p) { return S.shiftLL(p, dE, dN); }); });
    });
  }

  function applySavedShift(at) {
    var saved = null;
    try { saved = JSON.parse(getPref('shift') || 'null'); } catch (e) { saved = null; }
    if (!saved || !at) return false;
    var d = S.projection(at.lat, at.lng).toXY({ lat: saved.lat, lng: saved.lng });
    if (Math.sqrt(d.x * d.x + d.y * d.y) > 3000 || (!saved.e && !saved.n)) return false;
    moveAutoFaces(saved.e, saved.n);
    state.shift = { e: saved.e, n: saved.n };
    return true;
  }

  function describeShift() {
    var e = state.shift.e, n = state.shift.n, parts = [];
    if (Math.abs(n) > 0.001) parts.push(fmt(Math.abs(n), 2) + ' m ' + (n > 0 ? 'north' : 'south'));
    if (Math.abs(e) > 0.001) parts.push(fmt(Math.abs(e), 2) + ' m ' + (e > 0 ? 'east' : 'west'));
    return parts.length ? 'Moved ' + parts.join(', ') : 'Not moved';
  }

  var alignStep = 0.25;
  function showAlign() {
    state.mode = 'align';
    var b = function (id, label) { return '<button class="btn" id="' + id + '" style="width:52px;height:46px;padding:0;font-size:20px">' + label + '</button>'; };
    sheet(
      '<h2>Line up with the photo</h2>' +
      '<p class="muted small">Move the coloured outlines until they sit on the roof edges in the photo.</p>' +
      '<div class="row" style="align-items:flex-start;gap:14px">' +
      '<div style="display:grid;grid-template-columns:repeat(3,52px);gap:6px">' +
      '<span></span>' + b('mvN', '↑') + '<span></span>' +
      b('mvW', '←') + '<button class="btn" id="mvStep" style="width:52px;height:46px;padding:0;font-size:12px">' + (alignStep * 100) + ' cm</button>' + b('mvE', '→') +
      '<span></span>' + b('mvS', '↓') + '<span></span>' +
      '</div>' +
      '<div class="grow"><p class="small" id="shiftText" style="margin-top:4px">' + describeShift() + '</p>' +
      '<p class="muted small">Tap the middle button to change the step size.</p>' +
      '<button class="btn block ghost" id="mvReset" style="margin-top:4px">Reset</button></div>' +
      '</div>' +
      '<button class="btn primary block" id="mvDone">Done</button>');
    var move = function (dE, dN) {
      moveAutoFaces(dE, dN);
      state.shift = { e: state.shift.e + dE, n: state.shift.n + dN };
      relayoutAll();
      applySelection();
      $('shiftText').textContent = describeShift();
    };
    on('mvN', 'click', function () { move(0, alignStep); });
    on('mvS', 'click', function () { move(0, -alignStep); });
    on('mvE', 'click', function () { move(alignStep, 0); });
    on('mvW', 'click', function () { move(-alignStep, 0); });
    on('mvStep', 'click', function () { alignStep = alignStep === 0.25 ? 0.1 : alignStep === 0.1 ? 0.5 : 0.25; showAlign(); });
    on('mvReset', 'click', function () { move(-state.shift.e, -state.shift.n); state.shift = { e: 0, n: 0 }; $('shiftText').textContent = describeShift(); });
    on('mvDone', 'click', function () {
      var at = (state.google && state.google.center) || state.pick;
      if (at) setPref('shift', JSON.stringify({ lat: at.lat, lng: at.lng, e: state.shift.e, n: state.shift.n }));
      backToResults();
    });
    setTimeout(fitRoof, 280);
  }

  /* ------------------------------------------------------------------ only my house */

  function startClip() {
    state.drawTarget = 'clip';
    state.mode = 'drawing';
    state.drawPts = [];
    renderDrawSheet();
  }

  function finishClip() {
    state.clip = state.drawPts.slice();
    state.drawPts = [];
    state.drawTarget = 'face';
    clearLayer('draw');
    drawClip();
    relayoutAll();
    backToResults();
  }

  function clearClip() {
    state.clip = null;
    clearLayer('clip');
    relayoutAll();
    backToResults();
  }

  function drawClip() {
    clearLayer('clip');
    if (!state.clip) return;
    var path = state.clip.concat([state.clip[0]]);
    layers.clip.push(new gm.Polyline(gm.native
      ? { map: map, path: path, clickable: false, zIndex: 6, strokeColor: '#FFFFFF', strokeWeight: 2, dashed: true }
      : { map: map, path: path, clickable: false, zIndex: 6, strokeOpacity: 0,
          icons: [{ icon: { path: 'M 0,-1 0,1', strokeOpacity: 1, strokeColor: '#FFFFFF', scale: 2.5 }, offset: '0', repeat: '10px' }] }));
  }

  /* Chosen panels solid, spare spaces faint. */
  function applySelection() {
    var list = panelList().list, n = state.n || list.length;
    list.forEach(function (it, i) {
      if (it.poly) it.poly.setOptions({ fillOpacity: i < n ? 0.9 : 0.15, strokeWeight: i < n ? 0.8 : 0.3 });
    });
  }

  function onFaceTap(f, e) {
    if (state.mode === 'drawing') { toast(CROSS_TIP); return; }
    if (state.step) { toast(state.step === 'gutter' ? 'Tap an edge of this slope to make it the gutter' : 'Carry on with the step below. You can change the slopes from the results.'); return; }
    var i = state.faces.indexOf(f);
    if (i >= 0) { state.editing = i; zoneScreen(); setTimeout(function () { fitRoof(f); }, 280); }
  }

  /* ------------------------------------------------------------------ manual tracing */

  function startTrace() {
    if (!state.source) state.source = 'manual';
    state.drawTarget = 'face';
    if (!state.faces.length) lookUpMaxZoom(state.pick || crossPoint());
    state.mode = 'drawing';
    state.drawPts = [];
    clearLayer('pick');
    if (map.getZoom() < 20) map.setZoom(Math.max(20, Math.min(maxImageryZoom, 21)));
    renderDrawSheet();
  }
  function startTraceAnother() { chooseAnother(); }

  /* Corners are placed by finger (no crosshair). While drawing, the zones on the map stop catching taps,
     so a corner can be placed on top of them. */
  var drawingTaps = false;
  function showCross(on) {
    var c = $('cross');
    if (c) c.hidden = true;
    setHoldMode(on);
    if (on !== drawingTaps) { drawingTaps = on; if (state.faces.length) drawFaces(); }
    if (!on) { hideLoupe(); updateRubber(); }
  }

  /* ---- Placing with a finger: tap the map to place a corner there;
     press and hold for a magnifier that follows the finger, and the corner goes where it is lifted. ---- */
  var holdPt = null, loupeSnap = null, loupeAt = null;
  var LOUPE = 140, LOUPE_ZOOM = 2.5;
  function setHoldMode(on) {
    try { if (native && native.setHoldMode) native.setHoldMode(!!on); } catch (e) { /* ignore */ }
  }
  function loupeEl() {
    var el = $('loupe');
    if (!el) {
      el = document.createElement('div');
      el.id = 'loupe';
      el.hidden = true;
      el.innerHTML = '<div class="img"></div><svg viewBox="0 0 140 140"><circle cx="70" cy="70" r="10"/>' +
        '<path d="M70 34V58M70 82V106M34 70H58M82 70H106"/></svg>';
      document.body.appendChild(el);
    }
    return el;
  }
  function drawLoupe() {
    var d = loupeAt;
    if (!d) return;
    var el = loupeEl();
    el.hidden = false;
    var left = Math.max(6, Math.min(window.innerWidth - LOUPE - 6, d.x - LOUPE / 2));
    var top = d.y - LOUPE - 56;   // above the finger, or below it near the top of the screen
    if (top < 64) top = d.y + 56;
    el.style.left = left + 'px';
    el.style.top = top + 'px';
    var img = el.firstChild;
    if (loupeSnap && loupeSnap.src) {
      img.style.backgroundImage = 'url(' + loupeSnap.src + ')';
      img.style.backgroundSize = (loupeSnap.w * LOUPE_ZOOM) + 'px ' + (loupeSnap.h * LOUPE_ZOOM) + 'px';
      img.style.backgroundPosition = (LOUPE / 2 - d.x * LOUPE_ZOOM) + 'px ' + (LOUPE / 2 - d.y * LOUPE_ZOOM) + 'px';
    } else img.style.backgroundImage = 'none';
    el.classList.toggle('snap', !!(holdPt && state.drawTarget !== 'dot' && (state.drawTarget === 'adjust' ? adjustSnap(holdPt).snap : snapped(holdPt).snap)));
  }
  function hideLoupe() {
    var el = $('loupe');
    if (el) el.hidden = true;
    loupeAt = null;
  }
  function holdEvent(type, d) {
    if (type === 'holdsnap') { loupeSnap = d; if (loupeAt) drawLoupe(); return; }
    if (state.mode !== 'drawing') { hideLoupe(); holdPt = null; return; }
    var p = d.lat != null ? { lat: d.lat, lng: d.lng } : null;
    if (d.phase === 0 || d.phase === 1) {
      if (d.phase === 0) loupeSnap = null;
      loupeAt = d;
      holdPt = p;
      drawLoupe();
      updateRubber();
      return;
    }
    hideLoupe();
    if (d.phase === 2 && p) placeAt(p, true);
    holdPt = null;
    updateRubber();
  }
  if (window.NativeMaps) window.NativeMaps.onHold = holdEvent;

  /* A corner (or dot) placed by finger, at p. */
  function placeAt(p, viaHold) {
    if (state.mode !== 'drawing') return;
    if (state.drawTarget === 'adjust') {
      if (!adjust) return;
      if (!viaHold) {
        // tapping right next to another corner picks it
        var pr = S.projection(p.lat, p.lng), near = -1, nd = 1.5;
        adjust.f.points.forEach(function (q, i) {
          var v = pr.toXY(q), dist = Math.sqrt(v.x * v.x + v.y * v.y);
          if (dist < nd) { nd = dist; near = i; }
        });
        if (near >= 0 && near !== adjust.sel) { selectCorner(near); return; }
      }
      if (adjust.sel >= 0) { moveAdjustCorner(p); return; }
      adjustTap(p);
      return;
    }
    if (state.drawTarget === 'dot') { placeDotAt(p); return; }
    addCorner(p);
  }

  function crossPoint() {
    var c = map.getCenter();
    return { lat: c.lat(), lng: c.lng() };
  }

  /* Corners already drawn (other zones, my-house outline, this zone) that a new corner snaps to. */
  var SNAP_M = 0.4;
  function snapped(p) {
    var pr = S.projection(p.lat, p.lng), best = null, bestD = SNAP_M;
    var check = function (q, isFirst) {
      var d = pr.toXY(q), dist = Math.sqrt(d.x * d.x + d.y * d.y);
      if (dist < bestD) { bestD = dist; best = { p: { lat: q.lat, lng: q.lng }, snap: true, isFirst: isFirst }; }
    };
    state.faces.forEach(function (f) { if (!f.auto) f.points.forEach(function (q) { check(q, false); }); });
    (state.clip || []).forEach(function (q) { check(q, false); });
    state.faces.forEach(function (f) { (f.obstacles || []).forEach(function (o) { (o.points || []).forEach(function (q) { check(q, false); }); }); });
    state.drawPts.forEach(function (q, i) { check(q, i === 0); });
    return best || { p: p, snap: false, isFirst: false };
  }

  var rubber = null, rubberClose = null;
  function updateRubber() {
    if (!map || !gm) return;
    if (state.mode === 'drawing' && state.drawTarget === 'adjust') { updateAdjust(); return; }
    var drawing = state.mode === 'drawing';
    if (!rubber) {
      rubber = new gm.Polyline({ clickable: false, strokeColor: '#FFFFFF', strokeOpacity: 0.9, strokeWeight: 2, zIndex: 7 });
      rubberClose = new gm.Polyline({ clickable: false, strokeColor: '#FFFFFF', strokeOpacity: 0.35, strokeWeight: 1.5, zIndex: 7 });
    }
    var pts = state.drawPts;
    if (!drawing || !pts.length) { rubber.setMap(null); rubberClose.setMap(null); if (!drawing) return; }
    if (!holdPt) { rubber.setMap(null); rubberClose.setMap(null); return; }   // shown while a finger is held
    var s = snapped(holdPt);
    if (!pts.length) return;
    rubber.setPath([pts[pts.length - 1], s.p]);
    rubber.setMap(map);
    if (pts.length >= 2) { rubberClose.setPath([s.p, pts[0]]); rubberClose.setMap(map); } else rubberClose.setMap(null);
  }

  function addCorner(at) {
    var s = snapped(at && at.lat != null ? at : crossPoint()), pts = state.drawPts;
    if (s.isFirst && pts.length >= 3 && state.drawTarget !== 'match') {   // back on the first corner: the zone is closed
      finishDrawing();
      return;
    }
    if (pts.length) {
      var last = pts[pts.length - 1], d = S.projection(last.lat, last.lng).toXY(s.p);
      if (Math.sqrt(d.x * d.x + d.y * d.y) < 0.1) { toast('That is the corner you just placed: go to the next one'); return; }
    }
    pts.push(s.p);
    if (s.snap) toast('Snapped to an existing corner', 1500);
    redrawDraft();
    if (state.drawTarget === 'match' && state.photoDraft && pts.length >= state.photoDraft.outline.length) { finishMatch(); return; }
    renderDrawSheet();
  }

  function finishDrawing() {
    if (state.drawTarget === 'clip') finishClip();
    else if (state.drawTarget === 'obstacle') finishObstacle();
    else finishFace();
  }

  function renderDrawSheet() {
    if (state.drawTarget === 'match') { renderMatchSheet(); return; }
    if (state.drawTarget === 'adjust') { renderAdjustSheet(); return; }
    var n = state.drawPts.length, clip = state.drawTarget === 'clip', obs = state.drawTarget === 'obstacle';
    var tip = obs
      ? 'Tap each corner of the <span class="hl">roof window, chimney or dormer</span> on the map. Panels keep ' + fmt(settings.obstacleGap * 100) + ' cm clear of it.'
      : clip
      ? 'Tap each corner of <span class="hl">your own roof</span> on the map. For a semi or terrace, follow the party wall.'
      : n === 0 ? 'Tap each corner of <span class="hl">one roof slope</span> on the map, going round it. Starting with the two ends of the ridge (the top edge) helps.'
      : n < 3 ? 'Now the next corner, going round the slope.'
      : 'Carry on round the slope. Tap Next, or tap the first corner again to close it.';
    sheet(
      (obs || clip ? '<div class="row"><h2 class="grow" style="margin:0">' + (obs ? 'Obstacle in slope ' + (state.editing + 1) : 'Only my house') + '</h2>' +
        '<span class="muted small">' + plural(n, 'corner') + '</span></div>'
        : stepHead(1, 'Corners', 'slope ' + (state.faces.length + 1) + ' · ' + plural(n, 'corner'))) +
      '<p class="small" style="margin:6px 0 10px">' + tip + '</p>' +
      '<div class="row">' +
      '<button class="btn" id="undo"' + (n ? '' : ' disabled') + '>' + ico('undo') + 'Undo</button>' +
      '<button class="btn ghost grow" id="cancel">Cancel</button>' +
      '<button class="btn primary grow" id="done"' + (n >= 3 ? '' : ' disabled') + '>' + ico('check') + (clip || obs ? 'Done' : 'Next: gutter') + '</button>' +
      '</div>' +
      '<p class="muted small" style="margin-top:8px"><b>Tap</b> a corner on the map to place it, or <b>press and hold</b> for a magnifier, slide to the exact spot and lift your finger. Pinch to zoom in close. A green magnifier means it will snap to a corner you already drew.</p>');
    on('undo', 'click', function () { state.drawPts.pop(); redrawDraft(); renderDrawSheet(); });
    on('done', 'click', finishDrawing);
    on('cancel', 'click', cancelDraw);
    updateRubber();
  }

  function addPoint(p) {
    state.drawPts.push(p);
    redrawDraft();
    renderDrawSheet();
  }

  function redrawDraft() {
    clearLayer('draw');
    var pts = state.drawPts, obs = state.drawTarget === 'obstacle', clip = state.drawTarget === 'clip' || obs;
    if (pts.length >= 2) {
      layers.draw.push(new gm.Polyline({
        map: map, path: pts.concat(pts.length >= 3 ? [pts[0]] : []), clickable: false,
        strokeColor: obs ? '#FF5C6C' : '#FFFFFF', strokeWeight: 2, strokeOpacity: 0.9
      }));
      if (!clip) layers.draw.push(new gm.Polyline({
        map: map, path: [pts[0], pts[1]], clickable: false, strokeColor: '#4DD4FF', strokeWeight: 5
      }));
    }
    pts.forEach(function (p, i) {
      layers.draw.push(new gm.Circle({
        map: map, center: p, radius: 0.35, clickable: false,
        strokeColor: '#FFFFFF', strokeWeight: 2, fillColor: obs ? '#FF5C6C' : !clip && i < 2 ? '#4DD4FF' : '#FFB020', fillOpacity: 1
      }));
    });
  }

  function cancelDraw() {
    clearLayer('draw');
    state.drawPts = [];
    var target = state.drawTarget;
    state.drawTarget = 'face';
    if ((target === 'obstacle' || target === 'dot') && state.faces[state.editing]) { zoneScreen(); return; }
    if (target === 'adjust') { cancelAdjust(); return; }
    if (target === 'match') { state.photoDraft = null; state.mode = state.faces.length ? 'results' : 'picked'; backFromPhotoStart(); return; }
    if (state.step && state.faces.length) { zoneScreen(); return; }
    if (state.faces.length) { state.mode = 'results'; showResults(); }
    else { state.mode = 'picked'; pick(state.pick, state.pick && state.pick.label); }
  }

  /* ------------------------------------------------------------------ obstacles in a zone */

  var DOT_SIZES = [[0.2, 'Small 20 cm', 'vent pipe'], [0.35, 'Medium 35 cm', 'flue or aerial'], [0.5, 'Large 50 cm', 'satellite dish']];

  function zoomForObstacles() {
    if (map.getZoom() < 20) map.setZoom(Math.max(20, Math.min(maxImageryZoom, 21)));
  }

  function startObstacleArea() {
    state.drawTarget = 'obstacle';
    state.mode = 'drawing';
    state.drawPts = [];
    zoomForObstacles();
    renderDrawSheet();
  }

  function finishObstacle() {
    var f = state.faces[state.editing], pts = state.drawPts.slice();
    clearLayer('draw');
    state.drawPts = [];
    state.drawTarget = 'face';
    if (f) (f.obstacles = f.obstacles || []).push({ type: 'area', points: pts });
    relayoutAll();
    zoneScreen();
    toast('Obstacle added. Panels keep ' + fmt(settings.obstacleGap * 100) + ' cm clear of it.');
  }

  function startObstacleDot() {
    state.drawTarget = 'dot';
    state.mode = 'drawing';
    state.drawPts = [];
    zoomForObstacles();
    renderDotSheet();
  }

  function renderDotSheet() {
    var f = state.faces[state.editing];
    if (!f) return;
    var dots = (f.obstacles || []).filter(function (o) { return o.type === 'dot'; }).length;
    sheet(
      '<div class="row"><h2 class="grow" style="margin:0">Mark a dot</h2><span class="muted small">zone ' + (state.editing + 1) + (dots ? ' · ' + plural(dots, 'dot') : '') + '</span></div>' +
      '<p class="small" style="margin:6px 0 10px">Choose how much room the <span class="hl">vent pipe, flue or aerial</span> needs, then tap it on the map (press and hold for a magnifier). Panels stay outside the circle.</p>' +
      '<div class="chips">' + DOT_SIZES.map(function (d) {
        return '<button class="chip' + (Math.abs(state.dotRadius - d[0]) < 0.001 ? ' on' : '') + '" data-dot="' + d[0] + '">' + d[1] + '</button>';
      }).join('') + '</div>' +
      '<p class="muted small">Clear radius: small for a ' + DOT_SIZES[0][2] + ', medium for a ' + DOT_SIZES[1][2] + ', large for a ' + DOT_SIZES[2][2] + '.</p>' +
      '<div class="row" style="margin-top:8px">' +
      '<button class="btn primary grow" id="dotDone">Done</button></div>');
    Array.prototype.forEach.call(document.querySelectorAll('[data-dot]'), function (b) {
      b.addEventListener('click', function () { state.dotRadius = +b.getAttribute('data-dot'); renderDotSheet(); });
    });
    on('dotDone', 'click', function () { state.drawTarget = 'face'; zoneScreen(); });
  }

  function placeDotAt(p) {
    var f = state.faces[state.editing];
    if (!f) return;
    var before = f.layout ? f.layout.count : 0;
    (f.obstacles = f.obstacles || []).push({ type: 'dot', point: { lat: p.lat, lng: p.lng }, radius: state.dotRadius });
    relayoutAll();
    renderDotSheet();
    var lost = before - (f.layout ? f.layout.count : 0);
    toast(lost > 0 ? 'Dot placed: ' + plural(lost, 'panel') + ' fewer' : 'Dot placed: no panels lost', 2500);
  }

  function onObstacleTap(f, oi) {
    if (state.mode === 'drawing') { toast(CROSS_TIP); return; }
    var i = state.faces.indexOf(f);
    if (state.mode !== 'face' || state.editing !== i) { onFaceTap(f, null); return; }
    var o = f.obstacles[oi];
    if (!o) return;
    sheet('<h2>Remove this obstacle?</h2>' +
      '<p class="muted small">' + (o.type === 'dot' ? 'Dot with a ' + fmt(o.radius * 100) + ' cm clear radius' : 'Area') + ' in zone ' + (i + 1) + '.</p>' +
      '<div class="row"><button class="btn ghost grow" id="obsKeep">Keep it</button><button class="btn danger grow" id="obsDel">Remove</button></div>');
    on('obsKeep', 'click', showFaceEditor);
    on('obsDel', 'click', function () { f.obstacles.splice(oi, 1); relayoutAll(); zoneScreen(); toast('Obstacle removed'); });
  }

  /* Traced zones are rarely true: make gutter and ridge parallel and square to the slope. */
  function straightenZone(f) {
    var sq = S.squareZone(f.points, f.azimuth);
    if (!sq) return false;
    if (!f.unsquared) f.unsquared = { points: f.points, azimuth: f.azimuth };
    f.points = sq.points;
    f.azimuth = Math.round(sq.azimuth);
    relayoutAll();
    return true;
  }

  function unstraightenZone(f) {
    if (!f.unsquared) return;
    f.points = f.unsquared.points;
    f.azimuth = f.unsquared.azimuth;
    f.unsquared = null;
    relayoutAll();
  }

  function obstacleSection(f) {
    var obs = f.obstacles || [], dots = obs.filter(function (o) { return o.type === 'dot'; }).length, areas = obs.length - dots;
    var lost = obs.length && f.layout && f.layout.freeCount != null ? f.layout.freeCount - f.layout.count : 0;
    return '<h3>Obstacles</h3>' +
      '<p class="muted small">Mark anything the panels must avoid: a roof window, chimney or dormer as an area, a vent pipe, flue or aerial as a dot.</p>' +
      '<div class="row"><button class="btn grow" id="obsArea">' + ico('plus') + 'Area</button><button class="btn grow" id="obsDot">' + ico('plus') + 'Dot</button></div>' +
      '<button class="btn block" id="obsPhoto" style="margin-top:8px">' + (f.photo && f.photo.fit ? 'Open the roof photo' : 'Use a photo of this roof') + '</button>' +
      '<p class="muted small">With a photo from the street or garden you can see the panels on your real roof and mark obstacles on it.</p>' +
      (obs.length ? '<p class="muted small">' + [areas ? plural(areas, 'area') : '', dots ? plural(dots, 'dot') : ''].filter(Boolean).join(' and ') +
        ' marked in red' + (lost > 0 ? ': ' + plural(lost, 'panel') + ' fewer because of them' : ': no panels lost') +
        '. Tap one on the map to remove it. <span class="a" id="obsClear">Remove all</span></p>' : '');
  }

  /* ------------------------------------------------------------------ adjusting a zone */

  var adjust = null;   // { f, sel, start: {points, obstacles}, undo: [snapshots], timer }
  function copyLL(p) { return { lat: p.lat, lng: p.lng }; }
  function snapshot(f) {
    return {
      points: f.points.map(copyLL),
      obstacles: JSON.parse(JSON.stringify(f.obstacles || [])),
      photoCorners: f.photo ? JSON.parse(JSON.stringify(f.photo.corners)) : null,
      regions: f.regions || null
    };
  }
  function restore(f, snap) {
    f.points = snap.points.map(copyLL);
    f.obstacles = JSON.parse(JSON.stringify(snap.obstacles));
    if (f.photo && snap.photoCorners) f.photo.corners = JSON.parse(JSON.stringify(snap.photoCorners));
    f.regions = snap.regions;
  }

  function startAdjust() {
    var f = state.faces[state.editing];
    if (!f) return;
    adjust = { f: f, sel: -1, start: snapshot(f), undo: [], timer: null, changed: false };
    state.mode = 'drawing';
    state.drawTarget = 'adjust';
    state.drawPts = [];
    if (map.getZoom() < 20) map.setZoom(Math.max(20, Math.min(maxImageryZoom, 21)));
    drawAdjust();
    renderAdjustSheet();
    setTimeout(function () { fitRoof(f); }, 280);
  }

  function changing() {
    var f = adjust.f;
    adjust.undo.push(snapshot(f));
    if (adjust.undo.length > 40) adjust.undo.shift();
    adjust.changed = true;
    // the user's corners now set this zone; Google's measured panel spots no longer limit it
    if (f.regions) f.regions = null;
  }

  /* Corners of other zones, the my-house outline and this zone's other corners, to snap to. */
  function adjustSnap(p) {
    var pr = S.projection(p.lat, p.lng), best = null, bestD = SNAP_M, f = adjust.f;
    function check(q) {
      var d = pr.toXY(q), dist = Math.sqrt(d.x * d.x + d.y * d.y);
      if (dist < bestD) { bestD = dist; best = copyLL(q); }
    }
    state.faces.forEach(function (g) { if (g !== f) g.points.forEach(check); });
    (state.clip || []).forEach(check);
    f.points.forEach(function (q, i) { if (i !== adjust.sel) check(q); });
    return best ? { p: best, snap: true } : { p: p, snap: false };
  }

  function selectCorner(i) {
    if (!adjust) return;
    relayoutAdjust(true);
    adjust.sel = i;
    if (i >= 0) {
      changing();
      map.setCenter(ll(adjust.f.points[i]));
    }
    var c = $('cross');
    if (c) c.classList.remove('snap');
    drawAdjust();
    renderAdjustSheet();
  }

  /* While a finger is held, the picked corner follows it. */
  function updateAdjust() {
    if (!adjust || adjust.sel < 0 || !holdPt) return;
    moveAdjustCorner(holdPt);
  }
  function moveAdjustCorner(p) {
    var s = adjustSnap(p);
    adjust.f.points[adjust.sel] = s.p;
    drawAdjust();
    clearTimeout(adjust.timer);
    adjust.timer = setTimeout(function () { relayoutAdjust(false); }, 350);
  }

  function relayoutAdjust(now) {
    if (!adjust) return;
    clearTimeout(adjust.timer);
    if (adjust.f.photo && window.RoofPhoto) window.RoofPhoto.refitFace(adjust.f);
    relayoutAll();
    drawAdjust();
    if (!now) { var st = $('adjCount'); if (st) st.textContent = plural(adjust.f.layout ? adjust.f.layout.count : 0, 'panel'); }
  }

  function drawAdjust() {
    clearLayer('draw');
    if (!adjust) return;
    var f = adjust.f, pts = f.points;
    layers.draw.push(new gm.Polyline({
      map: map, path: pts.concat([pts[0]]), clickable: false, strokeColor: '#FFFFFF', strokeWeight: 2.5, strokeOpacity: 0.95, zIndex: 7
    }));
    pts.forEach(function (p, i) {
      var on = i === adjust.sel;
      var mark = new gm.Polygon({
        map: map, paths: ringAround(p, on ? 0.5 : 0.35), clickable: true, zIndex: 8,
        strokeColor: '#FFFFFF', strokeWeight: 2, fillColor: on ? '#FFB020' : '#1A2233', fillOpacity: 1
      });
      mark.addListener('click', function () { selectCorner(i); });
      layers.draw.push(mark);
    });
  }

  function ringAround(p, r) {
    var pr = S.projection(p.lat, p.lng), out = [];
    for (var k = 0; k < 14; k++) {
      var t = k / 14 * 2 * Math.PI;
      out.push(pr.toLL({ x: r * Math.cos(t), y: r * Math.sin(t) }));
    }
    return out;
  }

  /* A tap on the map picks the nearest corner within 2 m. */
  function adjustTap(p) {
    var pr = S.projection(p.lat, p.lng), best = -1, bestD = 2;
    adjust.f.points.forEach(function (q, i) {
      var d = pr.toXY(q), dist = Math.sqrt(d.x * d.x + d.y * d.y);
      if (dist < bestD) { bestD = dist; best = i; }
    });
    if (best >= 0) selectCorner(best);
    else toast('Pick a corner with the numbers below, or tap right next to it');
  }

  function insertCorner() {
    var f = adjust.f, i = adjust.sel, n = f.points.length;
    if (i < 0) return;
    changing();
    var a = f.points[i], b = f.points[(i + 1) % n];
    f.points.splice(i + 1, 0, { lat: (a.lat + b.lat) / 2, lng: (a.lng + b.lng) / 2 });
    if (f.photo) f.photo.corners.forEach(function (c) { if (c.i > i) c.i++; });
    adjust.sel = i + 1;
    map.setCenter(ll(f.points[i + 1]));
    relayoutAdjust(true);
    renderAdjustSheet();
    toast('Corner added between ' + (i + 1) + ' and ' + ((i + 1) % n + 1) + ': move it into place');
  }

  function deleteCorner() {
    var f = adjust.f, i = adjust.sel;
    if (i < 0 || f.points.length <= 3) return;
    changing();
    f.points.splice(i, 1);
    if (f.photo) {
      f.photo.corners = f.photo.corners.filter(function (c) { return c.i !== i; });
      f.photo.corners.forEach(function (c) { if (c.i > i) c.i--; });
    }
    adjust.sel = -1;
    relayoutAdjust(true);
    renderAdjustSheet();
    toast('Corner ' + (i + 1) + ' removed');
  }

  /* Move the whole zone (and the obstacles marked on the map with it). */
  function nudgeZone(dE, dN) {
    var f = adjust.f;
    changing();
    f.points = f.points.map(function (p) { return S.shiftLL(p, dE, dN); });
    (f.obstacles || []).forEach(function (o) {
      if (o.img) return;   // marked on the photo: placed again from the photo
      if (o.type === 'dot') o.point = S.shiftLL(o.point, dE, dN);
      else o.points = o.points.map(function (p) { return S.shiftLL(p, dE, dN); });
    });
    relayoutAdjust(false);
  }

  function undoAdjust() {
    if (!adjust || !adjust.undo.length) return;
    restore(adjust.f, adjust.undo.pop());
    adjust.sel = -1;
    relayoutAdjust(true);
    renderAdjustSheet();
  }

  function finishAdjust() {
    if (!adjust) return;
    var f = adjust.f, changed = adjust.changed;
    relayoutAdjust(true);
    if (changed) f.unsquared = null;
    adjust = null;
    clearLayer('draw');
    state.drawTarget = 'face';
    var c = $('cross');
    if (c) c.classList.remove('snap');
    zoneScreen();
    if (changed) toast('Zone adjusted');
  }

  function cancelAdjust() {
    if (!adjust) return;
    var f = adjust.f;
    restore(f, adjust.start);
    adjust.sel = -1;
    relayoutAdjust(true);
    adjust = null;
    clearLayer('draw');
    state.drawTarget = 'face';
    zoneScreen();
  }

  function renderAdjustSheet() {
    var f = adjust.f, n = f.points.length, sel = adjust.sel;
    var b = function (id, label) { return '<button class="btn" id="' + id + '" style="width:48px;height:42px;padding:0;font-size:19px">' + label + '</button>'; };
    sheet(
      '<div class="row"><h2 class="grow" style="margin:0">Adjust zone ' + (state.editing + 1) + '</h2><span class="muted small" id="adjCount">' + plural(f.layout ? f.layout.count : 0, 'panel') + '</span></div>' +
      '<p class="small" style="margin:6px 0 8px">' + (sel >= 0
        ? '<b>Corner ' + (sel + 1) + '</b>: tap where it should go, or press and hold and slide it into place (green: it will snap to another corner).'
        : 'Tap a corner on the map (or its number) to move it, or move the whole zone with the arrows.') + '</p>' +
      '<div class="chips">' + f.points.map(function (q, i) {
        return '<button class="chip' + (i === sel ? ' on' : '') + '" data-corner="' + i + '" style="min-width:40px">' + (i + 1) + '</button>';
      }).join('') + '</div>' +
      (sel >= 0
        ? '<div class="row" style="margin-top:8px"><button class="btn grow" id="adjIns">＋ Corner after ' + (sel + 1) + '</button>' +
          '<button class="btn grow danger" id="adjDel"' + (n > 3 ? '' : ' disabled') + '>Delete corner ' + (sel + 1) + '</button></div>' +
          '<button class="btn block ghost" id="adjKeep" style="margin-top:8px">Keep corner ' + (sel + 1) + ' here</button>'
        : '<div class="row" style="align-items:center;gap:14px;margin-top:8px">' +
          '<div style="display:grid;grid-template-columns:repeat(3,48px);gap:6px">' +
          '<span></span>' + b('adN', '↑') + '<span></span>' +
          b('adW', '←') + '<button class="btn" id="adStep" style="width:48px;height:42px;padding:0;font-size:12px">' + (alignStep * 100) + ' cm</button>' + b('adE', '→') +
          '<span></span>' + b('adS', '↓') + '<span></span></div>' +
          '<p class="muted small grow" style="margin:0">Moves the whole zone, for example when the satellite picture is offset. Tap the middle to change the step.</p></div>') +
      '<div class="row" style="margin-top:10px">' +
      '<button class="btn" id="adjUndo"' + (adjust.undo.length ? '' : ' disabled') + '>Undo</button>' +
      '<button class="btn ghost grow" id="adjCancel">Cancel</button>' +
      '<button class="btn primary grow" id="adjDone">Done</button></div>');
    Array.prototype.forEach.call(document.querySelectorAll('[data-corner]'), function (el) {
      el.addEventListener('click', function () {
        var i = +el.getAttribute('data-corner');
        selectCorner(i === adjust.sel ? -1 : i);
      });
    });
    on('adjIns', 'click', insertCorner);
    on('adjDel', 'click', deleteCorner);
    on('adjKeep', 'click', function () { selectCorner(-1); });
    on('adN', 'click', function () { nudgeZone(0, alignStep); });
    on('adS', 'click', function () { nudgeZone(0, -alignStep); });
    on('adE', 'click', function () { nudgeZone(alignStep, 0); });
    on('adW', 'click', function () { nudgeZone(-alignStep, 0); });
    on('adStep', 'click', function () { alignStep = alignStep === 0.25 ? 0.1 : alignStep === 0.1 ? 0.5 : 0.25; renderAdjustSheet(); });
    on('adjUndo', 'click', undoAdjust);
    on('adjCancel', 'click', cancelAdjust);
    on('adjDone', 'click', finishAdjust);
  }

  /* ------------------------------------------------------------------ the report on the photo */

  /* The chosen panels drawn on the roof photos, one view per photo (zones on the same photo together). */
  function openReportPhoto(sum) {
    if (!window.RoofPhoto) return;
    var groups = photoGroups();
    if (!groups.length) { noPhotoYet(); return; }
    var summary = sum ? '<div class="stats" style="margin:0">' +
      '<div class="stat sun"><b>' + sum.n + '</b><span>panels · ' + fmt(sum.kwp, 1) + ' kWp</span></div>' +
      '<div class="stat"><b>' + fmt(sum.fin.generation) + '</b><span>kWh a year</span></div>' +
      '<div class="stat good"><b>' + (sum.fin.payback ? fmt(sum.fin.payback, 1) + ' yrs' : 'never') + '</b><span>payback</span></div></div>' : '';
    window.RoofPhoto.openReport({
      groups: groups, summary: summary, toast: toast,
      onSatellite: function () { showResults({ keepScroll: true }); collapseSheet(); setTimeout(fitRoof, 260); },
      onClose: function () { showResults({ keepScroll: true }); }
    });
  }

  /* Zones linked to photos, grouped by photo, with the panels chosen in the design; most panels first. */
  function photoGroups() {
    var linked = state.faces.filter(function (f) { return f.photo && f.photo.fit && f.photo.canvas; });
    if (!linked.length) return [];
    var list = panelList().list, chosen = {};
    list.slice(0, state.n || list.length).forEach(function (it) {
      var fi = it.face.index;
      (chosen[fi] = chosen[fi] || {})[it.index] = true;
    });
    var groups = [];
    linked.forEach(function (f) {
      var idx = state.faces.indexOf(f), grp = null;
      groups.forEach(function (g) { if (g.canvas === f.photo.canvas) grp = g; });
      if (!grp) { grp = { canvas: f.photo.canvas, faces: [] }; groups.push(grp); }
      grp.faces.push({ face: f, index: idx, chosen: chosen[idx] || {} });
    });
    // the photo with most of the design first
    groups.sort(function (a, b) {
      var c = function (g) { return g.faces.reduce(function (t, z) { return t + Object.keys(z.chosen).length; }, 0); };
      return c(b) - c(a);
    });
    return groups;
  }

  function noPhotoYet() {
    var rows = state.faces.map(function (f, i) {
      return '<button class="btn block" data-photozone="' + i + '" style="margin-top:6px">Add a photo to zone ' + (i + 1) +
        ' <span class="muted small">(' + S.compassName(f.azimuth) + ')</span></button>';
    }).join('');
    sheet('<h2>No photo yet</h2>' +
      '<p class="muted small">Take or choose a photo of a roof slope from the street or garden and line it up with its zone; the design then shows on your real roof, and you can swap between the satellite and photo views.</p>' +
      rows + '<button class="btn ghost block" id="npBack" style="margin-top:8px">Back to the results</button>');
    on('npBack', 'click', function () { showResults({ keepScroll: true }); });
    Array.prototype.forEach.call(document.querySelectorAll('[data-photozone]'), function (b) {
      b.addEventListener('click', function () {
        var i = +b.getAttribute('data-photozone'), f = state.faces[i];
        window.RoofPhoto.open({
          face: f, index: i, settings: settings, toast: toast,
          relayout: function () { relayoutAll(); },
          straighten: function () { return straightenZone(f); },
          unstraighten: function () { unstraightenZone(f); },
          onClose: function () {
            state.n = recommendedN();
            showResults({ keepScroll: true });
            if (f.photo && f.photo.fit) openReportPhoto(state.lastSum);
          }
        });
      });
    });
  }

  /* ------------------------------------------------------------------ PDF report */

  function showReportForm() {
    if (!window.SolarReport || !state.reportData) return;
    var groups = photoGroups();
    $('overlay').hidden = false;
    $('overlayBody').innerHTML =
      '<div class="row"><h2 class="grow">PDF report</h2><button class="btn" id="rpClose">Close</button></div>' +
      '<p class="muted small">A short report of this design: the key figures, the roof from above' + (groups.length ? ' and on your photo' : '') +
      ', each zone, month-by-month output, money, battery and the assumptions. It is saved in Downloads/My Solar Project on this phone.</p>' +
      '<label class="f"><span>Address</span><textarea id="rpAddr" rows="2" style="width:100%">' + esc(state.address || state.addressFound || '') + '</textarea></label>' +
      (!state.address && !state.addressFound ? '<p class="muted small" id="rpAddrNote">Looking up the address…</p>' : '') +
      '<label class="f"><span>Prepared for (optional)</span><input id="rpFor" type="text" value="' + esc(getPref('reportFor') || '') + '"></label>' +
      '<label class="f"><span>Notes (optional)</span><textarea id="rpNotes" rows="3" style="width:100%" placeholder="For example access, roof condition, questions for the installer"></textarea></label>' +
      '<label class="f" style="display:flex;gap:10px;align-items:center"><input type="checkbox" id="rpSat" checked style="width:auto"><span style="margin:0">The roof from above' + (gm && gm.native ? ' (satellite picture)' : ' (plan drawing)') + '</span></label>' +
      (groups.length ? '<label class="f" style="display:flex;gap:10px;align-items:center"><input type="checkbox" id="rpPhoto" checked style="width:auto"><span style="margin:0">The design on your roof photo</span></label>' : '') +
      '<button class="btn primary block" id="rpMake" style="margin-top:12px">Create the PDF</button>' +
      '<div id="rpResult" style="margin-top:12px"></div>';
    $('overlay').scrollTop = 0;
    on('rpClose', 'click', function () { $('overlay').hidden = true; });
    on('rpMake', 'click', makeReport);
    if (!state.address && !state.addressFound && state.pick) {
      nativeCall('reverseGeocode', JSON.stringify({ lat: state.pick.lat, lng: state.pick.lng })).then(function (json) {
        var r = JSON.parse(json);
        state.addressFound = r.label;
        if ($('rpAddr') && !$('rpAddr').value) $('rpAddr').value = r.label;
        if ($('rpAddrNote')) $('rpAddrNote').remove();
      }).catch(function () { if ($('rpAddrNote')) $('rpAddrNote').textContent = 'No address found here: type it in.'; });
    }
  }

  function makeReport() {
    var btn = $('rpMake'), out = $('rpResult');
    var address = ($('rpAddr').value || '').trim(), who = ($('rpFor').value || '').trim(), notes = ($('rpNotes').value || '').trim();
    var wantSat = $('rpSat') && $('rpSat').checked, wantPhoto = $('rpPhoto') && $('rpPhoto').checked;
    if (address) state.address = address;
    setPref('reportFor', who);
    btn.disabled = true;
    btn.textContent = 'Creating the PDF…';
    out.innerHTML = '';
    var d = buildReportData(address, who, notes);
    var picFromAbove = wantSat && gm && gm.native ? mapPicture() : Promise.resolve(null);
    picFromAbove.catch(function () { return null; }).then(function (sat) {
      d.sat = sat;
      if (!wantSat) d.plan = null;
      if (wantPhoto) {
        var g = photoGroups()[0];
        if (g) { var c = window.RoofPhoto.renderDesign(g, 1400); d.photo = { url: c.toDataURL('image/jpeg', 0.86), w: c.width, h: c.height }; }
      }
      var res = window.SolarReport.build(d);
      var name = reportFileName(address);
      return savePdfFile(name, res.base64).then(function (uri) {
        btn.disabled = false;
        btn.textContent = 'Create the PDF again';
        out.innerHTML = '<div class="notice" style="margin:0">Saved in Downloads/My Solar Project as <b>' + esc(name) + '</b> (' + plural(res.pages, 'page') + ').</div>' +
          (uri ? '<div class="row" style="margin-top:8px"><button class="btn primary grow" id="rpOpen">Open</button><button class="btn grow" id="rpShare">Share</button></div>' : '');
        on('rpOpen', 'click', function () { try { native.openFile(uri); } catch (e) { /* ignore */ } });
        on('rpShare', 'click', function () { try { native.shareFile(uri); } catch (e) { /* ignore */ } });
      });
    }).catch(function (e) {
      btn.disabled = false;
      btn.textContent = 'Create the PDF';
      out.innerHTML = '<div class="notice warn" style="margin:0">The PDF could not be made: ' + esc(e.message || e) + '</div>';
    });
  }

  function reportFileName(address) {
    var first = (address || '').split(',')[0].replace(/[^A-Za-z0-9 ._-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
    var dt = new Date(), day = dt.getFullYear() + '-' + ('0' + (dt.getMonth() + 1)).slice(-2) + '-' + ('0' + dt.getDate()).slice(-2);
    return 'Solar report ' + (first ? first + ' ' : '') + day + '.pdf';
  }

  function savePdfFile(name, base64) {
    if (native && typeof native.savePdf === 'function') return nativeCall('savePdf', JSON.stringify({ name: name, data: base64 }));
    // in a browser: download it
    var a = document.createElement('a');
    a.href = 'data:application/pdf;base64,' + base64;
    a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    return Promise.resolve(null);
  }

  /* The zones and panels from above as a JPEG from the built-in map, cropped round the roof. */
  function mapPicture() {
    var pts = [];
    state.faces.forEach(function (f) { f.points.forEach(function (p) { pts.push(p); }); });
    if (!pts.length) return Promise.resolve(null);
    var wx = function (lng) { return (lng + 180) / 360; };
    var wy = function (lat) { var sn = Math.sin(lat * Math.PI / 180); return 0.5 - Math.log((1 + sn) / (1 - sn)) / (4 * Math.PI); };
    var xs = pts.map(function (p) { return wx(p.lng); }), ys = pts.map(function (p) { return wy(p.lat); });
    var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs), y0 = Math.min.apply(null, ys), y1 = Math.max.apply(null, ys);
    var Wd = window.innerWidth, Hd = window.innerHeight;
    var z = Math.log(Math.min(Wd * 0.7 / ((x1 - x0) * 256 || 1e-9), Hd * 0.5 / ((y1 - y0) * 256 || 1e-9))) / Math.LN2;
    z = Math.max(16, Math.min(maxImageryZoom || 21, 21, z));
    var cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    var lat = 180 / Math.PI * Math.atan(Math.sinh(Math.PI * (1 - 2 * cy))), lng = cx * 360 - 180;
    return nativeCall('mapSnapshot', JSON.stringify({ lat: lat, lng: lng, zoom: z })).then(function (json) {
      var r = JSON.parse(json);
      return new Promise(function (resolve, reject) {
        var im = new Image();
        im.onload = function () {
          var k = r.width / Wd, scale = 256 * Math.pow(2, z) * k;   // image pixels per world unit
          var bx0 = r.width / 2 + (x0 - cx) * scale, bx1 = r.width / 2 + (x1 - cx) * scale;
          var by0 = r.height / 2 + (y0 - cy) * scale, by1 = r.height / 2 + (y1 - cy) * scale;
          var bw = (bx1 - bx0) * 1.5 + 40 * k, bh = (by1 - by0) * 1.5 + 40 * k;
          if (bw / bh < 4 / 3) bw = bh * 4 / 3; else bh = bw * 3 / 4;
          bw = Math.min(bw, r.width); bh = Math.min(bh, r.height);
          var sx = Math.max(0, Math.min(r.width - bw, (bx0 + bx1) / 2 - bw / 2)), sy = Math.max(0, Math.min(r.height - bh, (by0 + by1) / 2 - bh / 2));
          var c = document.createElement('canvas'), ow = Math.min(1200, Math.round(bw));
          c.width = ow; c.height = Math.round(ow * bh / bw);
          c.getContext('2d').drawImage(im, sx, sy, bw, bh, 0, 0, c.width, c.height);
          resolve({ url: c.toDataURL('image/jpeg', 0.86), w: c.width, h: c.height });
        };
        im.onerror = function () { reject(new Error('map picture')); };
        im.src = 'data:image/jpeg;base64,' + r.data;
      });
    });
  }

  function buildReportData(address, who, notes) {
    var R = state.reportData, fin = R.fin, s = settings;
    var dt = new Date();
    var list = panelList().list, chosen = {};
    list.slice(0, R.n).forEach(function (it) { (chosen[it.face.index] = chosen[it.face.index] || {})[it.index] = true; });
    // plan drawing in metres, north up
    var all = [];
    state.faces.forEach(function (f) { all = all.concat(f.points); });
    var c = S.centroidLL(all), pr = S.projection(c.lat, c.lng);
    var xy = function (p) { var q = pr.toXY(p); return [q.x, q.y]; };
    var plan = { zones: state.faces.map(function (f, i) {
      return { pts: f.points.map(xy), panels: (f.layout ? f.layout.panels : []).map(function (pn, j) {
        return { pts: pn.corners.map(xy), chosen: !!(chosen[i] && chosen[i][j]) };
      }) };
    }) };
    var zones = R.faceRows.map(function (r) {
      return { name: 'Zone ' + (r.f.index + 1), dir: S.compassName(r.f.azimuth) + ' (' + Math.round(r.f.azimuth) + '°)', pitch: r.f.pitch,
        used: r.count, fit: r.total, perKwp: r.perKwp, kwh: r.kwh, colour: r.f.colour,
        obstacles: (r.f.face.obstacles || []).length };
    });
    var bat;
    if (s.batteryKwh > 0) {
      var b = S.batteryFigures(R.gen, R.kwp, R.mo, s.batteryKwh);
      bat = 'A ' + fmt(s.batteryKwh, 1) + ' kWh battery is included in these figures. It costs about ' + money(b.cost) +
        ' installed and adds about ' + money(b.yearlySaving) + ' a year to the saving' + (b.payback ? ', paying for itself in about ' + fmt(b.payback, 1) + ' years' : ', not paying for itself within ' + s.years + ' years on its own') +
        '. Solar used at home rises from ' + fmt(b.selfUseBefore * 100) + '% to ' + fmt(b.selfUseAfter * 100) + '% of the output.' +
        (b.night && b.night.on ? ' It is also filled from the grid at the night rate (about ' + fmt(b.night.kwh) + ' kWh a year), saving about ' + money(b.night.saving) + ' a year.' : '');
    } else {
      var o = batteryMemo.value;
      bat = 'No battery is included in these figures.' + (o && o.home ? ' Suggested sizes for this roof: ' + fmt(o.home.kwh, 1) + ' kWh for the house alone (about ' + money(o.home.cost) + ')' +
        (o.car ? ', ' + fmt(o.car.kwh, 1) + ' kWh with the car (' + money(o.car.cost) + ')' : '') +
        (o.max ? ', and at most ' + fmt(o.max.kwh, 1) + ' kWh, the most the panels can fill on a sunny day' : '') + '.' : '');
    }
    var usage = [['Figures', advancedLevel() ? 'Advanced: your own energy use, tariff and costs' : 'Standard: a typical UK home and typical prices' + (s.car ? ', with your electric car' : '')]];
    usage.push(['Home', fmt(fin.houseUse) + ' kWh a year']);
    usage.push(['Car charging', s.car ? fmt(fin.carUse) + ' kWh a year · ' + fmt(s.carKwh, 1) + ' kWh x ' + s.carCharges + ' a week, ' + hhmm(s.carStart) + ' to ' + hhmm(s.carEnd) + (s.carSolar ? ', follows spare solar' : '') : 'none']);
    if (fin.car) usage.push(['Car charging comes from', fmt(fin.car.solar / fin.car.total * 100) + '% solar, ' + fmt(fin.car.battery / fin.car.total * 100) + '% battery, ' + fmt((fin.car.gridDay + fin.car.gridNight) / fin.car.total * 100) + '% grid']);
    usage.push(['Heat pump', s.heatPump ? fmt(fin.heatPumpUse) + ' kWh a year' : 'none']);
    usage.push(['Tariff', s.offPeak ? s.importPrice + 'p day, ' + s.offPeakPrice + 'p night ' + hhmm(s.offPeakStart) + ' to ' + hhmm(s.offPeakEnd) : s.importPrice + 'p all day']);
    usage.push(['Export payment', s.exportPrice + 'p per kWh']);
    var method = [
      'Output: ' + (R.method === 'Google Solar API' ? 'Google Solar API, measured from 3D imagery' : R.method === 'PVGIS (EU)' ? 'PVGIS, from the EU Joint Research Centre\'s weather records' : 'the app\'s own sun model with UK weather') +
        ', with ' + s.systemLoss + '% system losses, for each roof zone\'s direction and pitch.',
      'Panels: ' + s.panelWatts + ' W, ' + s.panelLength + ' x ' + s.panelWidth + ' m, laid in rows parallel to the gutter, ' + Math.round(s.setback * 100) + ' cm from the roof edges and ' + Math.round(s.obstacleGap * 100) + ' cm from marked obstacles.',
      'Self-use: a half-hourly model of sunny, average and dull days in each month, with your use, any car charging, heat pump and tariff.',
      'Money: panels £' + fmt(s.fixedCost) + ' plus £' + fmt(s.costPerKwp) + ' per kWp installed; inverter £' + fmt(s.inverterCost) + ' plus £' + fmt(s.inverterPerKwp) + ' per kWp; electricity prices rising ' + s.priceRise + '% a year; panels losing ' + s.degradation + '% a year; a new inverter in year 12' +
        (s.batteryKwh > 0 ? ' and a new battery after ' + s.batteryLife + ' years' : '') + '.'
    ];
    if (state.google && state.google.imageryDate) method.push('Google imagery: ' + (state.google.imageryQuality || '') + ', ' + state.google.imageryDate + '.');
    return {
      address: address, preparedFor: who, notes: notes,
      date: dt.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }),
      n: R.n, kwp: R.kwp, panelWatts: s.panelWatts, gen: fin.generation, savingYear1: fin.savingYear1, payback: fin.payback,
      net: fin.net, years: s.years, co2Kg: fin.generation * R.co2Factor,
      pvCost: fin.pvCost, inverterCost: fin.inverterCost, batteryCost: fin.batteryCost, batteryKwh: s.batteryKwh, cost: fin.cost,
      billBefore: fin.billBefore, billAfter: fin.billAfter, exportIncome: fin.exportIncome,
      selfUseShare: fin.selfUseShare, coverShare: fin.coverShare,
      zones: zones, monthlyGen: fin.monthly.map(function (m) { return m.gen; }), monthlyUse: fin.monthly.map(function (m) { return m.use; }),
      batteryText: bat, usage: usage, method: method, plan: plan, sat: null, photo: null
    };
  }

  /* ------------------------------------------------------------------ starting a zone on a photo */

  function chooseAnother() {
    sheet('<h2>Add another zone</h2>' +
      '<p class="muted small">Draw the next roof slope on the satellite map, or outline it on a photo first.</p>' +
      '<div class="row"><button class="btn grow" id="anMap">' + ico('map') + 'On the map</button><button class="btn primary grow" id="anPhoto">' + ico('photo') + 'On a photo</button></div>' +
      '<button class="btn ghost block" id="anBack" style="margin-top:8px">Back</button>');
    on('anMap', 'click', startTrace);
    on('anPhoto', 'click', startFromPhoto);
    on('anBack', 'click', function () { if (state.faces[state.editing]) zoneScreen(); else backToResults(); });
  }

  function backFromPhotoStart() {
    if (state.faces[state.editing]) zoneScreen();
    else if (state.faces.length) backToResults();
    else if (state.pick) pick(state.pick, state.pick.label);
  }

  function startFromPhoto() {
    if (!window.RoofPhoto) return;
    if (!state.source) state.source = 'manual';
    window.RoofPhoto.open({ newZone: true, toast: toast, onZone: startMapMatch, onClose: backFromPhotoStart });
  }

  /* The slope outlined on the photo, now found on the map corner by corner. */
  function startMapMatch(draft) {
    state.photoDraft = draft;
    state.drawTarget = 'match';
    state.mode = 'drawing';
    state.drawPts = [];
    if (!state.faces.length) lookUpMaxZoom(state.pick || crossPoint());
    clearLayer('pick');
    if (state.pick) map.setCenter(ll(state.pick));
    if (map.getZoom() < 20) map.setZoom(Math.max(20, Math.min(maxImageryZoom, 21)));
    renderDrawSheet();
  }

  function renderMatchSheet() {
    var d = state.photoDraft, n = state.drawPts.length, total = d.outline.length;
    var what = n < 2 ? 'an end of the <span style="color:#4DD4FF">gutter</span>' : 'the next corner';
    sheet(
      '<div class="row"><h2 class="grow" style="margin:0">Find it on the map</h2><span class="muted small">' + Math.min(n + 1, total) + ' of ' + total + '</span></div>' +
      '<div class="row" style="gap:12px;align-items:center;margin:8px 0">' +
      '<canvas id="matchThumb" style="width:132px;height:96px;border-radius:10px;flex:none;background:#000"></canvas>' +
      '<p class="small grow" style="margin:0">Tap <b>corner ' + (n + 1) + '</b>, ' + what + ', shown on your photo, on the map. Press and hold for a magnifier.</p></div>' +
      '<div class="row">' +
      '<button class="btn" id="undo"' + (n ? '' : ' disabled') + '>' + ico('undo') + 'Undo</button>' +
      '<button class="btn ghost grow" id="cancel">Cancel</button>' +
      (n >= 4 && n < total ? '<button class="btn grow" id="fillRest">Place the rest from the photo</button>' : '') +
      '</div>' +
      '<p class="muted small" style="margin-top:8px">Pinch to zoom in close. Once 4 corners are on the map, the app can place any others from the photo.</p>');

    on('undo', 'click', function () { state.drawPts.pop(); redrawDraft(); renderDrawSheet(); });
    on('cancel', 'click', cancelDraw);
    on('fillRest', 'click', fillRestFromPhoto);
    drawMatchThumb($('matchThumb'), d, n);
    updateRubber();
  }

  /* A crop of the photo round the outlined slope, the corner to find highlighted. */
  function drawMatchThumb(cv, d, next) {
    if (!cv || !d.canvas) return;
    var dpr = window.devicePixelRatio || 1, W = 132, H = 96;
    cv.width = W * dpr; cv.height = H * dpr;
    var g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    var xs = d.outline.map(function (q) { return q.x; }), ys = d.outline.map(function (q) { return q.y; });
    var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs), y0 = Math.min.apply(null, ys), y1 = Math.max.apply(null, ys);
    var pad = Math.max(x1 - x0, y1 - y0) * 0.15 + 20;
    x0 -= pad; x1 += pad; y0 -= pad; y1 += pad;
    var k = Math.min(W / (x1 - x0), H / (y1 - y0)), ox = (W - (x1 - x0) * k) / 2 - x0 * k, oy = (H - (y1 - y0) * k) / 2 - y0 * k;
    g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
    g.drawImage(d.canvas, ox, oy, d.canvas.width * k, d.canvas.height * k);
    g.beginPath();
    d.outline.forEach(function (q, i) { var x = ox + q.x * k, y = oy + q.y * k; if (i) g.lineTo(x, y); else g.moveTo(x, y); });
    g.closePath(); g.lineWidth = 1.5; g.strokeStyle = 'rgba(255,255,255,0.9)'; g.stroke();
    d.outline.forEach(function (q, i) {
      var x = ox + q.x * k, y = oy + q.y * k, on = i === next, done = i < next;
      g.beginPath(); g.arc(x, y, on ? 7 : 4, 0, 2 * Math.PI);
      g.fillStyle = on ? '#FFB020' : done ? '#43D17A' : 'rgba(255,255,255,0.7)'; g.fill();
      if (on) { g.lineWidth = 2; g.strokeStyle = '#FFFFFF'; g.stroke(); }
    });
  }

  /* With 4 or more corners on the map, the photo places the others. */
  function fillRestFromPhoto() {
    var d = state.photoDraft, pts = state.drawPts, n = pts.length;
    if (n < 4) return;
    var c = S.centroidLL(pts), pr = S.projection(c.lat, c.lng);
    var fit = S.homography(d.outline.slice(0, n), pts.map(pr.toXY));
    if (!fit) { toast('Those corners do not line up; check them on the map'); return; }
    for (var i = n; i < d.outline.length; i++) pts.push(pr.toLL(S.applyH(fit.H, d.outline[i])));
    finishMatch();
  }

  function finishMatch() {
    var d = state.photoDraft, pts = state.drawPts.slice();
    clearLayer('draw');
    state.drawPts = [];
    state.drawTarget = 'face';
    state.photoDraft = null;
    var others = state.faces.filter(function (g) { return !g.auto; }).map(function (g) { return g.points; });
    var f = prepFace({ points: pts, pitch: 35, azimuth: Math.round(S.facingFromDrawing(pts, others, 'gutter')), auto: false });
    state.faces.push(f);
    state.editing = state.faces.length - 1;
    state.mode = 'face';
    state.step = 'gutter';
    var linked = window.RoofPhoto.attach(f, d);
    relayoutAll();
    zoneScreen();
    setTimeout(fitRoof, 280);
    if (!linked) { toast('The zone is on the map, but its corners did not line up with the photo'); return; }
    // show the result on the photo straight away
    var idx = state.editing;
    window.RoofPhoto.open({
      face: f, index: idx, settings: settings, toast: toast,
      relayout: function () { relayoutAll(); },
      straighten: function () { return straightenZone(f); },
      unstraighten: function () { unstraightenZone(f); },
      onClose: function () { if (state.faces[idx] === f) { state.editing = idx; zoneScreen(); } }
    });
  }

  function finishFace() {
    var pts = state.drawPts.slice();
    clearLayer('draw');
    state.drawPts = [];
    var others = state.faces.filter(function (g) { return !g.auto; }).map(function (g) { return g.points; });
    var f = prepFace({ points: pts, pitch: 35, azimuth: Math.round(S.facingFromDrawing(pts, others, 'ridge')), auto: false });
    state.faces.push(f);
    state.editing = state.faces.length - 1;
    state.mode = 'face';
    state.step = 'gutter';
    relayoutAll();
    zoneScreen();
    setTimeout(fitRoof, 280);
    // A zone sharing a ridge or hip with this one now knows which way it faces too (unless set by hand).
    state.faces.forEach(function (g) {
      if (g === f || g.auto || g.dirSet) return;
      var oth = state.faces.filter(function (h) { return h !== g && !h.auto; }).map(function (h) { return h.points; });
      var az = Math.round(S.facingFromDrawing(g.points, oth, g.photo ? 'gutter' : 'ridge'));
      if (Math.abs(((az - g.azimuth + 540) % 360) - 180) > 1) { g.azimuth = az; relayoutAll(); }
    });
  }

  var DIRS = [['N', 0], ['NE', 45], ['E', 90], ['SE', 135], ['S', 180], ['SW', 225], ['W', 270], ['NW', 315]];
  var PITCHES = [['Flat', 0], ['Low', 25], ['Typical', 35], ['Steep', 45]];
  /* Which way the slope faces: a compass with the arrow, the angle and the eight directions (the arrow's one highlighted). */
  function directionCard(f) {
    var near = S.compassShort(f.azimuth);
    return '<div class="card dircard">' +
      '<div class="row" style="gap:12px;padding:10px 0 8px">' + compassDial(f.azimuth) +
      '<div class="grow"><b id="dirText">Slopes down to ' + Math.round(f.azimuth) + '° · ' + S.compassName(f.azimuth).toLowerCase() + '</b>' +
      '<div class="muted small">' + (f.auto ? 'Measured by Google from 3D imagery.' : 'The gutter is the <b class="gut">blue edge</b> on the map. Wrong edge? Tap the right one and the arrow turns to point down across it.') + '</div></div></div>' +
      '<div class="chips" style="padding-bottom:10px">' + DIRS.map(function (d) {
        return '<button class="chip' + (d[0] === near ? ' on' : '') + '" data-az="' + d[1] + '">' + d[0] + '</button>';
      }).join('') + '</div></div>';
  }
  /* Direction buttons and pitch buttons of a slope. */
  function bindSlope(f) {
    Array.prototype.forEach.call(document.querySelectorAll('[data-az]'), function (b) {
      b.addEventListener('click', function () {
        var chosen = +b.getAttribute('data-az');
        // Drawn zones: use the roof's real bearing, square to the ridge/gutter edge nearest this direction.
        f.azimuth = Math.round(f.auto ? chosen : S.edgeAlignedAzimuth(f.points, chosen, 30));
        f.dirSet = true;
        refreshFace();
      });
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-pitch]'), function (b) {
      b.addEventListener('click', function () { f.pitch = +b.getAttribute('data-pitch'); refreshFace(); });
    });
    on('pitch', 'input', function () { $('pitchVal').textContent = $('pitch').value + '°'; });
    on('pitch', 'change', function () { f.pitch = +$('pitch').value; refreshFace(); });
  }
  function pitchControls(f) {
    return '<div class="chips">' + PITCHES.map(function (p) {
        return '<button class="chip' + (Math.abs(f.pitch - p[1]) < 0.5 ? ' on' : '') + '" data-pitch="' + p[1] + '">' + p[0] + ' ' + p[1] + '°</button>';
      }).join('') + '</div>' +
      '<div class="slider-head" style="margin-top:8px"><span class="muted small">Pitch</span><b id="pitchVal">' + f.pitch + '°</b></div>' +
      '<input type="range" id="pitch" min="0" max="60" step="1" value="' + f.pitch + '">' +
      '<p class="muted small">Most UK pitched roofs are 30–45°. Bungalows and extensions are often 15–25°.</p>';
  }

  /* ------------------------------------------------------------------ the steps: 1 corners, 2 gutter, 3 obstacles, 4 EV charger, 5 battery, 6 results */

  function stepHead(k, title, sub) {
    return '<div class="stephead"><span class="num">' + k + '</span><div class="grow"><div class="muted small">Step ' + k + ' of 6</div>' +
      '<h2 style="margin:0">' + title + '</h2></div>' + (sub ? '<span class="muted small">' + sub + '</span>' : '') + '</div>';
  }

  /* Back to whatever the user was doing with a slope: the step, or the zone screen. */
  function zoneScreen() {
    var s = state.step;
    if (s === 'gutter') showGutterStep();
    else if (s === 'obstacles') showObstacleStep();
    else if (s === 'more') showMoreStep();
    else if (s === 'ev') showEvStep();
    else if (s === 'battery') showBatteryStep();
    else showFaceEditor();
  }

  function showGutterStep() {
    var f = state.faces[state.editing];
    if (!f) { showMoreStep(); return; }
    state.step = 'gutter';
    state.mode = 'face';
    drawFaces();
    applySelection();
    sheet(stepHead(2, 'Gutter', 'slope ' + (state.editing + 1)) +
      '<p class="small" style="margin:8px 0">Tap the <b class="gut">gutter</b> on the map: the lower edge of this slope, where the rain runs off. The blue edge is our guess.</p>' +
      directionCard(f) +
      '<h3>How steep is the roof?</h3>' + pitchControls(f) +
      '<div class="row" style="margin-top:12px"><button class="btn grow" id="stAdjust">' + ico('move') + 'Adjust corners</button>' +
      '<button class="btn primary grow" id="stNext">Next: obstacles</button></div>' +
      '<p class="muted small" style="text-align:center;margin-top:10px"><span class="a" id="stRedo">Draw this slope again</span></p>', { keepScroll: true });
    bindSlope(f);
    on('stAdjust', 'click', startAdjust);
    on('stRedo', 'click', redoSlope);
    on('stNext', 'click', function () { showObstacleStep(); zoomForObstacles(); });
  }

  function redoSlope() {
    state.faces.splice(state.editing, 1);
    state.editing = -1;
    state.step = null;
    relayoutAll();
    startTrace();
  }

  function showObstacleStep() {
    var f = state.faces[state.editing];
    if (!f) { showMoreStep(); return; }
    state.step = 'obstacles';
    state.mode = 'face';
    drawFaces();
    applySelection();
    var obs = f.obstacles || [], dots = obs.filter(function (o) { return o.type === 'dot'; }).length, areas = obs.length - dots;
    sheet(stepHead(3, 'Obstacles', 'slope ' + (state.editing + 1)) +
      '<p class="small" style="margin:8px 0">Mark anything the panels must avoid. The panels are hidden so you can see the roof.</p>' +
      '<div class="row"><button class="btn grow" id="obsArea">' + ico('plus') + 'Area</button><button class="btn grow" id="obsDot">' + ico('plus') + 'Dot</button></div>' +
      '<p class="muted small"><b>Area</b>: a roof window, chimney or dormer (tap its corners). <b>Dot</b>: a vent pipe, flue or aerial (tap it).</p>' +
      (f.photo && f.photo.fit ? '<button class="btn block" id="stPhoto">' + ico('photo') + 'Mark them on the roof photo</button>' : '') +
      '<div class="notice" style="margin-top:10px">' + (obs.length
        ? 'Marked: ' + [areas ? plural(areas, 'area') : '', dots ? plural(dots, 'dot') : ''].filter(Boolean).join(' and ') + '. Tap one on the map to remove it.'
        : 'Nothing marked yet. No obstacles? Just tap Next.') + '</div>' +
      '<div class="row" style="margin-top:12px"><button class="btn grow" id="stBack">Back</button><button class="btn primary grow" id="stNext">Next</button></div>', { keepScroll: true });
    on('obsArea', 'click', startObstacleArea);
    on('obsDot', 'click', startObstacleDot);
    on('stPhoto', 'click', function () { openZonePhoto(f); });
    on('stBack', 'click', showGutterStep);
    on('stNext', 'click', function () { showMoreStep(); setTimeout(fitRoof, 260); });
  }

  /* The roof photo of a slope, to see the panels or mark obstacles on it. */
  function openZonePhoto(f) {
    if (!window.RoofPhoto) return;
    var idx = state.faces.indexOf(f);
    window.RoofPhoto.open({
      face: f, index: idx, settings: settings, toast: toast,
      relayout: function () { relayoutAll(); },
      straighten: function () { return straightenZone(f); },
      unstraighten: function () { unstraightenZone(f); },
      onClose: function () { if (state.faces[idx] === f) { state.editing = idx; zoneScreen(); } }
    });
  }

  function showMoreStep() {
    state.step = 'more';
    state.mode = 'guide';
    if (!state.faces[state.editing]) state.editing = state.faces.length - 1;
    var f = state.faces[state.editing];
    drawFaces();
    var total = 0;
    state.faces.forEach(function (g) { total += g.layout ? g.layout.count : 0; });
    sheet(stepHead(3, 'Another slope?') +
      (f ? '<div class="notice" style="margin:8px 0">Slope ' + (state.editing + 1) + ': ' + plural(f.layout ? f.layout.count : 0, 'panel') + ' fit' +
        (state.faces.length > 1 ? ' · ' + plural(total, 'panel') + ' on the whole roof' : '') + '.</div>' : '') +
      '<p class="small">Does another part of the roof face the sun? Add each slope that could take panels.</p>' +
      '<button class="btn block" id="stAnother">' + ico('plus') + 'Add another slope</button>' +
      '<div class="row" style="margin-top:10px"><button class="btn grow" id="stBack">Back</button>' +
      '<button class="btn primary grow" id="stNext">' + (state.setupDone ? ico('chart') + 'See results' : 'Next: EV charger') + '</button></div>');
    on('stAnother', 'click', chooseAnother);
    on('stBack', 'click', function () { if (f) showObstacleStep(); });
    on('stNext', 'click', function () { if (state.setupDone) finishSteps(); else { showEvStep(); setTimeout(fitRoof, 260); } });
  }

  function showEvStep() {
    if (!resultsUnlocked()) { state.afterPay = 'ev'; showPaywall(); return; }
    state.step = 'ev';
    state.mode = 'guide';
    drawFaces();
    sheet(stepHead(4, 'EV charger') +
      '<p class="small" style="margin:8px 0">Do you charge an electric car at home? It changes how much electricity you use, and the best battery size.</p>' +
      evBox() +
      (advancedLevel() ? '<button class="btn block ghost" id="usageBtn">' + ico('bolt') + 'More detail: charging times, heat pump, your use</button>' : '') +
      '<div class="row" style="margin-top:12px"><button class="btn grow" id="stBack">Back</button><button class="btn primary grow" id="stNext">Next: battery</button></div>', { keepScroll: true });
    bindEnergy(showEvStep);
    on('stBack', 'click', showMoreStep);
    on('stNext', 'click', function () { showBatteryStep(); $('sheetBody').scrollTop = 0; setTimeout(fitRoof, 260); });
  }

  function showBatteryStep() {
    state.step = 'battery';
    state.mode = 'guide';
    drawFaces();
    var d = designNow();
    sheet(stepHead(5, 'Battery') +
      '<p class="small" style="margin:8px 0">A battery stores spare solar for the evening' + (settings.car ? ' and the car' : '') +
      '. Pick a size to see what it adds, then include it, or go on without one.</p>' +
      batteryCard(d.gen, d.kwp, d.mo, { noEv: true }).replace('<h3>Battery</h3>', '') +
      '<div class="row" style="margin-top:12px"><button class="btn grow" id="stBack">Back</button><button class="btn primary grow" id="stNext">' + ico('chart') + 'See results</button></div>', { keepScroll: true });
    bindEnergy(showBatteryStep);
    on('stBack', 'click', showEvStep);
    on('stNext', 'click', finishSteps);
  }

  /* The phone's back button during the steps: the step before. */
  function stepBack() {
    var s = state.step;
    if (s === 'gutter') redoSlope();
    else if (s === 'obstacles') showGutterStep();
    else if (s === 'more') showObstacleStep();
    else if (s === 'ev') showMoreStep();
    else if (s === 'battery') showEvStep();
  }

  function finishSteps() {
    state.step = null;
    state.setupDone = true;
    backToResults();
  }

  /* The design as it stands (the recommended number of panels unless the user chose one). */
  function designNow() {
    var pl = panelList(), list = pl.list;
    var n = Math.max(1, Math.min(state.n || recommendedFrom(pl) || list.length, list.length || 1));
    var gen = new Array(12).fill(0);
    list.slice(0, n).forEach(function (it) { addMonthly(gen, primaryMonthly(it)); });
    return { pl: pl, n: n, gen: gen, kwp: n * settings.panelWatts / 1000, mo: modelOpts(pl) };
  }

  function showFaceEditor() {
    var f = state.faces[state.editing];
    if (!f) return;
    state.mode = 'face';
    drawFaces();
    applySelection();
    var factor = faceFactor(f);
    var lay = f.layout;
    var emptyMsg = f.auto
      ? 'No panels here: this zone is too small for a group of ' + settings.minPanels + ', or a better zone already uses the space.'
      : 'No panels fit in this zone with a ' + zoneGap(f) + ' m edge gap. Try a smaller gap below, draw it larger, or change panel size in settings.';
    sheet(
      '<div class="row"><span class="dot" style="background:' + f.colour + '"></span><h2 class="grow" style="margin:0">Zone ' + (state.editing + 1) + '</h2></div>' +
      '<p class="muted small">' + (f.auto ? 'Measured by Google from 3D imagery and squared to the house.' : 'Drawn by you.') + ' Highlighted in white on the map. Each zone has its own direction and pitch.</p>' +
      '<div class="stats">' +
      '<div class="stat sun"><b>' + lay.count + '</b><span>panels fit' + (lay.orientation && lay.count ? ' (' + lay.orientation + ')' : '') + '</span></div>' +
      '<div class="stat"><b>' + fmt(lay.roofArea) + ' m²</b><span>' + (f.auto ? 'usable area' : 'roof area') + '</span></div>' +
      '<div class="stat ' + (factor >= 0.9 ? 'good' : '') + '"><b>' + fmt(factor * 100) + '%</b><span>of ideal sun</span></div>' +
      '</div>' +
      (lay.count === 0 ? '<div class="notice warn">' + emptyMsg + '</div>' : '') +
      directionCard(f) +
      '<button class="btn block" id="adjust" style="margin-top:8px">' + ico('move') + 'Adjust the zone: move, add or delete corners</button>' +
      (advancedLevel() ? orientChoice(f) + layoutChoice(f) : '') +
      obstacleSection(f) +
      '<h3>Roof pitch</h3>' + pitchControls(f) +
      (f.auto ? '' :
        '<h3>Gap from the zone edges</h3>' +
        '<div class="chips">' + [0.2, 0.3, 0.4, 0.5].map(function (g) {
          return '<button class="chip' + (Math.abs(zoneGap(f) - g) < 0.001 ? ' on' : '') + '" data-gap="' + g + '">' + (g * 100) + ' cm</button>';
        }).join('') + '</div>' +
        '<p class="muted small">Space kept clear between the panels and the edges you drew. Many installers keep about 30 cm or more from roof edges; yours will confirm on the survey.</p>') +
      '<div class="row" style="margin-top:12px">' +
      '<button class="btn grow" id="another">' + ico('plus') + 'Add another zone</button>' +
      '<button class="btn primary grow" id="results">' + ico('chart') + 'See results</button>' +
      '</div>' +
      '<button class="btn block danger" id="delFace">' + ico('trash') + 'Remove this zone</button>', { keepScroll: true });

    bindSlope(f);
    Array.prototype.forEach.call(document.querySelectorAll('[data-orient]'), function (b) {
      b.addEventListener('click', function () { f.orient = +b.getAttribute('data-orient'); refreshFace(); });
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-tidy]'), function (b) {
      b.addEventListener('click', function () { f.tidy = +b.getAttribute('data-tidy'); refreshFace(); });
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-gap]'), function (b) {
      b.addEventListener('click', function () { f.setback = +b.getAttribute('data-gap'); refreshFace(); });
    });

    on('another', 'click', chooseAnother);
    on('adjust', 'click', startAdjust);
    on('results', 'click', backToResults);
    on('obsArea', 'click', startObstacleArea);
    on('obsDot', 'click', startObstacleDot);
    on('obsPhoto', 'click', function () { openZonePhoto(f); });
    on('obsClear', 'click', function () { f.obstacles = []; refreshFace(); toast('Obstacles removed'); });
    on('delFace', 'click', function () {
      state.faces.splice(state.editing, 1);
      state.editing = -1;
      state.mode = 'results';
      relayoutAll();
      if (state.faces.length) backToResults();
      else { clearLayer('faces'); startTrace(); }
    });
  }

  /* Panel orientation choices: value, short name, long name. */
  var ORIENTS = [[1, 'Portrait', 'Portrait (upright) only'], [2, 'Landscape', 'Landscape (on its side) only'], [0, 'Mix', 'Mix: best fit']];

  function zoneGap(f) { return f.setback != null ? f.setback : settings.setback; }
  function zoneOrient(f) { return f.orient != null && advancedLevel() ? f.orient : (+settings.orient || 0); }
  function zoneTidy(f) { return f.tidy != null ? f.tidy : settings.tidy; }

  /* Layout options for one zone: its own edge gap and layout style override the settings. */
  function zoneOpts(f, base) {
    var o = Object.assign({}, base || settings, { clip: state.clip });
    if (f.setback != null) o.setback = f.setback;
    if (f.tidy != null && advancedLevel()) o.tidy = f.tidy;
    if (f.orient != null && advancedLevel()) o.orient = f.orient;
    return o;
  }

  /* Portrait, landscape or a mix for this zone, with the panels each one fits. */
  function orientChoice(f) {
    var cur = zoneOrient(f);
    return '<h3>Panel orientation</h3><div class="chips">' + ORIENTS.map(function (o) {
      var n = S.layoutFace(f, zoneOpts(Object.assign({}, f, { orient: o[0] }))).count;
      return '<button class="chip' + (cur === o[0] ? ' on' : '') + '" data-orient="' + o[0] + '">' + o[1] + ' · ' + n + '</button>';
    }).join('') + '</div>' +
      '<p class="muted small">Portrait panels stand upright, landscape panels lie on their side. Mix picks the better one' +
      (f.auto ? '' : ', and with the Most panels layout it can combine rows of both') + '.</p>';
  }

  /* Shows how many panels each layout style fits in this zone, so the choice is easy. */
  function layoutChoice(f) {
    var tidyN = S.layoutFace(f, zoneOpts(Object.assign({}, f, { tidy: 1 }))).count;
    var mostN = S.layoutFace(f, zoneOpts(Object.assign({}, f, { tidy: 0 }))).count;
    if (tidyN === mostN) return '';
    var t = zoneTidy(f) ? 1 : 0;
    return '<h3>Layout</h3><div class="chips">' +
      '<button class="chip' + (t ? ' on' : '') + '" data-tidy="1">Tidy grid · ' + tidyN + ' panels</button>' +
      '<button class="chip' + (!t ? ' on' : '') + '" data-tidy="0">Most panels · ' + mostN + ' panels</button></div>' +
      '<p class="muted small">Tidy grid keeps every panel in the same neat columns; a row can still be longer along the gutter. Most panels makes each row as long as it can be, and can mix portrait and landscape rows.</p>';
  }

  function backToResults() {
    state.editing = -1;
    state.mode = 'results';
    drawFaces();
    state.n = recommendedN();
    showResults({ collapse: true });
    setTimeout(fitRoof, 280);
    fetchPvgisForCurrent();
  }

  function refreshFace() {
    relayoutAll();
    zoneScreen();
  }

  /* ------------------------------------------------------------------ PVGIS (EU Joint Research Centre) */

  function pvgisKey(lat, lng, tilt, az) {
    return lat.toFixed(3) + ',' + lng.toFixed(3) + ',' + Math.round(tilt) + ',' + Math.round(az) + ',' + settings.systemLoss;
  }

  function fetchPvgis(lat, lng, tilt, az) {
    var key = pvgisKey(lat, lng, tilt, az);
    if (state.pvgis[key] || state.pvgisBusy[key]) return;
    state.pvgisBusy[key] = true;
    var aspect = ((Math.round(az) - 180 + 540) % 360) - 180;
    var q = 'PVcalc?lat=' + lat.toFixed(4) + '&lon=' + lng.toFixed(4) + '&peakpower=1&loss=' + settings.systemLoss +
      '&angle=' + Math.round(tilt) + '&aspect=' + aspect + '&outputformat=json';
    httpGet('https://re.jrc.ec.europa.eu/api/v5_3/' + q).then(function (r) {
      if (r.status !== 200) return httpGet('https://re.jrc.ec.europa.eu/api/v5_2/' + q);
      return r;
    }).then(function (r) {
      var out = r.json && r.json.outputs;
      if (r.status === 200 && out && out.totals && out.monthly) {
        state.pvgis[key] = {
          annual: out.totals.fixed.E_y,
          monthly: out.monthly.fixed.map(function (x) { return x.E_m; })
        };
      } else state.pvgis[key] = { error: 'HTTP ' + r.status };
    }).catch(function (e) {
      state.pvgis[key] = { error: e.message };
    }).then(function () {
      delete state.pvgisBusy[key];
      if (state.mode === 'results') showResults({ keepScroll: true, keepCollapsed: true });
    });
  }

  function fetchPvgisForCurrent() {
    facesForModel().forEach(function (f) {
      if (f.face.layout && f.face.layout.count) fetchPvgis(f.lat, f.lng, f.pitch, f.azimuth);
    });
  }

  /* ------------------------------------------------------------------ results model */

  var yieldCache = {};
  function builtInYield(lat, tilt, az) {
    var k = lat.toFixed(2) + '|' + Math.round(tilt) + '|' + Math.round(az) + '|' + settings.systemLoss;
    if (!yieldCache[k]) yieldCache[k] = S.yieldPerKwp(lat, tilt, az, settings.systemLoss);
    return yieldCache[k];
  }

  /* One entry per roof face, with what is needed for yields. */
  function facesForModel() {
    return state.faces.map(function (f, i) {
      var c = S.centroidLL(f.points);
      return { key: 'f' + i, index: i, lat: c.lat, lng: c.lng, pitch: f.pitch, azimuth: f.azimuth, colour: f.colour,
        area: f.layout ? f.layout.roofArea : 0, face: f };
    });
  }

  /*
   * Every panel, best first, with its 12-month AC output under each method.
   * Faces with at least 75% of the ideal sun come first ("good" faces); the recommended
   * size is chosen from those only, so north faces are not recommended by default.
   */
  function panelList() {
    var W = settings.panelWatts / 1000, loss = 1 - settings.systemLoss / 100;
    var faces = facesForModel();
    faces.forEach(function (f) {
      f.builtIn = builtInYield(f.lat, f.pitch, f.azimuth);
      var pv = state.pvgis[pvgisKey(f.lat, f.lng, f.pitch, f.azimuth)];
      f.pvgis = pv && !pv.error ? pv : null;
      f.shape = f.builtIn.monthly.map(function (x) { return f.builtIn.annual > 0 ? x / f.builtIn.annual : 1 / 12; });
      f.factor = f.builtIn.annual / S.bestOrientation(f.lat, settings.systemLoss).annual;
      f.googleAc = f.face.googleDcPerKwp ? f.face.googleDcPerKwp * loss : null;
      f.good = f.factor >= 0.75;
      f.specific = f.googleAc || (f.pvgis ? f.pvgis.annual : f.builtIn.annual);
    });
    var ranked = faces.slice().sort(function (a, b) { return (b.good - a.good) || (b.specific - a.specific); });
    var list = [];
    ranked.forEach(function (f) {
      // within a zone, the panels to drop first come last (see Solar.keepOrder)
      S.keepOrder(f.face.layout).forEach(function (i) {
        list.push({
          face: f, index: i, poly: f.face.panelPolys[i],
          google: f.googleAc ? f.shape.map(function (s) { return s * f.googleAc * W; }) : null,
          builtIn: f.builtIn.monthly.map(function (x) { return x * W; }),
          pvgis: f.pvgis ? f.pvgis.monthly.map(function (x) { return x * W; }) : null
        });
      });
    });
    var good = list.filter(function (it) { return it.face.good; }).length;
    return { faces: faces, list: list, good: good };
  }

  /* Settings plus where the roof is and how its faces share out the day's sun (half-hourly model). */
  var shapeCache = { key: '', shape: null };
  function modelOpts(pl, extra) {
    pl = pl || panelList();
    var planes = [], lat = 51.8, lng = -1.3;
    (pl.faces || []).forEach(function (f) {
      var count = pl.list.filter(function (it) { return it.face === f; }).length;
      if (count) planes.push({ tilt: f.pitch, azimuth: f.azimuth, weight: count });
    });
    if (pl.faces && pl.faces.length) { lat = pl.faces[0].lat; lng = pl.faces[0].lng; }
    var key = lat.toFixed(2) + ',' + lng.toFixed(2) + ':' + planes.map(function (p) {
      return Math.round(p.tilt) + '/' + Math.round(p.azimuth) + '/' + p.weight;
    }).join(';');
    if (shapeCache.key !== key) shapeCache = { key: key, shape: S.solarDayShape(lat, lng, planes) };
    return Object.assign({}, settings, { lat: lat, lng: lng, dayShape: shapeCache.shape }, extra || {});
  }

  function primaryMonthly(item) {
    if (item.google) return item.google;
    if (item.pvgis) return item.pvgis;
    return item.builtIn;
  }

  function recommendedFrom(pl) {
    if (!pl.list.length) return 0;
    var pool = pl.good ? pl.list.slice(0, pl.good) : pl.list;
    var r = S.bestSize(pool.map(primaryMonthly), settings.panelWatts, modelOpts(pl));
    return r.best ? r.best.n : pool.length;
  }

  function recommendedN() { return recommendedFrom(panelList()); }

  function addMonthly(acc, m) { for (var i = 0; i < 12; i++) acc[i] += m[i]; }

  /* ------------------------------------------------------------------ results screen */

  function showResults(opts) {
    var pl = panelList(), list = pl.list;
    if (!list.length) {
      sheet('<h2>No panels fit</h2><div class="notice warn">None of the zones has room for a panel with the current panel size and edge gap.</div>' +
        '<button class="btn primary block" id="another">' + ico('plus') + 'Add another zone</button><button class="btn block ghost" id="newSearch">' + ico('search') + 'New search</button>');
      on('another', 'click', startTraceAnother);
      on('newSearch', 'click', newSearch);
      return;
    }
    if (!resultsUnlocked()) { showPaywall(); return; }
    if (state.afterPay === 'ev') { state.afterPay = null; showEvStep(); return; }
    state.mode = 'results';
    var n = Math.max(1, Math.min(state.n || list.length, list.length));
    state.n = n;
    var chosen = list.slice(0, n);

    // Highlight the chosen panels on the map
    list.forEach(function (it, i) {
      if (!it.poly) return;
      it.poly.setOptions({ fillOpacity: i < n ? 0.9 : 0.15, strokeWeight: i < n ? 0.8 : 0.3 });
    });

    var gen = new Array(12).fill(0), genB = new Array(12).fill(0), genP = new Array(12).fill(0), genG = new Array(12).fill(0);
    var pvAll = true, gAll = true;
    chosen.forEach(function (it) {
      addMonthly(gen, primaryMonthly(it));
      addMonthly(genB, it.builtIn);
      if (it.google) addMonthly(genG, it.google); else gAll = false;
      if (it.pvgis) addMonthly(genP, it.pvgis); else pvAll = false;
    });
    var kwp = n * settings.panelWatts / 1000;
    var mo = modelOpts(pl);
    var fin = S.finance(gen, kwp, mo);
    var best = S.bestSize(list.map(primaryMonthly), settings.panelWatts, mo);
    var recommended = recommendedFrom(pl);
    var co2Factor = state.google && state.google.carbonKgPerMwh ? state.google.carbonKgPerMwh / 1000 : settings.co2PerKwh;

    // Per-face summary for the chosen panels
    var faceRows = pl.faces.map(function (f) {
      var count = 0, kwh = 0;
      chosen.forEach(function (it) { if (it.face === f) { count++; kwh += S.sum(primaryMonthly(it)); } });
      var total = list.filter(function (it) { return it.face === f; }).length;
      return { f: f, count: count, total: total, kwh: kwh, perKwp: count ? kwh / (count * settings.panelWatts / 1000) : 0, factor: f.factor };
    }).sort(function (a, b) { return b.factor - a.factor; });

    var method = gAll ? 'Google Solar API' : (pvAll ? 'PVGIS (EU)' : 'built-in sun model');
    var pvPending = Object.keys(state.pvgisBusy).length > 0;
    var maxN = list.length;

    var rec = placeRecord(wallet());
    var tab = state.rTab || 'panels';
    var TABS = [['panels', 'Panels'], ['money', 'Money'], ['battery', 'Battery'], ['report', 'Report']];
    // Stays at the top while the page scrolls: the three key numbers (tap panels for − / +) and the tabs.
    var head =
      '<div class="rhead"><div class="stats">' +
      '<button class="stat sun tap' + (state.nEdit ? ' on' : '') + '" id="nTile" aria-label="Change the number of panels"><b>' + n + '</b><span>panels · ' + fmt(kwp, 1) + ' kWp</span><i class="edit">' + (state.nEdit ? '✕' : '±') + '</i></button>' +
      '<div class="stat"><b>' + fmt(fin.generation) + '</b><span>kWh a year</span></div>' +
      '<div class="stat good"><b>' + (fin.payback ? fmt(fin.payback, 1) + ' yrs' : 'never') + '</b><span>payback</span></div>' +
      '</div>' +
      (state.nEdit ? '<div class="stepper">' +
        '<button id="nMinus" aria-label="One panel fewer"' + (n <= 1 ? ' disabled' : '') + '>−</button>' +
        '<div class="mid"><b>' + plural(n, 'panel') + '</b><span>' + fmt(kwp, 1) + ' kWp · ' + money(fin.cost) + '</span></div>' +
        '<button id="nPlus" aria-label="One panel more"' + (n >= maxN ? ' disabled' : '') + '>+</button></div>' : '') +
      '<div class="tabs" role="tablist">' + TABS.map(function (t) {
        return '<button role="tab" data-rtab="' + t[0] + '" aria-selected="' + (t[0] === tab) + '"' + (t[0] === tab ? ' class="on"' : '') + '>' + ico(t[0]) + t[1] + '</button>';
      }).join('') + '</div></div>';
    function pane(id, body) { return '<div class="pane" data-pane="' + id + '"' + (id === tab ? '' : ' hidden') + '>' + body + '</div>'; }
    var html = head +
      pane('panels',
      '<div class="seg" style="margin:2px 0 10px"><button id="viewRoof" class="on">' + ico('map') + 'Satellite</button><button id="viewPhoto">' + ico('photo') + 'Photo</button></div>' +
      '<div class="row">' +
      (state.faces.some(function (f) { return f.auto; }) ? '<button class="btn grow" id="alignBtn">Line up with the photo</button>' : '') +
      '<button class="btn grow" id="clipBtn">' + ico('house') + (state.clip ? 'Redraw my house' : 'Only my house') + '</button>' +
      '</div>' +
      (state.clip ? '<p class="muted small">Panels are kept inside your house outline (white dashes). <span class="a" id="clipClear">Use the whole building</span></p>' : '') +
      '<div class="slider-head" style="margin-top:10px"><span class="muted small">Number of panels (max ' + maxN + ')</span><b id="nVal">' + n + '</b></div>' +
      '<input type="range" id="nSlider" min="1" max="' + maxN + '" step="1" value="' + n + '">' +
      suggestionChips(recommended, best.quickest ? best.quickest.n : 0, maxN, n) +
      '<p class="muted small">On the map, panel colour shows sun: yellow best, orange weaker. Faint panels are spare spaces not counted. Tap a zone (on the map or in the list) to change its direction or pitch, or remove it.' +
      (pl.good < list.length ? ' North-facing and other weak faces are left out of the recommended size.' : '') + '</p>' +
      '<h3>' + ico('zone') + 'Zones</h3><div class="card">' +
      faceRows.map(function (r) {
        var pct = Math.round(r.factor * 100);
        var col = pct >= 90 ? 'var(--good)' : pct >= 75 ? 'var(--sun)' : pct >= 60 ? 'var(--warn)' : 'var(--bad)';
        return '<div class="face" data-zone="' + r.f.index + '"><span class="dot" style="background:' + r.f.colour + '"></span>' +
          '<div class="t"><b>' + S.compassName(r.f.azimuth) + ' (' + Math.round(r.f.azimuth) + '°) · ' + fmt(r.f.pitch) + '° pitch</b>' +
          '<span class="muted small">' + (r.total ? r.count + ' of ' + r.total + ' panels · ' + (r.count ? fmt(r.perKwp) + ' kWh/kWp · ' + fmt(r.kwh) + ' kWh' : 'not used') : 'no room for panels · tap to adjust') +
          (r.f.face && r.f.face.obstacles && r.f.face.obstacles.length ? ' · ' + plural(r.f.face.obstacles.length, 'obstacle') : '') + '</span>' +
          '<div class="bar"><i style="width:' + Math.min(100, pct) + '%;background:' + col + '"></i></div></div>' +
          '<div class="pct" style="color:' + col + '">' + pct + '%</div></div>';
      }).join('') + '</div>' +
      '<p class="muted small">% = sunlight this direction and pitch gets compared with the best possible (south, about ' +
      S.bestOrientation(pl.faces[0].lat, settings.systemLoss).tilt + '°) at this location.</p>' +
      '<h3>' + ico('chart') + 'Month by month</h3>' + monthlyChart(fin.monthly) +
      '<div class="row" style="margin-top:16px">' +
      '<button class="btn grow" id="another">' + ico('plus') + 'Add a zone</button>' +
      '<button class="btn grow" id="newSearch">' + ico('search') + 'New search</button>' +
      '</div>') +
      pane('money',
      '<h3>' + ico('money') + 'Costs and savings</h3><div class="card">' +
      line('System cost', money(fin.cost) + '<div class="muted small">panels ' + money(fin.pvCost) + ' + inverter ' + money(fin.inverterCost) +
        (fin.batteryCost ? ' + battery ' + money(fin.batteryCost) : '') + '</div>') +
      line('Saving in year one', money(fin.savingYear1) + '<div class="muted small">bills ' + money(fin.billSaving) + ' + export ' + money(fin.exportIncome) + '</div>') +
      line('Electricity bill', money(fin.billBefore) + ' → ' + money(fin.billAfter) + '<div class="muted small">a year, before export payments</div>') +
      line('Used in your home', fmt(fin.selfUseShare * 100) + '% of output<div class="muted small">covers ' + fmt(fin.coverShare * 100) + '% of your ' + fmt(fin.totalUse) + ' kWh</div>') +
      line('Payback', fin.payback ? fmt(fin.payback, 1) + ' years' : 'not within ' + settings.years + ' years') +
      line(settings.years + '-year gain', '<span style="color:' + (fin.net >= 0 ? 'var(--good)' : 'var(--bad)') + '">' + money(fin.net) + '</span>') +
      line('CO₂ avoided', fmt(fin.generation * co2Factor / 1000, 1) + ' t a year') +
      '</div>' +
      '<p class="muted small">Electricity ' + settings.importPrice + 'p' + (settings.offPeak ? ' (night ' + settings.offPeakPrice + 'p ' + hhmm(settings.offPeakStart) + '–' + hhmm(settings.offPeakEnd) + ')' : '') + ', export ' + settings.exportPrice + 'p, ' +
      money(settings.fixedCost) + ' + ' + money(settings.costPerKwp) + '/kWp, inverter ' + money(settings.inverterCost) + ' + ' + money(settings.inverterPerKwp) + '/kWp (and a new one in year 12), prices rising ' + settings.priceRise + '% a year. ' + (advancedLevel() ? '<span class="a" id="editAssump">Change</span>' : 'Standard figures.') + '</p>' +
      (advancedLevel() ? usageCard(fin) + carCard(fin, gen, kwp, mo) : standardCard(fin) + carCard(fin, gen, kwp, mo)) +
      levelSwitch()) +
      pane('battery', batteryCard(gen, kwp, mo).replace('<h3>Battery</h3>', '')) +
      pane('report',
(freePeriod() ? '<div class="notice" style="margin-bottom:10px">Free until ' + niceDate(FREE_UNTIL) + ', PDF report included.</div>' : '') +
      (!freePeriod() && rec && rec.how === 'free' && !rec.report ? '<div class="notice" style="margin-bottom:10px">Your first result is free. The PDF report for this roof is ' + priceTag('report') + (launchOn() ? ' (launch offer)' : '') + '.</div>' : '') +
      '<div class="card"><div class="repcard">' + '<span class="wi">' + ico('report') + '</span>' +
      '<div class="grow"><b>Your PDF report</b><div class="muted small">The roof and panel layout, yearly and monthly output, costs, savings, payback and battery, with the disclaimer. Ready to share with installers.</div></div></div></div>' +
      '<button class="btn primary block" id="pdfReport" style="margin-top:10px">' + ico('report') + (reportUnlocked() ? 'Create a PDF report' : 'Add the PDF report · ' + priceTag('report')) + '</button>' +
      '<h3>' + ico('sun') + 'Estimates, kWh a year</h3><div class="card">' +
      (state.source === 'google' ? line('Google Solar API<div class="muted small">3D roof scan, includes shading</div>', gAll ? fmt(S.sum(genG)) : '<span class="muted">not for drawn zones</span>') : '') +
      line('PVGIS<div class="muted small">EU Joint Research Centre satellite data</div>', pvAll ? fmt(S.sum(genP)) : (pvPending ? '<span class="muted">loading…</span>' : '<span class="muted">offline</span>')) +
      line('Built-in sun model<div class="muted small">hourly sun path, no shading</div>', fmt(S.sum(genB))) +
      '</div>' +
      '<p class="muted small">Money figures use the ' + method + ' estimate.' +
      (state.google ? ' Google imagery: ' + esc(state.google.imageryQuality || '') + (state.google.imageryDate ? ', ' + state.google.imageryDate : '') + '.' : '') + '</p>' +
      '<p class="muted small" style="margin-top:12px">An estimate to compare roofs, not a quote. An MCS-certified installer survey confirms the roof, wiring and any planning limits.</p>');

    sheet(html, opts);

    // the − / + also work with the sheet lowered, so the panels can be watched changing on the roof
    $('sheet').classList.toggle('stepping', !!state.nEdit);
    on('nTile', 'click', function () { state.nEdit = !state.nEdit; showResults({ keepScroll: true, keepCollapsed: true }); });
    Array.prototype.forEach.call(document.querySelectorAll('[data-rtab]'), function (b) {
      b.addEventListener('click', function () { showTab(b.getAttribute('data-rtab')); });
    });
    on('nMinus', 'click', function () { state.n = Math.max(1, n - 1); showResults({ keepScroll: true, keepCollapsed: true }); });
    on('nPlus', 'click', function () { state.n = Math.min(maxN, n + 1); showResults({ keepScroll: true, keepCollapsed: true }); });
    on('nSlider', 'input', function () { $('nVal').textContent = $('nSlider').value; });
    on('nSlider', 'change', function () { state.n = +$('nSlider').value; showResults({ keepScroll: true }); });
    Array.prototype.forEach.call(document.querySelectorAll('[data-n]'), function (b) {
      b.addEventListener('click', function () { state.n = +b.getAttribute('data-n'); showResults({ keepScroll: true }); });
    });
    on('editAssump', 'click', showSettings);
    bindEnergy(function () { showResults({ keepScroll: true, keepCollapsed: true }); });
    Array.prototype.forEach.call(document.querySelectorAll('#sheet [data-level]'), function (b) {
      b.addEventListener('click', function () { setLevel(b.getAttribute('data-level')); });
    });
    on('viewRoof', 'click', function () { collapseSheet(); setTimeout(fitRoof, 260); });
    state.lastSum = { n: n, kwp: kwp, fin: fin };
    state.reportData = { n: n, kwp: kwp, fin: fin, faceRows: faceRows, method: method, mo: mo, gen: gen, co2Factor: co2Factor };
    on('viewPhoto', 'click', function () { openReportPhoto(state.lastSum); });
    on('pdfReport', 'click', function () { if (reportUnlocked()) showReportForm(); else showReportOffer(); });
    on('alignBtn', 'click', showAlign);
    on('clipBtn', 'click', startClip);
    on('clipClear', 'click', clearClip);
    on('another', 'click', startTraceAnother);
    on('newSearch', 'click', newSearch);
    Array.prototype.forEach.call(document.querySelectorAll('[data-zone]'), function (row) {
      row.addEventListener('click', function () {
        var f = state.faces[+row.getAttribute('data-zone')];
        if (f) onFaceTap(f, null);
      });
    });
  }

  /* The battery, tariff and car controls (results Battery tab and the guided steps); redraw() shows the screen again. */
  function bindEnergy(redraw) {
    on('batAdd', 'click', function () { settings.batteryKwh = +$('batAdd').getAttribute('data-kwh'); saveSettings(); redraw(); toast('Battery included in the figures'); });
    on('usageBtn', 'click', showUsage);
    Array.prototype.forEach.call(document.querySelectorAll('[data-tariff]'), function (b) {
      b.addEventListener('click', function () {
        readTariff();
        settings.offPeak = +b.getAttribute('data-tariff');
        saveSettings(); redraw();
      });
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-gridcharge]'), function (b) {
      b.addEventListener('click', function () {
        readTariff();
        settings.gridCharge = +b.getAttribute('data-gridcharge');
        saveSettings(); redraw();
      });
    });
    on('tariffSave', 'click', function () {
      readTariff(); saveSettings(); redraw(); toast('Figures updated');
    });
    on('carAdd', 'click', showUsage);
    Array.prototype.forEach.call(document.querySelectorAll('[data-bchoice]'), function (b) {
      b.addEventListener('click', function () {
        var c = b.getAttribute('data-bchoice');
        if (c === 'car' && !settings.car) { showUsage(); return; }
        state.batteryChoice = c;
        redraw();
      });
    });
    function evChanged() {
      saveSettings();
      state.batteryChoice = settings.car ? 'car' : (state.batteryChoice === 'car' ? null : state.batteryChoice);
      redraw();
    }
    Array.prototype.forEach.call(document.querySelectorAll('[data-ev]'), function (b) {
      b.addEventListener('click', function () {
        var v = +b.getAttribute('data-ev');
        settings.car = v ? 1 : 0;
        settings.carSolar = v === 2 ? 1 : 0;
        if (v) applyCarBattery(settings.carBatteryCap || 60);
        evChanged();
        toast(v ? 'Car added to the figures' : 'Car taken out of the figures');
      });
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-evcap]'), function (b) {
      b.addEventListener('click', function () { applyCarBattery(+b.getAttribute('data-evcap')); evChanged(); });
    });
    on('evMinus', 'click', function () { applyCarBattery((settings.carBatteryCap || 60) - 5); evChanged(); });
    on('evPlus', 'click', function () { applyCarBattery((settings.carBatteryCap || 60) + 5); evChanged(); });
    function setCustomBattery(v) {
      setPref('batteryCustom', String(v));
      state.batteryChoice = 'custom';
      redraw();
    }
    on('bMinus', 'click', function () { setCustomBattery(batteryStep(+$('bMinus').getAttribute('data-kwh'), -1)); });
    on('bPlus', 'click', function () { setCustomBattery(batteryStep(+$('bPlus').getAttribute('data-kwh'), 1)); });
    on('bSlider', 'input', function () { $('bVal').textContent = fmt(+$('bSlider').value, 1) + ' kWh'; });
    on('bSlider', 'change', function () { setCustomBattery(+$('bSlider').value); });
    on('batRemove', 'click', function () { settings.batteryKwh = 0; saveSettings(); redraw(); toast('Battery removed from the figures'); });
  }

  /* Results tabs switch in place, without working the figures out again. */
  function showTab(id) {
    state.rTab = id;
    Array.prototype.forEach.call(document.querySelectorAll('[data-rtab]'), function (x) {
      var on = x.getAttribute('data-rtab') === id;
      x.classList.toggle('on', on); x.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-pane]'), function (p) { p.hidden = p.getAttribute('data-pane') !== id; });
    $('sheetBody').scrollTop = 0;
    if ($('sheet').classList.contains('collapsed')) { $('sheet').classList.remove('collapsed'); updateGrab(); }
  }

  function suggestionChips(recommended, quickest, maxN, n) {
    var chips = [], seen = {};
    function add(count, label) {
      if (!count || seen[count]) return;
      seen[count] = true;
      chips.push('<button class="chip' + (count === n ? ' on' : '') + '" data-n="' + count + '">' + label + ': ' + count + '</button>');
    }
    add(recommended, 'Recommended');
    add(quickest, 'Quickest payback');
    add(maxN, 'Fill the roof');
    return '<div class="chips">' + chips.join('') + '</div>';
  }

  /* The household's use: home, car, heat pump and tariff, with a button to change them. */
  function usageCard(fin) {
    var carText = settings.car
      ? fmt(fin.carUse) + ' kWh<div class="muted small">' + fmt(settings.carKwh, 1) + ' kWh × ' + plural(settings.carCharges, 'charge') + ' a week, ' +
        hhmm(settings.carStart) + '–' + hhmm(settings.carEnd) + (settings.carSolar ? ', follows spare solar' : '') + '</div>'
      : '<span class="muted">none</span>';
    return '<h3>' + ico('bolt') + 'Your energy use</h3><div class="card">' +
      line('Home', fmt(fin.houseUse) + ' kWh') +
      line('Car charging', carText) +
      line('Heat pump', settings.heatPump ? fmt(fin.heatPumpUse) + ' kWh<div class="muted small">mostly October to April</div>' : '<span class="muted">none</span>') +
      line('Tariff', settings.offPeak
        ? settings.importPrice + 'p day<div class="muted small">' + settings.offPeakPrice + 'p ' + hhmm(settings.offPeakStart) + '–' + hhmm(settings.offPeakEnd) + '</div>'
        : settings.importPrice + 'p all day') +
      line('Total a year', fmt(fin.totalUse) + ' kWh') +
      '</div><button class="btn block ghost" id="usageBtn" style="margin-top:8px">' + ico('bolt') + 'Change your energy use (car, heat pump, night rate)</button>';
  }

  /* Standard or Advanced, right in the results. */
  function levelSwitch() {
    var adv = advancedLevel();
    return '<h3>' + ico('panels') + 'Level of detail</h3><div class="seg" style="margin-bottom:6px"><button data-level="standard"' + (adv ? '' : ' class="on"') + '>Standard</button>' +
      '<button data-level="advanced"' + (adv ? ' class="on"' : '') + '>Advanced</button></div>' +
      '<p class="muted small" style="margin-top:0">' + (adv
        ? 'Advanced: your own energy use, car, heat pump, tariff, costs and panels.'
        : 'Standard: a typical UK home and today\'s typical prices, plus your electric car (set in Battery). Switch to Advanced to enter your own.') + '</p>';
  }

  /* The figures Standard uses, in place of the energy-use and car cards. */
  function standardCard(fin) {
    return '<h3>' + ico('house') + 'Typical UK home</h3><div class="card">' +
      line('Electricity use', fmt(settings.annualUse) + ' kWh a year<div class="muted small">Ofgem typical household</div>') +
      (settings.car ? line('Electric car', fmt(fin.carUse) + ' kWh a year<div class="muted small">' + fmt(settings.carBatteryCap || 60) + ' kWh battery, ' + (settings.carSolar ? 'solar-aware' : 'standard') + ' charger · set in Battery</div>') : '') +
      line('Electricity price', settings.importPrice + 'p per kWh<div class="muted small">Ofgem price cap, all day</div>') +
      line('Export payment', settings.exportPrice + 'p per kWh') +
      line('Panels', settings.panelWatts + ' W each<div class="muted small">' + fmt(settings.panelLength, 2) + ' × ' + fmt(settings.panelWidth, 2) + ' m</div>') +
      '</div><button class="btn block ghost" data-level="advanced" style="margin-top:8px">Use my own figures (Advanced)</button>';
  }

  /* Where the car's charging comes from: the panels directly, the home battery or the grid. */
  function carCard(fin, gen, kwp, mo) {
    var c = fin.car;
    if (!c || !(c.total > 0)) return '';
    var t = c.total, pc = function (x) { return fmt(x / t * 100) + '%'; };
    var parts = [
      ['Solar, directly', c.solar, 'var(--sun)'],
      ['Home battery', c.battery, 'var(--good)'],
      [settings.offPeak ? 'Grid, night rate' : 'Grid, night', settings.offPeak ? c.gridNight : 0, '#4DD4FF'],
      [settings.offPeak ? 'Grid, day rate' : 'Grid', c.gridDay, '#7D879E']
    ].filter(function (p) { return p[1] > 0.5; });
    var html = '<h3>' + ico('car') + 'Where the car\'s charging comes from</h3><div class="card">' +
      '<div class="split">' + parts.map(function (p) { return '<i style="width:' + (p[1] / t * 100) + '%;background:' + p[2] + '"></i>'; }).join('') + '</div>' +
      parts.map(function (p) {
        return line('<span class="dot" style="display:inline-block;background:' + p[2] + ';margin-right:6px;vertical-align:-1px"></span>' + p[0], fmt(p[1]) + ' kWh <span class="muted small">' + pc(p[1]) + '</span>');
      }).join('') + '</div>';
    var notes = [];
    var win = hhmm(settings.carStart) + '–' + hhmm(settings.carEnd);
    var daylight = S.windowSteps(settings.carStart, settings.carEnd).some(function (k) { return k >= 20 && k < 32; });
    if (!daylight) {
      notes.push('The car charges ' + win + ', when the panels make little or nothing, so solar only reaches it through a home battery' +
        (settings.batteryKwh > 0 ? (settings.carFromBattery ? '.' : ', and the battery is set not to charge the car.') : ' (none in the figures yet).'));
    } else if (!settings.carSolar) {
      var alt = S.finance(gen, kwp, Object.assign({}, mo, { carSolar: 1 }));
      if (alt.car && alt.car.solar > c.solar * 1.1) {
        notes.push('A solar-aware charger (it uses only spare solar, then tops up before ' + hhmm(settings.carEnd) + ') would take ' +
          fmt(alt.car.solar / alt.car.total * 100) + '% from the panels instead of ' + pc(c.solar) + ', and save about ' + money(alt.savingYear1 - fin.savingYear1) + ' more a year.');
      }
    }
    if (settings.offPeak && c.gridDay > 0.05 * t) {
      notes.push('Some charging falls outside the night rate (' + hhmm(settings.offPeakStart) + '–' + hhmm(settings.offPeakEnd) + ').');
    }
    if (c.short > 1) {
      notes.push('<b>The window is too short:</b> at ' + fmt(settings.carPower, 1) + ' kW, ' + win + ' cannot put in ' + fmt(settings.carKwh, 1) +
        ' kWh, so about ' + fmt(c.short) + ' kWh a year is missed. Start earlier, finish later or use a faster charger.');
    }
    if (notes.length) html += '<p class="muted small">' + notes.join(' ') + '</p>';
    return html;
  }

  /* Three battery sizes: for the house, for the house and car, and the most the panels can fill. */
  var batteryMemo = { key: '', value: null };
  /* The user's own battery size (kWh, 1 to 40), kept between visits; starts at the size suggested for the house. */
  var customMemo = { key: '', value: null };
  function customBatteryKwh(o) {
    var v = parseFloat(getPref('batteryCustom'));
    if (isFinite(v) && v >= 1) return Math.min(40, v);
    if (settings.batteryKwh >= 1) return Math.min(40, settings.batteryKwh);
    return o && o.home ? o.home.kwh : 5;
  }
  /* Half a kWh at a time up to 10 kWh, then whole kWh. */
  function batteryStep(kwh, dir) {
    var v = dir > 0 ? (kwh < 10 ? Math.floor(kwh * 2 + 1e-9) / 2 + 0.5 : Math.floor(kwh + 1e-9) + 1)
                    : (kwh <= 10 ? Math.ceil(kwh * 2 - 1e-9) / 2 - 0.5 : Math.ceil(kwh - 1e-9) - 1);
    return Math.max(1, Math.min(40, v));
  }

  function batteryCard(gen, kwp, mo, opts) {
    opts = opts || {};
    var key = JSON.stringify([gen.map(function (x) { return Math.round(x); }), kwp, settings, mo.lat, mo.lng, shapeCache.key]);
    if (batteryMemo.key !== key) batteryMemo = { key: key, value: S.batteryOptions(gen, kwp, mo) };
    var o = batteryMemo.value;
    var cKwh = customBatteryKwh(o);
    if (customMemo.key !== key + '|' + cKwh) {
      customMemo = { key: key + '|' + cKwh, value: S.batteryFigures(gen, kwp, Object.assign({}, mo, { batteryKwh: 0 }), cKwh, o.base) };
    }
    var custom = customMemo.value;
    var choice = state.batteryChoice || (o.car ? 'car' : 'home');
    if (choice === 'car' && !o.car) choice = 'home';
    if (choice === 'max' && !o.max) choice = 'home';
    var pct = function (x) { return fmt(x * 100) + '%'; };
    function tile(id, label, b) {
      var on = id === choice;
      if (!b) return '<button class="tile off" data-bchoice="' + id + '"><span>' + label + '</span><b>+</b><em>add your car</em></button>';
      return '<button class="tile' + (on ? ' on' : '') + '" data-bchoice="' + id + '"><span>' + label + '</span><b>' + fmt(b.kwh, 1) + ' kWh</b><em>' + money(b.cost) + '</em>' +
        (id === 'custom' ? '<i class="edit">±</i>' : '') + '</button>';
    }
    var b = choice === 'custom' ? custom : o[choice];
    var why = {
      home: 'Sized for the house alone: filled by spare solar in the day and emptied each evening' + (settings.offPeak && settings.gridCharge !== 0 ? ', or topped up at the night rate' : '') + '.',
      car: 'Sized with the car\'s charging included' + (settings.carFromBattery ? '' : ' (but the battery is set not to charge the car)') + '.',
      max: 'The most these panels can fill: the spare solar on a sunny ' + (o.max ? S.MONTHS[o.max.month] : '') +
        ' day after running the house. A bigger battery would never be filled by the panels.' +
        (o.max && o.max.kwh >= 40 ? ' Shown at 40 kWh, about the largest home batteries; the panels could fill more.' : ''),
      custom: 'Your own size: every figure below is worked out for a ' + fmt(cKwh, 1) + ' kWh battery.' +
        (o.max && cKwh > o.max.kwh + 0.01 && o.max.kwh < 40 ? ' The panels can fill at most about ' + fmt(o.max.kwh, 1) + ' kWh on a sunny day' +
          (settings.offPeak && settings.gridCharge !== 0 ? ', the rest only from the night rate.' : ', so the rest would not be used.') : '') +
        (o.home && Math.abs(cKwh - o.home.kwh) > 0.01 ? ' Suggested for the house: ' + fmt(o.home.kwh, 1) + ' kWh.' : '')
    }[choice];
    var four = advancedLevel() || !!settings.car;
    var html = '<h3>Battery</h3>' + (advancedLevel() ? tariffBox() : opts.noEv ? '' : evBox()) +
      '<div class="tiles' + (four ? ' four' : '') + '">' + tile('home', 'Home use', o.home) + (four ? tile('car', 'Home + car', o.car) : '') + tile('max', 'Max capacity', o.max) + tile('custom', 'Your size', custom) + '</div>' +
      (choice === 'custom' ? '<div class="stepper">' +
        '<button id="bMinus" data-kwh="' + cKwh + '" aria-label="Smaller battery"' + (cKwh <= 1 ? ' disabled' : '') + '>−</button>' +
        '<div class="mid"><b id="bVal">' + fmt(cKwh, 1) + ' kWh</b><span>' + money(custom.cost) + ' installed</span></div>' +
        '<button id="bPlus" data-kwh="' + cKwh + '" aria-label="Bigger battery"' + (cKwh >= 40 ? ' disabled' : '') + '>+</button></div>' +
        '<input type="range" id="bSlider" min="1" max="40" step="0.5" value="' + cKwh + '" aria-label="Battery size">' +
        '<div class="slider-head" style="margin:-4px 0 6px"><span class="muted small">1 kWh</span><span class="muted small">40 kWh</span></div>' : '') +
      '<p class="muted small" style="margin-top:0">' + why + '</p>';
    if (!b) return html;
    if (b.gain < 0) {
      html += '<div class="notice warn" style="margin-bottom:8px">At these prices this battery does not pay for itself within ' + settings.years + ' years' +
        (settings.offPeak || !advancedLevel() ? '' : '; a night-rate tariff makes batteries earn more') + '.</div>';
    }
    html += '<div class="card">' +
      line('Battery cost<div class="muted small">installed with the panels</div>', money(b.cost)) +
      line('Extra saving', money(b.yearlySaving) + ' a year<div class="muted small">' + (b.payback ? 'pays back in ' + fmt(b.payback, 1) + ' years' : 'does not pay back within ' + settings.years + ' years') + '</div>') +
      line('Solar used at home', pct(b.selfUseBefore) + ' → ' + pct(b.selfUseAfter) +
        '<div class="muted small">covers ' + pct(b.coverBefore) + ' → ' + pct(b.coverAfter) + ' of your use</div>') +
      nightLine(b) +
      (b.car ? line('Car charged from it', fmt(b.car.battery) + ' kWh a year<div class="muted small">' + fmt(b.car.battery / b.car.total * 100) + '% of the car\'s charging</div>') : '') +
      line(settings.years + '-year gain from the battery alone<div class="muted small">on top of the panels; includes a new battery after ' + settings.batteryLife + ' years</div>',
        '<span style="color:' + (b.gain >= 0 ? 'var(--good)' : 'var(--bad)') + '">' + money(b.gain) + '</span>') +
      line(settings.years + '-year gain, whole system<div class="muted small">panels and this battery together, as in the PDF when it is included</div>',
        '<span style="color:' + (b.systemNet >= 0 ? 'var(--good)' : 'var(--bad)') + '">' + money(b.systemNet) + '</span>') +
      '</div>';
    var inc = settings.batteryKwh || 0;
    if (inc && Math.abs(inc - b.kwh) < 0.01) {
      html += '<button class="btn block ghost" id="batRemove" style="margin-top:8px">Take the battery out of the figures</button>';
    } else {
      html += '<button class="btn block" id="batAdd" data-kwh="' + b.kwh + '" style="margin-top:8px">' + ico('battery') + 'Include this ' + fmt(b.kwh, 1) + ' kWh battery in the figures</button>' +
        (inc ? '<p class="muted small">The figures above currently include a ' + fmt(inc, 1) + ' kWh battery. <span class="a" id="batRemove">Take it out</span></p>' : '');
    }
    return html;
  }

  /* Standard level: the electric car, if any. Each charge comes from its battery size (a plug-in hybrid is charged
     almost full, an electric car topped up from about 20% to 80%); how often comes from typical UK driving. */
  var EV = { milesYear: 7000, milesPerKwh: 3.5, chargerEff: 0.9, caps: [15, 40, 60, 80, 100] };
  function applyCarBattery(cap) {
    cap = Math.max(5, Math.min(150, Math.round(cap)));
    settings.carBatteryCap = cap;
    var perCharge = cap * (cap < 30 ? 0.9 : 0.6) / EV.chargerEff;
    var weekly = EV.milesYear / 52 / EV.milesPerKwh / EV.chargerEff;
    settings.carKwh = Math.round(perCharge * 10) / 10;
    settings.carCharges = Math.round(Math.min(7, weekly / perCharge) * 10) / 10;
  }
  function evBox() {
    var c = settings.car ? (settings.carSolar ? 2 : 1) : 0, cap = settings.carBatteryCap || 60;
    var html = '<div class="card" style="padding:10px 12px;margin-bottom:10px"><div class="muted small" style="margin-bottom:6px">' + ico('car') + 'Electric car charged at home</div>' +
      '<div class="chips">' + [['No car', 0], ['Standard charger', 1], ['Solar-aware charger', 2]].map(function (x) {
        return '<button class="chip' + (c === x[1] ? ' on' : '') + '" data-ev="' + x[1] + '">' + x[0] + '</button>';
      }).join('') + '</div>';
    if (c) {
      html += '<div class="muted small" style="margin:12px 0 4px">Car battery capacity, kWh</div>' +
        '<div class="stepper sm"><button id="evMinus" aria-label="Smaller car battery"' + (cap <= 5 ? ' disabled' : '') + '>−</button>' +
        '<div class="mid"><b>' + fmt(cap) + ' kWh</b><span>' + (cap < 30 ? 'plug-in hybrid' : 'electric car') + '</span></div>' +
        '<button id="evPlus" aria-label="Bigger car battery"' + (cap >= 150 ? ' disabled' : '') + '>+</button></div>' +
        '<div class="chips">' + EV.caps.map(function (k) {
          return '<button class="chip' + (k === cap ? ' on' : '') + '" data-evcap="' + k + '">' + (k < 30 ? 'Hybrid ' : '') + k + '</button>';
        }).join('') + '</div>' +
        '<p class="muted small" style="margin:8px 0 2px">' + (c === 2 ? 'Uses spare solar first, then' : 'Plugged in from 18:00 and') + ' finished by 07:00. With typical UK driving (about ' + fmt(EV.milesYear) +
        ' miles a year) that is about ' + fmt(settings.carCharges, 1) + ' charges a week of ' + fmt(settings.carKwh) + ' kWh, ' + fmt(settings.carKwh * settings.carCharges * 52) + ' kWh a year. ' +
        'The Home + car battery size includes it.</p>';
    }
    return html + '</div>';
  }

  /* The tariff, chosen right in the battery section: standard single rate or a cheap night rate. */
  function tariffBox() {
    var n = settings.offPeak ? 1 : 0;
    function inp(id, label, value, type) {
      return '<label class="f"><span>' + label + '</span><input id="' + id + '" type="' + type + '"' +
        (type === 'number' ? ' inputmode="decimal" step="0.01"' : ' step="1800"') + ' value="' + value + '"></label>';
    }
    return '<div class="card" style="padding:10px 12px;margin-bottom:10px"><div class="muted small" style="margin-bottom:6px">Your tariff</div>' +
      '<div class="chips"><button class="chip' + (n ? '' : ' on') + '" data-tariff="0">Standard rate</button>' +
      '<button class="chip' + (n ? ' on' : '') + '" data-tariff="1">Cheap night rate</button></div>' +
      '<div class="grid2">' +
      inp('t_day', n ? 'Day rate, p/kWh' : 'Price, p/kWh', settings.importPrice, 'number') +
      (n ? inp('t_night', 'Night rate, p/kWh', settings.offPeakPrice, 'number') +
        inp('t_from', 'Cheap from', hhmm(settings.offPeakStart), 'time') +
        inp('t_until', 'Cheap until', hhmm(settings.offPeakEnd), 'time') : '') +
      '</div>' +
      (n ? '<div class="chips" style="margin-top:4px"><button class="chip' + (settings.gridCharge !== 0 ? ' on' : '') + '" data-gridcharge="1">Charge battery at night</button>' +
        '<button class="chip' + (settings.gridCharge === 0 ? ' on' : '') + '" data-gridcharge="0">Solar only</button></div>' : '') +
      '<button class="btn block" id="tariffSave" style="margin-top:8px">Update the figures</button></div>';
  }

  function readTariff() {
    var d = parseFloat(($('t_day') || {}).value);
    if (isFinite(d) && d > 0) settings.importPrice = d;
    if ($('t_night')) {
      var nr = parseFloat($('t_night').value), a = parseHhmm($('t_from').value), b = parseHhmm($('t_until').value);
      if (isFinite(nr) && nr >= 0) settings.offPeakPrice = nr;
      if (a !== null) settings.offPeakStart = a;
      if (b !== null) settings.offPeakEnd = b;
    }
  }

  /* How much the battery is filled from the grid at night, and what that saves. */
  function nightLine(b) {
    if (!settings.offPeak) {
      return line('Charging from the grid<div class="muted small">on a standard rate it would cost more than it saves</div>', '<span class="muted">solar only</span>');
    }
    var nt = b.night;
    if (!nt) return '';
    if (!nt.on) {
      return line('Charging at night<div class="muted small">switched off: solar only</div>',
        nt.couldSave > 1 ? 'could save ' + money(nt.couldSave) + ' a year' : '<span class="muted">off</span>');
    }
    return line('Filled at night from the grid<div class="muted small">' + fmt(nt.winterKwh) + ' kWh of it November to February</div>',
      fmt(nt.kwh) + ' kWh a year<div class="muted small">saves ' + money(nt.saving) + ' a year</div>');
  }

  function hhmm(h) {
    h = ((+h % 24) + 24) % 24;
    var mins = Math.round(h * 60) % 1440;
    return ('0' + Math.floor(mins / 60)).slice(-2) + ':' + ('0' + (mins % 60)).slice(-2);
  }
  function parseHhmm(v) {
    var m = /^(\d{1,2}):(\d{2})/.exec(v || '');
    return m ? (+m[1] % 24) + (+m[2]) / 60 : null;
  }

  function line(k, v) { return '<div class="line"><span>' + k + '</span><span class="v">' + v + '</span></div>'; }

  function monthlyChart(months) {
    var w = 340, h = 156, left = 30, bottom = 20, top = 16, bw = (w - left) / 12;
    var max = 1;
    months.forEach(function (m) { max = Math.max(max, m.gen, m.use); });
    // a tidy scale: three gridlines at round numbers
    var raw = max / 3, mag = Math.pow(10, Math.floor(Math.log(raw) / Math.LN10)), f = raw / mag;
    var step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * mag, scale = step * 3;
    var base = h - bottom;
    var y = function (v) { return base - (v / scale) * (base - top); };
    function bar(x, yt, bwi, fill, round) {
      var r = Math.min(4, bwi / 2, Math.max(0, base - yt));
      if (base - yt < 0.5) return '';
      return '<path d="M' + x + ',' + base + 'V' + (yt + (round ? r : 0)) + (round ? 'Q' + x + ',' + yt + ' ' + (x + r) + ',' + yt + 'H' + (x + bwi - r) + 'Q' + (x + bwi) + ',' + yt + ' ' + (x + bwi) + ',' + (yt + r) : 'H' + (x + bwi)) +
        'V' + base + 'Z" fill="' + fill + '"/>';
    }
    var out = '<svg class="chart" viewBox="0 0 ' + w + ' ' + h + '" role="img" aria-label="Solar output and your use, month by month">' +
      '<defs><linearGradient id="gSun" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFD25E"/><stop offset="1" stop-color="#F59E0B"/></linearGradient></defs>';
    for (var g = 0; g <= 3; g++) {
      var gy = y(step * g);
      out += '<line x1="' + left + '" x2="' + w + '" y1="' + gy + '" y2="' + gy + '" stroke="rgba(255,255,255,' + (g ? '.08' : '.2') + ')"' + (g ? ' stroke-dasharray="3 4"' : '') + '/>' +
        '<text x="' + (left - 6) + '" y="' + (gy + 3.5) + '" font-size="9" fill="#9AA6BF" text-anchor="end">' + fmt(step * g) + '</text>';
    }
    var best = 0;
    months.forEach(function (m, i) { if (m.gen > months[best].gen) best = i; });
    var pts = [];
    months.forEach(function (m, i) {
      var x = left + i * bw + 4, bwi = bw - 8, cx = x + bwi / 2;
      var exported = m.gen - m.selfUse > m.gen * 0.02;
      out += bar(x, y(m.gen), bwi, 'rgba(255,176,32,.30)', true);
      out += bar(x, y(m.selfUse), bwi, 'url(#gSun)', !exported);
      pts.push([cx, y(m.use)]);
      out += '<text x="' + cx + '" y="' + (h - 5) + '" font-size="9" text-anchor="middle" fill="' + (i === best ? '#FFB020' : '#9AA6BF') + '"' + (i === best ? ' font-weight="700"' : '') + '>' + S.MONTHS[i] + '</text>';
    });
    var bx = left + best * bw + bw / 2;
    out += '<text x="' + bx + '" y="' + (y(months[best].gen) - 5) + '" font-size="9.5" font-weight="700" fill="#FFB020" text-anchor="middle">' + fmt(months[best].gen) + '</text>';
    out += '<polyline points="' + pts.map(function (p) { return p[0].toFixed(1) + ',' + p[1].toFixed(1); }).join(' ') + '" fill="none" stroke="#4DD4FF" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>';
    out += pts.map(function (p) { return '<circle cx="' + p[0].toFixed(1) + '" cy="' + p[1].toFixed(1) + '" r="2.3" fill="#4DD4FF"/>'; }).join('');
    out += '<text x="' + left + '" y="9" font-size="9" fill="#9AA6BF">kWh</text></svg>';
    return out + '<div class="legend"><span><i style="background:linear-gradient(#FFD25E,#F59E0B)"></i>used at home</span>' +
      '<span><i style="background:rgba(255,176,32,.35)"></i>exported</span>' +
      '<span><i class="ln"></i>your use</span></div>';
  }

  /* ------------------------------------------------------------------ welcome and disclaimer */

  var PRIVACY_URL = 'https://github.com/BDS2929/Solar-roof-app/blob/main/PRIVACY.md';

  /* Shown when the app opens until "Don't show this again" is ticked; also from Settings. */
  function wstep(icon, title, text) {
    return '<div class="wstep"><span class="wi">' + ico(icon) + '</span><div><b>' + title + '</b><div class="muted small">' + text + '</div></div></div>';
  }
  function showWelcome() {
    var hidden = getPref('welcomeHide') === '1';
    $('overlay').hidden = false;
    $('overlayBody').innerHTML =
      '<div class="row" style="gap:12px;align-items:center">' + logo(52) + '<div class="grow"><div class="muted small">Welcome to</div><h2 style="margin:2px 0 0">My Solar Project</h2></div></div>' +
      '<p>Find out how many solar panels fit on your roof, what they could produce and what they could save you.</p>' +
      '<div class="card" style="padding:2px 12px">' +
      wstep('search', '1. Find your house', 'Tap it on the map, or search for the address.') +
      wstep('zone', '2. Draw the roof', 'Draw each slope, on the satellite map or on a photo of it.') +
      wstep('sun', '3. See the results', 'Panels, output, savings, payback and battery options, and a PDF report.') +
      '</div>' +
      (freePeriod()
        ? '<div class="notice" style="margin-top:12px"><b>Everything is free until ' + niceDate(FREE_UNTIL) + ', PDF report included.</b> From ' + niceDate(dayAfter(FREE_UNTIL)) +
          ': your first result free, then the results for a roof £1 and the PDF report £1, or £1.60 for both (20% off)' +
          (LAUNCH.off && LAUNCH.ends ? ', with ' + Math.round(LAUNCH.off * 100) + '% off everything until ' + niceDate(LAUNCH.ends) : '') + '.</div>'
        : '<div class="notice" style="margin-top:12px"><b>Your first result is free.</b> After that, the results for a roof are ' + priceTag('result') +
          ' and the PDF report ' + priceTag('report') + ', or ' + priceTag('bundle') + ' for both (20% off).' +
          (launchOn() ? ' <b>' + launchNote() + '</b>' : '') + '</div>') +
      '<h3>Level of detail</h3>' +
      '<div class="seg"><button data-wlevel="standard"' + (advancedLevel() ? '' : ' class="on"') + '>Standard</button><button data-wlevel="advanced"' + (advancedLevel() ? ' class="on"' : '') + '>Advanced</button></div>' +
      '<p class="muted small" id="wLevelText"></p>' +
      '<h3>Disclaimer</h3>' +
      '<div class="notice warn" id="welcomeDisc">' + esc(S.DISCLAIMER) + '</div>' +
      '<label class="f" style="display:flex;gap:10px;align-items:center;margin-top:14px"><input type="checkbox" id="welcomeHide" style="width:auto"' + (hidden ? ' checked' : '') + '>' +
      '<span style="margin:0">Don\'t show this again</span></label>' +
      '<button class="btn primary block" id="welcomeOk">I understand, continue</button>' +
      '<p class="muted small" style="text-align:center;margin-top:10px"><span class="a" id="welcomePrivacy">Privacy policy</span></p>';
    $('overlay').scrollTop = 0;
    on('welcomePrivacy', 'click', function () { openLink(PRIVACY_URL); });
    function levelText() {
      $('wLevelText').textContent = advancedLevel()
        ? 'Advanced: you enter your own energy use, car charging, heat pump, tariff, costs and panel details.'
        : 'Standard: quick, with a typical UK home and typical prices, plus your electric car if you have one. You can switch to Advanced at any time.';
      Array.prototype.forEach.call(document.querySelectorAll('[data-wlevel]'), function (x) { x.classList.toggle('on', x.getAttribute('data-wlevel') === level); });
    }
    levelText();
    Array.prototype.forEach.call(document.querySelectorAll('[data-wlevel]'), function (b) {
      b.addEventListener('click', function () { if (b.getAttribute('data-wlevel') !== level) setLevel(b.getAttribute('data-wlevel')); levelText(); });
    });
    on('welcomeOk', 'click', function () {
      setPref('welcomeHide', $('welcomeHide').checked ? '1' : '0');
      $('overlay').hidden = true;
    });
  }

  /* ------------------------------------------------------------------ results: first one free, then paid */

  /* Full prices in pence: results £1, PDF report £1, both £1.60 (20% off the £2 they cost separately).
     Launch offer: 50% off everything until LAUNCH.ends (a date like '2027-03-31'; '' = no end date set yet).
     UK rules: an introductory price must be genuine, so the full prices must really apply once it ends. */
  var LIST = { result: 100, report: 100, bundle: 160 };
  var LAUNCH = { off: 0.5, ends: '2027-03-30' };
  // Everything free (PDF report included) until this date; the launch offer runs from the day after.
  var FREE_UNTIL = '2027-01-31';
  function today() { return new Date().toISOString().slice(0, 10); }
  // Development builds can preview the paid screens before the free period ends (Settings).
  function freePeriod() {
    if (STORE && !BILLING) return true;
    return !!FREE_UNTIL && today() <= FREE_UNTIL && !(TEST_PURCHASES && getPref('previewPaid') === '1');
  }
  function launchOn() { return !freePeriod() && LAUNCH.off > 0 && (!LAUNCH.ends || today() <= LAUNCH.ends); }
  function niceDate(d) { return new Date(d + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }); }
  function dayAfter(d) { var t = new Date(d + 'T12:00:00'); t.setDate(t.getDate() + 1); return t.toISOString().slice(0, 10); }
  function pence(p) { return p >= 100 ? '£' + (p % 100 ? (p / 100).toFixed(2) : p / 100) : p + 'p'; }
  function priceNow(kind) { return Math.round(LIST[kind] * (launchOn() ? 1 - LAUNCH.off : 1)); }
  /* Price for display: during the launch offer the full price is struck through. */
  function priceTag(kind) {
    return launchOn() ? '<s style="opacity:.6;font-weight:400">' + pence(LIST[kind]) + '</s> ' + pence(priceNow(kind)) : pence(LIST[kind]);
  }
  function launchNote() {
    if (!launchOn()) return '';
    var end = LAUNCH.ends ? niceDate(LAUNCH.ends) : '';
    return 'Launch offer: ' + Math.round(LAUNCH.off * 100) + '% off everything' + (end ? ' until ' + end : '') + '.';
  }
  // Until Google Play Billing is added, every purchase is a test purchase: nothing is charged.
  // The Google Play version takes real payments through Google Play Billing; the GitHub version only test purchases.
  var STORE = (function () { try { return !!(native && native.isStore && native.isStore()); } catch (e) { return false; } })();
  var TEST_PURCHASES = !STORE;
  // Google Play Billing not added yet: until it is, the Play version stays free (never shows a paywall).
  var BILLING = false;

  /* What has been unlocked on this phone: free results left, and each roof paid for. */
  function wallet() {
    var w = null;
    try { w = JSON.parse(getPref('purchases') || 'null'); } catch (e) { w = null; }
    if (!w || typeof w !== 'object') w = { free: 1, places: [] };
    if (!Array.isArray(w.places)) w.places = [];
    if (typeof w.free !== 'number') w.free = 0;
    return w;
  }
  function saveWallet(w) { setPref('purchases', JSON.stringify(w)); }

  /* Where the current design is: Google's building centre, else the middle of the drawn zones. */
  function placeHere() {
    if (state.google && state.google.center) return state.google.center;
    var la = 0, ln = 0, k = 0;
    state.faces.forEach(function (f) { (f.points || []).forEach(function (p) { la += p.lat; ln += p.lng; k++; }); });
    if (k) return { lat: la / k, lng: ln / k };
    return state.pick || null;
  }
  function metresApart(a, b) {
    var q = S.projection(a.lat, a.lng).toXY(b);
    return Math.sqrt(q.x * q.x + q.y * q.y);
  }

  /* The unlocked roof this design belongs to: the one unlocked in this design, or one within 15 m. */
  function placeRecord(w) {
    if (state.paidPlace) {
      var hit = w.places.filter(function (p) { return p.id === state.paidPlace; })[0];
      if (hit) return hit;
    }
    var here = placeHere();
    if (!here) return null;
    var best = null, bd = 15;
    w.places.forEach(function (p) { var d = metresApart(p, here); if (d <= bd) { bd = d; best = p; } });
    if (best) state.paidPlace = best.id;
    return best;
  }

  /* kind: 'free' or 'result' (results), 'bundle' (results + PDF), 'report' (PDF for an unlocked roof). */
  function unlock(kind) {
    var w = wallet(), rec = placeRecord(w);
    if (!rec && kind !== 'report') {
      var here = placeHere() || { lat: 0, lng: 0 };
      rec = { id: 'r' + Date.now().toString(36), lat: +here.lat.toFixed(6), lng: +here.lng.toFixed(6),
        label: state.address || state.addressFound || '', how: kind, report: 0, date: new Date().toISOString().slice(0, 10) };
      w.places.push(rec);
      if (kind === 'free') w.free = Math.max(0, w.free - 1);
    }
    if (rec && (kind === 'bundle' || kind === 'report' || kind === 'promo')) rec.report = 1;
    saveWallet(w);
    if (rec) state.paidPlace = rec.id;
    return rec;
  }

  /* May this roof's results be shown? The free result is used automatically on the first roof. */
  function resultsUnlocked() {
    var w = wallet();
    if (placeRecord(w)) return true;
    // Free period: the roof is unlocked with its report and stays unlocked afterwards.
    if (freePeriod()) { unlock('promo'); return true; }
    if (w.free > 0) { unlock('free'); toast('Your first result is free', 3500); return true; }
    return false;
  }
  function reportUnlocked() { if (freePeriod()) return true; var rec = placeRecord(wallet()); return !!(rec && rec.report); }

  /* Buys one of the products, then carries on. Google Play Billing will plug in here. */
  function buy(kind, then) {
    if (TEST_PURCHASES) {
      unlock(kind);
      toast('Test purchase, no money taken (' + pence(priceNow(kind)) + ')', 3500);
      then();
    }
  }

  function testNotice() {
    return TEST_PURCHASES ? '<div class="notice" style="margin-top:10px">Test version: no money is taken. Real payments come with the Google Play version.</div>' : '';
  }

  /* In place of the results when this roof isn't unlocked yet. */
  function showPaywall() {
    state.mode = 'paywall';
    var n = panelList().list.length;
    sheet(
      '<h2>Your roof is ready</h2>' +
      ((state.address || state.addressFound) ? '<p class="muted small">' + esc(state.address || state.addressFound) + '</p>' : '') +
      '<div class="stats"><div class="stat sun"><b>' + n + '</b><span>panels fit · up to ' + fmt(n * settings.panelWatts / 1000, 1) + ' kWp</span></div></div>' +
      '<p>Unlock the results for this roof: the best number of panels, output a year, savings and payback, battery and car charging, month by month.</p>' +
      (launchOn() ? '<p style="margin:6px 0 8px;color:var(--sun);font-weight:600">' + launchNote() + '</p>' : '') +
      '<button class="btn primary block" data-buy="bundle">Results + PDF report · ' + priceTag('bundle') + ' <span style="font-weight:500">(20% off)</span></button>' +
      '<button class="btn block" data-buy="result" style="margin-top:8px">Results only · ' + priceTag('result') + '</button>' +
      testNotice() +
      '<p class="muted small">Pay once per roof, then change the design as often as you like.</p>' +
      '<div class="row" style="margin-top:8px"><button class="btn grow" id="another">' + ico('plus') + 'Add a zone</button><button class="btn grow" id="newSearch">' + ico('search') + 'New search</button></div>'
    );
    Array.prototype.forEach.call(document.querySelectorAll('[data-buy]'), function (b) {
      b.addEventListener('click', function () { buy(b.getAttribute('data-buy'), function () { showResults(); }); });
    });
    on('another', 'click', startTraceAnother);
    on('newSearch', 'click', newSearch);
  }

  /* The PDF report for a roof unlocked without it. */
  function showReportOffer() {
    $('overlay').hidden = false;
    $('overlayBody').innerHTML =
      '<div class="row"><h2 class="grow">PDF report</h2><button class="btn" id="roClose">Close</button></div>' +
      '<p>A two-page PDF of this design to keep or send to installers: the key figures, the roof from above and on your photo, each zone, month-by-month output, money, battery and the assumptions.</p>' +
      (launchOn() ? '<p style="margin:6px 0 8px;color:var(--sun);font-weight:600">' + launchNote() + '</p>' : '') +
      '<button class="btn primary block" id="roBuy">Add the PDF report · ' + priceTag('report') + '</button>' +
      testNotice();
    $('overlay').scrollTop = 0;
    on('roClose', 'click', function () { $('overlay').hidden = true; });
    on('roBuy', 'click', function () {
      buy('report', function () { showResults({ keepScroll: true }); showReportForm(); });
    });
  }

  function purchasesSummary() {
    var w = wallet(), withPdf = w.places.filter(function (p) { return p.report; }).length;
    return '<h3>Results and reports</h3>' +
      '<p class="muted small">Free results left: ' + w.free + '. Roofs unlocked: ' + w.places.length + (w.places.length ? ' (' + withPdf + ' with the PDF report)' : '') + '.' +
      (TEST_PURCHASES ? ' Test version: purchases are free.' : '') + '</p>' +
      (TEST_PURCHASES ? '<button class="btn block ghost" id="setResetBuy">Reset test purchases and the free result</button>' +
        (FREE_UNTIL && today() <= FREE_UNTIL ? '<label class="f" style="display:flex;gap:10px;align-items:center"><input type="checkbox" id="setPreviewPaid" style="width:auto"' +
          (getPref('previewPaid') === '1' ? ' checked' : '') + '><span style="margin:0">Preview the paid version (as after ' + niceDate(FREE_UNTIL) + ')</span></label>' : '') : '');
  }

  function newSearch() {
    resetAnalysis();
    state.mode = 'idle';
    hideSheet();
    $('q').value = '';
    toast('Search an address or tap a house');
  }

  /* ------------------------------------------------------------------ settings */

  var FIELDS = [
    ['Battery', [
      ['batteryKwh', 'Battery size (kWh, 0 = none)', 0.5]
    ]],
    ['Panels', [
      ['panelWatts', 'Panel power (W)', 5],
      ['panelLength', 'Panel length (m)', 0.001],
      ['panelWidth', 'Panel width (m)', 0.001],
      ['setback', 'Gap from roof edges (m)', 0.05],
      ['obstacleGap', 'Gap round obstacle areas (m)', 0.05],
      ['minPanels', 'Smallest group in a Google zone', 1],
      ['tidy', 'Layout style', 'tidy'],
      ['orient', 'Panel orientation', 'orient']
    ]],
    ['Costs', [
      ['fixedCost', 'Fixed cost: scaffold, labour, wiring (£)', 50],
      ['costPerKwp', 'Cost per kWp of panels (£)', 10],
      ['inverterCost', 'Inverter: fixed part (£)', 50],
      ['inverterPerKwp', 'Inverter: per kWp (£)', 10],
      ['batteryCostPerKwh', 'Battery cost per kWh (£)', 10],
      ['batteryFixedCost', 'Battery fixed cost (£)', 50],
      ['batteryLife', 'Battery life (years)', 1],
      ['priceRise', 'Electricity price rise (% a year)', 0.1]
    ]],
    ['Performance', [
      ['systemLoss', 'System losses (%)', 0.5],
      ['degradation', 'Panel ageing (% a year)', 0.1]
    ]]
  ];

  function showSettings() {
    $('overlay').hidden = false;
    var key = apiKey();
    var adv = advancedLevel();
    var html = '<div class="row" style="gap:12px;align-items:center">' + logo(40) + '<div class="grow"><div class="muted small">My Solar Project</div><h2 style="margin:2px 0 0">Settings</h2></div><button class="btn" id="setClose">Close</button></div>' +
      '<h3>Level of detail</h3><div class="seg"><button data-slevel="standard"' + (adv ? '' : ' class="on"') + '>Standard</button><button data-slevel="advanced"' + (adv ? ' class="on"' : '') + '>Advanced</button></div>' +
      '<p class="muted small">' + (adv ? 'Advanced: the figures below are your own. Standard uses typical UK figures instead, and keeps yours for when you come back.'
        : 'Standard uses typical UK figures (below). Choose Advanced to enter your own energy use, car, heat pump, tariff, costs and panels.') + '</p>' +
      (adv ? '<button class="btn block" id="setUsage" style="margin-top:10px">Your energy use: home, car, heat pump, prices</button>' : '');
    if (adv) FIELDS.forEach(function (g) {
      html += '<h3>' + g[0] + '</h3><div class="grid2">';
      g[1].forEach(function (f) {
        if (f[2] === 'tidy') {
          html += '<label class="f"><span>' + f[1] + '</span><select id="s_' + f[0] + '">' +
            '<option value="1"' + (settings.tidy ? ' selected' : '') + '>Tidy grid</option>' +
            '<option value="0"' + (!settings.tidy ? ' selected' : '') + '>Most panels</option></select></label>';
        } else if (f[2] === 'orient') {
          html += '<label class="f"><span>' + f[1] + '</span><select id="s_' + f[0] + '">' + ORIENTS.map(function (o) {
            return '<option value="' + o[0] + '"' + ((+settings.orient || 0) === o[0] ? ' selected' : '') + '>' + o[2] + '</option>';
          }).join('') + '</select></label>';
        } else if (f[2] === 'select') {
          var opts = [[0.35, 'Rarely'], [0.5, 'Sometimes'], [0.65, 'Mostly']];
          html += '<label class="f"><span>' + f[1] + '</span><select id="s_' + f[0] + '">' + opts.map(function (o) {
            return '<option value="' + o[0] + '"' + (Math.abs(settings[f[0]] - o[0]) < 0.01 ? ' selected' : '') + '>' + o[1] + '</option>';
          }).join('') + '</select></label>';
        } else {
          html += '<label class="f"><span>' + f[1] + '</span><input id="s_' + f[0] + '" type="number" inputmode="decimal" step="' + f[2] + '" value="' + settings[f[0]] + '"></label>';
        }
      });
      html += '</div>';
    });
    html += purchasesSummary() +
      '<button class="btn block" id="setAbout" style="margin-top:8px">About and disclaimer</button>';
    html += '<p class="muted small">Defaults: Ofgem price cap for Jan–Mar 2027 (32.69p), a typical no-strings export rate (13p), Ofgem typical use (2,700 kWh) and 2026 MCS install prices (about £1,600 per kWp for a 4 kWp system). Battery: £900 + £420 per kWh installed with the panels (about £3,000 for 5 kWh), replaced after 12 years at 60% of today\'s price.</p>' +
      (adv ? '<button class="btn primary block" id="setSave">Save</button>' +
      '<button class="btn block ghost" id="setReset">Reset to defaults</button>' : '') +
      '<h3>Google API key</h3><p class="key muted">' + (key ? esc(key.slice(0, 6)) + '…' + esc(key.slice(-4)) : 'not set') + '</p>' +
      '<button class="btn block" id="setKey">Change API key</button>' +
      '<h3>Map check</h3><div class="diag">' + esc(diagnostics()) + '</div>' +
      '<p class="muted small" style="margin-top:16px">My Solar Project ' + esc(appVersion()) + '. Roof data © Google. PVGIS © European Union.</p>' +
      '<button class="btn block" id="setPrivacy" style="margin-top:8px">Privacy policy</button>' +
      (native && native.checkUpdate && !STORE ? '<p class="muted small">Development version: it looks for a new GitHub build each time it opens.</p><button class="btn block" id="setUpdate">Check for updates now</button>' : '');
    $('overlayBody').innerHTML = html;
    on('setUpdate', 'click', function () { native.checkUpdate(); });
    on('setPrivacy', 'click', function () { openLink(PRIVACY_URL); });
    on('setAbout', 'click', showWelcome);
    Array.prototype.forEach.call(document.querySelectorAll('[data-slevel]'), function (b) {
      b.addEventListener('click', function () { if (b.getAttribute('data-slevel') !== level) setLevel(b.getAttribute('data-slevel')); });
    });
    on('setPreviewPaid', 'change', function () {
      setPref('previewPaid', $('setPreviewPaid').checked ? '1' : '0');
      state.paidPlace = null;
      toast($('setPreviewPaid').checked ? 'Showing the paid version' : 'Back to the free period');
      if (state.mode === 'results' || state.mode === 'paywall') showResults({ keepScroll: true });
    });
    on('setResetBuy', 'click', function () {
      saveWallet({ free: 1, places: [] });
      state.paidPlace = null;
      toast('Test purchases cleared: the next roof uses the free result');
      showSettings();
    });
    $('overlay').scrollTop = 0;
    on('setClose', 'click', closeSettings);
    on('setSave', 'click', function () {
      FIELDS.forEach(function (g) {
        g[1].forEach(function (f) {
          var v = parseFloat($('s_' + f[0]).value);
          if (isFinite(v) && v >= 0) settings[f[0]] = v;
        });
      });
      settings.panelLength = Math.max(settings.panelLength, 0.3);
      settings.panelWidth = Math.max(settings.panelWidth, 0.3);
      settings.panelWatts = Math.max(settings.panelWatts, 10);
      saveSettings();
      closeSettings(true);
      toast('Saved');
    });
    on('setReset', 'click', function () {
      settings = Object.assign({}, S.DEFAULTS);
      saveSettings();
      closeSettings(true);
      toast('Back to defaults');
    });
    on('setKey', 'click', function () { showSetup(null); });
    on('setUsage', 'click', showUsage);
  }

  /* ------------------------------------------------------------------ energy use questions */

  var USAGE = [
    ['Your home', [
      ['annualUse', 'Household electricity, kWh a year (not counting a car or heat pump)', 'num', 100],
      ['homeDay', 'Someone at home during the day', 'homeDay']
    ]],
    ['Car charging', [
      ['car', 'Do you charge a car at home?', 'yesno', 0, null, 'Electric or plug-in hybrid.'],
      ['carKwh', 'Energy per charge (kWh)', 'num', 0.5, 'car', 'From the wall. Rough guide: plug-in hybrid 8–20 kWh for a full charge, electric car 40–80 kWh; 1 kWh is about 3–4 miles.'],
      ['carCharges', 'Charges a week', 'num', 1, 'car'],
      ['carStart', 'Charging can start (plugged in)', 'time', 0, 'car'],
      ['carEnd', 'Must be finished by', 'time', 0, 'car'],
      ['carPower', 'Charger', 'carPower', 0, 'car'],
      ['carSolar', 'How it charges', 'carMode', 0, 'car', 'A solar-aware charger (for example myenergi zappi) only uses spare solar, then tops up from the grid to finish on time.'],
      ['carFromBattery', 'Can the home battery charge the car?', 'yesno', 0, 'car', 'Most batteries will unless told not to. On a night rate the battery never empties into the car in the cheap hours.']
    ]],
    ['Heat pump', [
      ['heatPump', 'Do you have, or plan, a heat pump?', 'yesno'],
      ['heatPumpKwh', 'Heat pump electricity, kWh a year', 'num', 100, 'heatPump', 'Typical 3-bed house: 3,000–4,500 kWh (heat needed ÷ about 3). Mostly used October to April.']
    ]],
    ['Prices', [
      ['importPrice', 'Electricity price, p/kWh (the day rate if you have a night rate)', 'num', 0.01],
      ['exportPrice', 'Export payment, p/kWh', 'num', 0.01],
      ['offPeak', 'Cheap night rate (for example an EV tariff)?', 'yesno', 0, null, 'A battery can then fill up cheaply at night and run the house in the day.'],
      ['offPeakPrice', 'Night rate, p/kWh', 'num', 0.01, 'offPeak'],
      ['offPeakStart', 'Cheap from', 'time', 0, 'offPeak'],
      ['offPeakEnd', 'Cheap until', 'time', 0, 'offPeak'],
      ['gridCharge', 'Fill the battery from the grid in the cheap hours?', 'yesno', 0, 'offPeak', 'Worth it mainly in winter, when the panels cannot fill it.']
    ]]
  ];

  function usageField(f) {
    var id = 'u_' + f[0], v = settings[f[0]], ctl;
    function sel(opts) {
      return '<select id="' + id + '">' + opts.map(function (o) {
        return '<option value="' + o[0] + '"' + (Math.abs(+v - o[0]) < 0.01 ? ' selected' : '') + '>' + o[1] + '</option>';
      }).join('') + '</select>';
    }
    if (f[2] === 'yesno') ctl = sel([[0, 'No'], [1, 'Yes']]);
    else if (f[2] === 'homeDay') ctl = sel([[0.35, 'Rarely'], [0.5, 'Sometimes'], [0.65, 'Mostly']]);
    else if (f[2] === 'carPower') ctl = sel([[2.3, '3-pin plug (2.3 kW)'], [3.6, '3.6 kW'], [7, '7 kW wallbox'], [11, '11 kW (3-phase)'], [22, '22 kW (3-phase)']]);
    else if (f[2] === 'carMode') ctl = sel([[0, 'As soon as it is plugged in'], [1, 'Solar-aware: spare solar first']]);
    else if (f[2] === 'time') ctl = '<input id="' + id + '" type="time" step="1800" value="' + hhmm(v) + '">';
    else ctl = '<input id="' + id + '" type="number" inputmode="decimal" step="' + f[3] + '" value="' + v + '">';
    return '<label class="f"' + (f[4] ? ' data-dep="' + f[4] + '"' : '') + '><span>' + f[1] + '</span>' + ctl +
      (f[5] ? '<em class="muted small" style="display:block;font-style:normal;margin-top:4px">' + f[5] + '</em>' : '') + '</label>';
  }

  function showUsage() {
    $('overlay').hidden = false;
    var html = '<div class="row"><h2 class="grow">Your energy use</h2><button class="btn" id="useClose">Close</button></div>' +
      '<p class="muted small">This decides how much solar you use yourself, what the panels save and which battery fits. Times are clock times; the model works in half hours.</p>';
    USAGE.forEach(function (g) { html += '<h3>' + g[0] + '</h3>' + g[1].map(usageField).join(''); });
    html += '<button class="btn primary block" id="useSave" style="margin-top:14px">Save</button>';
    $('overlayBody').innerHTML = html;
    $('overlay').scrollTop = 0;
    function deps() {
      Array.prototype.forEach.call(document.querySelectorAll('[data-dep]'), function (el) {
        var ctl = $('u_' + el.getAttribute('data-dep'));
        el.hidden = !(ctl && +ctl.value);
      });
    }
    ['car', 'heatPump', 'offPeak'].forEach(function (k) { on('u_' + k, 'change', deps); });
    deps();
    on('useClose', 'click', function () { $('overlay').hidden = true; });
    on('useSave', 'click', function () {
      USAGE.forEach(function (g) {
        g[1].forEach(function (f) {
          var el = $('u_' + f[0]);
          if (!el) return;
          var v = f[2] === 'time' ? parseHhmm(el.value) : parseFloat(el.value);
          if (v !== null && isFinite(v) && v >= 0) settings[f[0]] = v;
        });
      });
      settings.carCharges = Math.min(settings.carCharges, 14);
      settings.carKwh = Math.min(settings.carKwh, 150);
      saveSettings();
      if (settings.car && state.batteryChoice !== 'max') state.batteryChoice = 'car';
      closeSettings(true);
      toast('Saved');
    });
  }

  /* Switch between Standard and Advanced, and redo the figures. */
  function setLevel(l) {
    if (l !== 'standard' && l !== 'advanced') return;
    level = l;
    setPref('level', l);
    settings = advancedLevel() ? loadSettings() : standardSettings();
    if (state.batteryChoice === 'car' && !settings.car) state.batteryChoice = null;
    toast(advancedLevel() ? 'Advanced: your own figures' : 'Standard: typical UK figures');
    if (!$('overlay').hidden && $('setClose')) { showSettings(); }
    closeSettings(true, true);
  }

  function closeSettings(changed, keepOverlay) {
    if (!keepOverlay) $('overlay').hidden = true;
    if (!changed) return;
    yieldCache = {};
    if (state.faces.length) relayoutAll();
    if (state.mode === 'results' || state.mode === 'paywall') { state.n = recommendedN(); showResults(); fetchPvgisForCurrent(); }
    else if (state.step || state.mode === 'face') zoneScreen();
  }

  function appVersion() {
    try { return (native && native.version && native.version()) || 'web'; } catch (e) { return ''; }
  }

  /* ------------------------------------------------------------------ back button */

  window.onBack = function () {
    if (window.RoofPhoto && window.RoofPhoto.isOpen()) return window.RoofPhoto.back();
    if (state.mode === 'drawing' && state.drawTarget === 'adjust') {
      if (adjust && adjust.sel >= 0) { selectCorner(-1); } else cancelAdjust();
      return true;
    }
    if (!$('overlay').hidden && mapsReady) { $('overlay').hidden = true; return true; }
    if (state.mode === 'drawing') {
      if (state.drawPts.length) { state.drawPts.pop(); redrawDraft(); renderDrawSheet(); }
      else cancelDraw();
      return true;
    }
    if (state.step) { stepBack(); return true; }
    if (state.mode === 'face' || state.mode === 'align') { backToResults(); return true; }
    if (state.mode === 'results' || state.mode === 'picked' || state.mode === 'paywall') { newSearch(); return true; }
    return false;
  };

  /* ------------------------------------------------------------------ start */

  window.__solarApp = { state: state, settings: function () { return settings; }, showResults: showResults,
    // used by the automated checks of the zone screen: leave the steps as if they were done
    skipSteps: function () { state.step = null; state.setupDone = true; if (state.faces[state.editing]) { state.mode = 'face'; showFaceEditor(); } else backToResults(); } };

  var key = apiKey();
  if (window.NativeMaps && window.NativeMaps.available) {
    // Built-in Android map (key built into the app); the web map is not loaded at all.
    gm = window.NativeMaps.gm;
    mapTimer = setTimeout(function () { if (!mapsReady) mapProblem('The built-in map did not start.'); }, 25000);
    try { initMap(); } catch (e) { mapProblem('The built-in map could not start: ' + e.message); }
  } else if (!key) showSetup(null);
  else loadMaps(key);

  if (getPref('welcomeHide') !== '1' && $('overlay').hidden) showWelcome();
})();
