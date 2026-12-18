// Run with: node --test tests/
const test = require('node:test');
const assert = require('node:assert');
const S = require('../app/src/main/assets/solar.js');

const LAT = 51.82, LNG = -1.29; // Kidlington

/* Builds a roof face polygon (as seen from above) with the gutter first. */
function face(azimuth, gutterLen, planDepth, ridgeInset = 0) {
  const pr = S.projection(LAT, LNG);
  const A = azimuth * Math.PI / 180;
  const d = { x: Math.sin(A), y: Math.cos(A) };     // downslope
  const u = { x: Math.cos(A), y: -Math.sin(A) };    // along gutter
  const P = (a, b) => pr.toLL({ x: u.x * a - d.x * b, y: u.y * a - d.y * b });
  return [P(0, 0), P(gutterLen, 0), P(gutterLen - ridgeInset, planDepth), P(ridgeInset, planDepth)];
}

test('plan area of a 10 m x 5 m face', () => {
  assert.ok(Math.abs(S.areaLL(face(180, 10, 5)) - 50) < 0.1);
});

test('orientation is read from the gutter edge', () => {
  for (const az of [0, 45, 90, 135, 180, 200, 270, 315]) {
    const got = S.azimuthFromGutter(face(az, 10, 5));
    const diff = Math.abs(((got - az + 540) % 360) - 180);
    assert.ok(diff < 0.5, `expected ${az}, got ${got}`);
  }
});

test('compass names', () => {
  assert.strictEqual(S.compassName(180), 'South');
  assert.strictEqual(S.compassName(100), 'East');
  assert.strictEqual(S.compassShort(225), 'SW');
  assert.strictEqual(S.compassShort(350), 'N');
});

test('rectangular face fits the expected number of panels, whatever the direction', () => {
  // 10 m gutter, 5 m plan depth at 35 deg = 6.10 m up the slope.
  // Usable 9.2 m x 5.30 m: landscape 5 x 4 = 20 beats portrait 7 x 2 = 14.
  for (const az of [180, 200, 90, 300]) {
    const r = S.layoutFace({ points: face(az, 10, 5), pitch: 35, azimuth: az }, { setback: 0.4, tidy: 1 });
    assert.strictEqual(r.count, 20, `azimuth ${az}: ${r.count}`);
    assert.strictEqual(r.orientation, 'landscape');
    // most panels may mix rows: 3 landscape rows of 5 + 1 portrait row of 7
    const most = S.layoutFace({ points: face(az, 10, 5), pitch: 35, azimuth: az }, { setback: 0.4, tidy: 0 });
    assert.ok(most.count >= 20, `most ${most.count}`);
    assert.ok(Math.abs(r.roofArea - 50 / Math.cos(35 * Math.PI / 180)) < 0.2);
  }
});

test('every panel sits inside the roof outline with the setback kept', () => {
  const pts = face(160, 9, 4.5, 3); // hip roof trapezoid
  const r = S.layoutFace({ points: pts, pitch: 40, azimuth: 160 }, {});
  assert.ok(r.count > 0);
  const pr = S.projection(LAT, LNG);
  const poly = pts.map(pr.toXY);
  for (const p of r.panels) {
    for (const c of p.corners) {
      const q = pr.toXY(c);
      assert.ok(S.pointInPoly(q.x, q.y, poly), 'panel corner outside roof');
    }
  }
  // Hip roof holds fewer than the full rectangle of the same size
  const full = S.layoutFace({ points: face(160, 9, 4.5), pitch: 40, azimuth: 160 }, {}).count;
  assert.ok(r.count < full);
});

test('tiny face gets no panels', () => {
  const r = S.layoutFace({ points: face(180, 1.5, 1.5), pitch: 30, azimuth: 180 }, {});
  assert.strictEqual(r.count, 0);
});

test('yield model matches UK reference figures', () => {
  const south = S.yieldPerKwp(LAT, 35, 180, 14).annual;
  assert.ok(south > 900 && south < 1050, `south ${south}`);
  const ghi = S.planeIrradiation(LAT, 0, 180).ghiAnnual;
  assert.ok(ghi > 950 && ghi < 1100, `ghi ${ghi}`);
  const f = (az, t = 35) => S.orientationFactor(LAT, t, az, 14);
  assert.ok(f(180) > 0.98);
  assert.ok(f(90) > 0.78 && f(90) < 0.88, `east ${f(90)}`);
  assert.ok(f(270) > 0.78 && f(270) < 0.88, `west ${f(270)}`);
  assert.ok(f(0) > 0.5 && f(0) < 0.65, `north ${f(0)}`);
  assert.ok(f(180, 0) > 0.82 && f(180, 0) < 0.9, `flat ${f(180, 0)}`);
  const best = S.bestOrientation(LAT, 14);
  assert.ok(best.tilt >= 32 && best.tilt <= 42);
  // Scotland gets less than southern England
  assert.ok(S.yieldPerKwp(55.95, 35, 180, 14).annual < south);
});

test('summer months produce far more than winter', () => {
  const m = S.yieldPerKwp(LAT, 35, 180, 14).monthly;
  assert.ok(m[5] > 3 * m[11]);
  const shape = S.monthlyShape(LAT, 35, 180);
  assert.ok(Math.abs(S.sum(shape) - 1) < 1e-9);
});

test('finance: a typical 4.4 kWp system pays back in a plausible time', () => {
  const monthly = S.yieldPerKwp(LAT, 35, 180, 14).monthly.map(x => x * 4.4);
  const f = S.finance(monthly, 4.4, {});
  assert.ok(Math.abs(f.cost - (1000 + 1150 * 4.4 + 600 + 100 * 4.4)) < 1e-6);
  assert.ok(Math.abs(f.inverterCost - (600 + 100 * 4.4)) < 1e-6);
  assert.ok(f.selfUse > 0 && f.selfUse < f.generation);
  assert.ok(Math.abs(f.selfUse + f.exported - f.generation) < 1e-6);
  assert.ok(f.payback > 5 && f.payback < 15, `payback ${f.payback}`);
  assert.ok(f.net > 0);
  assert.strictEqual(f.cumulative.length, 25);
});

test('finance: a battery raises self-use and cost', () => {
  const monthly = S.yieldPerKwp(LAT, 35, 180, 14).monthly.map(x => x * 4.4);
  const a = S.finance(monthly, 4.4, {});
  const b = S.finance(monthly, 4.4, { batteryKwh: 5 });
  assert.ok(b.selfUse > a.selfUse);
  assert.ok(b.cost > a.cost);
  assert.ok(b.selfUse <= 2700);
});

