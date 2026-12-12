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
    const r = S.layoutFace({ points: face(az, 10, 5), pitch: 35, azimuth: az }, {});
    assert.strictEqual(r.count, 20, `azimuth ${az}: ${r.count}`);
    assert.strictEqual(r.orientation, 'landscape');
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
  assert.ok(Math.abs(f.cost - (1800 + 1150 * 4.4)) < 1e-6);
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
