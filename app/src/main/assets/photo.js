/*
 * Roof photo: line a photo of a roof slope up with a zone, see the panel layout drawn on the real
 * roof, and mark obstacles (vents, flues, roof windows) on the photo.
 *
 * A photo of a flat roof slope is a perspective view of it. Once the zone's corners are tapped on
 * the photo, a perspective mapping (Solar.homography) links the zone seen from above (metres) to
 * the photo (pixels), both ways: panels are drawn onto the photo, and points tapped on the photo
 * land in the right place on the zone.
 */
(function () {
  'use strict';

  var S = window.Solar;
  var MAX_SIDE = 2400;              // photos are scaled down to this, plenty for tapping corners
  var HIT = 28;                     // px: touching this close to a corner marker moves it
  var ctx = null;                   // { face, index, relayout(), toast(msg), settings, onClose() }
                                    // or, starting a zone on the photo: { newZone: true, onZone(draft), toast, onClose() }
  var lastCanvas = null;            // the last photo used, so the next zone can start from it
  var dom = {};
  var tool = 'corner';              // 'corner', 'look', 'dot' or 'area'; starting on the photo: 'outline', 'pobs', 'pdot', 'parea'
  var view = { s: 1, ox: 0, oy: 0, fit: 1 };
  var pointers = {}, gesture = null, pending = null, areaPts = [];
  var showPanels = true, dotRadius = 0.35;

  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function plural(n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); }
  function toast(m) { if (ctx && ctx.toast) ctx.toast(m); }

  /* ------------------------------------------------------------------ photo data on the zone */

  function photo() { return ctx && (ctx.report ? ctx.groups[ctx.gi] : ctx.face ? ctx.face.photo : ctx.draft); }
  function reporting() { return !!(ctx && ctx.report); }
  function drafting() { return !!(ctx && ctx.newZone); }
  function projection() {
    var p = photo();
    return S.projection(p.ref.lat, p.ref.lng);
  }
  function planOf(ll) { return projection().toXY(ll); }

  /* Fit the perspective from the corners matched so far. */
  function refit() {
    var p = photo(), f = ctx.face;
    p.fit = null; p.inv = null;
    var need = f.points.length === 3 ? 3 : 4;
    if (p.corners.length < need) return;
    var src = p.corners.map(function (c) { return planOf(f.points[c.i]); });
    var dst = p.corners.map(function (c) { return { x: c.x, y: c.y }; });
    var fit = S.homography(src, dst);
    if (!fit) return;
    p.fit = fit;
    p.inv = S.invertH(fit.H);
  }

  /* The zone's two lowest corners (the gutter) and two highest (the ridge), whatever order they were drawn in. */
  function ends() {
    if (drafting()) return { gutter: [0, 1], ridge: [] };
    var f = ctx.face, A = f.azimuth * Math.PI / 180;
    var order = f.points.map(planOf).map(function (q, i) {
      return { i: i, v: -q.x * Math.sin(A) - q.y * Math.cos(A) };
    }).sort(function (a, b) { return a.v - b.v; }).map(function (o) { return o.i; });
    return { gutter: order.slice(0, 2), ridge: order.slice(-2) };
  }

  /* Obstacles marked on the photo keep their spot on the photo: when the match changes (a corner
     moved, the zone straightened) they are placed on the zone again from it. */
  function remapObstacles() {
    var p = photo(), f = ctx.face, moved = false;
    if (!p.inv) return;
    var pr = projection();
    (f.obstacles || []).forEach(function (o) {
      if (!o.img) return;
      if (o.type === 'dot') o.point = pr.toLL(S.applyH(p.inv, o.img));
      else o.points = o.img.map(function (q) { return pr.toLL(S.applyH(p.inv, q)); });
      moved = true;
    });
    if (moved) ctx.relayout();
  }

  function nextCorner() {
    var p = photo(), n = ctx.face.points.length;
    for (var i = 0; i < n; i++) {
      if (p.skipped.indexOf(i) >= 0) continue;
      if (!p.corners.some(function (c) { return c.i === i; })) return i;
    }
    return -1;
  }

  /* ------------------------------------------------------------------ open / close */

  function open(opts) {
    ctx = opts;
    if (ctx.newZone) {
      ctx.draft = { canvas: null, outline: [], obstacles: [] };
      tool = 'outline';
      areaPts = []; pending = null; gesture = null; pointers = {};
      dom.root.hidden = false;
      if (window.NativeMaps && window.NativeMaps.reportUi) window.NativeMaps.reportUi();
      requestAnimationFrame(function () { sizeCanvas(); render(); panel(); });
      return;
    }
    var f = ctx.face;
    if (!f.photo || !f.photo.canvas) {
      var c = S.centroidLL(f.points);
      f.photo = { ref: { lat: c.lat, lng: c.lng }, corners: [], skipped: [], canvas: null, fit: null, inv: null };
    }
    tool = f.photo.fit ? 'look' : 'corner';
    areaPts = []; pending = null; gesture = null; pointers = {};
    dom.root.hidden = false;
    if (window.NativeMaps && window.NativeMaps.reportUi) window.NativeMaps.reportUi();
    requestAnimationFrame(function () { sizeCanvas(); fitView(); render(); panel(); });
  }

  function close() {
    dom.root.hidden = true;
    var done = ctx && ctx.onClose;
    ctx = null;
    if (window.NativeMaps && window.NativeMaps.reportUi) window.NativeMaps.reportUi();
    if (done) done();
  }

  /* Back button: step back inside the photo screen first. */
  function back() {
    if (!ctx) return false;
    if (reporting()) { close(); return true; }
    if (drafting()) {
      if (tool === 'parea' && areaPts.length) { areaPts.pop(); render(); panel(); return true; }
      if (tool === 'pdot' || tool === 'parea') { tool = 'pobs'; areaPts = []; render(); panel(); return true; }
      if (tool === 'pobs') { tool = 'outline'; render(); panel(); return true; }
      if (tool === 'outline' && ctx.draft.outline.length) { ctx.draft.outline.pop(); render(); panel(); return true; }
      close();
      return true;
    }
    if (tool === 'area' && areaPts.length) { areaPts.pop(); render(); panel(); return true; }
    if (tool === 'dot' || tool === 'area') { tool = 'look'; areaPts = []; render(); panel(); return true; }
    close();
    return true;
  }

  /* ------------------------------------------------------------------ loading a photo */

  function load(file) {
    if (!file || !ctx) return;
    var url = URL.createObjectURL(file), im = new Image();
    dom.panel.innerHTML = '<p class="muted">Opening the photo…</p>';
    im.onload = function () {
      var k = Math.min(1, MAX_SIDE / Math.max(im.naturalWidth, im.naturalHeight));
      var c = document.createElement('canvas');
      c.width = Math.round(im.naturalWidth * k);
      c.height = Math.round(im.naturalHeight * k);
      c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      usePhoto(c);
    };
    im.onerror = function () { URL.revokeObjectURL(url); toast('That photo could not be opened'); panel(); };
    im.src = url;
  }

  function usePhoto(c) {
    var p = photo();
    lastCanvas = c;
    p.canvas = c;
    if (drafting()) {
      p.outline = []; p.obstacles = [];
      tool = 'outline';
    } else {
      p.corners = []; p.skipped = []; p.fit = null; p.inv = null;
      (ctx.face.obstacles || []).forEach(function (o) { delete o.img; });
      tool = 'corner';
    }
    fitView(); render(); panel();
  }

  /* ------------------------------------------------------------------ view (zoom and pan) */

  function sizeCanvas() {
    var r = dom.stage.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    var w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
    // setting a canvas size clears it, so only when it really changes
    if (dom.canvas.width !== w) dom.canvas.width = w;
    if (dom.canvas.height !== h) dom.canvas.height = h;
    dom.canvas.style.width = r.width + 'px';
    dom.canvas.style.height = r.height + 'px';
  }

  function cssSize() {
    var dpr = window.devicePixelRatio || 1;
    return { w: dom.canvas.width / dpr, h: dom.canvas.height / dpr };
  }

  function fitView() {
    var p = photo();
    if (!p || !p.canvas) return;
    var c = cssSize(), iw = p.canvas.width, ih = p.canvas.height;
    var s = Math.min(c.w / iw, c.h / ih);
    view = { s: s, fit: s, ox: (c.w - iw * s) / 2, oy: (c.h - ih * s) / 2 };
  }

  function toImg(x, y) { return { x: (x - view.ox) / view.s, y: (y - view.oy) / view.s }; }
  function toScreen(p) { return { x: view.ox + p.x * view.s, y: view.oy + p.y * view.s }; }

  /* Zone (plan metres) -> photo pixels; null if the point is behind the camera. */
  function planToImg(q) {
    var H = photo().fit.H, w = H[6] * q.x + H[7] * q.y + H[8];
    if (w <= 1e-9) return null;
    return S.applyH(H, q);
  }

  /* ------------------------------------------------------------------ drawing */

  function render() {
    var p = photo(), g = dom.canvas.getContext('2d'), dpr = window.devicePixelRatio || 1;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, dom.canvas.width, dom.canvas.height);
    if (!p || !p.canvas) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.save();
    g.translate(view.ox, view.oy);
    g.scale(view.s, view.s);
    g.drawImage(p.canvas, 0, 0);
    g.restore();
    if (reporting()) { drawReport(g); return; }
    if (drafting()) drawDraft(g);
    else if (p.fit) drawOverlay(g);
    if (!drafting()) drawCorners(g);
    if (tool === 'area' || tool === 'parea') drawDraftArea(g);
    if (pending) drawPending(g);
  }

  function path(g, pts) {
    g.beginPath();
    pts.forEach(function (q, i) { var s = toScreen(q); if (i) g.lineTo(s.x, s.y); else g.moveTo(s.x, s.y); });
    g.closePath();
  }

  function mapped(lls) {
    var out = [];
    for (var i = 0; i < lls.length; i++) {
      var q = planToImg(planOf(lls[i]));
      if (!q) return null;
      out.push(q);
    }
    return out;
  }

  function drawOverlay(g) {
    var f = ctx.face;
    var outline = mapped(f.points);
    if (outline) {
      path(g, outline);
      g.lineWidth = 2; g.strokeStyle = 'rgba(255,255,255,0.95)'; g.setLineDash([6, 4]); g.stroke(); g.setLineDash([]);
    }
    if (showPanels && f.layout) {
      f.layout.panels.forEach(function (pn) {
        var q = mapped(pn.corners);
        if (!q) return;
        path(g, q);
        g.fillStyle = 'rgba(16,24,48,0.9)'; g.fill();
        drawCells(g, pn, f, function (ll) { return planToImg(planOf(ll)); });
        path(g, q);
        g.lineWidth = 1.4; g.strokeStyle = 'rgba(214,222,236,0.95)'; g.stroke();
      });
    }
    (f.obstacles || []).forEach(function (o) {
      var q = o.type === 'dot' ? mapped(ringLL(o)) : mapped(o.points);
      if (!q) return;
      path(g, q);
      g.fillStyle = 'rgba(255,92,108,0.45)'; g.fill();
      g.lineWidth = 2; g.strokeStyle = '#FF5C6C'; g.stroke();
    });
  }

  /* Cell lines on a panel (6 across the short side, 10 along the long side), drawn in perspective.
     toImg maps a lat/lng on the roof to photo pixels (null if behind the camera). */
  function drawCells(g, pn, face, toImg, scr) {
    scr = scr || toScreen;
    var c = pn.corners, cosP = Math.cos((face.pitch || 0) * Math.PI / 180), pr = S.projection(c[0].lat, c[0].lng);
    var p0 = pr.toXY(c[0]), p1 = pr.toXY(c[1]), p3 = pr.toXY(c[3]);
    var e1 = Math.sqrt((p1.x - p0.x) * (p1.x - p0.x) + (p1.y - p0.y) * (p1.y - p0.y));
    var e2 = Math.sqrt((p3.x - p0.x) * (p3.x - p0.x) + (p3.y - p0.y) * (p3.y - p0.y)) / cosP;
    var ns = e1 >= e2 ? 10 : 6, nt = e1 >= e2 ? 6 : 10;
    function at(sv, tv) { return toImg(pr.toLL({ x: p0.x + sv * (p1.x - p0.x) + tv * (p3.x - p0.x), y: p0.y + sv * (p1.y - p0.y) + tv * (p3.y - p0.y) })); }
    g.beginPath();
    var k, a, b;
    for (k = 1; k < ns; k++) { a = at(k / ns, 0); b = at(k / ns, 1); if (a && b) { var sa = scr(a), sb = scr(b); g.moveTo(sa.x, sa.y); g.lineTo(sb.x, sb.y); } }
    for (k = 1; k < nt; k++) { a = at(0, k / nt); b = at(1, k / nt); if (a && b) { var ta = scr(a), tb = scr(b); g.moveTo(ta.x, ta.y); g.lineTo(tb.x, tb.y); } }
    g.lineWidth = 0.7; g.strokeStyle = 'rgba(150,175,230,0.22)'; g.stroke();
  }

  /* A dot's clear circle on the roof, as seen from above. */
  function ringLL(o) {
    var f = ctx.face, pr = S.projection(o.point.lat, o.point.lng), A = f.azimuth * Math.PI / 180;
    var k = Math.cos((f.pitch || 0) * Math.PI / 180), out = [];
    for (var i = 0; i < 24; i++) {
      var t = i / 24 * 2 * Math.PI, a = o.radius * Math.cos(t), b = o.radius * Math.sin(t) * k;
      out.push(pr.toLL({ x: Math.cos(A) * a + Math.sin(A) * b, y: -Math.sin(A) * a + Math.cos(A) * b }));
    }
    return out;
  }

  /* ------------------------------------------------------------------ report: the chosen panels on the photo */

  function faceToImg(face, ll) {
    var p = face.photo, q = S.projection(p.ref.lat, p.ref.lng).toXY(ll), H = p.fit.H;
    var w = H[6] * q.x + H[7] * q.y + H[8];
    if (w <= 1e-9) return null;
    return S.applyH(H, q);
  }

  function drawReport(g) {
    if (!ctx.showPanels) return;
    var grp = photo();
    grp.faces.forEach(function (z) {
      var f = z.face, toImg = function (ll) { return faceToImg(f, ll); };
      if (!f.photo || !f.photo.fit || !f.layout) return;
      f.layout.panels.forEach(function (pn, i) {
        var q = [];
        for (var k = 0; k < 4; k++) { var m = toImg(pn.corners[k]); if (!m) return; q.push(m); }
        path(g, q);
        if (z.chosen[i]) {
          g.fillStyle = 'rgba(16,24,48,0.92)'; g.fill();
          drawCells(g, pn, f, toImg);
          path(g, q);
          g.lineWidth = 1.4; g.strokeStyle = 'rgba(214,222,236,0.95)'; g.stroke();
        } else if (ctx.showSpare) {
          g.setLineDash([4, 3]); g.lineWidth = 1; g.strokeStyle = 'rgba(255,255,255,0.55)'; g.stroke(); g.setLineDash([]);
        }
      });
    });
  }

  function reportPanel() {
    var grp = photo(), many = ctx.groups.length > 1;
    dom.title.textContent = 'Your roof' + (many ? ' · photo ' + (ctx.gi + 1) : '');
    var zones = grp.faces.map(function (z) { return z.index + 1; });
    var shown = grp.faces.reduce(function (a, z) { return a + Object.keys(z.chosen).length; }, 0);
    dom.panel.innerHTML =
      '<div class="seg"><button id="rpSat">Satellite</button><button class="on">Photo</button></div>' +
      (ctx.summary ? '<div style="margin-top:10px">' + ctx.summary + '</div>' : '') +
      '<p class="muted small" style="margin:8px 0 6px">' + plural(shown, 'panel') + ' of this design ' + (shown === 1 ? 'is' : 'are') + ' on this photo (zone' + (zones.length > 1 ? 's ' : ' ') + zones.join(', ') + '). Two fingers to zoom.</p>' +
      '<div class="chips">' +
      '<button class="chip' + (ctx.showPanels ? ' on' : '') + '" id="rpBefore">' + (ctx.showPanels ? 'Panels on' : 'Panels off') + '</button>' +
      '<button class="chip' + (ctx.showSpare ? ' on' : '') + '" id="rpSpare">Spare spaces</button>' +
      (many ? ctx.groups.map(function (gr, i) { return '<button class="chip' + (i === ctx.gi ? ' on' : '') + '" data-rpg="' + i + '">Photo ' + (i + 1) + '</button>'; }).join('') : '') +
      '</div>';
    on('rpSat', function () { var go = ctx.onSatellite; hide(); if (go) go(); });
    on('rpBefore', function () { ctx.showPanels = !ctx.showPanels; render(); reportPanel(); });
    on('rpSpare', function () { ctx.showSpare = !ctx.showSpare; render(); reportPanel(); });
    Array.prototype.forEach.call(document.querySelectorAll('[data-rpg]'), function (b) {
      b.addEventListener('click', function () { ctx.gi = +b.getAttribute('data-rpg'); fitView(); render(); reportPanel(); });
    });
  }

  /*
   * The design on the photos: groups = [{ canvas, faces: [{ face, index, chosen: { panelIndex: true } }] }],
   * one group per photo (zones outlined on the same photo share it).
   */
  function openReport(opts) {
    ctx = Object.assign({ report: true, gi: 0, showPanels: true, showSpare: false }, opts);
    tool = 'report';
    areaPts = []; pending = null; gesture = null; pointers = {};
    dom.root.hidden = false;
    if (window.NativeMaps && window.NativeMaps.reportUi) window.NativeMaps.reportUi();
    requestAnimationFrame(function () { sizeCanvas(); fitView(); render(); panel(); });
  }

  /* The design on one photo, as a picture for the PDF report: the chosen panels only. */
  function renderDesign(group, maxW) {
    var src = group.canvas, k = Math.min(1, maxW / src.width);
    var c = document.createElement('canvas');
    c.width = Math.round(src.width * k); c.height = Math.round(src.height * k);
    var g = c.getContext('2d');
    g.drawImage(src, 0, 0, c.width, c.height);
    var scr = function (q) { return { x: q.x * k, y: q.y * k }; };
    group.faces.forEach(function (z) {
      var f = z.face, toImg = function (ll) { return faceToImg(f, ll); };
      if (!f.photo || !f.photo.fit || !f.layout) return;
      f.layout.panels.forEach(function (pn, i) {
        if (!z.chosen[i]) return;
        var q = [];
        for (var j = 0; j < 4; j++) { var m = toImg(pn.corners[j]); if (!m) return; q.push(scr(m)); }
        var shape = function () { g.beginPath(); q.forEach(function (p, j2) { if (j2) g.lineTo(p.x, p.y); else g.moveTo(p.x, p.y); }); g.closePath(); };
        shape(); g.fillStyle = 'rgba(16,24,48,0.92)'; g.fill();
        drawCells(g, pn, f, toImg, scr);
        shape(); g.lineWidth = Math.max(1, 1.4 * k * 2); g.strokeStyle = 'rgba(214,222,236,0.95)'; g.stroke();
      });
    });
    return c;
  }

  /* Closes without going back anywhere (the caller decides). */
  function hide() {
    dom.root.hidden = true;
    ctx = null;
    if (window.NativeMaps && window.NativeMaps.reportUi) window.NativeMaps.reportUi();
  }

  /* Starting on the photo: the slope being outlined and the obstacles marked on it. */
  function drawDraft(g) {
    var d = ctx.draft, pts = d.outline;
    if (pts.length) {
      g.beginPath();
      pts.forEach(function (q, i) { var s = toScreen(q); if (i) g.lineTo(s.x, s.y); else g.moveTo(s.x, s.y); });
      if (tool !== 'outline' || pts.length >= 3) g.closePath();
      if (pts.length >= 3) { g.fillStyle = 'rgba(255,176,32,0.18)'; g.fill(); }
      g.lineWidth = 2; g.strokeStyle = '#FFFFFF'; g.setLineDash(tool === 'outline' ? [] : [6, 4]); g.stroke(); g.setLineDash([]);
      if (pts.length >= 2) {
        var a = toScreen(pts[0]), b = toScreen(pts[1]);
        g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.lineWidth = 4; g.strokeStyle = '#4DD4FF'; g.stroke();
      }
    }
    d.obstacles.forEach(function (o) {
      if (o.type === 'dot') {
        var s = toScreen(o.img);
        g.beginPath(); g.arc(s.x, s.y, 12, 0, 2 * Math.PI);
      } else {
        g.beginPath();
        o.img.forEach(function (q, i) { var s2 = toScreen(q); if (i) g.lineTo(s2.x, s2.y); else g.moveTo(s2.x, s2.y); });
        g.closePath();
      }
      g.fillStyle = 'rgba(255,92,108,0.45)'; g.fill(); g.lineWidth = 2; g.strokeStyle = '#FF5C6C'; g.stroke();
    });
    g.font = 'bold 12px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    pts.forEach(function (q, i) {
      var s = toScreen(q);
      g.beginPath(); g.arc(s.x, s.y, 10, 0, 2 * Math.PI);
      g.fillStyle = i < 2 ? '#4DD4FF' : '#FFB020'; g.fill();
      g.lineWidth = 2; g.strokeStyle = '#FFFFFF'; g.stroke();
      g.fillStyle = '#0B0F1A'; g.fillText(String(i + 1), s.x, s.y + 0.5);
    });
  }

  function drawCorners(g) {
    var p = photo();
    if (!p.corners.length || tool === 'dot' || tool === 'area') return;
    g.font = 'bold 12px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    var gut = ends().gutter;
    p.corners.forEach(function (c) {
      var s = toScreen(c);
      g.beginPath(); g.arc(s.x, s.y, 10, 0, 2 * Math.PI);
      g.fillStyle = gut.indexOf(c.i) >= 0 ? '#4DD4FF' : '#FFB020'; g.fill();
      g.lineWidth = 2; g.strokeStyle = '#FFFFFF'; g.stroke();
      g.fillStyle = '#0B0F1A'; g.fillText(String(c.i + 1), s.x, s.y + 0.5);
    });
  }

  function drawDraftArea(g) {
    if (!areaPts.length) return;
    g.beginPath();
    areaPts.forEach(function (q, i) { var s = toScreen(q); if (i) g.lineTo(s.x, s.y); else g.moveTo(s.x, s.y); });
    if (pending) { var e = toScreen(pending); g.lineTo(e.x, e.y); }
    g.lineWidth = 2; g.strokeStyle = '#FF5C6C'; g.stroke();
    areaPts.forEach(function (q) {
      var s = toScreen(q);
      g.beginPath(); g.arc(s.x, s.y, 6, 0, 2 * Math.PI); g.fillStyle = '#FF5C6C'; g.fill();
    });
  }

  /* The point under the finger, and a magnifier above it so the exact spot can be seen. */
  function drawPending(g) {
    var p = photo(), s = toScreen(pending), c = cssSize();
    var R = 62, zoom = 3, lx = s.x, ly = s.y - 120;
    if (ly - R < 4) ly = s.y + 120;
    lx = Math.max(R + 4, Math.min(c.w - R - 4, lx));
    g.save();
    g.beginPath(); g.arc(lx, ly, R, 0, 2 * Math.PI); g.closePath();
    g.fillStyle = '#000'; g.fill();
    g.clip();
    var k = view.s * zoom;
    g.translate(lx - pending.x * k, ly - pending.y * k);
    g.scale(k, k);
    g.drawImage(p.canvas, 0, 0);
    g.restore();
    g.beginPath(); g.arc(lx, ly, R, 0, 2 * Math.PI);
    g.lineWidth = 3; g.strokeStyle = '#FFFFFF'; g.stroke();
    g.beginPath();
    g.moveTo(lx - 14, ly); g.lineTo(lx - 4, ly); g.moveTo(lx + 4, ly); g.lineTo(lx + 14, ly);
    g.moveTo(lx, ly - 14); g.lineTo(lx, ly - 4); g.moveTo(lx, ly + 4); g.lineTo(lx, ly + 14);
    g.lineWidth = 2; g.strokeStyle = /dot|area/.test(tool) ? '#FF5C6C' : '#FFB020'; g.stroke();
    g.beginPath(); g.arc(s.x, s.y, 4, 0, 2 * Math.PI); g.fillStyle = '#FFFFFF'; g.fill();
  }

  /* ------------------------------------------------------------------ touch */

  function list() { return Object.keys(pointers).map(function (k) { return pointers[k]; }); }

  function cornerNear(x, y) {
    var p = photo(), best = -1, bestD = HIT;
    (drafting() ? p.outline : p.corners).forEach(function (c, k) {
      var s = toScreen(c), d = Math.sqrt((s.x - x) * (s.x - x) + (s.y - y) * (s.y - y));
      if (d < bestD) { bestD = d; best = k; }
    });
    return best;
  }

  function local(e) {
    var r = dom.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  function onDown(e) {
    var p = photo();
    if (!p || !p.canvas) return;
    e.preventDefault();
    try { dom.canvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    pointers[e.pointerId] = local(e);
    var pts = list();
    if (pts.length === 2) {
      pending = null;
      var m = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
      gesture = { type: 'pinch', d0: dist(pts[0], pts[1]), m0: m, img: toImg(m.x, m.y), s0: view.s };
      render();
      return;
    }
    if (pts.length > 2) return;
    var at = pts[0];
    var k = tool === 'corner' || tool === 'look' || tool === 'outline' || tool === 'pobs' ? cornerNear(at.x, at.y) : -1;
    if (k >= 0) { gesture = { type: 'corner', k: k }; pending = toImg(at.x, at.y); }
    else if (tool === 'corner' && nextCorner() < 0) gesture = { type: 'pan', start: at, ox: view.ox, oy: view.oy };
    else if (tool === 'look' || tool === 'pobs' || tool === 'report') gesture = { type: 'pan', start: at, ox: view.ox, oy: view.oy };
    else { gesture = { type: 'place' }; pending = toImg(at.x, at.y); }
    render();
  }

  function dist(a, b) { return Math.sqrt((a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y)); }

  function onMove(e) {
    if (!pointers[e.pointerId] || !gesture) return;
    e.preventDefault();
    pointers[e.pointerId] = local(e);
    var pts = list();
    if (gesture.type === 'pinch' && pts.length >= 2) {
      var m = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
      var s = Math.max(view.fit * 0.8, Math.min(view.fit * 14, gesture.s0 * dist(pts[0], pts[1]) / Math.max(gesture.d0, 1)));
      view.s = s; view.ox = m.x - gesture.img.x * s; view.oy = m.y - gesture.img.y * s;
    } else if (gesture.type === 'pan') {
      view.ox = gesture.ox + pts[0].x - gesture.start.x;
      view.oy = gesture.oy + pts[0].y - gesture.start.y;
    } else if (gesture.type === 'corner') {
      pending = toImg(pts[0].x, pts[0].y);
      var c = drafting() ? photo().outline[gesture.k] : photo().corners[gesture.k];
      c.x = pending.x; c.y = pending.y;
      if (!drafting()) refit();
    } else if (gesture.type === 'place') {
      pending = toImg(pts[0].x, pts[0].y);
    }
    render();
  }

  function onUp(e) {
    if (!pointers[e.pointerId]) return;
    delete pointers[e.pointerId];
    var left = list().length;
    var g = gesture;
    if (g && g.type === 'pinch') {
      gesture = left ? { type: 'none' } : null;
      return;
    }
    if (left) return;
    gesture = null;
    var at = pending;
    pending = null;
    if (g && g.type === 'place' && at && e.type !== 'pointercancel') commit(at);
    if (g && g.type === 'corner') { if (!drafting()) { refit(); remapObstacles(); } panel(); }
    render();
  }

  function inPhoto(q) { var p = photo(); return q.x >= 0 && q.y >= 0 && q.x <= p.canvas.width && q.y <= p.canvas.height; }

  /* Where a tapped photo point lies on the zone (lat/lng), or null if outside it. */
  function photoToZone(q) {
    var p = photo(), f = ctx.face;
    if (!p.inv) return null;
    var w = p.inv[6] * q.x + p.inv[7] * q.y + p.inv[8];
    if (Math.abs(w) < 1e-12) return null;
    var plan = S.applyH(p.inv, q);
    var poly = f.points.map(planOf);
    if (!S.pointInPoly(plan.x, plan.y, poly)) return null;
    return projection().toLL(plan);
  }

  function commit(q) {
    if (!inPhoto(q)) { toast('Touch inside the photo'); return; }
    var p = photo(), f = ctx.face;
    if (drafting()) {
      if (tool === 'outline') { p.outline.push({ x: q.x, y: q.y }); panel(); }
      else if (tool === 'pdot') {
        if (!S.pointInPoly(q.x, q.y, p.outline)) { toast('Touch inside the slope you outlined'); return; }
        p.obstacles.push({ type: 'dot', img: { x: q.x, y: q.y }, radius: dotRadius });
        toast('Dot marked');
        panel();
      } else if (tool === 'parea') { areaPts.push(q); panel(); }
      return;
    }
    if (tool === 'corner') {
      var i = nextCorner();
      if (i < 0) return;
      p.corners.push({ i: i, x: q.x, y: q.y });
      refit();
      if (nextCorner() < 0 && p.fit) { tool = 'look'; toast('Corners matched: the panels are drawn on your photo'); }
      panel();
    } else if (tool === 'dot') {
      var ll = photoToZone(q);
      if (!ll) { toast('That spot is outside zone ' + (ctx.index + 1) + ' on the roof'); return; }
      var before = f.layout ? f.layout.count : 0;
      (f.obstacles = f.obstacles || []).push({ type: 'dot', point: ll, radius: dotRadius, img: { x: q.x, y: q.y } });
      ctx.relayout();
      var lost = before - (f.layout ? f.layout.count : 0);
      toast(lost > 0 ? 'Dot placed: ' + plural(lost, 'panel') + ' fewer' : 'Dot placed: no panels lost');
      panel();
    } else if (tool === 'area') {
      areaPts.push(q);
      panel();
    }
  }

  function finishArea() {
    if (drafting()) {
      var cen = { x: 0, y: 0 };
      areaPts.forEach(function (q) { cen.x += q.x / areaPts.length; cen.y += q.y / areaPts.length; });
      if (!S.pointInPoly(cen.x, cen.y, ctx.draft.outline)) { toast('That area is outside the slope you outlined'); return; }
      ctx.draft.obstacles.push({ type: 'area', img: areaPts.map(function (q) { return { x: q.x, y: q.y }; }) });
      areaPts = [];
      tool = 'pobs';
      toast('Area marked');
      render(); panel();
      return;
    }
    var f = ctx.face, pts = [];
    for (var i = 0; i < areaPts.length; i++) {
      var p = photo();
      var plan = S.applyH(p.inv, areaPts[i]);
      pts.push(projection().toLL(plan));
    }
    var c = S.centroidLL(pts), poly = f.points.map(planOf), cp = planOf(c);
    if (!S.pointInPoly(cp.x, cp.y, poly)) { toast('That area is outside zone ' + (ctx.index + 1)); return; }
    var before = f.layout ? f.layout.count : 0;
    (f.obstacles = f.obstacles || []).push({ type: 'area', points: pts, img: areaPts.map(function (q) { return { x: q.x, y: q.y }; }) });
    areaPts = [];
    tool = 'look';
    ctx.relayout();
    var lost = before - (f.layout ? f.layout.count : 0);
    toast('Area added' + (lost > 0 ? ': ' + plural(lost, 'panel') + ' fewer' : ': no panels lost'));
    render(); panel();
  }

  /* ------------------------------------------------------------------ the instructions panel */

  /* The zone seen from below its gutter, corners numbered, the next one to tap highlighted. */
  function diagram(next) {
    var f = ctx.face, A = f.azimuth * Math.PI / 180;
    var pts = f.points.map(planOf).map(function (q) {
      var u = q.x * Math.cos(A) - q.y * Math.sin(A), v = -q.x * Math.sin(A) - q.y * Math.cos(A);
      return { x: -u, y: -v };
    });
    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    pts.forEach(function (q) { minX = Math.min(minX, q.x); maxX = Math.max(maxX, q.x); minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y); });
    var W = 116, H = 76, pad = 13, k = Math.min((W - 2 * pad) / Math.max(maxX - minX, 0.1), (H - 2 * pad) / Math.max(maxY - minY, 0.1));
    var sp = pts.map(function (q) { return { x: pad + (q.x - minX) * k + (W - 2 * pad - (maxX - minX) * k) / 2, y: pad + (q.y - minY) * k + (H - 2 * pad - (maxY - minY) * k) / 2 }; });
    var p = photo(), svg = '<svg width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '" style="flex:none">';
    svg += '<polygon points="' + sp.map(function (q) { return q.x.toFixed(1) + ',' + q.y.toFixed(1); }).join(' ') + '" fill="rgba(255,176,32,0.15)" stroke="#FFFFFF" stroke-width="1.5"/>';
    var gut = ends().gutter;
    if (sp.length >= 2) svg += '<line x1="' + sp[gut[0]].x + '" y1="' + sp[gut[0]].y + '" x2="' + sp[gut[1]].x + '" y2="' + sp[gut[1]].y + '" stroke="#4DD4FF" stroke-width="3"/>';
    sp.forEach(function (q, i) {
      var done = p.corners.some(function (c) { return c.i === i; }), skip = p.skipped.indexOf(i) >= 0, on = i === next;
      svg += '<circle cx="' + q.x + '" cy="' + q.y + '" r="' + (on ? 9 : 7) + '" fill="' + (on ? '#FFB020' : done ? '#43D17A' : skip ? '#555' : '#1A2233') + '" stroke="#FFFFFF" stroke-width="1.5"/>' +
        '<text x="' + q.x + '" y="' + (q.y + 3.5) + '" font-size="10" font-weight="700" text-anchor="middle" fill="' + (on || done ? '#0B0F1A' : '#FFFFFF') + '">' + (i + 1) + '</text>';
    });
    return svg + '</svg>';
  }

  function draftPanel() {
    var p = photo(), html = '';
    dom.title.textContent = 'New zone from a photo';
    if (!p.canvas) {
      html = '<p class="small">Take a photo of one roof slope from the street or garden, with the whole slope in the picture. Any angle works; straight on is best.</p>' +
        '<div class="row"><button class="btn primary grow" id="phTake">Take a photo</button><button class="btn grow" id="phChoose">Choose a photo</button></div>' +
        (lastCanvas ? '<button class="btn block" id="phSame" style="margin-top:8px">Use the same photo as before</button>' : '') +
        '<p class="muted small">You outline the slope on the photo, then find the same corners on the map, so the zone sits in the right place for the sun and the panels.</p>';
    } else if (tool === 'outline') {
      var n = p.outline.length;
      html = '<p class="small" style="margin-top:0">' + (n === 0
        ? 'Touch one end of the <span style="color:#4DD4FF">gutter</span> (the lowest edge of the slope).'
        : n === 1 ? 'Now the other end of the <span style="color:#4DD4FF">gutter</span>.'
        : 'Carry on round the slope: the ridge (top edge) ends, and any other corners.' + (n >= 3 ? ' Tap Done when all corners are in.' : '')) +
        ' Hold and slide to place each corner exactly.</p>' +
        '<p class="muted small">Two fingers to zoom and move the photo. Drag a corner to move it.</p>' +
        '<div class="row"><button class="btn" id="phOutUndo"' + (n ? '' : ' disabled') + '>Undo</button>' +
        '<button class="btn primary grow" id="phOutDone"' + (n >= 3 ? '' : ' disabled') + '>Done: ' + plural(n, 'corner') + '</button></div>';
    } else if (tool === 'pobs') {
      var obs = p.obstacles.length;
      html = '<p class="small" style="margin-top:0">Mark anything the panels must avoid, touching where it meets the roof (optional). You can also do this later.</p>' +
        '<div class="row"><button class="btn grow" id="phPDot">＋ Dot</button><button class="btn grow" id="phPArea">＋ Area</button></div>' +
        (obs ? '<p class="muted small">' + plural(obs, 'obstacle') + ' marked. <span class="a" id="phPUndo">Remove the last one</span></p>' : '') +
        '<button class="btn primary block" id="phToMap" style="margin-top:8px">Next: find these corners on the map</button>' +
        '<p class="muted small"><span class="a" id="phOutEdit">Change the outline</span></p>';
    } else if (tool === 'pdot') {
      html = '<p class="small" style="margin-top:0">Touch the <b>base of the vent pipe, flue or aerial</b> where it meets the roof.</p>' +
        '<div class="chips">' + [[0.2, 'Small 20 cm'], [0.35, 'Medium 35 cm'], [0.5, 'Large 50 cm']].map(function (d) {
          return '<button class="chip' + (Math.abs(dotRadius - d[0]) < 0.001 ? ' on' : '') + '" data-phdot="' + d[0] + '">' + d[1] + '</button>';
        }).join('') + '</div>' +
        '<button class="btn primary block" id="phPBack" style="margin-top:8px">Done</button>';
    } else if (tool === 'parea') {
      html = '<p class="small" style="margin-top:0">Touch each corner of the <b>roof window, chimney or dormer</b> where it meets the roof. ' + plural(areaPts.length, 'corner') + ' so far.</p>' +
        '<div class="row"><button class="btn" id="phAreaUndo"' + (areaPts.length ? '' : ' disabled') + '>Undo</button>' +
        '<button class="btn ghost grow" id="phPBack">Cancel</button>' +
        '<button class="btn primary grow" id="phAreaDone"' + (areaPts.length >= 3 ? '' : ' disabled') + '>Done</button></div>';
    }
    dom.panel.innerHTML = html;
    bind();
  }

  function panel() {
    if (!ctx) return;
    if (reporting()) { reportPanel(); return; }
    if (drafting()) { draftPanel(); return; }
    var p = photo(), f = ctx.face, html = '';
    dom.title.textContent = 'Roof photo · zone ' + (ctx.index + 1);
    if (!p.canvas) {
      html = '<p class="small">Take a photo of this roof slope from the street or garden, with the whole slope in the picture. Any angle works; straight on is best.</p>' +
        '<div class="row"><button class="btn primary grow" id="phTake">Take a photo</button><button class="btn grow" id="phChoose">Choose a photo</button></div>' +
        '<p class="muted small">Next you tap the zone\'s corners on the photo, and the app lines the zone up with it. The photo stays on this phone.</p>';
    } else if (tool === 'corner') {
      var next = nextCorner(), need = f.points.length === 3 ? 3 : 4, have = p.corners.length;
      html = '<div class="row" style="gap:12px;align-items:center">' + diagram(next) + '<div class="grow small">' +
        (next >= 0
          ? 'Touch <b>corner ' + (next + 1) + '</b> on the photo' + (ends().gutter.indexOf(next) >= 0 ? ' (an end of the <span style="color:#4DD4FF">gutter</span>)' : ends().ridge.indexOf(next) >= 0 ? ' (an end of the ridge, the top edge)' : '') + '. Hold and slide to place it exactly; the magnifier shows the spot.'
          : 'All corners placed. Drag a corner to adjust it.') +
        '</div></div>' +
        '<p class="muted small">Two fingers to zoom and move the photo. Corners are numbered in the order you drew the zone; the diagram shows it from below the gutter (blue).</p>' +
        '<div class="row">' +
        '<button class="btn" id="phUndo"' + (have ? '' : ' disabled') + '>Undo</button>' +
        (next >= 0 ? '<button class="btn grow" id="phSkip">Not in the photo</button>' : '') +
        '<button class="btn primary grow" id="phMatched"' + (p.fit && have >= need ? '' : ' disabled') + '>Show panels</button></div>' +
        (have < need ? '<p class="muted small">' + plural(need - have, 'more corner') + ' needed.</p>' : '');
    } else if (tool === 'look') {
      var rel = p.fit ? p.fit.rms / Math.sqrt(p.canvas.width * p.canvas.width + p.canvas.height * p.canvas.height) : 0;
      var quality = p.corners.length <= 4
        ? 'Lined up on ' + plural(p.corners.length, 'corner') + '. Check the dashed outline follows the roof edges; drag a corner if not.'
        : rel < 0.008 ? 'Good fit: the corners agree with each other.' : rel < 0.02 ? 'Fair fit. Check the dashed outline follows the roof edges.' : 'Rough fit: a corner may be on the wrong spot, or the zone is drawn differently from the roof. Drag the corners to check.';
      var obs = (f.obstacles || []).length;
      var skew = f.points.length === 4 ? S.zoneSkew(f.points, f.azimuth) : 0;
      var shape = '';
      if (skew > 2 && ctx.straighten) {
        shape = '<div class="notice warn" style="margin:0 0 10px">The zone traced on the satellite picture is ' + Math.round(skew) +
          '° out of square, so the panels lean on the photo. Roof slopes are almost always rectangles (hip ends: trapezoids).' +
          '<button class="btn block primary" id="phSquare" style="margin-top:8px">Straighten the zone</button></div>';
      } else if (f.unsquared && ctx.unstraighten) {
        shape = '<p class="muted small" style="margin-top:0">Zone straightened: gutter and ridge are parallel and square to the slope. <span class="a" id="phUnsquare">Undo</span></p>';
      }
      html = shape + '<p class="small" style="margin-top:0">' + quality + '</p>' +
        '<div class="chips"><button class="chip' + (showPanels ? ' on' : '') + '" id="phPanels">Panels ' + (showPanels ? 'shown' : 'hidden') + '</button>' +
        '<span class="muted small" style="align-self:center">' + plural(f.layout ? f.layout.count : 0, 'panel') + (obs ? ' · ' + plural(obs, 'obstacle') : '') + '</span></div>' +
        '<h3 style="margin-top:10px">Mark obstacles on the photo</h3>' +
        '<p class="muted small">Touch where each one meets the roof (the base of a vent pipe or chimney, not its top), so it lands in the right place.</p>' +
        '<div class="row"><button class="btn grow" id="phDot">＋ Dot</button><button class="btn grow" id="phArea">＋ Area</button></div>' +
        '<div class="row" style="margin-top:8px">' +
        (obs ? '<button class="btn ghost grow" id="phUndoObs">Remove last obstacle</button>' : '') +
        '<button class="btn primary grow" id="phDone">Done</button></div>' +
        '<p class="muted small"><span class="a" id="phRematch">Match the corners again</span> · <span class="a" id="phNew">Use another photo</span></p>';
    } else if (tool === 'dot') {
      html = '<p class="small" style="margin-top:0">Touch the <b>base of the vent pipe, flue or aerial</b> where it meets the roof. Hold and slide to place it exactly.</p>' +
        '<div class="chips">' + [[0.2, 'Small 20 cm'], [0.35, 'Medium 35 cm'], [0.5, 'Large 50 cm']].map(function (d) {
          return '<button class="chip' + (Math.abs(dotRadius - d[0]) < 0.001 ? ' on' : '') + '" data-phdot="' + d[0] + '">' + d[1] + '</button>';
        }).join('') + '</div>' +
        '<p class="muted small">Clear radius kept round it on the roof.</p>' +
        '<button class="btn primary block" id="phBack">Done</button>';
    } else if (tool === 'area') {
      html = '<p class="small" style="margin-top:0">Touch each corner of the <b>roof window, chimney or dormer</b> where it meets the roof. ' + plural(areaPts.length, 'corner') + ' so far.</p>' +
        '<div class="row"><button class="btn" id="phAreaUndo"' + (areaPts.length ? '' : ' disabled') + '>Undo</button>' +
        '<button class="btn ghost grow" id="phBack">Cancel</button>' +
        '<button class="btn primary grow" id="phAreaDone"' + (areaPts.length >= 3 ? '' : ' disabled') + '>Done</button></div>';
    }
    dom.panel.innerHTML = html;
    bind();
  }

  function on(id, fn) { var e = $(id); if (e) e.addEventListener('click', fn); }

  function bind() {
    on('phTake', function () { dom.cam.value = ''; dom.cam.click(); });
    on('phChoose', function () { dom.pick.value = ''; dom.pick.click(); });
    on('phNew', function () { dom.pick.value = ''; dom.pick.click(); });
    on('phUndo', function () {
      var p = photo();
      if (p.corners.length) p.corners.pop(); else p.skipped.pop();
      refit(); render(); panel();
    });
    on('phSkip', function () {
      var i = nextCorner();
      if (i >= 0) photo().skipped.push(i);
      refit(); render(); panel();
    });
    on('phMatched', function () { tool = 'look'; render(); panel(); });
    on('phRematch', function () { tool = 'corner'; render(); panel(); });
    on('phPanels', function () { showPanels = !showPanels; render(); panel(); });
    on('phDot', function () { tool = 'dot'; render(); panel(); });
    on('phArea', function () { tool = 'area'; areaPts = []; render(); panel(); });
    on('phBack', function () { tool = 'look'; areaPts = []; render(); panel(); });
    on('phAreaUndo', function () { areaPts.pop(); render(); panel(); });
    on('phAreaDone', finishArea);
    on('phUndoObs', function () {
      var f = ctx.face;
      if (f.obstacles && f.obstacles.length) { f.obstacles.pop(); ctx.relayout(); toast('Obstacle removed'); }
      render(); panel();
    });
    on('phDone', close);
    on('phSame', function () { if (lastCanvas) usePhoto(lastCanvas); });
    on('phOutUndo', function () { ctx.draft.outline.pop(); render(); panel(); });
    on('phOutDone', function () { tool = 'pobs'; render(); panel(); });
    on('phOutEdit', function () { tool = 'outline'; render(); panel(); });
    on('phPDot', function () { tool = 'pdot'; render(); panel(); });
    on('phPArea', function () { tool = 'parea'; areaPts = []; render(); panel(); });
    on('phPBack', function () { tool = 'pobs'; areaPts = []; render(); panel(); });
    on('phPUndo', function () { ctx.draft.obstacles.pop(); render(); panel(); });
    on('phToMap', function () {
      var d = ctx.draft, done = ctx.onZone;
      dom.root.hidden = true;
      ctx = null;
      if (window.NativeMaps && window.NativeMaps.reportUi) window.NativeMaps.reportUi();
      if (done) done(d);
    });
    on('phSquare', function () {
      if (ctx.straighten && ctx.straighten()) { refit(); remapObstacles(); toast('Zone straightened: the panel rows follow the gutter and ridge'); }
      render(); panel();
    });
    on('phUnsquare', function () { if (ctx.unstraighten) ctx.unstraighten(); refit(); remapObstacles(); render(); panel(); });
    Array.prototype.forEach.call(document.querySelectorAll('[data-phdot]'), function (b) {
      b.addEventListener('click', function () { dotRadius = +b.getAttribute('data-phdot'); panel(); });
    });
  }

  /* ------------------------------------------------------------------ set up */

  function init() {
    dom.root = $('photo'); dom.stage = $('phStage'); dom.canvas = $('phCanvas');
    dom.panel = $('phPanel'); dom.title = $('phTitle'); dom.cam = $('phCam'); dom.pick = $('phPick');
    if (!dom.root) return;
    $('phClose').addEventListener('click', close);
    [dom.cam, dom.pick].forEach(function (inp) {
      inp.addEventListener('change', function () { if (inp.files && inp.files[0]) load(inp.files[0]); });
    });
    dom.canvas.addEventListener('pointerdown', onDown);
    dom.canvas.addEventListener('pointermove', onMove);
    dom.canvas.addEventListener('pointerup', onUp);
    dom.canvas.addEventListener('pointercancel', onUp);
    // The instructions panel changes height as the steps change: keep the photo fitted or centred.
    function resized() {
      if (!ctx || dom.root.hidden) return;
      var old = cssSize();
      sizeCanvas();
      var now = cssSize();
      if (Math.abs(now.w - old.w) < 0.5 && Math.abs(now.h - old.h) < 0.5) { render(); return; }
      var zoomedIn = view.s > view.fit * 1.02;
      if (zoomedIn) {
        view.ox += (now.w - old.w) / 2; view.oy += (now.h - old.h) / 2;
        var p = photo();
        if (p && p.canvas) view.fit = Math.min(now.w / p.canvas.width, now.h / p.canvas.height);
      } else fitView();
      render();
    }
    window.addEventListener('resize', resized);
    if (window.ResizeObserver) new ResizeObserver(resized).observe(dom.stage);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();

  /*
   * A zone outlined on a photo and then found on the map: link them. The zone's corners on the map
   * (face.points) match the outline on the photo corner for corner; obstacles marked on the photo
   * are placed on the zone through the same mapping.
   */
  function attach(face, draft) {
    var c = S.centroidLL(face.points), pr = S.projection(c.lat, c.lng);
    var ph = { ref: { lat: c.lat, lng: c.lng }, skipped: [], canvas: draft.canvas, fit: null, inv: null,
      corners: draft.outline.map(function (q, i) { return { i: i, x: q.x, y: q.y }; }) };
    var fit = S.homography(face.points.map(pr.toXY), draft.outline);
    if (fit) { ph.fit = fit; ph.inv = S.invertH(fit.H); }
    face.photo = ph;
    face.obstacles = (face.obstacles || []).concat(ph.inv ? draft.obstacles.map(function (o) {
      var toLL = function (q) { return pr.toLL(S.applyH(ph.inv, q)); };
      return o.type === 'dot'
        ? { type: 'dot', point: toLL(o.img), radius: o.radius, img: o.img }
        : { type: 'area', points: o.img.map(toLL), img: o.img };
    }) : []);
    return !!ph.fit;
  }

  /* After a zone's corners change on the map: fit the photo again and put photo-marked obstacles back on their photo spots. */
  function refitFace(face) {
    var p = face.photo;
    if (!p || !p.canvas) return false;
    var pr = S.projection(p.ref.lat, p.ref.lng);
    p.fit = null; p.inv = null;
    var need = face.points.length === 3 ? 3 : 4;
    var cs = p.corners.filter(function (c) { return c.i < face.points.length; });
    if (cs.length >= need) {
      var fit = S.homography(cs.map(function (c) { return pr.toXY(face.points[c.i]); }), cs.map(function (c) { return { x: c.x, y: c.y }; }));
      if (fit) { p.fit = fit; p.inv = S.invertH(fit.H); }
    }
    if (p.inv) (face.obstacles || []).forEach(function (o) {
      if (!o.img) return;
      if (o.type === 'dot') o.point = pr.toLL(S.applyH(p.inv, o.img));
      else o.points = o.img.map(function (q) { return pr.toLL(S.applyH(p.inv, q)); });
    });
    return !!p.fit;
  }

  window.RoofPhoto = {
    open: open,
    openReport: openReport,
    renderDesign: renderDesign,
    attach: attach,
    refitFace: refitFace,
    close: close,
    back: back,
    isOpen: function () { return !!ctx; },
    // for tests
    _state: function () { return { tool: tool, view: view, photo: photo(), areaPts: areaPts }; },
    _toScreen: function (q) { return toScreen(q); },
    _planToImg: function (ll) { return planToImg(planOf(ll)); }
  };
})();