test('finance: no panels means no cost and no payback', () => {
  const f = S.finance(new Array(12).fill(0), 0, {});
  assert.strictEqual(f.cost, 0);
  assert.strictEqual(f.payback, null);
});

test('best size finds a sensible panel count', () => {
  const per = S.yieldPerKwp(LAT, 35, 180, 14).monthly.map(x => x * 0.44);
  const r = S.bestSize(new Array(30).fill(per), 440, {});
  assert.ok(r.best.n >= 1 && r.best.n <= 30);
  assert.ok(r.quickest.payback > 0);
});

test('Google Solar API response is read correctly', () => {
  const bi = {
    center: { latitude: LAT, longitude: LNG },
    imageryQuality: 'HIGH',
    imageryDate: { year: 2023, month: 6, day: 1 },
    solarPotential: {
      maxArrayPanelsCount: 2,
      panelCapacityWatts: 400,
      panelHeightMeters: 1.879,
      panelWidthMeters: 1.045,
      carbonOffsetFactorKgPerMwh: 200,
      roofSegmentStats: [{ pitchDegrees: 38, azimuthDegrees: 175, stats: { areaMeters2: 30, groundAreaMeters2: 24 }, center: { latitude: LAT, longitude: LNG } }],
      solarPanels: [
        { center: { latitude: LAT, longitude: LNG }, orientation: 'PORTRAIT', yearlyEnergyDcKwh: 420, segmentIndex: 0 },
        { center: { latitude: LAT + 0.00002, longitude: LNG }, orientation: 'LANDSCAPE', yearlyEnergyDcKwh: 410, segmentIndex: 0 }
      ]
    }
  };
  const m = S.parseBuildingInsights(bi);
  assert.strictEqual(m.segments.length, 1);
  assert.strictEqual(m.panels.length, 2);
  assert.strictEqual(m.imageryDate, '2023-06');
  const outline = S.googlePanelOutline(m, m.panels[0]);
  assert.strictEqual(outline.length, 4);
  const pr = S.projection(LAT, LNG);
  const area = outline.map(pr.toXY);
  let a = 0;
  for (let i = 0, j = 3; i < 4; j = i++) a += (area[j].x + area[i].x) * (area[j].y - area[i].y);
  const plan = Math.abs(a) / 2;
  assert.ok(Math.abs(plan - 1.879 * 1.045 * Math.cos(38 * Math.PI / 180)) < 0.01);
});

/* ---- Google roofs: messy panel spots become neat, non-overlapping rows ---- */

/* A hipped house roughly like real Solar API output: a south and a north main face, two hip
   ends that overlap the main faces at the corners, a tiny 2-panel patch, all with position
   jitter and directions a few degrees off the house's real axes (house turned 12 degrees). */
function messyBuilding() {
  const pr = S.projection(LAT, LNG);
  const turn = 12, rnd = (() => { let x = 7; return () => ((x = (x * 16807) % 2147483647) / 2147483647) - 0.5; })();
  const segs = [
    { az: 180 + turn + 4, pitch: 37, cols: 7, rows: 3, off: [0, -3] },
    { az: 0 + turn - 5, pitch: 36, cols: 7, rows: 3, off: [0, 3] },
    { az: 90 + turn + 3, pitch: 40, cols: 2, rows: 3, off: [6.5, 0] },
    { az: 270 + turn - 2, pitch: 40, cols: 2, rows: 3, off: [-6.5, 0] },
    { az: 180 + turn, pitch: 20, cols: 2, rows: 1, off: [4, -8] }
  ];
  const panels = [], segments = [];
  segs.forEach((g, i) => {
    const A = g.az * Math.PI / 180, d = { x: Math.sin(A), y: Math.cos(A) }, u = { x: Math.cos(A), y: -Math.sin(A) };
    const T = turn * Math.PI / 180;
    const ox = g.off[0] * Math.cos(T) + g.off[1] * Math.sin(T), oy = -g.off[0] * Math.sin(T) + g.off[1] * Math.cos(T);
    const along = 1.879 * Math.cos(g.pitch * Math.PI / 180), across = 1.045;
    for (let r = 0; r < g.rows; r++) for (let c = 0; c < g.cols; c++) {
      const a = (c - (g.cols - 1) / 2) * across + rnd() * 0.5 + (r % 2) * 0.4;   // staggered rows
      const b = (r - (g.rows - 1) / 2) * along + rnd() * 0.3;
      const p = pr.toLL({ x: ox + u.x * a - d.x * b, y: oy + u.y * a - d.y * b });
      panels.push({ center: { latitude: p.lat, longitude: p.lng }, orientation: 'PORTRAIT', yearlyEnergyDcKwh: 380 - i * 40 - r * 3, segmentIndex: i });
    }
    const c = pr.toLL({ x: ox, y: oy });
    segments.push({ pitchDegrees: g.pitch, azimuthDegrees: g.az, stats: { areaMeters2: g.cols * g.rows * 2.2 }, center: { latitude: c.lat, longitude: c.lng } });
  });
  return S.parseBuildingInsights({
    center: { latitude: LAT, longitude: LNG }, imageryQuality: 'HIGH',
    solarPotential: { panelCapacityWatts: 400, panelHeightMeters: 1.879, panelWidthMeters: 1.045, roofSegmentStats: segments, solarPanels: panels }
  });
}

function layoutAll(faces, opts) {
  faces.forEach(f => { f.layout = S.layoutFace(f, opts); });
  const order = faces.slice().sort((a, b) => b.googleDcPerKwp - a.googleDcPerKwp);
  S.removeOverlaps(order, opts.minPanels);
  return faces;
}

test('Google faces are squared to the house axes', () => {
  const faces = S.googleFaces(messyBuilding(), {});
  assert.strictEqual(faces.length, 5);
  for (const f of faces) {
    const off = ((f.azimuth - 12) % 90 + 90) % 90;
    assert.ok(off < 1 || off > 89, `azimuth ${f.azimuth} not squared to 12 deg axis`);
  }
  assert.ok(faces[0].googleDcPerKwp > faces[1].googleDcPerKwp);
});

