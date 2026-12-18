/*
 * My Solar Project - calculation engine.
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

  /* Shown on the welcome screen and in every PDF report. */
  var DISCLAIMER = 'My Solar Project is provided in good faith and with the best intent. Its figures are estimates ' +
    'based on the roof you draw, PVGIS sun data and the information you enter, and they may be inaccurate or incomplete. ' +
    'The developer is not responsible for the outcome of any decision made using it, or for the accuracy of its information. ' +
    'It is not a quotation: before you buy, ask an MCS-certified installer to survey the roof and confirm the layout, output and price.';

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
    fixedCost: 1000,        // GBP scaffolding, labour, wiring and isolators (the inverter is separate)
    inverterCost: 600,      // GBP inverter, fixed part
    inverterPerKwp: 100,    // GBP inverter, per kWp (bigger systems need a bigger inverter)
    costPerKwp: 1150,       // GBP per kWp of panels
    batteryKwh: 0,          // kWh battery
    batteryCostPerKwh: 420, // GBP per kWh of battery, installed alongside the panels
    batteryFixedCost: 900,  // GBP fixed part of a battery install (hybrid inverter or charger, wiring)
    batteryLife: 12,        // years before the battery is replaced
    batteryReplaceShare: 0.6, // replacement cost as a share of today's battery cost
    priceRise: 2,           // % a year electricity price rise
    degradation: 0.5,       // % a year panel output loss
    years: 25,
    co2PerKwh: 0.18,        // kg CO2 per kWh of grid electricity displaced (approximate)
    minPanels: 4,           // smallest group worth fitting on a Google roof face
    tidy: 1,                // 1 = tidy rectangular blocks, 0 = squeeze in the most panels
    orient: 0,              // panel orientation: 0 = mix (best fit), 1 = portrait only, 2 = landscape only
    obstacleGap: 0.2,       // m kept clear around an obstacle area (roof window, chimney)
    dotRadius: 0.3,         // m clear radius around an obstacle dot (vent pipe, aerial)

    // Car charged at home
    car: 0,                 // 1 = a car (electric or plug-in hybrid) is charged at home
    carKwh: 15,             // kWh drawn from the wall per charge
    carCharges: 5,          // charges a week
    carStart: 18,           // clock hour charging can start (18.5 = 18:30)
    carEnd: 7,              // clock hour it must be finished by
    carPower: 7,            // kW charger
    carSolar: 0,            // 1 = charger follows spare solar, then tops up from the grid before the finish time
    carFromBattery: 1,      // 1 = the home battery may charge the car
    // Heat pump
    heatPump: 0,            // 1 = heat pump
    heatPumpKwh: 3500,      // kWh of electricity a year (heating and hot water)
    // Cheap night rate (for example an EV tariff)
    offPeak: 0,             // 1 = a cheap rate for some hours
    offPeakPrice: 7.5,      // p/kWh
    offPeakStart: 23.5,     // clock hour it starts
    offPeakEnd: 5.5,        // clock hour it ends
    gridCharge: 1,          // 1 = on a night rate, the battery may be filled from the grid in the cheap hours
    batteryPower: 0         // kW battery charge/discharge limit (0 = half its size, 2.5 to 6 kW)
  };

  /* Half-hourly model: how use spreads over a day and how the heating season runs. */
  var STEPS = 48, DT = 0.5;
  // Typical UK home on a weekday, by clock hour (evening peak, low overnight)
  var HOUSE_HOURLY = [0.55, 0.45, 0.40, 0.38, 0.38, 0.42, 0.60, 0.90, 1.00, 0.95, 0.90, 0.90,
    0.95, 0.90, 0.85, 0.90, 1.10, 1.50, 1.70, 1.60, 1.40, 1.20, 0.95, 0.75];
  // Heat pump space heating by clock hour (night set-back, morning and evening comfort)
  var HEAT_HOURLY = [0.5, 0.5, 0.5, 0.5, 0.5, 0.8, 1.4, 1.4, 1.4, 0.9, 0.9, 0.9,
    0.9, 0.9, 0.9, 0.9, 1.3, 1.3, 1.3, 1.3, 1.3, 1.3, 0.7, 0.7];
  // Heating degree days, central England (base 15.5 C): how heating need spreads over the year
  var HDD = [340, 295, 270, 200, 125, 55, 25, 30, 65, 150, 250, 320];
  var HEAT_HOT_WATER = 0.2;  // share of heat pump electricity used for hot water (all year)
  // Three kinds of day in each month, so batteries see sunny and dull days, not just the average
  var WEATHER = [{ f: 1.6, w: 1 / 3 }, { f: 1.0, w: 1 / 3 }, { f: 0.4, w: 1 / 3 }];
  var BAT_USABLE = 0.95, BAT_EFF = Math.sqrt(0.9);  // 90% round trip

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

  /* True if the axis-aligned rectangle [u0,u1]x[v0,v1] overlaps the polygon at all. */
  function rectHitsPoly(u0, v0, u1, v1, poly) {
    var i, n = poly.length;
    for (i = 0; i < n; i++) if (poly[i].x > u0 && poly[i].x < u1 && poly[i].y > v0 && poly[i].y < v1) return true;
    if (pointInPoly(u0, v0, poly) || pointInPoly(u1, v0, poly) || pointInPoly(u1, v1, poly) || pointInPoly(u0, v1, poly)) return true;
    var r = [{ x: u0, y: v0 }, { x: u1, y: v0 }, { x: u1, y: v1 }, { x: u0, y: v1 }];
    for (i = 0; i < n; i++) {
      var a = poly[i], b = poly[(i + 1) % n];
      for (var k = 0; k < 4; k++) if (segmentsCross(a, b, r[k], r[(k + 1) % 4])) return true;
    }
    return false;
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

  /* Outward bearing of edge i (corner i to corner i+1): the way the roof slopes down if that edge is the gutter. */
  function edgeOutwardAzimuth(points, i) {
    var c = centroidLL(points), pr = projection(c.lat, c.lng), n = points.length, xy = points.map(pr.toXY);
    var area = 0;
    for (var k = 0; k < n; k++) { var p = xy[k], q = xy[(k + 1) % n]; area += p.x * q.y - q.x * p.y; }
    var a = xy[i % n], b = xy[(i + 1) % n], ex = b.x - a.x, ey = b.y - a.y;
    // anticlockwise outline: the outside is on the right of each edge
    var nx = area > 0 ? ey : -ey, ny = area > 0 ? -ex : ex;
    return normAz(Math.atan2(nx, ny) / D2R) + 0;   // + 0 turns -0 into 0
  }

  /* Which edge is the gutter of a slope facing this way: the longest edge facing within 35° of it, else the closest. */
  function gutterEdge(points, azimuth) {
    var c = centroidLL(points), pr = projection(c.lat, c.lng), n = points.length, xy = points.map(pr.toXY);
    var best = -1, bestLen = 0, closest = 0, closestCos = -2;
    for (var i = 0; i < n; i++) {
      var cs = Math.cos((edgeOutwardAzimuth(points, i) - azimuth) * D2R);
      var len = Math.hypot(xy[(i + 1) % n].x - xy[i].x, xy[(i + 1) % n].y - xy[i].y);
      if (cs > closestCos) { closestCos = cs; closest = i; }
      if (cs >= Math.cos(35 * D2R) - 1e-9 && len > bestLen) { bestLen = len; best = i; }
    }
    return best >= 0 ? best : closest;
  }

  /* The edge of a zone nearest a point, and how far it is in metres. */
  function nearestEdge(points, p) {
    var c = centroidLL(points), pr = projection(c.lat, c.lng), n = points.length, xy = points.map(pr.toXY), q = pr.toXY(p);
    var best = { i: -1, d: Infinity };
    for (var i = 0; i < n; i++) {
      var a = xy[i], b = xy[(i + 1) % n], ex = b.x - a.x, ey = b.y - a.y, L = ex * ex + ey * ey;
      var t = L ? Math.max(0, Math.min(1, ((q.x - a.x) * ex + (q.y - a.y) * ey) / L)) : 0;
      var d = Math.hypot(a.x + t * ex - q.x, a.y + t * ey - q.y);
      if (d < best.d) best = { i: i, d: d };
    }
    return best;
  }

  /*
   * Which way a slope drawn by the user faces (the bearing it slopes down to).
   *  1. If it shares an edge with another zone (a ridge or a hip between two slopes), it slopes away
   *     from that shared edge, whatever order the corners were drawn in.
   *  2. Otherwise from the first two corners: on the map these are the ridge (the top edge, the one
   *     people tap first), so the slope faces away from them; on a photo they are the gutter.
   * others: corner lists of the other zones. firstEdge: 'ridge' (default) or 'gutter'.
   */
  function facingFromDrawing(points, others, firstEdge) {
    if (!points || points.length < 3) return 180;
    var c = centroidLL(points), pr = projection(c.lat, c.lng), xy = points.map(pr.toXY);
    var zones = (others || []).map(function (o) { return (o || []).map(pr.toXY); });
    var near = function (p, list) {
      for (var k = 0; k < list.length; k++) {
        var dx = p.x - list[k].x, dy = p.y - list[k].y;
        if (dx * dx + dy * dy < 0.6 * 0.6) return true;
      }
      return false;
    };
    // an edge is shared when both its ends are corners of the same other zone
    var shared = function (a, b) {
      for (var z = 0; z < zones.length; z++) if (near(a, zones[z]) && near(b, zones[z])) return true;
      return false;
    };
    var sx = 0, sy = 0, sw = 0;
    for (var i = 0; i < xy.length; i++) {
      var a = xy[i], b = xy[(i + 1) % xy.length];
      if (!shared(a, b)) continue;
      var len = Math.sqrt((b.x - a.x) * (b.x - a.x) + (b.y - a.y) * (b.y - a.y));
      sx += (a.x + b.x) / 2 * len; sy += (a.y + b.y) / 2 * len; sw += len;
    }
    if (sw > 0) {
      // from the shared edges towards the middle of the zone (the projection is centred on it)
      var dx = -sx / sw, dy = -sy / sw;
      if (dx * dx + dy * dy > 0.04) return edgeAlignedAzimuth(points, normAz(Math.atan2(dx, dy) / D2R), 60);
    }
    var gutterFirst = azimuthFromGutter(points);
    return firstEdge === 'gutter' ? gutterFirst : normAz(gutterFirst + 180);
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

  /*
   * Straightens a 4-corner zone traced on the satellite picture, where leaning walls and
   * hand-placed corners rarely give a true shape: the gutter and ridge become parallel, square to
   * the slope direction. The slope direction is taken from the gutter and ridge themselves (their
   * average bearing, longer edge counting more). If gutter and ridge are within 15% of the same
   * length the zone becomes a rectangle; otherwise (a hip end) each keeps its own length.
   * Corners keep their order. Returns { points, azimuth } or null if it does not have 4 corners.
   */
  function squareZone(points, azimuth) {
    if (!points || points.length !== 4) return null;
    var c = centroidLL(points), pr = projection(c.lat, c.lng), xy = points.map(pr.toXY);
    function frame(A) {
      return xy.map(function (p, i) {
        return { i: i, u: p.x * Math.cos(A) - p.y * Math.sin(A), v: -p.x * Math.sin(A) - p.y * Math.cos(A) };
      });
    }
    function byU(a, b) { return a.u - b.u; }
    function split(uv) {
      var byV = uv.slice().sort(function (a, b) { return a.v - b.v; });
      return { low: byV.slice(0, 2).sort(byU), high: byV.slice(2).sort(byU) };
    }
    var A = azimuth * D2R, sp = split(frame(A));
    // the slope direction square to an edge (of the two, the one nearer the zone's direction)
    function edgeAz(a, b) {
      var pa = xy[a.i], pb = xy[b.i], ex = pb.x - pa.x, ey = pb.y - pa.y;
      var n1 = normAz(Math.atan2(ey, -ex) / D2R), n2 = normAz(Math.atan2(-ey, ex) / D2R);
      var d1 = Math.abs(((n1 - azimuth + 540) % 360) - 180), d2 = Math.abs(((n2 - azimuth + 540) % 360) - 180);
      return { az: d1 <= d2 ? n1 : n2, off: Math.min(d1, d2), len: Math.sqrt(ex * ex + ey * ey) };
    }
    var g = edgeAz(sp.low[0], sp.low[1]), r = edgeAz(sp.high[0], sp.high[1]);
    var sx = 0, sy = 0;
    [g, r].forEach(function (e) {
      if (e.off > 45) return;
      sx += e.len * Math.sin(e.az * D2R); sy += e.len * Math.cos(e.az * D2R);
    });
    if (!sx && !sy) { sx = Math.sin(A); sy = Math.cos(A); }
    var az2 = normAz(Math.atan2(sx, sy) / D2R), A2 = az2 * D2R;
    sp = split(frame(A2));
    var low = sp.low, high = sp.high;
    var v0 = (low[0].v + low[1].v) / 2, v1 = (high[0].v + high[1].v) / 2;
    var gl = low[1].u - low[0].u, rl = high[1].u - high[0].u;
    var lo = [low[0].u, low[1].u], hi = [high[0].u, high[1].u];
    if (Math.abs(gl - rl) <= 0.15 * Math.max(gl, rl)) {
      var a = (low[0].u + high[0].u) / 2, b = (low[1].u + high[1].u) / 2;
      lo = [a, b]; hi = [a, b];
    }
    function back(u, v) {
      return pr.toLL({ x: u * Math.cos(A2) - v * Math.sin(A2), y: -u * Math.sin(A2) - v * Math.cos(A2) });
    }
    var out = new Array(4);
    out[low[0].i] = back(lo[0], v0); out[low[1].i] = back(lo[1], v0);
    out[high[0].i] = back(hi[0], v1); out[high[1].i] = back(hi[1], v1);
    return { points: out, azimuth: az2 };
  }

  /* How far a zone is from its straightened shape: the largest corner-angle difference, degrees. */
  function zoneSkew(points, azimuth) {
    var sq = squareZone(points, azimuth);
    if (!sq) return 0;
    function angles(pts) {
      var c = centroidLL(pts), pr = projection(c.lat, c.lng), xy = pts.map(pr.toXY);
      return xy.map(function (p, i) {
        var a = xy[(i + xy.length - 1) % xy.length], b = xy[(i + 1) % xy.length];
        var d = Math.atan2(b.y - p.y, b.x - p.x) - Math.atan2(a.y - p.y, a.x - p.x);
        return Math.abs(((d / D2R) + 540) % 360 - 180);
      });
    }
    var a0 = angles(points), a1 = angles(sq.points), worst = 0;
    for (var i = 0; i < a0.length; i++) worst = Math.max(worst, Math.abs(a0[i] - a1[i]));
    return worst;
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
    /* With obstacles, two layouts are compared: the normal grid with the panels that touch an
       obstacle taken out (rows stay lined up), and a layout packed round the obstacles. The
       packed one is used only if it fits more panels. */
    if (face.obstacles && face.obstacles.length && !opts._packed) {
      var free = layoutFace(Object.assign({}, face, { obstacles: [] }), opts);
      var packed = layoutFace(face, Object.assign({}, opts, { _packed: true }));
      var kept = (free.rects || []).filter(function (r) { return packed.clear(r[0], r[1], r[2], r[3]); });
      var out = kept.length >= packed.count
        ? Object.assign({}, free, { panels: kept.map(packed.toPanel), count: kept.length, rects: kept })
        : Object.assign({}, packed);
      if (!out.count) out.orientation = null;
      out.freeCount = free.count;
      delete out.clear; delete out.toPanel;
      return out;
    }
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
    /* Obstacles marked in this zone: areas (roof windows, chimneys) keep a clear gap round them;
       dots (vent pipes, aerials) are circles of the given clear radius, measured on the roof. */
    var toUV = function (p) {
      var q = pr.toXY(p);
      return { x: q.x * cosA - q.y * sinA, y: (-q.x * sinA - q.y * cosA) / cosP };
    };
    var og = opts.obstacleGap != null ? opts.obstacleGap : DEFAULTS.obstacleGap;
    var obsAreas = [], obsDots = [];
    (face.obstacles || []).forEach(function (o) {
      if (o.type === 'dot' && o.point) obsDots.push({ c: toUV(o.point), r: o.radius || DEFAULTS.dotRadius });
      else if (o.points && o.points.length >= 3) obsAreas.push(o.points.map(toUV));
    });
    var hasObs = obsAreas.length + obsDots.length > 0;
    function clearOfObstacles(u0, v0, u1, v1) {
      for (var i = 0; i < obsDots.length; i++) {
        var d = obsDots[i], dx = Math.max(u0 - d.c.x, 0, d.c.x - u1), dy = Math.max(v0 - d.c.y, 0, d.c.y - v1);
        if (dx * dx + dy * dy < d.r * d.r) return false;
      }
      for (var k = 0; k < obsAreas.length; k++) if (rectHitsPoly(u0 - og, v0 - og, u1 + og, v1 + og, obsAreas[k])) return false;
      return true;
    }

    function inRegions(u0, v0, u1, v1) {
      if (hasObs && !clearOfObstacles(u0, v0, u1, v1)) return false;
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
      var P = w + g, best = { n: 0 }, ivs = rowIntervals(v, w, h);
      ivs.forEach(function (iv) {
        var n = Math.floor((iv.b - iv.a) / P + 1e-9) + 1;
        var mid = (iv.a + iv.b - (n - 1) * P) / 2 + (n * P - g) / 2;
        if (n > best.n || (n === best.n && Math.abs(mid - cu) < Math.abs(best.mid - cu))) best = { n: n, a: iv.a, b: iv.b, mid: mid };
      });
      // Round obstacles a row can carry on past them: panels packed into every gap, left to right.
      if (hasObs && ivs.length > 1) {
        var st = [], next = -Infinity;
        ivs.forEach(function (iv) {
          for (var u = Math.max(iv.a, next); u <= iv.b + 1e-9; u += P) { st.push(u); next = u + P; }
        });
        if (st.length > best.n) best = Object.assign({}, best, { n: st.length, starts: st });
      }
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
    // Panel orientation: 1 = portrait (upright) only, 2 = landscape (on its side) only,
    // anything else = mix: whichever fits the most panels, rows of both kinds allowed.
    var orient = opts.orient === 1 || opts.orient === 'portrait' ? 1 : (opts.orient === 2 || opts.orient === 'landscape' ? 2 : 0);
    var por = orient !== 2 ? bestSingle(W, L) : null, lan = orient !== 1 ? bestSingle(L, W) : null;

    function place(rows, m, lo, hi) {
      var out = [];
      rows.forEach(function (r) {
        if (!m && r.r.starts) {
          r.r.starts.forEach(function (u) { out.push([u, r.v, u + r.w, r.v + r.h]); });
          return;
        }
        var P = r.w + g, n = m || r.n;
        var a = m ? lo : r.r.a, b = m ? hi : r.r.b - (n - 1) * P;
        var u0 = Math.max(a, Math.min(b, cu - (n * P - g) / 2));
        for (var k = 0; k < n; k++) out.push([u0 + k * P, r.v, u0 + k * P + r.w, r.v + r.h]);
      });
      return out;
    }
    // Tidy stepped rows: drop stubby part-rows shorter than 40% of the longest row.
    function noStubs(rows) {
      var longest = 0;
      rows.forEach(function (r) { longest = Math.max(longest, r.n * (r.w + g)); });
      return rows.filter(function (r) { return r.n * (r.w + g) >= 0.4 * longest - 1e-9; });
    }
    /* Tidy stepped rows on one column grid: every row's panels sit in the same columns, so a longer
       row along the gutter (or a shorter one under a hip) still looks neat. The column positions are
       the ones that fit the most panels in all the rows together, centred when several do. */
    function placeAligned(rows) {
      if (!rows.length) return [];
      var P = rows[0].w + g;
      var ivs = rows.map(function (r) { return rowIntervals(r.v, r.w, r.h); });
      var phases = [];
      ivs.forEach(function (list) {
        list.forEach(function (iv) { phases.push(((iv.a % P) + P) % P, ((iv.b % P) + P) % P); });
      });
      var best = null;
      phases.forEach(function (ph) {
        var total = 0, lo = Infinity, hi = -Infinity, cols = [];
        ivs.forEach(function (list, ri) {
          var us = [];
          list.forEach(function (iv) {
            var k0 = Math.ceil((iv.a - ph) / P - 1e-9), k1 = Math.floor((iv.b - ph) / P + 1e-9);
            for (var k = k0; k <= k1; k++) us.push(ph + k * P);
          });
          cols.push(us);
          total += us.length;
          us.forEach(function (u) { lo = Math.min(lo, u); hi = Math.max(hi, u + rows[ri].w); });
        });
        var off = total ? Math.abs((lo + hi) / 2 - cu) : 0;
        if (!best || total > best.total || (total === best.total && off < best.off - 1e-6)) best = { total: total, cols: cols, off: off };
      });
      var out = [];
      best.cols.forEach(function (us, ri) {
        var r = rows[ri];
        us.forEach(function (u) { out.push([u, r.v, u + r.w, r.v + r.h]); });
      });
      return out;
    }

    // One orientation. Tidy: the clean rectangle, unless stepped rows on one column grid fit more
    // panels (for example 5 along the gutter and 4 above on a hip end). Most panels: every row as long as it can be.
    function single(pk) {
      var rc = pk.rect;
      if (!tidy) return place(pk.rows);
      var rect = rc ? place(rc.rows, rc.m, rc.lo, rc.hi) : [];
      if (face.auto) return rect.length ? rect : place(noStubs(pk.rows));
      var grid = placeAligned(noStubs(pk.rows));
      return grid.length > rect.length ? grid : rect;
    }

    var chosen = null;
    if (orient === 0 && tidy) {
      // Tidy blocks: portrait is the norm on UK roofs; landscape only when it fits clearly more.
      var pk = !lan || (por && !(lan.n > Math.max(por.n * 1.15, por.n + 1))) ? por : lan;
      if (pk) chosen = { o: pk === por ? 'portrait' : 'landscape', use: single(pk) };
    } else {
      [[por, 'portrait'], [lan, 'landscape']].forEach(function (c) {
        if (!c[0]) return;
        var u = single(c[0]);
        // portrait first, so it wins a tie
        if (u.length && (!chosen || u.length > chosen.use.length)) chosen = { o: c[1], use: u };
      });
    }
    if (orient === 0 && !tidy && chosen && !face.auto) {
      // Most panels on a drawn zone: rows of both kinds, e.g. portrait rows plus a landscape row in the strip left at the top.
      var mix = null, seenV = {};
      starts(L + g, L).concat(starts(W + g, W)).forEach(function (v0) {
        var k = Math.round(v0 * 1000);
        if (seenV[k]) return;
        seenV[k] = true;
        var m = mixedFrom(v0);
        if (m.n && (!mix || m.n > mix.n)) mix = m;
      });
      if (mix && mix.n > chosen.use.length) {
        var kinds = {};
        mix.rows.forEach(function (r) { kinds[r.w === W ? 'portrait' : 'landscape'] = true; });
        chosen = { o: Object.keys(kinds).length > 1 ? 'mixed' : Object.keys(kinds)[0], use: place(mix.rows) };
      }
    }
    var use = chosen ? chosen.use : [], orientation = chosen ? chosen.o : null;
    if (!use.length) orientation = null;

    function back(u, v) {
      var vp = v * cosP;
      return pr.toLL({ x: u * cosA - vp * sinA, y: -u * sinA - vp * cosA });
    }
    function toPanel(r) {
      return {
        corners: [back(r[0], r[1]), back(r[2], r[1]), back(r[2], r[3]), back(r[0], r[3])],
        center: back((r[0] + r[2]) / 2, (r[1] + r[3]) / 2)
      };
    }
    var panels = use.map(toPanel);
    var result = { panels: panels, count: panels.length, orientation: orientation, planArea: planArea, roofArea: planArea / cosP, rects: use };
    if (opts._packed) { result.clear = clearOfObstacles; result.toPanel = toPanel; }
    return result;
  }

  /*
   * The order to keep a zone's panels in when fewer are wanted (the panel-number slider): panels
   * sticking out of the block shared by every row go first (for example the 5th panel of a 5 + 4
   * layout, leaving 4 x 2), then whole columns from the side farthest from the middle of the block,
   * the ridge-side panel of a column before the gutter-side one. Returns panel indices, the one to
   * keep longest first.
   */
  function keepOrder(layout) {
    var panels = (layout && layout.panels) || [], rects = (layout && layout.rects) || [];
    var idx = panels.map(function (p, i) { return i; });
    if (panels.length < 2 || rects.length !== panels.length) return idx;
    var rows = {};
    rects.forEach(function (r) {
      var k = Math.round(r[1] * 20);   // rows by height up the slope, to 5 cm
      var row = rows[k] = rows[k] || { lo: Infinity, hi: -Infinity };
      row.lo = Math.min(row.lo, r[0]); row.hi = Math.max(row.hi, r[2]);
    });
    var lo = -Infinity, hi = Infinity, all = { lo: Infinity, hi: -Infinity };
    Object.keys(rows).forEach(function (k) {
      lo = Math.max(lo, rows[k].lo); hi = Math.min(hi, rows[k].hi);
      all.lo = Math.min(all.lo, rows[k].lo); all.hi = Math.max(all.hi, rows[k].hi);
    });
    var common = lo < hi - 1e-6, mid = common ? (lo + hi) / 2 : (all.lo + all.hi) / 2;
    function isOut(r) { return common && (r[0] < lo - 1e-3 || r[2] > hi + 1e-3) ? 1 : 0; }
    // Of two columns as far from the middle, the one on the side the extra panels stuck out (usually
    // the hip side) goes first, and a column goes completely before the next one starts.
    var side = 0;
    rects.forEach(function (r) { if (isOut(r)) side += (r[0] + r[2]) / 2 - mid; });
    side = side < 0 ? -1 : 1;
    var sc = rects.map(function (r) {
      var c = (r[0] + r[2]) / 2 - mid;
      return { out: isOut(r), dist: Math.round(Math.abs(c) * 100), near: c * side > 0 ? 1 : 0, v: r[1] };
    });
    idx.sort(function (a, b) {
      return (sc[a].out - sc[b].out) || (sc[a].dist - sc[b].dist) || (sc[a].near - sc[b].near) || (sc[a].v - sc[b].v) || (a - b);
    });
    return idx;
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
      var mine = [], rects = f.layout.rects && f.layout.rects.length === f.layout.panels.length ? f.layout.rects : null;
      f.layout.panels.forEach(function (p, j) {
        var q = p.corners.map(pr.toXY);
        for (var i = 0; i < kept.length; i++) if (quadsOverlap(q, kept[i])) return;
        mine.push({ p: p, q: q, r: rects ? rects[j] : null });
      });
      if (f.auto && mine.length < (minPanels || 1)) mine = [];
      f.layout.panels = mine.map(function (m) { return m.p; });
      if (rects) f.layout.rects = mine.map(function (m) { return m.r; });   // keep the two lists in step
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
  /* ------------------------------------------------------------------ photo perspective */

  /* Solves A x = b (n x n) by Gaussian elimination with partial pivoting; null if singular. */
  function solveLinear(A, b) {
    var n = b.length, M = A.map(function (row, i) { return row.concat([b[i]]); });
    for (var c = 0; c < n; c++) {
      var piv = c;
      for (var r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
      if (Math.abs(M[piv][c]) < 1e-12) return null;
      var t = M[c]; M[c] = M[piv]; M[piv] = t;
      for (var r2 = c + 1; r2 < n; r2++) {
        var f = M[r2][c] / M[c][c];
        for (var k = c; k <= n; k++) M[r2][k] -= f * M[c][k];
      }
    }
    var x = new Array(n);
    for (var i = n - 1; i >= 0; i--) {
      var sAcc = M[i][n];
      for (var j = i + 1; j < n; j++) sAcc -= M[i][j] * x[j];
      x[i] = sAcc / M[i][i];
    }
    return x;
  }

  function mul3(A, B) {
    var C = new Array(9);
    for (var i = 0; i < 3; i++) for (var j = 0; j < 3; j++) {
      C[i * 3 + j] = A[i * 3] * B[j] + A[i * 3 + 1] * B[3 + j] + A[i * 3 + 2] * B[6 + j];
    }
    return C;
  }

  function invertH(H) {
    var a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7], i = H[8];
    var A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
    var det = a * A + b * B + c * C;
    if (Math.abs(det) < 1e-15) return null;
    return [A / det, -(b * i - c * h) / det, (b * f - c * e) / det,
      B / det, (a * i - c * g) / det, -(a * f - c * d) / det,
      C / det, -(a * h - b * g) / det, (a * e - b * d) / det];
  }

  function applyH(H, p) {
    var w = H[6] * p.x + H[7] * p.y + H[8];
    return { x: (H[0] * p.x + H[1] * p.y + H[2]) / w, y: (H[3] * p.x + H[4] * p.y + H[5]) / w };
  }

  /*
   * Maps points on a flat surface between two views: here from the roof seen from above (metres)
   * to a photo of it (pixels). A photo of a flat roof slope is a perspective view of it, so 4 or
   * more matching points fix the mapping (least squares when there are more, coordinates
   * normalised first for accuracy). With 3 points only an affine fit is possible.
   * Returns { H, rms } (rms = average error in destination units at the given points), or null.
   */
  function homography(src, dst) {
    var n = Math.min(src.length, dst.length);
    if (n < 3) return null;
    function normaliser(pts) {
      var mx = 0, my = 0, d = 0;
      pts.forEach(function (p) { mx += p.x; my += p.y; });
      mx /= pts.length; my /= pts.length;
      pts.forEach(function (p) { d += Math.sqrt((p.x - mx) * (p.x - mx) + (p.y - my) * (p.y - my)); });
      var k = d > 0 ? Math.SQRT2 * pts.length / d : 1;
      return [k, 0, -k * mx, 0, k, -k * my, 0, 0, 1];
    }
    var Ts = normaliser(src.slice(0, n)), Td = normaliser(dst.slice(0, n));
    var a = src.slice(0, n).map(function (p) { return applyH(Ts, p); });
    var b = dst.slice(0, n).map(function (p) { return applyH(Td, p); });
    var Hn;
    if (n === 3) {
      var A6 = [], b6 = [];
      for (var i = 0; i < 3; i++) {
        A6.push([a[i].x, a[i].y, 1, 0, 0, 0]); b6.push(b[i].x);
        A6.push([0, 0, 0, a[i].x, a[i].y, 1]); b6.push(b[i].y);
      }
      var x6 = solveLinear(A6, b6);
      if (!x6) return null;
      Hn = [x6[0], x6[1], x6[2], x6[3], x6[4], x6[5], 0, 0, 1];
    } else {
      var AtA = [], Atb = new Array(8).fill(0);
      for (var r = 0; r < 8; r++) AtA.push(new Array(8).fill(0));
      var addRow = function (row, val) {
        for (var p = 0; p < 8; p++) {
          Atb[p] += row[p] * val;
          for (var q = 0; q < 8; q++) AtA[p][q] += row[p] * row[q];
        }
      };
      for (var k2 = 0; k2 < n; k2++) {
        var X = a[k2].x, Y = a[k2].y, u = b[k2].x, v = b[k2].y;
        addRow([X, Y, 1, 0, 0, 0, -X * u, -Y * u], u);
        addRow([0, 0, 0, X, Y, 1, -X * v, -Y * v], v);
      }
      var x8 = solveLinear(AtA, Atb);
      if (!x8) return null;
      Hn = x8.concat([1]);
    }
    var TdInv = invertH(Td);
    if (!TdInv) return null;
    var H = mul3(TdInv, mul3(Hn, Ts));
    if (Math.abs(H[8]) > 1e-15) H = H.map(function (x) { return x / H[8]; });
    var err = 0;
    for (var m = 0; m < n; m++) {
      var q2 = applyH(H, src[m]);
      if (!isFinite(q2.x) || !isFinite(q2.y)) return null;
      err += (q2.x - dst[m].x) * (q2.x - dst[m].x) + (q2.y - dst[m].y) * (q2.y - dst[m].y);
    }
    return { H: H, rms: Math.sqrt(err / n) };
  }

  /* ------------------------------------------------------------------ half-hourly energy model */

  /* Is clock time t (hours) inside a window that may run past midnight? */
  function inWindow(t, start, end) {
    start = ((start % 24) + 24) % 24; end = ((end % 24) + 24) % 24;
    if (Math.abs(start - end) < 1e-9) return true;
    return start < end ? (t >= start && t < end) : (t >= start || t < end);
  }

  /* Half-hour steps of a window in time order, starting at its start (wraps past midnight). */
  function windowSteps(start, end) {
    var s0 = Math.round(((start % 24) + 24) % 24 * 2) % STEPS, s1 = Math.round(((end % 24) + 24) % 24 * 2) % STEPS;
    var n = s1 === s0 ? STEPS : (s1 - s0 + STEPS) % STEPS, out = [];
    for (var i = 0; i < n; i++) out.push((s0 + i) % STEPS);
    return out;
  }

  function isBst(m) { return m >= 3 && m <= 9; }  // British Summer Time, April to October

  /*
   * Sunlight on a plane in each half hour of clock time, summed over each month (the same sun
   * model as planeIrradiation). Clock time includes British Summer Time and the longitude.
   */
  var profileCache = {};
  function planeDayProfile(lat, lng, tilt, azimuth) {
    var key = [lat.toFixed(2), lng.toFixed(2), Math.round(tilt), Math.round(azimuth)].join('|');
    if (profileCache[key]) return profileCache[key];
    var phi = lat * D2R, beta = tilt * D2R, A = azimuth * D2R;
    var nE = Math.sin(beta) * Math.sin(A), nN = Math.sin(beta) * Math.cos(A), nU = Math.cos(beta);
    var kt = clearnessIndex(lat), out = [], day = 0;
    for (var m = 0; m < 12; m++) {
      var bins = new Array(STEPS).fill(0), shift = (isBst(m) ? 1 : 0) - lng / 15;
      for (var d = 0; d < DAYS_IN_MONTH[m]; d++) {
        day++;
        var delta = 23.45 * D2R * Math.sin(2 * Math.PI * (284 + day) / 365);
        var i0 = 1367 * (1 + 0.033 * Math.cos(2 * Math.PI * day / 365));
        var ws = Math.acos(clamp(-Math.tan(phi) * Math.tan(delta), -1, 1)) / D2R;
        var kd = clamp(erbsMonthlyDiffuse(kt[m], ws), 0.1, 1);
        for (var step = 0; step < STEPS; step++) {
          var solarT = step * 0.5 + 0.25, w = (solarT - 12) * 15 * D2R;
          var sU = Math.sin(phi) * Math.sin(delta) + Math.cos(phi) * Math.cos(delta) * Math.cos(w);
          if (sU <= 0) continue;
          var sE = -Math.cos(delta) * Math.sin(w);
          var sN = Math.cos(phi) * Math.sin(delta) - Math.sin(phi) * Math.cos(delta) * Math.cos(w);
          var gh = kt[m] * i0 * sU, dh = kd * gh, bh = gh - dh;
          var cosT = Math.max(0, nE * sE + nN * sN + nU * sU);
          var rb = Math.min(cosT / Math.max(sU, 0.05), 8), ai = bh / (i0 * sU);
          var poa = bh * rb + dh * (ai * rb + (1 - ai) * (1 + Math.cos(beta)) / 2) + gh * 0.2 * (1 - Math.cos(beta)) / 2;
          var bin = Math.floor((solarT + shift) * 2 + STEPS * 4) % STEPS;
          bins[bin] += poa;
        }
      }
      out.push(bins);
    }
    profileCache[key] = out;
    return out;
  }

  /*
   * How a month's solar output spreads over the half hours of an average day, for a mix of roof
   * faces: planes [{tilt, azimuth, weight (kWp)}]. Each month's 48 values add up to 1.
   */
  function solarDayShape(lat, lng, planes) {
    if (!planes || !planes.length) planes = [{ tilt: 35, azimuth: 180, weight: 1 }];
    var shape = [];
    var profiles = planes.map(function (p) { return planeDayProfile(lat, lng, p.tilt, p.azimuth); });
    for (var m = 0; m < 12; m++) {
      var row = new Array(STEPS).fill(0), tot = 0;
      planes.forEach(function (p, i) {
        for (var k = 0; k < STEPS; k++) row[k] += (p.weight || 1) * profiles[i][m][k];
      });
      for (var j = 0; j < STEPS; j++) tot += row[j];
      shape.push(row.map(function (x) { return tot > 0 ? x / tot : 0; }));
    }
    return shape;
  }

  function hourlyToSteps(hourly) {
    var out = [], tot = 0;
    for (var i = 0; i < STEPS; i++) { out.push(hourly[Math.floor(i / 2)]); tot += out[i]; }
    return out.map(function (x) { return x / tot; });
  }

  /* Household use on an average day of month m, kWh per half hour. */
  function houseDay(m, o) {
    var k = clamp((o.homeDay - 0.2) / 0.3, 0.3, 2);  // 0.35 rarely in, 0.5 sometimes, 0.65 mostly
    var hourly = HOUSE_HOURLY.map(function (x, h) { return h >= 9 && h < 17 ? x * k : x; });
    var shape = hourlyToSteps(hourly);
    var daily = o.annualUse * USE_WEIGHTS[m] / sum(USE_WEIGHTS) / DAYS_IN_MONTH[m];
    return shape.map(function (x) { return x * daily; });
  }

  /* Heat pump use on an average day of month m, kWh per half hour. Hot water is heated in the
     early afternoon (to use solar), or in the cheap hours on a night rate. */
  function heatPumpDay(m, o) {
    var out = new Array(STEPS).fill(0);
    if (!o.heatPump || !(o.heatPumpKwh > 0)) return out;
    var heat = o.heatPumpKwh * (1 - HEAT_HOT_WATER) * HDD[m] / sum(HDD) / DAYS_IN_MONTH[m];
    var water = o.heatPumpKwh * HEAT_HOT_WATER / 365;
    var shape = hourlyToSteps(HEAT_HOURLY);
    for (var i = 0; i < STEPS; i++) out[i] = shape[i] * heat;
    var ws = o.offPeak ? windowSteps(o.offPeakStart, o.offPeakEnd).slice(0, 4) : [26, 27, 28, 29];
    ws.forEach(function (k) { out[k] += water / ws.length; });
    return out;
  }

  /*
   * Car charging on a charging day, kWh per half hour. Plain charger: full power from the start
   * time until done. Solar charger: takes spare solar (after the house) inside the window, then
   * tops up at full power just before the finish time. short = kWh that did not fit in the window.
   */
  function carDay(o, pv, house) {
    var out = new Array(STEPS).fill(0), need = Math.max(0, o.carKwh), cap = Math.max(0.5, o.carPower) * DT;
    var steps = windowSteps(o.carStart, o.carEnd);
    if (o.carSolar) {
      steps.forEach(function (k) {
        if (need <= 1e-9) return;
        var spare = Math.max(0, pv[k] - house[k]), take = Math.min(spare, cap, need);
        out[k] += take; need -= take;
      });
      for (var i = steps.length - 1; i >= 0 && need > 1e-9; i--) {
        var k2 = steps[i], add = Math.min(cap - out[k2], need);
        out[k2] += add; need -= add;
      }
    } else {
      steps.forEach(function (k) {
        var take = Math.min(cap, need);
        out[k] += take; need -= take;
      });
    }
    return { load: out, short: need };
  }

  /*
   * One day, half hour by half hour. Solar runs the house first, then the car; spare solar fills
   * the battery, the rest is exported. Out of the cheap hours the battery runs the house (and the
   * car if allowed). In the cheap hours the house and car use the grid and the battery can be
   * charged from the grid up to `target` kWh. The day is repeated until the battery ends it where
   * it started (a settled day); that day is returned.
   */
  function simulateDay(pv, house, car, o, cap, power, target) {
    var soc = 0, socSolar = 0, r;
    for (var pass = 0; pass < 5; pass++) {
      var socStart = soc;
      r = { pvDirect: 0, batSolarOut: 0, batGridOut: 0, exported: 0, importDay: 0, importNight: 0,
        gridToBattery: 0, carSolar: 0, carBattery: 0, carDay: 0, carNight: 0, cost: 0 };
      for (var k = 0; k < STEPS; k++) {
        var t = k * DT, night = o.offPeak && inWindow(t, o.offPeakStart, o.offPeakEnd);
        var price = night ? o.offPeakPrice : o.importPrice;
        var g = pv[k], hl = house[k], cl = car[k], pmax = power * DT;
        var dH = Math.min(g, hl); g -= dH; hl -= dH;
        var dC = Math.min(g, cl); g -= dC; cl -= dC;
        r.pvDirect += dH + dC; r.carSolar += dC;
        var used = 0;
        if (cap > 0 && g > 0) {
          var ch = Math.min(g, pmax, (cap - soc) / BAT_EFF);
          if (ch > 0) { soc += ch * BAT_EFF; socSolar += ch * BAT_EFF; g -= ch; used += ch; }
        }
        r.exported += g;
        if (cap > 0 && !night && soc > 1e-9) {
          var room = pmax - used, avail = soc * BAT_EFF;
          var forHouse = Math.min(hl, room, avail);
          var forCar = o.carFromBattery ? Math.min(cl, room - forHouse, avail - forHouse) : 0;
          var out = forHouse + forCar;
          if (out > 0) {
            var solarShare = soc > 0 ? socSolar / soc : 0;
            soc -= out / BAT_EFF; socSolar -= out / BAT_EFF * solarShare;
            if (soc < 0) soc = 0;
            socSolar = clamp(socSolar, 0, soc);
            r.batSolarOut += out * solarShare; r.batGridOut += out * (1 - solarShare);
            hl -= forHouse; cl -= forCar; r.carBattery += forCar; used += out;
          }
        }
        var imp = hl + cl;
        if (night) { r.importNight += imp; r.carNight += cl; } else { r.importDay += imp; r.carDay += cl; }
        r.cost += imp * price;
        if (cap > 0 && night && soc < target) {
          var gc = Math.min(pmax - used, (target - soc) / BAT_EFF);
          if (gc > 0) { soc += gc * BAT_EFF; r.gridToBattery += gc; r.importNight += gc; r.cost += gc * price; }
        }
      }
      r.cost -= r.exported * o.exportPrice;
      if (pass >= 1 && Math.abs(soc - socStart) <= 0.02 * Math.max(cap, 1e-9)) break;
      if (cap <= 0) break;
    }
    return r;
  }

  function batteryPowerFor(kwh, o) {
    return o.batteryPower > 0 ? o.batteryPower : clamp(0.5 * kwh, 2.5, 6);
  }

  /* A year of typical days: 12 months x sunny/average/dull x car charging day or not. */
  function simulateYear(monthlyGen, o) {
    var shape = o.dayShape || solarDayShape(o.lat || 51.8, o.lng == null ? -1.3 : o.lng, o.planes);
    var cap = Math.max(0, o.batteryKwh) * BAT_USABLE, power = batteryPowerFor(o.batteryKwh, o);
    var targets = cap > 0 && o.offPeak && o.gridCharge !== 0 ? [0, 0.25, 0.5, 0.75, 1].map(function (x) { return x * cap; }) : [0];
    var pCar = o.car ? clamp(o.carCharges, 0, 7) / 7 : 0;
    var keys = ['pvDirect', 'batSolarOut', 'batGridOut', 'exported', 'importDay', 'importNight', 'gridToBattery',
      'carSolar', 'carBattery', 'carDay', 'carNight', 'cost'];
    var Y = { months: [], carShort: 0, house: 0, heatPump: 0, car: 0 };
    keys.forEach(function (key) { Y[key] = 0; });
    for (var m = 0; m < 12; m++) {
      var days = DAYS_IN_MONTH[m];
      var house = houseDay(m, o), hp = heatPumpDay(m, o), home = house.map(function (x, i) { return x + hp[i]; });
      var M = { gen: monthlyGen[m], house: sum(house) * days, heatPump: sum(hp) * days, car: 0 };
      keys.forEach(function (key) { M[key] = 0; });
      WEATHER.forEach(function (wt) {
        var pv = shape[m].map(function (x) { return x * monthlyGen[m] / days * wt.f; });
        [[1, pCar], [0, 1 - pCar]].forEach(function (cd) {
          if (cd[1] <= 0) return;
          var c = cd[0] ? carDay(o, pv, home) : { load: new Array(STEPS).fill(0), short: 0 };
          var best = null;
          targets.forEach(function (tg) {
            var r = simulateDay(pv, home, c.load, o, cap, power, tg);
            if (!best || r.cost < best.cost - 1e-9) best = r;
          });
          var wgt = wt.w * cd[1] * days;
          keys.forEach(function (key) { M[key] += best[key] * wgt; });
          M.car += sum(c.load) * wgt;
          Y.carShort += c.short * wgt;
        });
      });
      M.use = M.house + M.heatPump + M.car;
      M.selfUse = M.pvDirect + M.batSolarOut;
      keys.concat(['house', 'heatPump', 'car']).forEach(function (key) { Y[key] += M[key]; });
      Y.months.push(M);
    }
    return Y;
  }

  /* The year with no panels and no battery (the bill to compare against); depends only on use and tariff. */
  var beforeCache = {};
  function billWithoutPanels(o) {
    var key = ['annualUse', 'homeDay', 'importPrice', 'car', 'carKwh', 'carCharges', 'carStart', 'carEnd', 'carPower',
      'carSolar', 'heatPump', 'heatPumpKwh', 'offPeak', 'offPeakPrice', 'offPeakStart', 'offPeakEnd']
      .map(function (k) { return o[k]; }).join('|');
    if (!beforeCache[key]) beforeCache[key] = simulateYear(new Array(12).fill(0), Object.assign({}, o, { batteryKwh: 0 }));
    return beforeCache[key];
  }

  /* The inverter for a system of this size, installed. */
  function inverterPrice(kwp, opts) {
    var o = Object.assign({}, DEFAULTS, opts || {});
    return kwp > 0 ? o.inverterCost + o.inverterPerKwp * kwp : 0;
  }

  /* Money, energy and car figures for a set of panels (monthly AC kWh) and the settings. */
  function finance(monthlyGen, kwp, opts) {
    var o = Object.assign({}, DEFAULTS, opts || {});
    var gen = sum(monthlyGen);
    var withPv = simulateYear(monthlyGen, o);
    var before = billWithoutPanels(o);
    var pvCost = kwp > 0 ? o.fixedCost + o.costPerKwp * kwp : 0;
    var inverterCost = inverterPrice(kwp, o);
    var batteryCost = batteryPrice(o.batteryKwh, o);
    var cost = pvCost + inverterCost + batteryCost;
    var exportIncome = withPv.exported * o.exportPrice / 100;
    var billBefore = before.cost / 100, billAfter = (withPv.cost / 100) + exportIncome;
    var billSaving = billBefore - billAfter;
    var year1 = billSaving + exportIncome;
    var selfUse = withPv.pvDirect + withPv.batSolarOut;
    var totalUse = withPv.house + withPv.heatPump + withPv.car;

    var cumulative = -cost, payback = null, yearly = [];
    for (var y = 1; y <= o.years; y++) {
      var fade = Math.pow(1 - o.degradation / 100, y - 1);
      var rise = Math.pow(1 + o.priceRise / 100, y - 1);
      var saving = (billSaving * rise + exportIncome) * fade;
      var spend = y === 12 ? inverterCost : 0;   // a new inverter in year 12, at today's price
      if (batteryCost && y === o.batteryLife + 1) spend += batteryCost * o.batteryReplaceShare;
      var prev = cumulative;
      cumulative += saving - spend;
      if (payback === null && cumulative >= 0 && saving > 0) {
        payback = (y - 1) + (-prev) / Math.max(saving - spend, 1e-9);
      }
      yearly.push(cumulative);
    }
    var carTotal = withPv.car;
    return {
      generation: gen,
      selfUse: selfUse,
      selfUseShare: gen > 0 ? selfUse / gen : 0,
      coverShare: totalUse > 0 ? selfUse / totalUse : 0,
      exported: withPv.exported,
      pvCost: pvCost,
      inverterCost: inverterCost,
      batteryCost: batteryCost,
      cost: cost,
      savingYear1: year1,
      billSaving: billSaving,
      exportIncome: exportIncome,
      billBefore: billBefore,
      billAfter: billAfter,
      payback: payback,
      net: cumulative,
      cumulative: yearly,
      co2Kg: gen * o.co2PerKwh,
      totalUse: totalUse,
      houseUse: withPv.house,
      heatPumpUse: withPv.heatPump,
      carUse: carTotal,
      gridToBattery: withPv.gridToBattery,
      importDay: withPv.importDay,
      importNight: withPv.importNight,
      car: carTotal > 0 ? {
        total: carTotal,
        solar: withPv.carSolar,
        battery: withPv.carBattery,
        gridDay: withPv.carDay,
        gridNight: withPv.carNight,
        short: withPv.carShort
      } : null,
      monthly: withPv.months.map(function (M) {
        return { gen: M.gen, use: M.use, house: M.house, selfUse: M.selfUse, exported: M.exported, gridToBattery: M.gridToBattery };
      })
    };
  }

  function batteryPrice(kwh, o) {
    o = o || DEFAULTS;
    return kwh > 0 ? (o.batteryFixedCost || 0) + kwh * o.batteryCostPerKwh : 0;
  }

  /*
   * What a battery of a given size adds to these panels, compared with no battery, for the
   * household as set in opts (car, heat pump and tariff included).
   */
  /* When a battery's own savings have paid back what it cost, year by year with rising prices and the
     replacement when it wears out (null if not within the years worked out). */
  function batteryPayback(f, base) {
    var prev = -f.batteryCost;
    for (var y = 0; y < f.cumulative.length; y++) {
      var d = f.cumulative[y] - base.cumulative[y];
      if (d >= 0 && prev < 0) return y + (-prev) / Math.max(d - prev, 1e-9);
      prev = d;
    }
    return null;
  }

  function batteryFigures(monthlyGen, kwp, opts, kwh, base) {
    var o = Object.assign({}, DEFAULTS, opts || {});
    base = base || finance(monthlyGen, kwp, Object.assign({}, o, { batteryKwh: 0 }));
    var f = finance(monthlyGen, kwp, Object.assign({}, o, { batteryKwh: kwh }));
    var saving = f.savingYear1 - base.savingYear1;
    var night = null;
    if (o.offPeak && kwh > 0) {
      var off = finance(monthlyGen, kwp, Object.assign({}, o, { batteryKwh: kwh, gridCharge: 0 }));
      var winter = [10, 11, 0, 1].reduce(function (a, m) { return a + f.monthly[m].gridToBattery; }, 0);
      night = { on: o.gridCharge !== 0, kwh: f.gridToBattery, winterKwh: winter,
        saving: o.gridCharge !== 0 ? f.savingYear1 - off.savingYear1 : 0,
        couldSave: (o.gridCharge !== 0 ? f.savingYear1 : finance(monthlyGen, kwp, Object.assign({}, o, { batteryKwh: kwh, gridCharge: 1 })).savingYear1) - off.savingYear1 };
    }
    return {
      night: night,
      kwh: kwh, cost: f.batteryCost, yearlySaving: saving, gain: f.net - base.net,
      payback: batteryPayback(f, base),
      systemNet: f.net,
      selfUseBefore: base.selfUseShare, selfUseAfter: f.selfUseShare,
      coverBefore: base.coverShare, coverAfter: f.coverShare,
      car: f.car, carBefore: base.car, finance: f
    };
  }

  /*
   * The best battery for a given set of panels. Sizes from 1 kWh up are run through the same
   * half-hourly model as the money figures; the ideal size is the one with the best 25-year gain
   * (including a replacement when the battery wears out), but never bigger than the smallest size
   * that already gives 95% of the most any battery could save.
   */
  function idealBattery(monthlyGen, kwp, opts, maxKwh) {
    var o = Object.assign({}, DEFAULTS, opts || {}, { batteryKwh: 0 });
    var base = finance(monthlyGen, kwp, o);
    var top = Math.max(20, maxKwh || 0), curve = [], best = null, maxSaving = 0;
    for (var kwh = 1; kwh <= top + 1e-9; kwh += kwh < 10 ? 0.5 : 1) {
      var p = batteryFigures(monthlyGen, kwp, o, kwh, base);
      curve.push(p);
      maxSaving = Math.max(maxSaving, p.yearlySaving);
      if (!best || p.gain > best.gain + 1e-6) best = p;
    }
    var useful = curve.filter(function (p) { return p.yearlySaving >= 0.95 * maxSaving; })[0] || curve[curve.length - 1];
    var pickIt = best.gain > 0 ? (best.kwh <= useful.kwh ? best : useful) : useful;
    return Object.assign({}, pickIt, {
      usefulKwh: useful.kwh,
      worthIt: best.gain > 0,
      curve: curve.map(function (p) { return { kwh: p.kwh, cost: p.cost, saving: p.yearlySaving, gain: p.gain }; })
    });
  }

  /*
   * The biggest battery these panels can fill: the spare solar (after running the house and heat
   * pump, not the car) on a sunny day in the best month, rounded up to the next 0.5 kWh.
   */
  function maxBattery(monthlyGen, opts) {
    var o = Object.assign({}, DEFAULTS, opts || {});
    var shape = o.dayShape || solarDayShape(o.lat || 51.8, o.lng == null ? -1.3 : o.lng, o.planes);
    var best = 0, bestMonth = 0;
    for (var m = 0; m < 12; m++) {
      var house = houseDay(m, o), hp = heatPumpDay(m, o), spare = 0;
      for (var k = 0; k < STEPS; k++) {
        var pv = shape[m][k] * monthlyGen[m] / DAYS_IN_MONTH[m] * WEATHER[0].f;
        spare += Math.max(0, pv - house[k] - hp[k]);
      }
      if (spare > best) { best = spare; bestMonth = m; }
    }
    var kwh = Math.ceil(best * BAT_EFF / BAT_USABLE * 2) / 2;
    return { kwh: Math.min(kwh, 40), month: bestMonth, spare: best };
  }

  /*
   * Three battery choices: sized for the house alone (as if there were no car), sized with the
   * car's charging included, and the biggest the panels can fill. Each is costed for the household
   * as it is (car included when there is one).
   */
  function batteryOptions(monthlyGen, kwp, opts) {
    var o = Object.assign({}, DEFAULTS, opts || {}, { batteryKwh: 0 });
    var base = finance(monthlyGen, kwp, o);
    var max = maxBattery(monthlyGen, o);
    var homeIdeal = idealBattery(monthlyGen, kwp, Object.assign({}, o, { car: 0 }), max.kwh);
    var home = batteryFigures(monthlyGen, kwp, o, homeIdeal.kwh, base);
    home.worthIt = homeIdeal.worthIt;
    var car = null;
    if (o.car) {
      var carIdeal = idealBattery(monthlyGen, kwp, o, max.kwh);
      car = batteryFigures(monthlyGen, kwp, o, carIdeal.kwh, base);
      car.worthIt = carIdeal.worthIt;
    }
    var biggest = max.kwh >= 1 ? batteryFigures(monthlyGen, kwp, o, Math.max(1, max.kwh), base) : null;
    if (biggest) { biggest.month = max.month; biggest.worthIt = biggest.gain > 0; }
    return { home: home, car: car, max: biggest, base: base };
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
    facingFromDrawing: facingFromDrawing,
    edgeOutwardAzimuth: edgeOutwardAzimuth,
    gutterEdge: gutterEdge,
    nearestEdge: nearestEdge,
    edgeAlignedAzimuth: edgeAlignedAzimuth,
    squareZone: squareZone,
    zoneSkew: zoneSkew,
    compassName: compassName,
    compassShort: compassShort,
    layoutFace: layoutFace,
    panelCorners: panelCorners,
    planeIrradiation: planeIrradiation,
    yieldPerKwp: yieldPerKwp,
    bestOrientation: bestOrientation,
    orientationFactor: orientationFactor,
    monthlyShape: monthlyShape,
    DISCLAIMER: DISCLAIMER,
    parseBuildingInsights: parseBuildingInsights,
    googlePanelOutline: googlePanelOutline,
    googleFaces: googleFaces,
    convexHull: convexHull,
    quadsOverlap: quadsOverlap,
    removeOverlaps: removeOverlaps,
    tidyBlock: tidyBlock,
    keepOrder: keepOrder,
    finance: finance,
    bestSize: bestSize,
    idealBattery: idealBattery,
    batteryFigures: batteryFigures,
    maxBattery: maxBattery,
    batteryOptions: batteryOptions,
    batteryPrice: batteryPrice,
    inverterPrice: inverterPrice,
    solarDayShape: solarDayShape,
    homography: homography,
    applyH: applyH,
    invertH: invertH,
    simulateYear: simulateYear,
    inWindow: inWindow,
    windowSteps: windowSteps,
    sum: sum
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = Solar;
  else root.Solar = Solar;
})(typeof window !== 'undefined' ? window : this);
