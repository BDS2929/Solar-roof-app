/*
 * Native Google Map (Maps SDK for Android) shown underneath the web screen.
 *
 * app.js was written against the Maps JavaScript API. This file gives it the same small set of
 * classes it uses (Map, Polygon, Polyline, Circle, LatLngBounds, event.addListenerOnce,
 * MaxZoomService) but forwards everything to the Android map through window.Android:
 *   - shapes are sent in batches as add / set / remove operations,
 *   - the camera is moved with Android.camera(), including a fitBounds worked out here,
 *   - map events come back through window.__map(type, json).
 * It also tells Android which parts of the screen are web controls (top bar, panel, overlays),
 * so touches there go to the web page and every other touch goes to the map.
 */
(function () {
  'use strict';

  var A = window.Android;
  /* Room taken by the status bar, navigation bar and camera cut-out (Android 15+ draws the app
     edge to edge). Used by both the native and the web map. */
  window.__safe = { top: 0, bottom: 0, left: 0, right: 0 };
  window.__insets = function (top, bottom, left, right) {
    window.__safe = { top: top, bottom: bottom, left: left, right: right };
    var st = document.documentElement.style;
    st.setProperty('--safe-top', top + 'px');
    st.setProperty('--safe-bottom', bottom + 'px');
    st.setProperty('--safe-left', left + 'px');
    st.setProperty('--safe-right', right + 'px');
    if (window.NativeMaps && window.NativeMaps.reportUi) window.NativeMaps.reportUi();
  };
  try {
    var ins = JSON.parse((A && A.insets && A.insets()) || '{}');
    if (ins.top != null) window.__insets(ins.top, ins.bottom, ins.left, ins.right);
  } catch (e) { /* ignore */ }

  var available = false;
  try { available = !!(A && typeof A.nativeMap === 'function' && A.nativeMap()); } catch (e) { available = false; }
  window.NativeMaps = { available: available };
  if (!available) return;
  document.documentElement.classList.add('native');

  /* ---------------------------------------------------------------- helpers */

  function LL(p) {
    if (!p) return null;
    return typeof p.lat === 'function' ? { lat: p.lat(), lng: p.lng() } : { lat: +p.lat, lng: +p.lng };
  }

  /* CSS colour + opacity -> Android ARGB colour (signed 32-bit int, as Java expects). */
  function argb(color, opacity) {
    var r = 255, g = 255, b = 255, a = opacity == null ? 1 : opacity, m;
    color = String(color || '#FFFFFF').trim();
    if ((m = /^#([0-9a-f]{6})$/i.exec(color))) {
      var n = parseInt(m[1], 16); r = (n >> 16) & 255; g = (n >> 8) & 255; b = n & 255;
    } else if ((m = /^#([0-9a-f]{3})$/i.exec(color))) {
      r = parseInt(m[1][0] + m[1][0], 16); g = parseInt(m[1][1] + m[1][1], 16); b = parseInt(m[1][2] + m[1][2], 16);
    } else if ((m = /^rgba?\(([^)]+)\)$/i.exec(color))) {
      var parts = m[1].split(',').map(parseFloat);
      r = parts[0]; g = parts[1]; b = parts[2];
      if (parts.length > 3) a = a * parts[3];
    }
    var ai = Math.round(Math.max(0, Math.min(1, a)) * 255);
    return ((ai << 24) | ((r & 255) << 16) | ((g & 255) << 8) | (b & 255)) | 0;
  }

  /* Web Mercator, in world units (0..1), with 256 px tiles at zoom 0 (CSS px = Android dp). */
  function wx(lng) { return (lng + 180) / 360; }
  function wy(lat) { var s = Math.sin(lat * Math.PI / 180); return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI); }
  function lngOf(x) { return x * 360 - 180; }
  function latOf(y) { var n = Math.PI - 2 * Math.PI * y; return 180 / Math.PI * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n))); }

  /* ---------------------------------------------------------------- batching to Android */

  var queue = [], scheduled = false;
  function push(op) {
    queue.push(op);
    if (!scheduled) { scheduled = true; setTimeout(flush, 0); }
  }
  var live = {};
  function flush() {
    scheduled = false;
    if (!queue.length) return;
    var ops = queue;
    queue = [];
    // Tell Android which shapes the page still has; it hides any others.
    ops.push({ op: 'sync', ids: Object.keys(live) });
    try { A.mapOps(JSON.stringify(ops)); } catch (e) { /* ignore */ }
  }

  var cam = { lat: 52.6, lng: -1.6, zoom: 6, maxZoom: 21 };
  var mapType = 'satellite';
  function camera(lat, lng, zoom) {
    flush();
    cam.lat = lat; cam.lng = lng; cam.zoom = zoom;
    try { A.camera(JSON.stringify({ lat: lat, lng: lng, zoom: zoom })); } catch (e) { /* ignore */ }
    // The crosshair line while drawing follows the centre straight away, without waiting for Android.
    setTimeout(function () { emit('center_changed'); }, 0);
  }

  /* ---------------------------------------------------------------- map */

  var theMap = null;
  function emit(name, arg) {
    if (!theMap || !theMap.l[name]) return;
    theMap.l[name].slice().forEach(function (fn) {
      try { fn(arg); } catch (e) { if (window.console) console.error(e); }
    });
  }

  function NMap(el, o) {
    theMap = this;
    this.l = {};
    var c = LL(o.center) || cam;
    mapType = o.mapTypeId || 'satellite';
    try { A.mapType(mapType); } catch (e) { /* ignore */ }
    camera(c.lat, c.lng, o.zoom != null ? o.zoom : cam.zoom);
  }
  NMap.prototype.addListener = function (name, fn) {
    var list = (this.l[name] = this.l[name] || []);
    list.push(fn);
    return { remove: function () { var i = list.indexOf(fn); if (i >= 0) list.splice(i, 1); } };
  };
  NMap.prototype.getCenter = function () {
    var c = { lat: cam.lat, lng: cam.lng };
    return { lat: function () { return c.lat; }, lng: function () { return c.lng; } };
  };
  NMap.prototype.getZoom = function () { return cam.zoom; };
  NMap.prototype.setZoom = function (z) { camera(cam.lat, cam.lng, z); };
  NMap.prototype.setCenter = function (p) { var c = LL(p); camera(c.lat, c.lng, cam.zoom); };
  NMap.prototype.getMapTypeId = function () { return mapType; };
  NMap.prototype.setMapTypeId = function (t) { mapType = t; try { A.mapType(t); } catch (e) { /* ignore */ } };
  /* Fit points into the screen minus the padding; the camera target (screen centre, where the
     crosshair is) is shifted so the points sit in the middle of the padded area. */
  NMap.prototype.fitBounds = function (bounds, pad) {
    var pts = bounds && bounds.pts || [];
    if (!pts.length) return;
    pad = pad || {};
    var W = window.innerWidth, H = window.innerHeight;
    var t = pad.top || 0, bo = pad.bottom || 0, le = pad.left || 0, ri = pad.right || 0;
    var w = Math.max(40, W - le - ri), h = Math.max(40, H - t - bo);
    var xs = pts.map(function (p) { return wx(p.lng); }), ys = pts.map(function (p) { return wy(p.lat); });
    var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs);
    var y0 = Math.min.apply(null, ys), y1 = Math.max.apply(null, ys);
    var dx = Math.max(x1 - x0, 1e-9), dy = Math.max(y1 - y0, 1e-9);
    var z = Math.log(Math.min(w / (dx * 256), h / (dy * 256))) / Math.LN2;
    z = Math.max(2, Math.min(21, z));
    var scale = 256 * Math.pow(2, z);
    var tx = (x0 + x1) / 2 - ((le + w / 2) - W / 2) / scale;
    var ty = (y0 + y1) / 2 - ((t + h / 2) - H / 2) / scale;
    camera(latOf(ty), lngOf(tx), z);
  };

  /* ---------------------------------------------------------------- shapes */

  var shapes = {}, nextId = 1;
  function makeShape(kind) {
    function S(o) {
      this.kind = kind;
      this.id = 's' + (nextId++);
      this.o = Object.assign({}, o || {});
      this.on = false;
      this.l = {};
      shapes[this.id] = this;
      if (this.o.map) this.setMap(this.o.map);
    }
    S.prototype.spec = function () {
      var o = this.o;
      var s = { id: this.id, kind: this.kind, z: o.zIndex || 0, click: !!o.clickable };
      if (this.kind === 'circle') { s.center = LL(o.center); s.radius = o.radius || 1; }
      else s.points = (o.paths || o.path || []).map(LL);
      s.stroke = argb(o.strokeColor || '#FFFFFF', o.strokeOpacity == null ? 1 : o.strokeOpacity);
      s.width = o.strokeWeight == null ? 1 : o.strokeWeight;
      if (this.kind !== 'line') s.fill = argb(o.fillColor || '#000000', o.fillOpacity == null ? (o.fillColor ? 1 : 0) : o.fillOpacity);
      if (o.dashed) s.dashed = true;
      return s;
    };
    S.prototype.setMap = function (m) {
      if (m && !this.on) { this.on = true; live[this.id] = 1; push({ op: 'add', s: this.spec() }); }
      else if (!m && this.on) { this.on = false; delete live[this.id]; push({ op: 'remove', id: this.id }); }
    };
    S.prototype.setOptions = function (o) {
      Object.assign(this.o, o || {});
      if (o && 'map' in o) { this.setMap(o.map); return; }
      if (this.on) push({ op: 'set', s: this.spec() });
    };
    S.prototype.setPath = function (p) { this.o.path = p; if (this.on) push({ op: 'set', s: this.spec() }); };
    S.prototype.addListener = function (name, fn) {
      (this.l[name] = this.l[name] || []).push(fn);
      return { remove: function () {} };
    };
    return S;
  }

  function LatLngBounds() { this.pts = []; }
  LatLngBounds.prototype.extend = function (p) { this.pts.push(LL(p)); return this; };

  var gm = {
    native: true,
    version: 'native SDK',
    Map: NMap,
    Polygon: makeShape('polygon'),
    Polyline: makeShape('line'),
    Circle: makeShape('circle'),
    LatLngBounds: LatLngBounds,
    SymbolPath: { FORWARD_CLOSED_ARROW: 1 },
    event: {
      addListenerOnce: function (target, name, fn) {
        var h = target.addListener(name, function (a) { h.remove(); fn(a); });
        return h;
      }
    },
    MaxZoomService: function () {
      this.getMaxZoomAtLatLng = function (p, cb) { setTimeout(function () { cb({ status: 'OK', zoom: cam.maxZoom || 21 }); }, 0); };
    }
  };
  window.NativeMaps.gm = gm;
  window.NativeMaps.liveCount = function () { return Object.keys(live).length; };

  /* ---------------------------------------------------------------- events from Android */

  window.__map = function (type, json) {
    var d = {};
    try { d = json ? JSON.parse(json) : {}; } catch (e) { d = {}; }
    if (type === 'move' || type === 'idle') {
      if (d.lat != null) { cam.lat = d.lat; cam.lng = d.lng; cam.zoom = d.zoom; }
      if (d.maxZoom) cam.maxZoom = d.maxZoom;
      emit(type === 'move' ? 'center_changed' : 'idle');
    } else if (type === 'click') {
      emit('click', { latLng: { lat: function () { return d.lat; }, lng: function () { return d.lng; } } });
    } else if (type === 'hold' || type === 'holdsnap') {
      // press and hold while placing corners (magnifier), see TouchRouter.java
      if (window.NativeMaps.onHold) window.NativeMaps.onHold(type, d);
    } else if (type === 'loaded') {
      emit('tilesloaded');
    } else if (type === 'shape') {
      var s = shapes[d.id];
      if (s && s.l.click) s.l.click.slice().forEach(function (fn) { try { fn({ latLng: null }); } catch (e) { /* ignore */ } });
    }
  };

  /* ---------------------------------------------------------------- touch areas */

  var lastRects = '';
  function reportUi() {
    var rects = [];
    ['bar', 'sheet', 'overlay', 'photo'].forEach(function (id) {
      var el = document.getElementById(id);
      if (!el || el.hidden || el.classList.contains('hidden')) return;
      var r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) rects.push([Math.floor(r.left), Math.floor(r.top), Math.ceil(r.right), Math.ceil(r.bottom)]);
    });
    var key = JSON.stringify(rects);
    if (key === lastRects) return;
    lastRects = key;
    try { A.uiRects(key); } catch (e) { /* ignore */ }
  }
  window.NativeMaps.reportUi = reportUi;

  function watch() {
    var ids = ['bar', 'sheet', 'overlay', 'photo'];
    if (window.ResizeObserver) {
      var ro = new ResizeObserver(reportUi);
      ids.forEach(function (id) { var el = document.getElementById(id); if (el) ro.observe(el); });
    }
    if (window.MutationObserver) {
      var mo = new MutationObserver(function () { requestAnimationFrame(reportUi); });
      ids.forEach(function (id) {
        var el = document.getElementById(id);
        if (el) mo.observe(el, { attributes: true, attributeFilter: ['class', 'hidden', 'style'] });
      });
    }
    window.addEventListener('resize', reportUi);
    setInterval(reportUi, 500);
    reportUi();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watch);
  else watch();
})();