test('Google roof re-laid out: neat rows, no overlaps, tiny faces dropped', () => {
  const model = messyBuilding();
  const faces = layoutAll(S.googleFaces(model, {}), { panelLength: 1.879, panelWidth: 1.045, gap: 0.02, minPanels: 4, tidy: 0 });
  const pr = S.projection(LAT, LNG);
  const quads = [];
  faces.forEach(f => f.layout.panels.forEach(p => quads.push(p.corners.map(pr.toXY))));
  for (let i = 0; i < quads.length; i++) for (let j = i + 1; j < quads.length; j++) {
    assert.ok(!S.quadsOverlap(quads[i], quads[j]), `panels ${i} and ${j} overlap`);
  }
  // the 2-panel patch is too small to bother with
  assert.strictEqual(faces[4].layout.count, 0);
  // the main south face keeps most of Google's 21 spots, in straight rows
  const south = faces[0];
  assert.ok(south.layout.count >= 14, `south face only ${south.layout.count}`);
  // rows are evenly spaced (one grid), and every panel in a row lines up exactly
  const A = south.azimuth * Math.PI / 180;
  const vs = south.layout.panels.map(p => { const q = pr.toXY(p.center); return -q.x * Math.sin(A) - q.y * Math.cos(A); });
  const rows = [...new Set(vs.map(v => v.toFixed(2)))].map(Number).sort((a, b) => a - b);
  for (let i = 2; i < rows.length; i++) {
    assert.ok(Math.abs((rows[i] - rows[i - 1]) - (rows[1] - rows[0])) < 0.02, `uneven rows ${rows}`);
  }
});

test('convex hull of a square with an inside point', () => {
  const h = S.convexHull([{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 2 }, { x: 0, y: 2 }]);
  assert.strictEqual(h.length, 4);
});

test('panels on a face share one grid: columns line up as well as rows', () => {
  const faces = layoutAll(S.googleFaces(messyBuilding(), {}), { panelLength: 1.762, panelWidth: 1.134, gap: 0.02, minPanels: 4 });
  const pr = S.projection(LAT, LNG);
  for (const f of faces.filter(x => x.layout.count >= 4)) {
    const A = f.azimuth * Math.PI / 180;
    const step = (f.layout.orientation === 'landscape' ? 1.762 : 1.134) + 0.02;
    const us = f.layout.panels.map(p => { const q = pr.toXY(p.center); return q.x * Math.cos(A) - q.y * Math.sin(A); });
    for (const u of us) {
      const k = (u - us[0]) / step;
      assert.ok(Math.abs(k - Math.round(k)) < 0.02, `column off-grid on face ${f.segmentIndex}`);
    }
  }
});

test('tidy mode turns each face into a clean rectangular block', () => {
  const faces = layoutAll(S.googleFaces(messyBuilding(), {}), { panelLength: 1.762, panelWidth: 1.134, gap: 0.02, minPanels: 4, tidy: 1 });
  const pr = S.projection(LAT, LNG);
  const south = faces[0];
  assert.ok(south.layout.count >= 8, `south face only ${south.layout.count}`);
  const A = south.azimuth * Math.PI / 180;
  const cells = south.layout.panels.map(p => {
    const q = pr.toXY(p.center);
    return { u: +(q.x * Math.cos(A) - q.y * Math.sin(A)).toFixed(2), v: +(-q.x * Math.sin(A) - q.y * Math.cos(A)).toFixed(2) };
  });
  const rows = new Set(cells.map(c => c.v)), cols = new Set(cells.map(c => c.u));
  assert.strictEqual(rows.size * cols.size, cells.length, 'not a full rectangle');
  // a tidy layout never has more panels than the squeeze-in-most layout
  const most = layoutAll(S.googleFaces(messyBuilding(), {}), { panelLength: 1.762, panelWidth: 1.134, gap: 0.02, minPanels: 4, tidy: 0 });
  assert.ok(most[0].layout.count >= south.layout.count);
});

test('"only my house" outline keeps panels on one half of a semi', () => {
  const pts = face(180, 12, 5);                      // 12 m wide face shared by two houses
  const full = S.layoutFace({ points: pts, pitch: 35, azimuth: 180 }, { tidy: 0 });
  // the face spans x -12..0 m, y 0..5 m; my half is the eastern 6 m, drawn a bit beyond the eaves
  const pr = S.projection(LAT, LNG);
  const half = [pr.toLL({ x: -6, y: -1 }), pr.toLL({ x: 0.5, y: -1 }), pr.toLL({ x: 0.5, y: 6 }), pr.toLL({ x: -6, y: 6 })];
  const mine = S.layoutFace({ points: pts, pitch: 35, azimuth: 180 }, { tidy: 0, clip: half });
  assert.ok(mine.count > 0 && mine.count <= full.count / 2 + 1, `${mine.count} vs ${full.count}`);
  for (const p of mine.panels) for (const c of p.corners) assert.ok(pr.toXY(c).x >= -6.001);
});

test('shifting a point moves it the right distance', () => {
  const p = S.shiftLL({ lat: LAT, lng: LNG }, 3, -4);
  const q = S.projection(LAT, LNG).toXY(p);
  assert.ok(Math.abs(q.x - 3) < 0.01 && Math.abs(q.y + 4) < 0.01);
});

/* Rows of a layout (by height up the slope), each with its panels' left edges along the gutter. */
function rowsOf(r, pts, az) {
  const pr = S.projection(LAT, LNG), A = S.edgeAlignedAzimuth(pts, az) * Math.PI / 180;
  const rows = {};
  r.panels.forEach(p => {
    const c = p.corners.map(q => pr.toXY(q));
    const u = c.map(q => q.x * Math.cos(A) - q.y * Math.sin(A)), v = c.map(q => -q.x * Math.sin(A) - q.y * Math.cos(A));
    const key = ((Math.min(...v) + Math.max(...v)) / 2).toFixed(1);
    (rows[key] = rows[key] || []).push(Math.min(...u));
  });
  return Object.keys(rows).sort((a, b) => a - b).map(k => rows[k].sort((a, b) => a - b));   // gutter row first (lowest up the slope)
}
function columnsLineUp(rows, pitch) {
  const base = rows[0][0];
  return rows.every(row => row.every(u => { const k = (u - base) / pitch; return Math.abs(k - Math.round(k)) < 0.01; }));
}

test('hipped half-roof (user screenshot): tidy keeps one grid, with 5 along the gutter and 4 above', () => {
  // Earlier this gave a 4 x 2 block; the user then pointed out a fifth panel fits on the gutter row.
  const pr = S.projection(LAT, LNG), K = 57.4;
  const pts = [[520, 1380], [1005, 1388], [995, 1125], [735, 1135]].map(([x, y]) => pr.toLL({ x: x / K, y: -y / K }));
  const az = Math.round(S.azimuthFromGutter(pts));
  assert.ok(Math.abs(az - 180) <= 2);
  const r = S.layoutFace({ points: pts, pitch: 35, azimuth: az }, Object.assign({}, S.DEFAULTS));
  assert.strictEqual(r.orientation, 'portrait');
  const rows = rowsOf(r, pts, az);
  assert.deepStrictEqual(rows.map(x => x.length), [5, 4], JSON.stringify(rows));
  assert.ok(columnsLineUp(rows, S.DEFAULTS.panelWidth + S.DEFAULTS.gap), 'columns line up');
});

