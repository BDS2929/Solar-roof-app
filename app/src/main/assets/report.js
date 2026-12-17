/*
 * PDF report: a small PDF writer (A4, Helvetica, JPEG pictures, vector shapes) and the report
 * layout. Everything is drawn here in the app; no outside service is used.
 */
(function () {
  'use strict';

  /* Helvetica / Helvetica-Bold character widths (1/1000 em) for Windows-1252 codes 32 to 255,
     from Adobe's font metrics, so text can be measured and wrapped exactly. */
var HELV = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584, 0, 556, 0, 222, 556, 333, 1000, 556, 556, 333, 1000, 667, 333, 1000, 0, 611, 0, 0, 222, 222, 333, 333, 350, 556, 1000, 333, 1000, 500, 333, 944, 0, 500, 667, 278, 333, 556, 556, 556, 556, 260, 556, 333, 737, 370, 556, 584, 333, 737, 333, 400, 584, 333, 333, 333, 556, 537, 278, 333, 333, 365, 556, 834, 834, 834, 611, 667, 667, 667, 667, 667, 667, 1000, 722, 667, 667, 667, 667, 278, 278, 278, 278, 722, 722, 778, 778, 778, 778, 778, 584, 778, 722, 722, 722, 722, 667, 667, 611, 556, 556, 556, 556, 556, 556, 889, 500, 556, 556, 556, 556, 278, 278, 278, 278, 556, 556, 556, 556, 556, 556, 556, 584, 611, 556, 556, 556, 556, 500, 556, 500];
var HELV_B = [278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584, 0, 556, 0, 278, 556, 500, 1000, 556, 556, 333, 1000, 667, 333, 1000, 0, 611, 0, 0, 278, 278, 500, 500, 350, 556, 1000, 333, 1000, 556, 333, 944, 0, 500, 667, 278, 333, 556, 556, 556, 556, 280, 556, 333, 737, 370, 556, 584, 333, 737, 333, 400, 584, 333, 333, 333, 611, 556, 278, 333, 333, 365, 556, 834, 834, 834, 611, 722, 722, 722, 722, 722, 722, 1000, 722, 667, 667, 667, 667, 278, 278, 278, 278, 722, 722, 778, 778, 778, 778, 778, 584, 778, 722, 722, 722, 722, 667, 667, 611, 556, 556, 556, 556, 556, 556, 889, 556, 556, 556, 556, 556, 278, 278, 278, 278, 611, 611, 611, 611, 611, 611, 611, 584, 611, 611, 611, 611, 611, 556, 611, 556];

  // Windows-1252 codes for the characters between 128 and 159
  var CP1252 = { 0x20AC: 128, 0x201A: 130, 0x0192: 131, 0x201E: 132, 0x2026: 133, 0x2020: 134, 0x2021: 135, 0x02C6: 136,
    0x2030: 137, 0x0160: 138, 0x2039: 139, 0x0152: 140, 0x017D: 142, 0x2018: 145, 0x2019: 146, 0x201C: 147, 0x201D: 148,
    0x2022: 149, 0x2013: 150, 0x2014: 151, 0x02DC: 152, 0x2122: 153, 0x0161: 154, 0x203A: 155, 0x0153: 156, 0x017E: 158, 0x0178: 159 };
  var SWAP = { 0x2192: '->', 0x2082: '2', 0x2264: '<=', 0x2265: '>=', 0x2248: '~', 0x2212: '-', 0x00A0: ' ', 0xFF0B: '+' };

  /* Text as Windows-1252 codes (characters the font cannot show become close equivalents or '?'). */
  function codes(str) {
    var out = [];
    String(str == null ? '' : str).split('').forEach(function (ch) {
      var c = ch.charCodeAt(0);
      if (SWAP[c]) { SWAP[c].split('').forEach(function (x) { out.push(x.charCodeAt(0)); }); return; }
      if (c >= 32 && c < 127) out.push(c);
      else if (c >= 160 && c <= 255) out.push(c);
      else if (CP1252[c]) out.push(CP1252[c]);
      else if (c === 10 || c === 9) out.push(32);
      else out.push(63);
    });
    return out;
  }

  function widthOf(str, size, bold) {
    var t = bold ? HELV_B : HELV, w = 0;
    codes(str).forEach(function (c) { w += t[c - 32] || 0; });
    return w * size / 1000;
  }

  /* '#rrggbb' or 'rgb(r, g, b)' as PDF colour numbers */
  function hex(c) {
    var rgb = [0, 0, 0], m;
    if ((m = /^#?([0-9a-f]{6})$/i.exec(c || ''))) { var n = parseInt(m[1], 16); rgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
    else if ((m = /^rgba?\(([^)]+)\)$/i.exec(c || ''))) rgb = m[1].split(',').slice(0, 3).map(function (x) { return parseFloat(x) || 0; });
    return rgb.map(function (x) { return (x / 255).toFixed(3); }).join(' ');
  }
  function num(x) { return (Math.round(x * 100) / 100).toString(); }

  /* ------------------------------------------------------------------ the PDF writer */

  var W = 595.28, H = 841.89;   // A4 in points; drawing uses a top-left origin

  function Pdf() { this.pages = []; this.images = []; this.page = null; }

  Pdf.prototype.addPage = function () { this.page = []; this.pages.push(this.page); return this; };
  Pdf.prototype.op = function (s) { this.page.push(s); };

  Pdf.prototype.text = function (str, x, y, o) {
    o = o || {};
    var size = o.size || 10, bold = !!o.bold, w = widthOf(str, size, bold);
    if (o.align === 'right') x -= w; else if (o.align === 'center') x -= w / 2;
    var bytes = codes(str).map(function (c) {
      var ch = String.fromCharCode(c);
      return ch === '(' || ch === ')' || ch === '\\' ? '\\' + ch : ch;
    }).join('');
    this.op('BT /' + (bold ? 'F2' : 'F1') + ' ' + num(size) + ' Tf ' + hex(o.color || '#1A2233') + ' rg ' + num(x) + ' ' + num(H - y) + ' Td (' + bytes + ') Tj ET');
    return w;
  };

  /* Breaks text into lines no wider than maxW. */
  Pdf.prototype.wrap = function (str, maxW, size, bold) {
    var lines = [];
    String(str || '').split('\n').forEach(function (para) {
      var line = '';
      para.split(' ').forEach(function (word) {
        var t = line ? line + ' ' + word : word;
        if (widthOf(t, size, bold) <= maxW || !line) line = t;
        else { lines.push(line); line = word; }
      });
      lines.push(line);
    });
    return lines;
  };

  /* A paragraph; returns the y below it. */
  Pdf.prototype.para = function (str, x, y, maxW, o) {
    o = o || {};
    var size = o.size || 10, lead = o.lead || size * 1.35, self = this;
    this.wrap(str, maxW, size, o.bold).forEach(function (l, i) { self.text(l, x, y + i * lead, o); });
    return y + this.wrap(str, maxW, size, o.bold).length * lead;
  };

  Pdf.prototype.rect = function (x, y, w, h, o) {
    o = o || {};
    var r = o.r || 0, s = '';
    if (o.fill) s += hex(o.fill) + ' rg ';
    if (o.stroke) s += hex(o.stroke) + ' RG ' + num(o.lw || 0.75) + ' w ';
    if (r > 0) {
      var k = 0.5523 * r, X = x, Y = H - y - h;
      s += num(X + r) + ' ' + num(Y) + ' m ' + num(X + w - r) + ' ' + num(Y) + ' l ' +
        num(X + w - r + k) + ' ' + num(Y) + ' ' + num(X + w) + ' ' + num(Y + r - k) + ' ' + num(X + w) + ' ' + num(Y + r) + ' c ' +
        num(X + w) + ' ' + num(Y + h - r) + ' l ' +
        num(X + w) + ' ' + num(Y + h - r + k) + ' ' + num(X + w - r + k) + ' ' + num(Y + h) + ' ' + num(X + w - r) + ' ' + num(Y + h) + ' c ' +
        num(X + r) + ' ' + num(Y + h) + ' l ' +
        num(X + r - k) + ' ' + num(Y + h) + ' ' + num(X) + ' ' + num(Y + h - r + k) + ' ' + num(X) + ' ' + num(Y + h - r) + ' c ' +
        num(X) + ' ' + num(Y + r) + ' l ' +
        num(X) + ' ' + num(Y + r - k) + ' ' + num(X + r - k) + ' ' + num(Y) + ' ' + num(X + r) + ' ' + num(Y) + ' c h ';
    } else {
      s += num(x) + ' ' + num(H - y - h) + ' ' + num(w) + ' ' + num(h) + ' re ';
    }
    s += o.fill && o.stroke ? 'B' : o.fill ? 'f' : 'S';
    this.op(s);
  };

  Pdf.prototype.line = function (x1, y1, x2, y2, o) {
    o = o || {};
    this.op((o.dash ? '[' + o.dash.join(' ') + '] 0 d ' : '') + hex(o.color || '#C7CCD6') + ' RG ' + num(o.lw || 0.75) + ' w ' +
      num(x1) + ' ' + num(H - y1) + ' m ' + num(x2) + ' ' + num(H - y2) + ' l S' + (o.dash ? ' [] 0 d' : ''));
  };

  /* A filled polygon from [[x, y], ...] (top-left origin). */
  Pdf.prototype.poly = function (pts, o) {
    o = o || {};
    if (!pts.length) return;
    var s = (o.fill ? hex(o.fill) + ' rg ' : '') + (o.stroke ? hex(o.stroke) + ' RG ' + num(o.lw || 0.75) + ' w ' : '');
    pts.forEach(function (p, i) { s += num(p[0]) + ' ' + num(H - p[1]) + (i ? ' l ' : ' m '); });
    s += 'h ' + (o.fill && o.stroke ? 'B' : o.fill ? 'f' : 'S');
    this.op(s);
  };

  /* A JPEG picture (data URL from a canvas). */
  Pdf.prototype.addJpeg = function (dataUrl, w, h) {
    var b64 = dataUrl.split(',')[1] || '';
    var img = { name: 'Im' + (this.images.length + 1), data: atob(b64), w: w, h: h };
    this.images.push(img);
    return img;
  };
  Pdf.prototype.image = function (img, x, y, w, h) {
    this.op('q ' + num(w) + ' 0 0 ' + num(h) + ' ' + num(x) + ' ' + num(H - y - h) + ' cm /' + img.name + ' Do Q');
  };

  /* The finished file as base64. */
  Pdf.prototype.base64 = function () {
    var objs = [], self = this;
    function add(body) { objs.push(body); return objs.length; }
    var catalog = add(null), pagesObj = add(null);
    var f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    var f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    var imgRefs = this.images.map(function (im) {
      return { name: im.name, id: add('<< /Type /XObject /Subtype /Image /Width ' + im.w + ' /Height ' + im.h +
        ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + im.data.length + ' >>\nstream\n' + im.data + '\nendstream') };
    });
    var xobj = imgRefs.length ? ' /XObject << ' + imgRefs.map(function (r) { return '/' + r.name + ' ' + r.id + ' 0 R'; }).join(' ') + ' >>' : '';
    var kids = this.pages.map(function (ops) {
      var content = ops.join('\n');
      var c = add('<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream');
      return add('<< /Type /Page /Parent ' + pagesObj + ' 0 R /MediaBox [0 0 ' + W + ' ' + H + '] /Contents ' + c + ' 0 R' +
        ' /Resources << /Font << /F1 ' + f1 + ' 0 R /F2 ' + f2 + ' 0 R >>' + xobj + ' >> >>');
    });
    objs[catalog - 1] = '<< /Type /Catalog /Pages ' + pagesObj + ' 0 R >>';
    objs[pagesObj - 1] = '<< /Type /Pages /Kids [' + kids.map(function (k) { return k + ' 0 R'; }).join(' ') + '] /Count ' + kids.length + ' >>';
    var out = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', offsets = [];
    objs.forEach(function (body, i) { offsets.push(out.length); out += (i + 1) + ' 0 obj\n' + body + '\nendobj\n'; });
    var xref = out.length;
    out += 'xref\n0 ' + (objs.length + 1) + '\n0000000000 65535 f \n';
    offsets.forEach(function (o) { out += ('0000000000' + o).slice(-10) + ' 00000 n \n'; });
    out += 'trailer\n<< /Size ' + (objs.length + 1) + ' /Root ' + catalog + ' 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
    var b = '', CH = 32766;   // a multiple of 3, so the base64 pieces join cleanly
    for (var i = 0; i < out.length; i += CH) b += btoa(out.slice(i, i + CH));
    return b;
  };

  /* ------------------------------------------------------------------ the report */

  var M = 40, INK = '#1A2233', GREY = '#5B6478', LIGHT = '#F3F5F9', LINE = '#D9DEE7', SUN = '#E8960C', BLUE = '#3F8FD8', GOOD = '#1E9E5A';
  var MONTHS = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'];

  function fmt(x, d) {
    if (x == null || !isFinite(x)) return '-';
    return Number(x).toLocaleString('en-GB', { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 });
  }
  function money(x) { return (x < 0 ? '-£' : '£') + fmt(Math.abs(x)); }

  function heading(pdf, str, y) {
    pdf.text(str, M, y, { size: 13, bold: true, color: INK });
    pdf.line(M, y + 6, W - M, y + 6, { color: LINE, lw: 0.8 });
    return y + 22;
  }

  function kv(pdf, rows, y, x0, x1) {
    x0 = x0 == null ? M : x0; x1 = x1 == null ? W - M : x1;
    rows.forEach(function (r, i) {
      if (i % 2 === 0) pdf.rect(x0, y - 11, x1 - x0, 17, { fill: LIGHT });
      pdf.text(r[0], x0 + 6, y, { size: 9.5, color: GREY });
      pdf.text(r[1], x1 - 6, y, { size: 9.5, bold: true, color: r[2] || INK, align: 'right' });
      y += 17;
    });
    return y + 4;
  }

  function tile(pdf, x, y, w, value, label, color) {
    pdf.rect(x, y, w, 54, { fill: LIGHT, r: 7 });
    pdf.text(value, x + 12, y + 25, { size: 16, bold: true, color: color || INK });
    pdf.text(label, x + 12, y + 43, { size: 8.5, color: GREY });
  }

  /* Picture in a box, keeping its shape; returns the height used. */
  function picture(pdf, pic, x, y, w, maxH, caption) {
    var h = w * pic.h / pic.w, dw = w, dx = x;
    if (h > maxH) { h = maxH; dw = h * pic.w / pic.h; dx = x + (w - dw) / 2; }
    var img = pdf.addJpeg(pic.url, pic.w, pic.h);
    pdf.image(img, dx, y, dw, h);
    pdf.rect(dx, y, dw, h, { stroke: LINE, lw: 0.6 });
    if (caption) pdf.text(caption, x, y + h + 12, { size: 8.5, color: GREY });
    return h + (caption ? 16 : 0);
  }

  /* The zones and panels drawn from above (when there is no map picture), north up. */
  function plan(pdf, pl, x, y, w, h) {
    var xs = [], ys = [];
    pl.zones.forEach(function (z) { z.pts.forEach(function (p) { xs.push(p[0]); ys.push(p[1]); }); });
    if (!xs.length) return;
    var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs), y0 = Math.min.apply(null, ys), y1 = Math.max.apply(null, ys);
    var k = Math.min((w - 30) / Math.max(x1 - x0, 1), (h - 30) / Math.max(y1 - y0, 1));
    var ox = x + (w - (x1 - x0) * k) / 2, oy = y + (h - (y1 - y0) * k) / 2;
    var P = function (p) { return [ox + (p[0] - x0) * k, oy + (y1 - p[1]) * k]; };
    pdf.rect(x, y, w, h, { fill: '#EEF1F6' });
    pl.zones.forEach(function (z) {
      pdf.poly(z.pts.map(P), { fill: '#FFFFFF', stroke: '#8A93A6', lw: 0.8 });
      z.panels.forEach(function (pn) {
        if (pn.chosen) pdf.poly(pn.pts.map(P), { fill: '#1B2A4E', stroke: '#C9D2E3', lw: 0.4 });
        else pdf.poly(pn.pts.map(P), { stroke: '#B8C0CF', lw: 0.4 });
      });
    });
    // north arrow and a 5 m scale
    pdf.poly([[x + w - 16, y + 10], [x + w - 21, y + 24], [x + w - 11, y + 24]], { fill: INK });
    pdf.text('N', x + w - 16, y + 34, { size: 8, bold: true, align: 'center' });
    pdf.line(x + 10, y + h - 10, x + 10 + 5 * k, y + h - 10, { color: INK, lw: 1.2 });
    pdf.text('5 m', x + 10 + 5 * k + 4, y + h - 7, { size: 7.5, color: GREY });
  }

  function chart(pdf, gen, use, x, y, w, h) {
    var max = Math.max.apply(null, gen.concat(use).concat([1]));
    var step = Math.pow(10, Math.floor(Math.log(max) / Math.LN10)), top = Math.ceil(max / step) * step;
    if (top / step < 4) { step /= 2; top = Math.ceil(max / step) * step; }
    for (var v = 0; v <= top + 1e-9; v += step) {
      var gy = y + h - v / top * h;
      pdf.line(x + 30, gy, x + w, gy, { color: v ? '#E6E9EF' : '#9AA3B5', lw: v ? 0.5 : 0.8 });
      pdf.text(fmt(v), x + 26, gy + 3, { size: 7.5, color: GREY, align: 'right' });
    }
    var slot = (w - 34) / 12, bw = slot * 0.34;
    for (var m = 0; m < 12; m++) {
      var cx = x + 34 + m * slot;
      var hg = gen[m] / top * h, hu = use[m] / top * h;
      pdf.rect(cx + slot * 0.12, y + h - hg, bw, hg, { fill: SUN });
      pdf.rect(cx + slot * 0.12 + bw + 2, y + h - hu, bw, hu, { fill: BLUE });
      pdf.text(MONTHS[m], cx + slot * 0.12 + bw + 1, y + h + 11, { size: 8, color: GREY, align: 'center' });
    }
    pdf.rect(x + 34, y + h + 20, 8, 8, { fill: SUN });
    pdf.text('Solar output, kWh', x + 46, y + h + 27, { size: 8.5, color: GREY });
    pdf.rect(x + 150, y + h + 20, 8, 8, { fill: BLUE });
    pdf.text('Your use, kWh', x + 162, y + h + 27, { size: 8.5, color: GREY });
    return y + h + 36;
  }

  /* The app logo in flat colours, size x size points with its top-left at (x, y). */
  function drawLogo(pdf, x, y, size) {
    var k = size / 76;
    function P(px, py) { return [x + (px - 16) * k, y + (py - 16) * k]; }
    pdf.rect(x, y, size, size, { fill: '#0A0A0A', r: 17 * k });
    var sun = [];
    for (var i = 0; i < 48; i++) { var t = i / 48 * 2 * Math.PI; sun.push(P(54 + 25 * Math.cos(t), 50 + 25 * Math.sin(t))); }
    pdf.poly(sun, { fill: '#FACC15' });
    pdf.poly([P(32, 62), P(54, 42), P(76, 62), P(70, 62), P(70, 80), P(38, 80), P(38, 62)], { fill: '#0A0A0A' });
    pdf.poly([P(50, 66), P(58, 66), P(58, 78), P(50, 78)], { fill: '#FACC15' });
    [[P(57.60, 49.20), P(60.72, 52.03), P(56.92, 55.63), P(53.80, 52.80)],
      [P(61.68, 52.90), P(64.32, 55.30), P(60.52, 58.90), P(57.88, 56.50)],
      [P(65.28, 56.17), P(68.40, 59.00), P(64.60, 62.60), P(61.48, 59.77)]].forEach(function (c) { pdf.poly(c, { fill: '#FACC15' }); });
  }

  var DISC_FALLBACK = 'This report is an estimate, provided in good faith. It is not a quotation.';
  function discText() { return (window.Solar && window.Solar.DISCLAIMER) || DISC_FALLBACK; }
  function discLines(pdf) { return pdf.wrap(discText(), W - 2 * M - 24, 8.5, false); }
  function disclaimerHeight(pdf) { return discLines(pdf).length * 11.5 + 34; }
  /* The disclaimer box: same words as the app's welcome screen. Returns the y below it. */
  function disclaimer(pdf, y) {
    var h = disclaimerHeight(pdf);
    pdf.rect(M, y + 6, W - 2 * M, h, { fill: '#FFF6E5', r: 6 });
    pdf.text('Disclaimer', M + 12, y + 22, { size: 9, bold: true, color: '#6B4E12' });
    pdf.para(discText(), M + 12, y + 37, W - 2 * M - 24, { size: 8.5, color: '#6B4E12', lead: 11.5 });
    return y + 6 + h;
  }

  function footer(pdf, i, n) {
    pdf.line(M, H - 34, W - M, H - 34, { color: LINE, lw: 0.6 });
    pdf.text('My Solar Project · provided in good faith · an estimate, not a quotation', M, H - 22, { size: 7.5, color: GREY });
    pdf.text('Page ' + i + ' of ' + n, W - M, H - 22, { size: 7.5, color: GREY, align: 'right' });
  }

  /* Builds the report and returns the PDF as base64. d: see app.js buildReportData(). */
  function build(d) {
    var pdf = new Pdf();
    pdf.addPage();

    // header band
    pdf.rect(0, 0, W, 98, { fill: '#0B0F1A' });
    pdf.rect(0, 98, W, 3, { fill: SUN });
    drawLogo(pdf, M, 22, 36);
    pdf.text('My Solar Project', M + 46, 33, { size: 9, bold: true, color: '#9AA6BF' });
    pdf.text('Solar roof report', M + 46, 54, { size: 20, bold: true, color: '#FFFFFF' });
    pdf.para(d.address || 'Address not set', M + 46, 72, W - 2 * M - 46 - 110, { size: 10, color: '#C9D2E3', lead: 12.5 });
    pdf.text(d.date, W - M, 33, { size: 9.5, color: '#9AA6BF', align: 'right' });
    var y = 122;
    if (d.preparedFor) { pdf.text('Prepared for ' + d.preparedFor, M, y, { size: 10.5, bold: true }); y += 18; }

    // key figures
    var tw = (W - 2 * M - 20) / 3;
    tile(pdf, M, y, tw, fmt(d.n) + ' panels', fmt(d.kwp, 1) + ' kWp · ' + fmt(d.panelWatts) + ' W each', SUN);
    tile(pdf, M + tw + 10, y, tw, fmt(d.gen) + ' kWh', 'solar output a year');
    tile(pdf, M + 2 * (tw + 10), y, tw, money(d.savingYear1), 'saving in year one', GOOD);
    y += 64;
    tile(pdf, M, y, tw, d.payback ? fmt(d.payback, 1) + ' years' : 'not within ' + d.years + ' years', 'payback', GOOD);
    tile(pdf, M + tw + 10, y, tw, money(d.net), 'gain over ' + d.years + ' years', d.net >= 0 ? GOOD : '#C0392B');
    tile(pdf, M + 2 * (tw + 10), y, tw, fmt(d.co2Kg) + ' kg', 'CO2 saved a year');
    y += 72;

    // pictures
    var pics = [];
    if (d.sat) pics.push({ pic: d.sat, cap: 'From above (satellite)' });
    else if (d.plan && d.plan.zones.length) pics.push({ plan: d.plan, cap: 'From above (plan, north up)' });
    if (d.photo) pics.push({ pic: d.photo, cap: 'On your roof (photo)' });
    if (pics.length) {
      var cw = pics.length === 2 ? (W - 2 * M - 12) / 2 : W - 2 * M, maxH = pics.length === 2 ? 200 : 250, used = 0;
      pics.forEach(function (p, i) {
        var x = M + i * (cw + 12), h;
        if (p.pic) h = picture(pdf, p.pic, x, y, cw, maxH, p.cap);
        else { var ph = Math.min(maxH, cw * 0.75); plan(pdf, p.plan, x, y, cw, ph); pdf.text(p.cap, x, y + ph + 12, { size: 8.5, color: GREY }); h = ph + 16; }
        used = Math.max(used, h);
      });
      y += used + 16;
    }

    // zones
    y = heading(pdf, 'Roof zones', y);
    var cols = [M + 6, M + 70, M + 250, W - M - 180, W - M - 95, W - M - 6];
    pdf.text('Zone', cols[0], y, { size: 8.5, bold: true, color: GREY });
    pdf.text('Faces', cols[1], y, { size: 8.5, bold: true, color: GREY });
    pdf.text('Pitch', cols[2], y, { size: 8.5, bold: true, color: GREY });
    pdf.text('Panels', cols[3], y, { size: 8.5, bold: true, color: GREY, align: 'right' });
    pdf.text('kWh per kWp', cols[4], y, { size: 8.5, bold: true, color: GREY, align: 'right' });
    pdf.text('kWh a year', cols[5], y, { size: 8.5, bold: true, color: GREY, align: 'right' });
    y += 16;
    d.zones.forEach(function (z, i) {
      if (y > H - 70) { pdf.addPage(); y = 60; }
      if (i % 2 === 0) pdf.rect(M, y - 11, W - 2 * M, 17, { fill: LIGHT });
      pdf.rect(cols[0], y - 7, 7, 7, { fill: z.colour || SUN, r: 1.5 });
      pdf.text(z.name, cols[0] + 12, y, { size: 9.5 });
      pdf.text(z.dir + (z.obstacles ? ' · ' + z.obstacles + ' obstacle' + (z.obstacles > 1 ? 's' : '') : ''), cols[1], y, { size: 9.5 });
      pdf.text(fmt(z.pitch) + '°', cols[2], y, { size: 9.5 });
      pdf.text(z.used + ' of ' + z.fit, cols[3], y, { size: 9.5, align: 'right' });
      pdf.text(z.used ? fmt(z.perKwp) : '-', cols[4], y, { size: 9.5, align: 'right' });
      pdf.text(z.used ? fmt(z.kwh) : '-', cols[5], y, { size: 9.5, bold: true, align: 'right' });
      y += 17;
    });

    // the disclaimer goes under the zones on page 1 when it fits, otherwise at the end
    var discDone = false;
    if (y + 8 + 6 + disclaimerHeight(pdf) < H - 44) { disclaimer(pdf, y + 8); discDone = true; }

    // page 2: months, money, battery, use, method
    pdf.addPage();
    y = 60;
    y = heading(pdf, 'Month by month', y);
    y = chart(pdf, d.monthlyGen, d.monthlyUse, M, y + 4, W - 2 * M, 130) + 10;

    y = heading(pdf, 'Money', y);
    var money1 = [['Panels, installed', money(d.pvCost)]];
    if (d.inverterCost) money1.push(['Inverter, installed (replaced in year 12)', money(d.inverterCost)]);
    if (d.batteryCost) money1.push(['Battery, ' + fmt(d.batteryKwh, 1) + ' kWh, installed', money(d.batteryCost)]);
    money1.push(['Total cost', money(d.cost)]);
    money1.push(['Electricity bill a year', money(d.billBefore) + ' -> ' + money(d.billAfter)]);
    money1.push(['Export payments a year', money(d.exportIncome)]);
    money1.push(['Saving in year one (bills and export)', money(d.savingYear1), GOOD]);
    money1.push(['Payback', d.payback ? fmt(d.payback, 1) + ' years' : 'not within ' + d.years + ' years']);
    money1.push(['Gain over ' + d.years + ' years (after replacements)', money(d.net), d.net >= 0 ? GOOD : '#C0392B']);
    money1.push(['Solar used at home', fmt(d.selfUseShare * 100) + '% of output, covering ' + fmt(d.coverShare * 100) + '% of your use']);
    y = kv(pdf, money1, y);

    y = heading(pdf, 'Battery', y + 4);
    y = pdf.para(d.batteryText, M, y, W - 2 * M, { size: 9.5, color: INK }) + 6;

    y = heading(pdf, 'Your energy use', y + 2);
    y = kv(pdf, d.usage, y);

    if (y > H - 200) { pdf.addPage(); y = 60; }
    y = heading(pdf, 'How this was worked out', y + 4);
    d.method.forEach(function (t) { y = pdf.para(t, M, y, W - 2 * M, { size: 9, color: GREY, lead: 12 }) + 4; });

    if (d.notes) {
      if (y > H - 120) { pdf.addPage(); y = 60; }
      y = heading(pdf, 'Notes', y + 6);
      y = pdf.para(d.notes, M, y, W - 2 * M, { size: 9.5 }) + 4;
    }
    if (!discDone && y + 6 + disclaimerHeight(pdf) > H - 44) { pdf.addPage(); y = 60; }
    if (!discDone) disclaimer(pdf, y);

    var n = pdf.pages.length;
    pdf.pages.forEach(function (pg, i) { pdf.page = pg; footer(pdf, i + 1, n); });
    return { base64: pdf.base64(), pages: n };
  }

  window.SolarReport = { build: build, widthOf: widthOf, codes: codes };
})();
