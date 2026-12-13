/*
 * Solar Roof - calculation engine.
 *
 * Pure functions with no map or Android code, so they can be unit tested in Node.
 *   - Geometry: lat/lng <-> local metres, polygon area, point-in-polygon.
 *   - Panel layout: fits real panel rectangles onto a traced roof face (pitch-corrected).
 *   - Yield: an hourly sun-position model (Hay-Davies sky model) that turns
 *     pitch + orientation into kWh per kWp, month by month.
 *   - Google Solar API: turns a buildingInsights response into roof faces and panels.
 *   - Money: self-consumption, export, battery, cost, payback and 25-year return.
 */
(function (root) {
  'use strict';

  var EARTH_R = 6371008.8;
  var D2R = Math.PI / 180;
  var DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  /* Monthly clearness index for southern England (share of top-of-atmosphere sunlight that
   * reaches the ground). Gives about 1,000 kWh/m2 a year on flat ground near Oxford/London. */
  var KT_SOUTH_ENGLAND = [0.30, 0.36, 0.39, 0.44, 0.46, 0.46, 0.47, 0.46, 0.43, 0.37, 0.32, 0.28];

  /* How household electricity use spreads over the year (UK homes use more in winter). */
  var USE_WEIGHTS = [1.20, 1.10, 1.05, 0.95, 0.90, 0.85, 0.85, 0.85, 0.90, 1.00, 1.10, 1.25];

  var DEFAULTS = {
    panelWatts: 440,        // W per panel
    panelLength: 1.762,     // m (long side)
    panelWidth: 1.134,      // m
    setback: 0.3,           // m kept clear from roof edges
    gap: 0.02,              // m between panels
    systemLoss: 14,         // % cables, inverter, dirt (same meaning as PVGIS "loss")
    importPrice: 32.69,     // p/kWh, Ofgem cap 1 Jan - 31 Mar 2027 (Direct Debit average)
    exportPrice: 13,        // p/kWh Smart Export Guarantee
    annualUse: 2700,        // kWh a year (Ofgem "medium" household)
    homeDay: 0.5,           // share of use that can happen while the sun is up
    fixedCost: 1800,        // GBP scaffolding, inverter, labour base
    costPerKwp: 1150,       // GBP per kWp of panels
    batteryKwh: 0,          // kWh battery
    batteryCostPerKwh: 420, // GBP per kWh of battery, installed alongside the panels
    batteryFixedCost: 900,  // GBP fixed part of a battery install (hybrid inverter or charger, wiring)
    batteryLife: 12,        // years before the battery is replaced
    batteryReplaceShare: 0.6, // replacement cost as a share of today's battery cost
    priceRise: 2,           // % a year electricity price rise
    degradation: 0.5,       // % a year panel output loss
    inverterReplace: 1000,  // GBP, replaced in year 12
    years: 25,
    co2PerKwh: 0.18,        // kg CO2 per kWh of grid electricity displaced (approximate)
    minPanels: 4,           // smallest group worth fitting on a Google roof face
    tidy: 1                 // 1 = tidy rectangular blocks, 0 = squeeze in the most panels
  };

  function clamp(x, a, b) { return Math.max(a, Math.min(b, x)); }
  function sum(arr) { var s = 0; for (var i = 0; i < arr.length; i++) s += arr[i]; return s; }
  function normAz(a) { a = a % 360; return a < 0 ? a + 360 : a; }

  /* ------------------------------------------------------------------ geometry */

  function projection(lat0, lng0) {
    var ky = EARTH_R * D2R;
    var kx = ky * Math.cos(lat0 * D2R);
    return {
      toXY: function (p) { return { x: (p.lng - lng0) * kx, y: (p.lat - lat0) * ky }; },
      toLL: function (q) { return { lat: lat0 + q.y / ky, lng: lng0 + q.x / kx }; }
    };
  }

  function centroidLL(points) {
    var lat = 0, lng = 0;
    for (var i = 0; i < points.length; i++) { lat += points[i].lat; lng += points[i].lng; }
    return { lat: lat / points.length, lng: lng / points.length };
  }

  function areaXY(pts) {
    var a = 0;
    for (var i = 0, j = pts.length - 1; i < pts.length; j = i++) a += (pts[j].x + pts[i].x) * (pts[j].y - pts[i].y);
    return Math.abs(a) / 2;
  }

  /* Moves a point dE metres east and dN metres north. */
  function shiftLL(p, dE, dN) {
    var k = EARTH_R * D2R;
    return { lat: p.lat + dN / k, lng: p.lng + dE / (k * Math.cos(p.lat * D2R)) };
  }

  /* Plan (as seen from above) area of a lat/lng polygon in m2. */
  function areaLL(points) {
    if (!points || points.length < 3) return 0;
    var c = centroidLL(points), pr = projection(c.lat, c.lng);
    return areaXY(points.map(pr.toXY));
  }

  function pointInPoly(x, y, poly) {
    var inside = false;
    for (var i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      var xi = poly[i].x, yi = poly[i].y, xj = poly[j].x, yj = poly[j].y;
      if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) inside = !inside;
    }
    return inside;
  }

  function cross(ax, ay, bx, by) { return ax * by - ay * bx; }

  function segmentsCross(p1, p2, p3, p4) {
    var d1 = cross(p4.x - p3.x, p4.y - p3.y, p1.x - p3.x, p1.y - p3.y);
    var d2 = cross(p4.x - p3.x, p4.y - p3.y, p2.x - p3.x, p2.y - p3.y);
    var d3 = cross(p2.x - p1.x, p2.y - p1.y, p3.x - p1.x, p3.y - p1.y);
    var d4 = cross(p2.x - p1.x, p2.y - p1.y, p4.x - p1.x, p4.y - p1.y);
    return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
  }

  /* True if the axis-aligned rectangle [u0,u1]x[v0,v1] lies fully inside the polygon. */
  function rectInPoly(u0, v0, u1, v1, poly) {
    if (!pointInPoly(u0, v0, poly) || !pointInPoly(u1, v0, poly) ||
        !pointInPoly(u1, v1, poly) || !pointInPoly(u0, v1, poly)) return false;
    var i, n = poly.length;
    for (i = 0; i < n; i++) {
      var p = poly[i];
      if (p.x > u0 && p.x < u1 && p.y > v0 && p.y < v1) return false;
    }
    var r = [{ x: u0, y: v0 }, { x: u1, y: v0 }, { x: u1, y: v1 }, { x: u0, y: v1 }];
    for (i = 0; i < n; i++) {
      var a = poly[i], b = poly[(i + 1) % n];
      for (var k = 0; k < 4; k++) if (segmentsCross(a, b, r[k], r[(k + 1) % 4])) return false;
    }
    return true;
  }

  /* Compass direction (degrees from north, clockwise) that a roof face slopes down towards,
   * taken as square to the first edge traced (the gutter) and pointing away from the face. */
  function azimuthFromGutter(points) {
    if (!points || points.length < 3) return 180;
    var c = centroidLL(points), pr = projection(c.lat, c.lng);
    var a = pr.toXY(points[0]), b = pr.toXY(points[1]), m = { x: 0, y: 0 };
    var ex = b.x - a.x, ey = b.y - a.y;
    var nx = ey, ny = -ex;
    if (nx * (m.x - a.x) + ny * (m.y - a.y) > 0) { nx = -nx; ny = -ny; }
    return normAz(Math.atan2(nx, ny) / D2R);
  }

  /*
   * The bearing square to the zone edge that best matches a chosen direction: in practice the
   * ridge or gutter line. Panel rows follow this so they run parallel to the ridge even when
   * the direction was rounded (a "W" button gives 270 degrees on a roof that faces 264).
   * Edges more than maxDiff degrees off are ignored; long edges count for more.
   */
  function edgeAlignedAzimuth(points, azimuth, maxDiff) {
    maxDiff = maxDiff == null ? 30 : maxDiff;
    if (!points || points.length < 3) return azimuth;
    var c = centroidLL(points), pr = projection(c.lat, c.lng), xy = points.map(pr.toXY), best = null;
    for (var i = 0; i < xy.length; i++) {
      var a = xy[i], b = xy[(i + 1) % xy.length];
      var ex = b.x - a.x, ey = b.y - a.y, len = Math.sqrt(ex * ex + ey * ey);
      if (len < 0.5) continue;
      [Math.atan2(ey, -ex), Math.atan2(-ey, ex)].forEach(function (rad) {
        var n = normAz(rad / D2R);
        var diff = Math.abs(((n - azimuth + 540) % 360) - 180);
        if (diff > maxDiff) return;
        var score = len * Math.cos(diff * D2R);
        if (!best || score > best.score) best = { n: n, score: score };
      });
    }
    return best ? best.n : azimuth;
  }

  function compassName(az) {
    var names = ['North', 'North-east', 'East', 'South-east', 'South', 'South-west', 'West', 'North-west'];
    return names[Math.round(normAz(az) / 45) % 8];
  }

  function compassShort(az) {
    var names = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    return names[Math.round(normAz(az) / 45) % 8];
  }

  /* ------------------------------------------------------------------ panel layout */

  /*
   * Fits panels onto one roof face.
   * face: { points: [{lat,lng}...] as seen from above, pitch: degrees, azimuth: degrees (downslope) }
   * Works in the roof's own plane: u runs along the gutter, v runs up the slope (stretched by
   * 1/cos(pitch) so distances are true roof distances). Tries portrait and landscape, several
   * row offsets, and shifts each row sideways on its own, keeping the layout with most panels.
   */
  function layoutFace(face, opts) {
    opts = opts || {};
    var L = opts.panelLength || DEFAULTS.panelLength;
    var W = opts.panelWidth || DEFAULTS.panelWidth;
    var s = opts.setback != null ? opts.setback : DEFAULTS.setback;
    var g = opts.gap != null ? opts.gap : DEFAULTS.gap;
    var pts = face.points || [];
    var empty = { panels: [], count: 0, orientation: null, planArea: 0, roofArea: 0 };
    if (pts.length < 3) return empty;

    var pitch = clamp(face.pitch || 0, 0, 70);
    var cosP = Math.cos(pitch * D2R);
    var az0 = face.azimuth == null ? 180 : face.azimuth;
    // Drawn zones: rows run parallel to the ridge/gutter edge, not to a rounded compass bearing.
    var A = (face.auto || face.regions ? az0 : edgeAlignedAzimuth(pts, az0)) * D2R;
    var sinA = Math.sin(A), cosA = Math.cos(A);
    var c = centroidLL(pts), pr = projection(c.lat, c.lng);
    var xy = pts.map(pr.toXY);
    var planArea = areaXY(xy);

    var uv = xy.map(function (p) {
      var u = p.x * cosA - p.y * sinA;
      var vPlan = -p.x * sinA - p.y * cosA;
      return { x: u, y: vPlan / cosP };
    });
    var minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    uv.forEach(function (p) {
      minU = Math.min(minU, p.x); maxU = Math.max(maxU, p.x);
      minV = Math.min(minV, p.y); maxV = Math.max(maxV, p.y);
    });

    /* Optional usable areas (Google's measured panel spots, slightly enlarged): every
       sample point of a panel must fall inside one of them. Keeps panels off chimneys,
       dormers and roof edges that Google excluded, while the grid itself stays neat. */
    var regions = (face.regions || []).map(function (q) {
      return q.map(pr.toXY).map(function (p) {
        var u = p.x * cosA - p.y * sinA, vPlan = -p.x * sinA - p.y * cosA;
        return { x: u, y: vPlan / cosP };
      });
    });
    if (regions.length) s = 0;
    // Optional outline of the user's own roof (e.g. one half of a semi): panels stay inside it.
    var clip = opts.clip && opts.clip.length >= 3 ? opts.clip.map(pr.toXY).map(function (p) {
      var u = p.x * cosA - p.y * sinA, vPlan = -p.x * sinA - p.y * cosA;
      return { x: u, y: vPlan / cosP };
    }) : null;
    function inRegions(u0, v0, u1, v1) {
      if (clip && !rectInPoly(u0, v0, u1, v1, clip)) return false;
      if (!regions.length) return true;
      var um = (u0 + u1) / 2, vm = (v0 + v1) / 2;
      var pts = [[u0, v0], [um, v0], [u1, v0], [u0, vm], [um, vm], [u1, vm], [u0, v1], [um, v1], [u1, v1]];
      for (var i = 0; i < pts.length; i++) {
        var ok = false;
        for (var k = 0; k < regions.length && !ok; k++) ok = pointInPoly(pts[i][0], pts[i][1], regions[k]);
        if (!ok) return false;
      }
      return true;
    }

    /* ---- Row-by-row layout, the way installers work: rows run parallel to the gutter, each
       row holds as many panels as its width allows, and each row is centred on the zone
       (on a hip end this gives the familiar pyramid, e.g. 5 along the gutter and 3 above).
       Tidy mode turns it into one clean rectangle when that keeps at least 85% of the panels;
       "Most panels" on drawn zones may also mix portrait and landscape rows. ---- */
    var cu = 0, cv = 0;
    uv.forEach(function (p) { cu += p.x; cv += p.y; });
    cu /= uv.length; cv /= uv.length;

    function fits(u, v, w, h) {
      return rectInPoly(u - s, v - s, u + w + s, v + h + s, uv) && inRegions(u, v, u + w, v + h);
    }

    /* Where one panel can start along a row: intervals of u, scanned then sharpened to ~1 mm. */
    var SCAN = face.auto ? 0.1 : 0.05;
    function rowIntervals(v, w, h) {
      var lo = minU + s, hi = maxU - s - w, out = [];
      if (hi < lo - 1e-9) return out;
      var n = Math.max(1, Math.ceil((hi - lo) / SCAN)), xs = [], ok = [], i;
      for (i = 0; i <= n; i++) { var u = lo + (hi - lo) * i / n; xs.push(u); ok.push(fits(u, v, w, h)); }
      var edge = function (bad, good) {
        for (var k = 0; k < 14; k++) { var m = (bad + good) / 2; if (fits(m, v, w, h)) good = m; else bad = m; }
        return good;
      };
      for (i = 0; i <= n; i++) {
        if (!ok[i]) continue;
        var j = i;
        while (j < n && ok[j + 1]) j++;
        out.push({ a: i > 0 ? edge(xs[i - 1], xs[i]) : xs[i], b: j < n ? edge(xs[j + 1], xs[j]) : xs[j] });
        i = j;
      }
      return out;
    }

    var rowCache = {};
    function row(v, w, h) {
      var key = Math.round(v * 1000) + '|' + w;
      if (rowCache[key]) return rowCache[key];
      var P = w + g, best = { n: 0 };
      rowIntervals(v, w, h).forEach(function (iv) {
        var n = Math.floor((iv.b - iv.a) / P + 1e-9) + 1;
        var mid = (iv.a + iv.b - (n - 1) * P) / 2 + (n * P - g) / 2;
        if (n > best.n || (n === best.n && Math.abs(mid - cu) < Math.abs(best.mid - cu))) best = { n: n, a: iv.a, b: iv.b, mid: mid };
      });
      rowCache[key] = best;
      return best;
    }

    /* Trial heights for the first row: evenly spaced, plus (drawn zones) where a row edge sits
       exactly at the edge gap from one of the zone's corners. */
    var STEPS = face.auto ? 8 : 24;
    function starts(step, size) {
      var base = minV + s, list = [], seen = {};
      var add = function (o) { var k = Math.round(o * 1000); if (!seen[k]) { seen[k] = true; list.push(o); } };
      for (var i = 0; i < STEPS; i++) add(base + i * step / STEPS);
      if (!face.auto) uv.forEach(function (p) {
        [p.y + s, p.y - s - size].forEach(function (e) { add(base + (((e - base) % step) + step) % step); });
      });
      return list;
    }

    function stack(w, h, v0) {
      var rows = [];
      for (var v = v0; v + h + s <= maxV + 1e-9; v += h + g) {
        var r = row(v, w, h);
        if (r.n) rows.push({ v: v, w: w, h: h, r: r, n: r.n });
      }
      return rows;
    }
    function total(rows) { var n = 0; rows.forEach(function (r) { n += r.n; }); return n; }
    function vOff(rows) { return rows.length ? Math.abs((rows[0].v + rows[rows.length - 1].v + rows[rows.length - 1].h) / 2 - cv) : 0; }

    /* Largest full rectangle within a stack: consecutive rows sharing one run of m panels. */
    function bestRect(rows) {
      var best = null;
      for (var i = 0; i < rows.length; i++) {
        var mMax = Infinity;
        for (var j = i; j < rows.length; j++) {
          if (j > i && Math.abs(rows[j].v - rows[j - 1].v - (rows[j].h + g)) > 1e-6) break;
          mMax = Math.min(mMax, rows[j].n);
          var P = rows[j].w + g;
          for (var m = mMax; m >= 1; m--) {
            var lo = -Infinity, hi = Infinity;
            for (var k = i; k <= j; k++) { lo = Math.max(lo, rows[k].r.a); hi = Math.min(hi, rows[k].r.b - (m - 1) * P); }
            if (lo <= hi + 1e-9) {
              var area = m * (j - i + 1);
              if (!best || area > best.area) best = { area: area, i: i, j: j, m: m, lo: lo, hi: hi };
              break;
            }
          }
        }
      }
      return best;
    }

    function bestSingle(w, h) {
      var best = null, rect = null;
      starts(h + g, h).forEach(function (v0) {
        var rows = stack(w, h, v0), n = total(rows);
        if (!n) return;
        var off = vOff(rows);
        if (!best || n > best.n || (n === best.n && off < best.off - 1e-6)) best = { n: n, rows: rows, off: off };
        var rc = bestRect(rows);
        if (rc) {
          var sub = rows.slice(rc.i, rc.j + 1), ro = vOff(sub);
          if (!rect || rc.area > rect.area || (rc.area === rect.area && ro < rect.off - 1e-6)) rect = { area: rc.area, rows: sub, m: rc.m, lo: rc.lo, hi: rc.hi, off: ro };
        }
      });
      return best ? { w: w, h: h, n: best.n, rows: best.rows, rect: rect } : null;
    }

    var memo = {};
    function mixedFrom(v) {
      var key = Math.round(v * 1000);
      if (memo[key]) return memo[key];
      var best = { n: 0, rows: [] };
      [[W, L], [L, W]].forEach(function (d) {
        var w = d[0], h = d[1];
        if (v + h + s > maxV + 1e-9) return;
        var r = row(v, w, h), rest = mixedFrom(v + h + g), n = r.n + rest.n;
        if (n > best.n) best = { n: n, rows: (r.n ? [{ v: v, w: w, h: h, r: r, n: r.n }] : []).concat(rest.rows) };
      });
      memo[key] = best;
      return best;
    }

    var tidy = opts.tidy !== false && opts.tidy !== 0;
    var por = bestSingle(W, L), lan = bestSingle(L, W);
    // Portrait is the norm on UK roofs; landscape only when it fits clearly more.
    var pick = !lan || (por && !(lan.n > Math.max(por.n * 1.15, por.n + 1))) ? por : lan;
    var use = [], orientation = null;
    function place(rows, m, lo, hi) {
      rows.forEach(function (r) {
        var P = r.w + g, n = m || r.n;
        var a = m ? lo : r.r.a, b = m ? hi : r.r.b - (n - 1) * P;
        var u0 = Math.max(a, Math.min(b, cu - (n * P - g) / 2));
        for (var k = 0; k < n; k++) use.push([u0 + k * P, r.v, u0 + k * P + r.w, r.v + r.h]);
      });
    }
    if (pick) {
      orientation = pick.w === W ? 'portrait' : 'landscape';
      var rc = pick.rect;
      if (tidy && rc && (face.auto || rc.area >= 0.85 * pick.n)) {
        place(rc.rows, rc.m, rc.lo, rc.hi);
      } else if (tidy) {
        var longest = 0;
        pick.rows.forEach(function (r) { longest = Math.max(longest, r.n); });
        place(pick.rows.filter(function (r) { return r.n >= 0.4 * longest; }));
      } else {
        var mix = null;
        if (!face.auto) {
          var seenV = {};
          starts(L + g, L).concat(starts(W + g, W)).forEach(function (v0) {
            var k = Math.round(v0 * 1000);
            if (seenV[k]) return;
            seenV[k] = true;
            var m = mixedFrom(v0);
            if (m.n && (!mix || m.n > mix.n)) mix = m;
          });
        }
        if (mix && mix.n > pick.n) {
          place(mix.rows);
          var kinds = {};
          mix.rows.forEach(function (r) { kinds[r.w === W ? 'portrait' : 'landscape'] = true; });
          orientation = Object.keys(kinds).length > 1 ? 'mixed' : Object.keys(kinds)[0];
        } else place(pick.rows);
      }
    }
    if (!use.length) orientation = null;

    function back(u, v) {
      var vp = v * cosP;
      return pr.toLL({ x: u * cosA - vp * sinA, y: -u * sinA - vp * cosA });
    }
    var panels = use.map(function (r) {
      return {
        corners: [back(r[0], r[1]), back(r[2], r[1]), back(r[2], r[3]), back(r[0], r[3])],
        center: back((r[0] + r[2]) / 2, (r[1] + r[3]) / 2)
      };
    });
    return { panels: panels, count: panels.length, orientation: orientation, planArea: planArea, roofArea: planArea / cosP };
  }

  /*
   * Makes a face's panels look like a real installation: the largest full rectangle of
   * panels if it keeps at least minShare of them (Google faces always use the rectangle,
   * as their outlines are irregular); otherwise the stepped layout without stubby part-rows
   * (rows under 40% of the longest row), which suits traced hip ends.
   */
  function tidyBlock(rects, du, dv, minShare) {
    if (minShare == null) minShare = 0.7;
    var u0 = Infinity, v0 = Infinity;
    rects.forEach(function (r) { u0 = Math.min(u0, r[0]); v0 = Math.min(v0, r[1]); });
    var cells = {}, R = 0, C = 0;
    rects.forEach(function (r) {
      var i = Math.round((r[1] - v0) / dv), j = Math.round((r[0] - u0) / du);
      cells[i + ',' + j] = r; R = Math.max(R, i + 1); C = Math.max(C, j + 1);
    });
    var best = null;
    for (var i0 = 0; i0 < R; i0++) for (var i1 = i0; i1 < R; i1++) {
      for (var j0 = 0; j0 < C; j0++) for (var j1 = j0; j1 < C; j1++) {
        var area = (i1 - i0 + 1) * (j1 - j0 + 1);
        if (best && area <= best.area) continue;
        var full = true;
        for (var i = i0; i <= i1 && full; i++) for (var j = j0; j <= j1 && full; j++) if (!cells[i + ',' + j]) full = false;
        if (full) best = { area: area, i0: i0, i1: i1, j0: j0, j1: j1 };
      }
    }
    if (best && best.area >= minShare * rects.length) {
      var out = [];
      for (var a = best.i0; a <= best.i1; a++) for (var b = best.j0; b <= best.j1; b++) out.push(cells[a + ',' + b]);
      return out;
    }
    var rows = {}, longest = 0;
    rects.forEach(function (r) { var k = Math.round((r[1] - v0) / dv); rows[k] = (rows[k] || 0) + 1; longest = Math.max(longest, rows[k]); });
    return rects.filter(function (r) { return rows[Math.round((r[1] - v0) / dv)] >= 0.4 * longest; });
  }

  /* Corners of a panel drawn from its centre (used for Google Solar API panels). */
  function panelCorners(center, azimuth, pitch, alongSlope, across) {
    var pr = projection(center.lat, center.lng);
    var A = azimuth * D2R, sinA = Math.sin(A), cosA = Math.cos(A);
    var hv = alongSlope * Math.cos((pitch || 0) * D2R) / 2, hu = across / 2;
    function pt(u, vp) { return pr.toLL({ x: u * cosA - vp * sinA, y: -u * sinA - vp * cosA }); }
    return [pt(-hu, -hv), pt(hu, -hv), pt(hu, hv), pt(-hu, hv)];
  }

  /* ------------------------------------------------------------------ yield model */

  function clearnessIndex(lat) {
    var f = clamp(1 - 0.011 * (lat - 51.5), 0.85, 1.12);
    return KT_SOUTH_ENGLAND.map(function (k) { return k * f; });
  }

  function erbsMonthlyDiffuse(kt, sunsetHourAngleDeg) {
    if (sunsetHourAngleDeg <= 81.4) return 1.391 - 3.560 * kt + 4.189 * kt * kt - 2.137 * kt * kt * kt;
    return 1.311 - 3.022 * kt + 3.427 * kt * kt - 1.821 * kt * kt * kt;
  }

  /*
   * Sunlight on a tilted plane, kWh/m2 per month, from an hourly simulation of a typical year.
   * tilt: degrees from flat; azimuth: degrees from north the face points to (180 = south).
   */
  function planeIrradiation(lat, tilt, azimuth) {
    var phi = lat * D2R, beta = tilt * D2R, A = azimuth * D2R;
    var nE = Math.sin(beta) * Math.sin(A), nN = Math.sin(beta) * Math.cos(A), nU = Math.cos(beta);
    var kt = clearnessIndex(lat);
    var rho = 0.2;
    var poa = new Array(12).fill(0), ghi = new Array(12).fill(0);
    var day = 0;
    for (var m = 0; m < 12; m++) {
      for (var d = 0; d < DAYS_IN_MONTH[m]; d++) {
        day++;
        var delta = 23.45 * D2R * Math.sin(2 * Math.PI * (284 + day) / 365);
        var i0 = 1367 * (1 + 0.033 * Math.cos(2 * Math.PI * day / 365));
        var ws = Math.acos(clamp(-Math.tan(phi) * Math.tan(delta), -1, 1)) / D2R;
        var kd = clamp(erbsMonthlyDiffuse(kt[m], ws), 0.1, 1);
        for (var step = 0; step < 48; step++) {
          var w = (step * 0.5 + 0.25 - 12) * 15 * D2R;
          var sU = Math.sin(phi) * Math.sin(delta) + Math.cos(phi) * Math.cos(delta) * Math.cos(w);
          if (sU <= 0) continue;
          var sE = -Math.cos(delta) * Math.sin(w);
          var sN = Math.cos(phi) * Math.sin(delta) - Math.sin(phi) * Math.cos(delta) * Math.cos(w);
          var g0h = i0 * sU;
          var gh = kt[m] * g0h;
          var dh = kd * gh, bh = gh - dh;
          var cosT = Math.max(0, nE * sE + nN * sN + nU * sU);
          var rb = Math.min(cosT / Math.max(sU, 0.05), 8);
          var ai = bh / g0h;
          var diffuse = dh * (ai * rb + (1 - ai) * (1 + Math.cos(beta)) / 2);
          var refl = gh * rho * (1 - Math.cos(beta)) / 2;
          poa[m] += (bh * rb + diffuse + refl) * 0.5 / 1000;
          ghi[m] += gh * 0.5 / 1000;
        }
      }
    }
    return { monthly: poa, annual: sum(poa), ghiMonthly: ghi, ghiAnnual: sum(ghi) };
  }

  /* kWh per kWp per month for a face, after system losses and temperature/low-light losses. */
  function yieldPerKwp(lat, tilt, azimuth, systemLossPct) {
    var loss = (systemLossPct == null ? DEFAULTS.systemLoss : systemLossPct) / 100;
    var pr = (1 - loss) * 0.94;
    var irr = planeIrradiation(lat, tilt, azimuth);
    var monthly = irr.monthly.map(function (x) { return x * pr; });
    return { monthly: monthly, annual: sum(monthly), irradiation: irr.annual };
  }

  /* Best pitch for a south face at this latitude, and its yield (searched in 1 degree steps). */
  var bestCache = {};
  function bestOrientation(lat, systemLossPct) {
    var key = lat.toFixed(1) + '|' + systemLossPct;
    if (bestCache[key]) return bestCache[key];
    var best = { tilt: 0, annual: 0 };
    for (var t = 20; t <= 50; t += 1) {
      var y = yieldPerKwp(lat, t, 180, systemLossPct).annual;
      if (y > best.annual) best = { tilt: t, annual: y };
    }
    bestCache[key] = best;
    return best;
  }

  /* Share of the best possible yield this pitch/orientation gets (1 = ideal). */
  function orientationFactor(lat, tilt, azimuth, systemLossPct) {
    return yieldPerKwp(lat, tilt, azimuth, systemLossPct).annual / bestOrientation(lat, systemLossPct).annual;
  }

  /* Normalised monthly shape (sums to 1) for spreading an annual figure over months. */
  function monthlyShape(lat, tilt, azimuth) {
    var m = planeIrradiation(lat, tilt, azimuth).monthly, t = sum(m);
    return m.map(function (x) { return t > 0 ? x / t : 1 / 12; });
  }

  /* ------------------------------------------------------------------ Google Solar API */

  /*
   * Reads a buildingInsights:findClosest response.
   * Returns roof faces (segments) and every candidate panel in Google's placement order
   * (Google's configs use "the first N panels", best first).
   */
  function parseBuildingInsights(bi) {
    var sp = (bi && bi.solarPotential) || {};
    var segs = (sp.roofSegmentStats || []).map(function (s, i) {
      return {
        index: i,
        pitch: s.pitchDegrees || 0,
        azimuth: s.azimuthDegrees || 0,
        area: (s.stats && s.stats.areaMeters2) || 0,
        groundArea: (s.stats && s.stats.groundAreaMeters2) || 0,
        center: s.center ? { lat: s.center.latitude, lng: s.center.longitude } : null
      };
    });
    var panels = (sp.solarPanels || []).map(function (p) {
      return {
        center: { lat: p.center.latitude, lng: p.center.longitude },
        orientation: p.orientation || 'PORTRAIT',
        segmentIndex: p.segmentIndex || 0,
        dcKwh: p.yearlyEnergyDcKwh || 0
      };
    });
    return {
      center: bi && bi.center ? { lat: bi.center.latitude, lng: bi.center.longitude } : null,
      imageryQuality: bi && bi.imageryQuality,
      imageryDate: bi && bi.imageryDate ? bi.imageryDate.year + '-' + String(bi.imageryDate.month).padStart(2, '0') : null,
      maxPanels: sp.maxArrayPanelsCount || panels.length,
      panelWatts: sp.panelCapacityWatts || 400,
      panelHeight: sp.panelHeightMeters || 1.879,
      panelWidth: sp.panelWidthMeters || 1.045,
      maxSunshineHours: sp.maxSunshineHoursPerYear || null,
      roofArea: (sp.wholeRoofStats && sp.wholeRoofStats.areaMeters2) || null,
      carbonKgPerMwh: sp.carbonOffsetFactorKgPerMwh || null,
      segments: segs,
      panels: panels
    };
  }

  /* Map outline of each Google panel (long side runs down the slope for PORTRAIT). */
  function googlePanelOutline(model, panel) {
    var seg = model.segments[panel.segmentIndex] || { azimuth: 180, pitch: 0 };
    var portrait = panel.orientation !== 'LANDSCAPE';
    var along = portrait ? model.panelHeight : model.panelWidth;
    var across = portrait ? model.panelWidth : model.panelHeight;
    return panelCorners(panel.center, seg.azimuth, seg.pitch, along, across);
  }

  function convexHull(pts) {
    var p = pts.slice().sort(function (a, b) { return a.x - b.x || a.y - b.y; });
    if (p.length < 3) return p;
    function turn(o, a, b) { return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x); }
    var lower = [], upper = [], i;
    for (i = 0; i < p.length; i++) {
      while (lower.length >= 2 && turn(lower[lower.length - 2], lower[lower.length - 1], p[i]) <= 0) lower.pop();
      lower.push(p[i]);
    }
    for (i = p.length - 1; i >= 0; i--) {
      while (upper.length >= 2 && turn(upper[upper.length - 2], upper[upper.length - 1], p[i]) <= 0) upper.pop();
      upper.push(p[i]);
    }
    upper.pop(); lower.pop();
    return lower.concat(upper);
  }

  /*
   * Turns a Google buildingInsights model into roof faces for the layout engine.
   * Each face keeps Google's pitch and measured yield, uses the spots where Google found
   * room for panels as its usable area, and has its direction squared to the house: roof
   * faces of one building are normally 90 degrees apart, so directions within 15 degrees
   * of the building's main axes are snapped to them.
   */
  function googleFaces(model, opts) {
    opts = opts || {};
    var tol = opts.regionTolerance != null ? opts.regionTolerance : 0.15;
    var bySeg = {};
    model.panels.forEach(function (p) { (bySeg[p.segmentIndex] = bySeg[p.segmentIndex] || []).push(p); });

    // Main axes of the building from all faces, weighted by roof area (angles taken modulo 90)
    var sx = 0, sy = 0;
    model.segments.forEach(function (sg) {
      if (!bySeg[sg.index] || sg.pitch < 5) return;
      var a = 4 * sg.azimuth * D2R, w = sg.area || 1;
      sx += w * Math.cos(a); sy += w * Math.sin(a);
    });
    var axis = (sx || sy) ? normAz(Math.atan2(sy, sx) / D2R / 4) : null;

    var c0 = model.center || model.panels[0].center;
    var pr = projection(c0.lat, c0.lng);
    var faces = [];
    model.segments.forEach(function (sg) {
      var ps = bySeg[sg.index];
      if (!ps || !ps.length) return;
      var az = sg.azimuth;
      if (axis !== null && sg.pitch >= 5) {
        var k = Math.round((az - axis) / 90), snapped = normAz(axis + k * 90);
        var diff = Math.abs(((az - snapped + 540) % 360) - 180);
        if (diff <= 15) az = snapped;
      }
      var portraitAlong = model.panelHeight, portraitAcross = model.panelWidth;
      var regions = ps.map(function (p) {
        var portrait = p.orientation !== 'LANDSCAPE';
        var along = (portrait ? portraitAlong : portraitAcross) + 2 * tol;
        var across = (portrait ? portraitAcross : portraitAlong) + 2 * tol;
        return panelCorners(p.center, sg.azimuth, sg.pitch, along, across);
      });
      var hull = convexHull([].concat.apply([], regions.map(function (q) { return q.map(pr.toXY); }))).map(pr.toLL);
      var dc = 0;
      ps.forEach(function (p) { dc += p.dcKwh; });
      faces.push({
        auto: true,
        segmentIndex: sg.index,
        points: hull,
        regions: regions,
        pitch: Math.round(sg.pitch),
        azimuth: Math.round(az),
        googlePanels: ps.length,
        googleDcPerKwp: dc / (ps.length * model.panelWatts / 1000)
      });
    });
    return faces;
  }

  /* Separating-axis test: do two convex quads (x/y metres) overlap by more than 2 cm? */
  function quadsOverlap(a, b) {
    var polys = [a, b];
    for (var p = 0; p < 2; p++) {
      var q = polys[p];
      for (var i = 0; i < q.length; i++) {
        var j = (i + 1) % q.length;
        var nx = q[j].y - q[i].y, ny = q[i].x - q[j].x;
        var len = Math.sqrt(nx * nx + ny * ny) || 1;
        nx /= len; ny /= len;
        var aMin = Infinity, aMax = -Infinity, bMin = Infinity, bMax = -Infinity, k, d;
        for (k = 0; k < a.length; k++) { d = a[k].x * nx + a[k].y * ny; aMin = Math.min(aMin, d); aMax = Math.max(aMax, d); }
        for (k = 0; k < b.length; k++) { d = b[k].x * nx + b[k].y * ny; bMin = Math.min(bMin, d); bMax = Math.max(bMax, d); }
        if (aMax - bMin < 0.02 || bMax - aMin < 0.02) return false;
      }
    }
    return true;
  }

  /*
   * faces: already laid out, best first. Panels that overlap a panel on a better face are
   * dropped, then Google faces left with fewer than minPanels panels are cleared.
   */
  function removeOverlaps(faces, minPanels) {
    var all = [];
    faces.forEach(function (f) { if (f.layout) all = all.concat(f.layout.panels); });
    if (!all.length) return;
    var c = centroidLL(all.map(function (p) { return p.center; })), pr = projection(c.lat, c.lng);
    var kept = [];
    faces.forEach(function (f) {
      if (!f.layout) return;
      var mine = [];
      f.layout.panels.forEach(function (p) {
        var q = p.corners.map(pr.toXY);
        for (var i = 0; i < kept.length; i++) if (quadsOverlap(q, kept[i])) return;
        mine.push({ p: p, q: q });
      });
      if (f.auto && mine.length < (minPanels || 1)) mine = [];
      f.layout.panels = mine.map(function (m) { return m.p; });
      f.layout.count = mine.length;
      mine.forEach(function (m) { kept.push(m.q); });
    });
  }

  /* ------------------------------------------------------------------ money */

  /*
   * monthlyGen: AC kWh per month in year one.  kwp: system size.  opts: settings.
   * Self-use model: of each month's demand, a share (homeDay) can line up with sunshine;
   * direct use saturates smoothly as generation grows. A battery moves leftover daytime
   * generation into the evening, limited by its size, the leftover and the evening demand.
   */
  function finance(monthlyGen, kwp, opts) {
    var o = Object.assign({}, DEFAULTS, opts || {});
    var wsum = sum(USE_WEIGHTS);
    var direct = 0, battery = 0, exported = 0, gen = sum(monthlyGen);
    var monthly = [];
    for (var m = 0; m < 12; m++) {
      var G = monthlyGen[m];
      var C = o.annualUse * USE_WEIGHTS[m] / wsum;
      var day = C * o.homeDay;
      var S = day > 0 ? day * (1 - Math.exp(-G / day)) : 0;
      var excess = Math.max(0, G - S);
      var evening = Math.max(0, C - S);
      var days = DAYS_IN_MONTH[m];
      var B = 0;
      if (o.batteryKwh > 0) {
        var perDay = Math.min(o.batteryKwh * 0.9, excess / days, evening / days);
        B = perDay * days * 0.85 * 0.9;
      }
      var E = Math.max(0, excess - B / 0.9);
      direct += S; battery += B; exported += E;
      monthly.push({ gen: G, use: C, selfUse: S + B, exported: E });
    }
    var pvCost = kwp > 0 ? o.fixedCost + o.costPerKwp * kwp : 0;
    var batteryCost = batteryPrice(o.batteryKwh, o);
    var cost = pvCost + batteryCost;
    var imp = o.importPrice / 100, exp = o.exportPrice / 100;
    var year1 = (direct + battery) * imp + exported * exp;

    var cumulative = -cost, payback = null, net = -cost, yearly = [];
    for (var y = 1; y <= o.years; y++) {
      var fade = Math.pow(1 - o.degradation / 100, y - 1);
      var rise = Math.pow(1 + o.priceRise / 100, y - 1);
      var saving = ((direct + battery) * imp * rise + exported * exp) * fade;
      var spend = (y === 12 && kwp > 0) ? o.inverterReplace : 0;
      if (batteryCost && y === o.batteryLife + 1) spend += batteryCost * o.batteryReplaceShare;
      var before = cumulative;
      cumulative += saving - spend;
      if (payback === null && cumulative >= 0 && saving > 0) {
        payback = (y - 1) + (-before) / Math.max(saving - spend, 1e-9);
      }
      yearly.push(cumulative);
    }
    net = cumulative;
    return {
      generation: gen,
      selfUse: direct + battery,
      selfUseShare: gen > 0 ? (direct + battery) / gen : 0,
      coverShare: o.annualUse > 0 ? (direct + battery) / o.annualUse : 0,
      exported: exported,
      pvCost: pvCost,
      batteryCost: batteryCost,
      cost: cost,
      savingYear1: year1,
      billSaving: (direct + battery) * imp,
      exportIncome: exported * exp,
      payback: payback,
      net: net,
      cumulative: yearly,
      co2Kg: gen * o.co2PerKwh,
      monthly: monthly
    };
  }

  function batteryPrice(kwh, o) {
    o = o || DEFAULTS;
    return kwh > 0 ? (o.batteryFixedCost || 0) + kwh * o.batteryCostPerKwh : 0;
  }

  /*
   * The best battery for a given set of panels. Every size from 1 to 20 kWh is run through the
   * same month-by-month model as the money figures; the ideal size is the one with the best
   * 25-year gain (including a replacement when the battery wears out), but never bigger than
   * the size that is still filled and emptied on an average day in the sunniest month.
   */
  function idealBattery(monthlyGen, kwp, opts) {
    var o = Object.assign({}, DEFAULTS, opts || {}, { batteryKwh: 0 });
    var base = finance(monthlyGen, kwp, o);
    var curve = [], best = null, maxSaving = 0;
    for (var kwh = 1; kwh <= 20 + 1e-9; kwh += 0.5) {
      var f = finance(monthlyGen, kwp, Object.assign({}, o, { batteryKwh: kwh }));
      var point = {
        kwh: kwh, cost: f.batteryCost, saving: f.savingYear1 - base.savingYear1, gain: f.net - base.net,
        selfUseShare: f.selfUseShare, coverShare: f.coverShare
      };
      curve.push(point);
      maxSaving = Math.max(maxSaving, point.saving);
      if (!best || point.gain > best.gain + 1e-6) best = point;
    }
    // smallest size that already gives 95% of the most any battery could save here
    var useful = curve.filter(function (p) { return p.saving >= 0.95 * maxSaving; })[0] || curve[curve.length - 1];
    var pickIt = best.gain > 0 ? (best.kwh <= useful.kwh ? best : useful) : useful;
    return {
      kwh: pickIt.kwh,
      usefulKwh: useful.kwh,
      worthIt: best.gain > 0,
      cost: pickIt.cost,
      yearlySaving: pickIt.saving,
      payback: pickIt.saving > 0 ? pickIt.cost / pickIt.saving : null,
      gain: pickIt.gain,
      selfUseBefore: base.selfUseShare, selfUseAfter: pickIt.selfUseShare,
      coverBefore: base.coverShare, coverAfter: pickIt.coverShare,
      curve: curve
    };
  }

  /*
   * panelMonthly: array (best panel first) of 12-month AC kWh for each panel.
   * Tries every panel count and returns the one with the best 25-year return and the
   * one with the quickest payback.
   */
  function bestSize(panelMonthly, panelWatts, opts) {
    var acc = new Array(12).fill(0), best = null, quickest = null;
    for (var n = 1; n <= panelMonthly.length; n++) {
      for (var m = 0; m < 12; m++) acc[m] += panelMonthly[n - 1][m];
      var f = finance(acc.slice(), n * panelWatts / 1000, opts);
      if (!best || f.net > best.net) best = { n: n, net: f.net, payback: f.payback };
      if (f.payback !== null && (!quickest || f.payback < quickest.payback)) quickest = { n: n, net: f.net, payback: f.payback };
    }
    return { best: best, quickest: quickest };
  }

  var Solar = {
    DEFAULTS: DEFAULTS,
    MONTHS: MONTHS,
    projection: projection,
    shiftLL: shiftLL,
    centroidLL: centroidLL,
    areaLL: areaLL,
    pointInPoly: pointInPoly,
    rectInPoly: rectInPoly,
    azimuthFromGutter: azimuthFromGutter,
    edgeAlignedAzimuth: edgeAlignedAzimuth,
    compassName: compassName,
    compassShort: compassShort,
    layoutFace: layoutFace,
    panelCorners: panelCorners,
    planeIrradiation: planeIrradiation,
    yieldPerKwp: yieldPerKwp,
    bestOrientation: bestOrientation,
    orientationFactor: orientationFactor,
    monthlyShape: monthlyShape,
    parseBuildingInsights: parseBuildingInsights,
    googlePanelOutline: googlePanelOutline,
    googleFaces: googleFaces,
    convexHull: convexHull,
    quadsOverlap: quadsOverlap,
    removeOverlaps: removeOverlaps,
    tidyBlock: tidyBlock,
    finance: finance,
    bestSize: bestSize,
    idealBattery: idealBattery,
    batteryPrice: batteryPrice,
    sum: sum
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = Solar;
  else root.Solar = Solar;
})(typeof window !== 'undefined' ? window : this);