test('hip end with a vent (user screenshot, 13 Dec): one more panel on the gutter row, clear of the vent', () => {
  const pr = S.projection(LAT, LNG), K = 56.8;   // 1.154 m per panel column = 65.5 px
  const pts = [[297, 565], [580, 565], [775, 812], [297, 812]].map(([x, y]) => pr.toLL({ x: x / K, y: -y / K }));   // ridge first
  const vent = pr.toLL({ x: 700 / K, y: -795 / K });
  const az = Math.round(S.facingFromDrawing(pts, []));
  assert.ok(Math.abs(az - 180) <= 2, 'faces south: ' + az);
  const face = { points: pts, pitch: 35, azimuth: az, obstacles: [{ type: 'dot', point: vent, radius: 0.35 }] };
  const r = S.layoutFace(face, Object.assign({}, S.DEFAULTS));
  const rows = rowsOf(r, pts, az);
  assert.deepStrictEqual(rows.map(x => x.length), [5, 4], JSON.stringify(rows));
  assert.ok(columnsLineUp(rows, S.DEFAULTS.panelWidth + S.DEFAULTS.gap), 'columns line up');
  // no panel within the vent's clear circle
  const v = pr.toXY(vent);
  r.panels.forEach(p => {
    const c = p.corners.map(q => pr.toXY(q)), xs = c.map(q => q.x), ys = c.map(q => q.y);
    const dx = Math.max(Math.min(...xs) - v.x, 0, v.x - Math.max(...xs)), dy = Math.max(Math.min(...ys) - v.y, 0, v.y - Math.max(...ys));
    assert.ok(Math.hypot(dx, dy) >= 0.34, 'panel too close to the vent');
  });
});

test('rows follow the ridge of a drawn zone even with a rounded compass direction', () => {
  // West-facing slope from the user's screenshot: ridge turned about 6 degrees off north (28.5 px per metre)
  const pr = S.projection(LAT, LNG), K = 28.5;
  const pts = [[490, 915], [557, 922], [522, 1240], [467, 1160]].map(([x, y]) => pr.toLL({ x: x / K, y: -y / K }));
  const ridgeBearing = Math.atan2((522 - 557) / K, -(1240 - 922) / K) * 180 / Math.PI;   // along the ridge, going south
  const square = ((ridgeBearing + 90) % 360 + 360) % 360;                                // west-ish normal
  const aligned = S.edgeAlignedAzimuth(pts, 270);
  assert.ok(Math.abs(aligned - square) < 0.5, `aligned ${aligned} vs ridge normal ${square}`);
  assert.ok(Math.abs(aligned - 270) > 3);
  const r = S.layoutFace({ points: pts, pitch: 35, azimuth: 270 }, Object.assign({}, S.DEFAULTS));
  assert.ok(r.count >= 3);
  // the long sides of the panels run parallel to the ridge
  const c = r.panels[0].corners.map(pr.toXY);
  const e1 = Math.atan2(c[1].x - c[0].x, c[1].y - c[0].y) * 180 / Math.PI;
  const diff = Math.abs(((e1 - ridgeBearing + 540) % 180 + 180) % 180);
  assert.ok(Math.min(diff, 180 - diff) < 0.5, `panel edge ${e1} vs ridge ${ridgeBearing}`);
});

test('a direction far from any edge is left as chosen', () => {
  const pts = face(180, 10, 5);
  assert.strictEqual(S.edgeAlignedAzimuth(pts, 135), 135);
  assert.ok(Math.abs(S.edgeAlignedAzimuth(pts, 170) - 180) < 0.01);
});

/* Hip-end face from a user screenshot, which already has a real installation of 5 + 3 panels. */
function hipFace() {
  const pr = S.projection(LAT, LNG), K = 58;
  return [[215, 1098], [742, 1190], [575, 897], [470, 880]].map(([x, y]) => pr.toLL({ x: x / K, y: -y / K }));
}
function rowCounts(r, pts) {
  const pr = S.projection(LAT, LNG), A = S.edgeAlignedAzimuth(pts, S.azimuthFromGutter(pts)) * Math.PI / 180;
  const m = {};
  r.panels.forEach(p => { const q = pr.toXY(p.center); const v = (-q.x * Math.sin(A) - q.y * Math.cos(A)).toFixed(2); m[v] = (m[v] || 0) + 1; });
  return Object.keys(m).sort((a, b) => a - b).map(k => m[k]);   // gutter row first
}

test('hip end: reproduces the installer\'s 5 along the gutter and 3 above', () => {
  const pts = hipFace(), az = Math.round(S.azimuthFromGutter(pts));
  const r = S.layoutFace({ points: pts, pitch: 40, azimuth: az },
    Object.assign({}, S.DEFAULTS, { panelLength: 1.65, panelWidth: 0.99, setback: 0.3, tidy: 1 }));
  assert.deepStrictEqual(rowCounts(r, pts), [5, 3]);
});

test('hip end with modern panels: tidy keeps the pyramid, rows centred on the zone', () => {
  const pts = hipFace(), az = Math.round(S.azimuthFromGutter(pts));
  const r = S.layoutFace({ points: pts, pitch: 35, azimuth: az }, Object.assign({}, S.DEFAULTS, { setback: 0.2, tidy: 1 }));
  assert.deepStrictEqual(rowCounts(r, pts), [5, 3]);
  // the two rows share a centre line (a symmetric pyramid), within 3 cm
  const pr = S.projection(LAT, LNG), A = S.edgeAlignedAzimuth(pts, az) * Math.PI / 180;
  const byRow = {};
  r.panels.forEach(p => { const q = pr.toXY(p.center); const v = (-q.x * Math.sin(A) - q.y * Math.cos(A)).toFixed(2); (byRow[v] = byRow[v] || []).push(q.x * Math.cos(A) - q.y * Math.sin(A)); });
  const centres = Object.values(byRow).map(us => (Math.min(...us) + Math.max(...us)) / 2);
  assert.ok(Math.abs(centres[0] - centres[1]) < 0.03, `row centres ${centres}`);
});

test('battery price: fixed part plus per kWh', () => {
  assert.strictEqual(S.batteryPrice(0), 0);
  assert.strictEqual(S.batteryPrice(5), 900 + 5 * 420);
});

test('ideal battery: sensible size for a typical system, bigger for more panels', () => {
  const per = S.yieldPerKwp(LAT, 35, 180, 14).monthly;
  const small = S.idealBattery(per.map(x => x * 3.5), 3.5, {});
  const big = S.idealBattery(per.map(x => x * 7), 7, {});
  assert.ok(small.kwh >= 2 && small.kwh <= 8, `small system battery ${small.kwh}`);
  assert.ok(big.kwh >= small.kwh, `big ${big.kwh} vs small ${small.kwh}`);
  assert.ok(small.selfUseAfter > small.selfUseBefore);
  assert.ok(small.coverAfter <= 1);
  assert.strictEqual(small.cost, S.batteryPrice(small.kwh));
  assert.ok(small.payback > 3 && small.payback < 30, `payback ${small.payback}`);
  // never bigger than what is filled and emptied on an average sunny day
  assert.ok(small.kwh <= small.usefulKwh);
});

test('ideal battery: home rarely in during the day needs more storage than home all day', () => {
  const per = S.yieldPerKwp(LAT, 35, 180, 14).monthly.map(x => x * 4.4);
  const out = S.idealBattery(per, 4.4, { homeDay: 0.35 });
  const home = S.idealBattery(per, 4.4, { homeDay: 0.65 });
  assert.ok(out.usefulKwh >= home.usefulKwh, `${out.usefulKwh} vs ${home.usefulKwh}`);
});

/* ---------------- half-hourly model: car, heat pump, night rate, battery choices ---------------- */

const G35 = S.yieldPerKwp(LAT, 35, 180, 14).monthly.map(x => x * 3.5);
const CAR = { car: 1, carKwh: 15, carCharges: 5 };

test('charging windows wrap past midnight', () => {
  assert.ok(S.inWindow(23.75, 23.5, 5.5) && S.inWindow(2, 23.5, 5.5) && !S.inWindow(12, 23.5, 5.5));
  assert.ok(S.inWindow(10, 9, 17) && !S.inWindow(17, 9, 17));
  const w = S.windowSteps(18, 7);
  assert.strictEqual(w.length, 26);
  assert.strictEqual(w[0], 36);
  assert.strictEqual(w[w.length - 1], 13);
});

test('car energy adds up to charges a week x kWh per charge, and every kWh has a source', () => {
  const f = S.finance(G35, 3.5, Object.assign({ batteryKwh: 5 }, CAR));
  const expected = 15 * 5 / 7 * 365;
  assert.ok(Math.abs(f.car.total - expected) < 1, `${f.car.total} vs ${expected}`);
  const parts = f.car.solar + f.car.battery + f.car.gridDay + f.car.gridNight;
  assert.ok(Math.abs(parts - f.car.total) < 1, `${parts} vs ${f.car.total}`);
  assert.ok(f.selfUse + f.exported <= f.generation + 1e-6);
});

test('overnight charging gets no solar directly; the home battery passes some on, unless told not to', () => {
  const night = S.finance(G35, 3.5, Object.assign({ carStart: 18, carEnd: 7 }, CAR));
  assert.ok(night.car.solar < 0.01 * night.car.total, `solar ${night.car.solar}`);
  const withBat = S.finance(G35, 3.5, Object.assign({ carStart: 18, carEnd: 7, batteryKwh: 5 }, CAR));
  assert.ok(withBat.car.battery > 200, `battery ${withBat.car.battery}`);
  const noBat = S.finance(G35, 3.5, Object.assign({ carStart: 18, carEnd: 7, batteryKwh: 5, carFromBattery: 0 }, CAR));
  assert.strictEqual(noBat.car.battery, 0);
});

test('a solar-following charger in the daytime uses far more solar than a plain one', () => {
  const plain = S.finance(G35, 3.5, Object.assign({ carStart: 9, carEnd: 17 }, CAR));
  const smart = S.finance(G35, 3.5, Object.assign({ carStart: 9, carEnd: 17, carSolar: 1 }, CAR));
  assert.ok(smart.car.solar > 2 * plain.car.solar, `${smart.car.solar} vs ${plain.car.solar}`);
  assert.ok(smart.savingYear1 > plain.savingYear1);
  assert.ok(Math.abs(smart.car.total - plain.car.total) < 1);
});

test('a window too short for the charge is reported', () => {
  const f = S.finance(G35, 3.5, Object.assign({}, CAR, { carStart: 1, carEnd: 2, carPower: 7 }));
  // 1 hour at 7 kW = 7 kWh of the 15 kWh needed
  assert.ok(f.car.short > 0);
  assert.ok(Math.abs(f.car.total - 7 * 5 / 7 * 365) < 1);
});

test('night rate: the car charges on cheap power and a battery fills at night', () => {
  const o = Object.assign({ offPeak: 1, carStart: 23.5, carEnd: 5.5 }, CAR);
  const flat = S.finance(G35, 3.5, Object.assign({}, CAR, { carStart: 23.5, carEnd: 5.5 }));
  const tou = S.finance(G35, 3.5, o);
  assert.ok(Math.abs(tou.car.gridNight - tou.car.total) < 1);
  assert.ok(tou.billBefore < flat.billBefore);
  const bat = S.finance(G35, 3.5, Object.assign({ batteryKwh: 8 }, o));
  assert.ok(bat.gridToBattery > 500, `grid to battery ${bat.gridToBattery}`);
  assert.ok(bat.billAfter < tou.billAfter);
});

test('heat pump: extra use, mostly in winter', () => {
  const f = S.finance(G35, 3.5, { heatPump: 1, heatPumpKwh: 3500 });
  assert.ok(Math.abs(f.heatPumpUse - 3500) < 1);
  const jan = f.monthly[0].use - f.monthly[0].house, jul = f.monthly[6].use - f.monthly[6].house;
  assert.ok(jan > 4 * jul, `jan ${jan} jul ${jul}`);
});

test('three battery choices: max is the biggest; overnight car charging needs at least the home size', () => {
  const opts = S.batteryOptions(G35, 3.5, Object.assign({ carStart: 18, carEnd: 7 }, CAR));
  assert.ok(opts.home && opts.car && opts.max);
  assert.ok(opts.car.kwh >= opts.home.kwh, `car ${opts.car.kwh} home ${opts.home.kwh}`);
  assert.ok(opts.max.kwh >= opts.car.kwh && opts.max.kwh >= opts.home.kwh);
  const bigger = S.maxBattery(G35.map(x => x * 2), {});
  assert.ok(bigger.kwh > S.maxBattery(G35, {}).kwh);
  const noCar = S.batteryOptions(G35, 3.5, {});
  assert.strictEqual(noCar.car, null);
});

test('summer solar arrives later on the clock (British Summer Time)', () => {
  const shape = S.solarDayShape(LAT, -1.29, [{ tilt: 35, azimuth: 180, weight: 1 }]);
  const centre = row => row.reduce((a, x, i) => a + x * (i * 0.5 + 0.25), 0);
  assert.ok(Math.abs(centre(shape[0]) - 12.1) < 0.4, `jan ${centre(shape[0])}`);
  assert.ok(Math.abs(centre(shape[6]) - 13.1) < 0.4, `jul ${centre(shape[6])}`);
});

test('night charging can be switched off, and the battery figures say what it saves', () => {
  const o = { offPeak: 1, offPeakPrice: 7.5, offPeakStart: 23.5, offPeakEnd: 5.5 };
  const off = S.finance(G35, 3.5, Object.assign({ batteryKwh: 5, gridCharge: 0 }, o));
  assert.strictEqual(off.gridToBattery, 0);
  const b = S.batteryFigures(G35, 3.5, o, 5);
  assert.ok(b.night && b.night.on && b.night.kwh > 300 && b.night.saving > 50, JSON.stringify(b.night));
  assert.ok(b.night.winterKwh > 0.3 * b.night.kwh);
  const flat = S.batteryFigures(G35, 3.5, {}, 5);
  assert.strictEqual(flat.night, null);
});

/* ---------------- obstacles in a zone ---------------- */

// A point on the face(az, 10, 5) roof: a metres along the gutter from its first corner, b metres (plan) up from the gutter
function onRoof(az, a, b) {
  const pr = S.projection(LAT, LNG), A = az * Math.PI / 180;
  const d = { x: Math.sin(A), y: Math.cos(A) }, u = { x: Math.cos(A), y: -Math.sin(A) };
  return pr.toLL({ x: u.x * a - d.x * b, y: u.y * a - d.y * b });
}
function planDist(p, q) {
  const pr = S.projection(p.lat, p.lng), d = pr.toXY(q);
  return Math.hypot(d.x, d.y);
}
// distance (plan) from a point to a panel quad's nearest edge or inside = 0
function distToPanel(pt, panel) {
  const pr = S.projection(pt.lat, pt.lng), c = panel.corners.map(pr.toXY);
  if (S.pointInPoly(0, 0, c)) return 0;
  let best = Infinity;
  for (let i = 0; i < 4; i++) {
    const a = c[i], b = c[(i + 1) % 4], ex = b.x - a.x, ey = b.y - a.y;
    const t = Math.max(0, Math.min(1, -(a.x * ex + a.y * ey) / (ex * ex + ey * ey)));
    best = Math.min(best, Math.hypot(a.x + t * ex, a.y + t * ey));
  }
  return best;
}

test('obstacle dot: panels keep clear of a vent pipe, and only a few are lost', () => {
  const pts = face(180, 10, 5);
  const free = S.layoutFace({ points: pts, pitch: 35, azimuth: 180 }, { setback: 0.4 });
  const vent = onRoof(180, 5.3, 2.4);
  const r = S.layoutFace({ points: pts, pitch: 35, azimuth: 180, obstacles: [{ type: 'dot', point: vent, radius: 0.3 }] }, { setback: 0.4 });
  assert.ok(r.count < free.count && r.count >= free.count - 4, `${r.count} of ${free.count}`);
  assert.strictEqual(r.freeCount, free.count);
  // 0.3 m on the roof is at least 0.3 x cos(35) in plan along the slope
  for (const p of r.panels) assert.ok(distToPanel(vent, p) >= 0.3 * Math.cos(35 * Math.PI / 180) - 0.01, `panel ${distToPanel(vent, p)} m from vent`);
});

test('obstacle area: no panel within the clear gap of a roof window', () => {
  const pts = face(180, 10, 5);
  const win = [onRoof(180, 4, 1.5), onRoof(180, 5, 1.5), onRoof(180, 5, 2.5), onRoof(180, 4, 2.5)];
  const r = S.layoutFace({ points: pts, pitch: 35, azimuth: 180, obstacles: [{ type: 'area', points: win }] }, { setback: 0.4 });
  assert.ok(r.count > 0 && r.count < r.freeCount);
  const pr = S.projection(LAT, LNG), w = win.map(pr.toXY);
  for (const p of r.panels) {
    const c = p.corners.map(pr.toXY);
    for (const q of c) assert.ok(!S.pointInPoly(q.x, q.y, w));
    for (const q of w) assert.ok(!S.pointInPoly(q.x, q.y, c));
    for (const q of win) assert.ok(distToPanel(q, p) >= 0.2 * Math.cos(35 * Math.PI / 180) - 0.01);
  }
});

test('obstacles: panels never overlap each other, whichever layout wins', () => {
  const pts = face(180, 10, 5);
  for (const at of [[2, 1], [5, 2.4], [7.2, 3.5], [9, 0.8]]) {
    const r = S.layoutFace({ points: pts, pitch: 35, azimuth: 180, obstacles: [{ type: 'dot', point: onRoof(180, at[0], at[1]), radius: 0.5 }] }, { setback: 0.3, tidy: 0 });
    for (let i = 0; i < r.rects.length; i++) for (let j = i + 1; j < r.rects.length; j++) {
      const a = r.rects[i], b = r.rects[j];
      const overlap = a[0] < b[2] - 1e-6 && b[0] < a[2] - 1e-6 && a[1] < b[3] - 1e-6 && b[1] < a[3] - 1e-6;
      assert.ok(!overlap, `panels ${i} and ${j} overlap with a dot at ${at}`);
    }
    assert.ok(r.count <= r.freeCount);
  }
});

/* ---------------- roof photo: perspective mapping ---------------- */

test('photo perspective: 4 corners fix the mapping, other roof points land where they should', () => {
  // a made-up camera view of a 10 m x 6 m roof: a true perspective map
  const T = [80, 12, 300, -6, 40, 900, 0.004, 0.02, 1];
  const roof = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 6 }, { x: 0, y: 6 }];
  const photo = roof.map(p => S.applyH(T, p));
  const fit = S.homography(roof, photo);
  assert.ok(fit && fit.rms < 1e-6, JSON.stringify(fit));
  const vent = { x: 3.7, y: 2.2 }, seen = S.applyH(T, vent);
  const back = S.applyH(S.invertH(fit.H), seen);
  assert.ok(Math.hypot(back.x - vent.x, back.y - vent.y) < 1e-6, JSON.stringify(back));
  // more points with a little tapping error: least squares, small error back on the roof
  const more = roof.concat([{ x: 5, y: 0 }, { x: 5, y: 6 }]);
  const noisy = more.map((p, i) => { const q = S.applyH(T, p); return { x: q.x + (i % 2 ? 1.5 : -1.5), y: q.y + (i % 3 ? 1 : -1) }; });
  const fit2 = S.homography(more, noisy);
  const back2 = S.applyH(S.invertH(fit2.H), seen);
  assert.ok(Math.hypot(back2.x - vent.x, back2.y - vent.y) < 0.05, JSON.stringify(back2));
  assert.ok(fit2.rms > 0.5 && fit2.rms < 3);
  // 3 corners: affine fit; collinear points: no fit
  assert.ok(S.homography(roof.slice(0, 3), photo.slice(0, 3)));
  assert.strictEqual(S.homography([{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 2 }], photo.slice(0, 3)), null);
});

/* ---------------- straightening a traced zone ---------------- */

test('straighten: a skewed 4-corner trace becomes a rectangle square to the slope, corners kept in order', () => {
  const pr = S.projection(LAT, LNG);
  // south-facing slope ~10 m x 5 m traced with a leaning left side and a slightly tilted ridge
  const traced = [{ x: 0, y: 0 }, { x: 10, y: 0.15 }, { x: 10.3, y: 5.1 }, { x: 0.9, y: 4.9 }].map(pr.toXY === undefined ? null : (q => pr.toLL(q)));
  const skew = S.zoneSkew(traced, 180);
  assert.ok(skew > 5, `skew ${skew}`);
  const sq = S.squareZone(traced, 180);
  assert.ok(Math.abs(((sq.azimuth - 180 + 540) % 360) - 180) < 3, `azimuth ${sq.azimuth}`);
  assert.ok(S.zoneSkew(sq.points, sq.azimuth) < 0.01);
  const xy = sq.points.map(p => pr.toXY(p));
  const side = (a, b) => Math.hypot(xy[b].x - xy[a].x, xy[b].y - xy[a].y);
  assert.ok(Math.abs(side(0, 1) - side(3, 2)) < 0.01 && Math.abs(side(1, 2) - side(0, 3)) < 0.01);
  // corner 0 is still the gutter's left end, corner 2 the ridge's right end
  assert.ok(xy[0].x < xy[1].x && xy[0].y < xy[3].y && xy[2].y > xy[1].y);
  // area about the same
  assert.ok(Math.abs(S.areaLL(sq.points) - S.areaLL(traced)) < 3);
  // a hip end keeps its trapezoid shape, with gutter and ridge made parallel
  const hip = [{ x: 0, y: 0 }, { x: 9, y: 0.2 }, { x: 6.1, y: 3.9 }, { x: 2.8, y: 4.1 }].map(q => pr.toLL(q));
  const h = S.squareZone(hip, 180), hx = h.points.map(p => pr.toXY(p));
  assert.ok(Math.abs((hx[1].y - hx[0].y)) < 0.01 && Math.abs(hx[2].y - hx[3].y) < 0.01 || Math.abs(Math.atan2(hx[1].y - hx[0].y, hx[1].x - hx[0].x) - Math.atan2(hx[2].y - hx[3].y, hx[2].x - hx[3].x)) < 0.002);
  assert.ok(Math.hypot(hx[1].x - hx[0].x, hx[1].y - hx[0].y) > Math.hypot(hx[2].x - hx[3].x, hx[2].y - hx[3].y) + 4);
  assert.strictEqual(S.squareZone(hip.slice(0, 3), 180), null);
});

/* Size of each placed panel along the gutter (u) and up the slope (v), in metres. */
function panelShapes(r) {
  return (r.rects || []).map(q => ({ w: q[2] - q[0], h: q[3] - q[1] }));
}

test('panel orientation: portrait only, landscape only, or a mix', () => {
  const zone = { points: face(180, 10, 5), pitch: 35, azimuth: 180 };
  const base = { setback: 0.4, panelLength: 1.762, panelWidth: 1.134, gap: 0.02 };
  for (const tidy of [1, 0]) {
    const por = S.layoutFace(zone, Object.assign({ tidy, orient: 1 }, base));
    const lan = S.layoutFace(zone, Object.assign({ tidy, orient: 2 }, base));
    const mix = S.layoutFace(zone, Object.assign({ tidy, orient: 0 }, base));
    assert.ok(por.count > 0 && lan.count > 0);
    // portrait only: every panel stands upright (long side up the slope)
    assert.strictEqual(por.orientation, 'portrait');
    assert.ok(panelShapes(por).every(p => p.h > p.w), 'a portrait-only layout has a landscape panel');
    // landscape only: every panel lies on its side
    assert.strictEqual(lan.orientation, 'landscape');
    assert.ok(panelShapes(lan).every(p => p.w > p.h), 'a landscape-only layout has a portrait panel');
    // mix never fits fewer than the better of the two in "Most panels"
    if (!tidy) assert.ok(mix.count >= Math.max(por.count, lan.count), `mix ${mix.count} < ${por.count}/${lan.count}`);
  }
});

test('panel orientation "mix" combines rows on a drawn zone when that fits more', () => {
  // 6 m gutter; slope depth chosen so 2 portrait rows leave a strip for one landscape row
  const pitch = 35, slope = 0.4 * 2 + 2 * 1.762 + 0.02 * 2 + 1.134 + 0.05;
  const zone = { points: face(180, 6, slope * Math.cos(pitch * Math.PI / 180)), pitch, azimuth: 180 };
  const base = { setback: 0.4, panelLength: 1.762, panelWidth: 1.134, gap: 0.02, tidy: 0 };
  const por = S.layoutFace(zone, Object.assign({ orient: 1 }, base));
  const lan = S.layoutFace(zone, Object.assign({ orient: 2 }, base));
  const mix = S.layoutFace(zone, Object.assign({ orient: 0 }, base));
  assert.strictEqual(mix.orientation, 'mixed');
  assert.ok(mix.count > Math.max(por.count, lan.count), `mix ${mix.count} vs ${por.count}/${lan.count}`);
  const shapes = panelShapes(mix);
  assert.ok(shapes.some(p => p.h > p.w) && shapes.some(p => p.w > p.h));
  // tidy blocks never mix rows
  const tidyMix = S.layoutFace(zone, Object.assign({}, base, { tidy: 1, orient: 0 }));
  assert.notStrictEqual(tidyMix.orientation, 'mixed');
});

/* Points in metres (x east, y north) round the Kidlington test spot, as lat/lng. */
function xyPts(list) {
  const pr = S.projection(LAT, LNG);
  return list.map(([x, y]) => pr.toLL({ x, y }));
}
const angleDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);

test('a slope drawn on the map faces away from the first edge (the ridge)', () => {
  for (const az of [180, 90, 225, 0]) {
    const g = face(az, 10, 5);               // gutter first
    const ridgeFirst = [g[3], g[2], g[1], g[0]];
    assert.ok(angleDiff(S.facingFromDrawing(ridgeFirst, []), az) < 1, `ridge first, ${az}`);
    // a photo outline starts at the gutter
    assert.ok(angleDiff(S.facingFromDrawing(g, [], 'gutter'), az) < 1, `photo, gutter first, ${az}`);
  }
});

test('a slope sharing a ridge with another zone faces away from it, whatever order it was drawn in', () => {
  const south = xyPts([[0, 0], [10, 0], [10, 4], [0, 4]]);       // gutter first
  const north = xyPts([[0, 8], [10, 8], [10, 4], [0, 4]]);       // gutter first too
  assert.ok(angleDiff(S.facingFromDrawing(north, [south]), 0) < 1, 'north slope');
  assert.ok(angleDiff(S.facingFromDrawing(south, [north]), 180) < 1, 'south slope');
  const southRidgeFirst = xyPts([[10, 4], [0, 4], [0, 0], [10, 0]]);
  assert.ok(angleDiff(S.facingFromDrawing(southRidgeFirst, [north]), 180) < 1, 'south slope, ridge first');
});

test('a hip end faces away from its two hips, not along the gutter', () => {
  const south = xyPts([[0, 0], [10, 0], [7, 4], [3, 4]]);
  const north = xyPts([[10, 8], [0, 8], [3, 4], [7, 4]]);
  const east = xyPts([[7, 4], [10, 0], [10, 8]]);
  assert.ok(angleDiff(S.facingFromDrawing(east, [south, north]), 90) < 1, String(S.facingFromDrawing(east, [south, north])));
  const west = xyPts([[0, 8], [0, 0], [3, 4]]);
  assert.ok(angleDiff(S.facingFromDrawing(west, [south, north]), 270) < 1);
});

test('fewer panels: the one sticking out of the block goes first, then whole columns from the side', () => {
  const pr = S.projection(LAT, LNG), K = 56.8;
  const pts = [[297, 565], [580, 565], [775, 812], [297, 812]].map(([x, y]) => pr.toLL({ x: x / K, y: -y / K }));
  const face = { points: pts, pitch: 35, azimuth: 180 };
  const r = S.layoutFace(face, Object.assign({}, S.DEFAULTS));
  assert.strictEqual(r.count, 9);
  const order = S.keepOrder(r);
  assert.strictEqual(order.length, 9);
  const shape = (keep) => {
    const rows = {};
    order.slice(0, keep).forEach(i => { const q = r.rects[i]; const k = q[1].toFixed(1); (rows[k] = rows[k] || []).push(q[0]); });
    return Object.keys(rows).sort((a, b) => a - b).map(k => rows[k].length);
  };
  assert.deepStrictEqual(shape(9), [5, 4]);
  assert.deepStrictEqual(shape(8), [4, 4], 'the 9th panel (end of the gutter row) goes first');
  assert.deepStrictEqual(shape(7), [4, 3], 'then the ridge-side panel of an end column');
  assert.deepStrictEqual(shape(6), [3, 3], 'then the rest of that column');
});

test('your own battery size: same figures as a suggested size when equal, and they follow the size', () => {
  const opts = S.batteryOptions(G35, 3.5, {});
  const same = S.batteryFigures(G35, 3.5, { batteryKwh: 0 }, opts.home.kwh, opts.base);
  assert.strictEqual(Math.round(same.yearlySaving), Math.round(opts.home.yearlySaving));
  assert.strictEqual(Math.round(same.cost), Math.round(opts.home.cost));
  const small = S.batteryFigures(G35, 3.5, { batteryKwh: 0 }, 2, opts.base);
  const big = S.batteryFigures(G35, 3.5, { batteryKwh: 0 }, 15, opts.base);
  assert.ok(big.cost > small.cost, 'a bigger battery costs more');
  assert.ok(big.selfUseAfter >= small.selfUseAfter, 'and keeps at least as much solar at home');
  assert.ok(big.kwh === 15 && small.kwh === 2);
});

test('gutter edge: tapping an edge sets the slope to face out across it, whichever way the zone was drawn', () => {
  const pr = S.projection(LAT, LNG);
  const rect = [[-4, 2], [4, 2], [4, -2], [-4, -2]].map(([x, y]) => pr.toLL({ x, y }));   // clockwise, north edge first
  assert.strictEqual(Math.round(S.edgeOutwardAzimuth(rect, 0)), 0);     // north edge → slopes down to the north
  assert.strictEqual(Math.round(S.edgeOutwardAzimuth(rect, 1)), 90);
  assert.strictEqual(Math.round(S.edgeOutwardAzimuth(rect, 2)), 180);   // south edge → south
  assert.strictEqual(Math.round(S.edgeOutwardAzimuth(rect, 3)), 270);
  const ccw = rect.slice().reverse();                                     // drawn the other way round
  assert.strictEqual(Math.round(S.edgeOutwardAzimuth(ccw, 0)), 180);     // (-4,-2)→(4,-2)... reversed: first edge is the south side
  assert.strictEqual(S.gutterEdge(rect, 180), 2);
  assert.strictEqual(S.gutterEdge(rect, 0), 0);
  assert.strictEqual(S.gutterEdge(rect, 200), 2, 'within 35°');
  // hip end: long gutter at the bottom, short ridge at the top, sloping hips
  const hip = [[-1, 2], [1, 2], [4, -2], [-4, -2]].map(([x, y]) => pr.toLL({ x, y }));
  assert.strictEqual(S.gutterEdge(hip, 180), 2);
  const tap = pr.toLL({ x: 0.5, y: -1.7 });
  const e = S.nearestEdge(rect, tap);
  assert.strictEqual(e.i, 2); assert.ok(Math.abs(e.d - 0.3) < 0.01);
});

test('battery payback counts its replacement: one that loses money over 25 years never pays back', () => {
  const o = S.batteryOptions(G35, 3.5, {});
  [2, 5, 10, 20].forEach(kwh => {
    const b = S.batteryFigures(G35, 3.5, { batteryKwh: 0 }, kwh, o.base);
    if (b.gain < 0) assert.strictEqual(b.payback, null, kwh + ' kWh loses money, so no payback');
    if (b.payback !== null) assert.ok(b.payback <= 25 && b.gain > -1, kwh + ' kWh pays back within the 25 years');
    assert.ok(Math.abs(b.systemNet - b.finance.net) < 1e-6);
  });
});
