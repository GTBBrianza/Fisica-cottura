/*
 * Rendering procedurale del forno e del pane (solo codice, nessuna immagine esterna).
 *
 * - Il colore di ogni punto della sezione viene dallo stato simulato della cella corrispondente:
 *   gelatinizzazione (impasto crudo → mollica cotta) e luminosità L* (imbrunimento), convertiti
 *   da CIELAB a sRGB.
 * - Gli alveoli della mollica sono rumore cellulare (Worley) in coordinate materiali: crescono
 *   con l'espansione del pane e si chiudono verso la crosta.
 * - La vista esterna usa lo stesso colore di superficie, con ombreggiatura di Lambert.
 */
(function (root) {
  'use strict';
  const M = root.BreadModel;

  // ---- rumore -------------------------------------------------------------
  function hash(ix, iy, s) {
    let h = Math.imul(ix | 0, 374761393) ^ Math.imul(iy | 0, 668265263) ^ Math.imul(s | 0, 1442695041);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }
  function vnoise(x, y, s) {
    const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
    const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
    const a = hash(ix, iy, s), b = hash(ix + 1, iy, s), c = hash(ix, iy + 1, s), d = hash(ix + 1, iy + 1, s);
    return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
  }
  const fbm = (x, y, s) => (0.5 * vnoise(x, y, s) + 0.25 * vnoise(2 * x, 2 * y, s + 1) + 0.125 * vnoise(4 * x, 4 * y, s + 2)) / 0.875;
  const W = { d: 0, dx: 0, dy: 0, r: 0, z: 0 };
  function worley(x, y, s) {
    const ix = Math.floor(x), iy = Math.floor(y);
    let best = 1e9;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const cx = ix + i, cy = iy + j;
      const dx = x - (cx + hash(cx, cy, s)), dy = y - (cy + hash(cx, cy, s + 7));
      const d = dx * dx + dy * dy;
      if (d < best) { best = d; W.dx = dx; W.dy = dy; W.r = hash(cx, cy, s + 13); W.z = hash(cx, cy, s + 17); }
    }
    W.d = Math.sqrt(best);
    return W;
  }
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const sstep = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const mix = (a, b, t) => a + (b - a) * t;

  // ---- colore di una cella --------------------------------------------------
  const RAW = [70, 1.5, 13], COOKED = [84, 0.3, 14.5], DRY = [72, 6, 28];
  function cellLab(gel, L, dry) {
    let l = mix(RAW[0], COOKED[0], gel), a = mix(RAW[1], COOKED[1], gel), b = mix(RAW[2], COOKED[2], gel);
    if (dry > 0) { l = mix(l, DRY[0], dry); a = mix(a, DRY[1], dry); b = mix(b, DRY[2], dry); }
    const w = sstep(M.L0 - 0.5, M.L0 - 9, L);
    if (w > 0) {
      const c = M.crustLab(L);
      l = mix(l, c[0], w); a = mix(a, c[1], w); b = mix(b, c[2], w);
    }
    return [l, a, b];
  }

  // Tabella colore/porosità in funzione della distanza dal centro (r / R)
  function buildLUT(sim, s, n) {
    const N = sim.N, f = s.faces, R = f[N];
    const rgb = new Uint8ClampedArray(n * 3), pore = new Float32Array(n), dry = new Float32Array(n), gas = new Float32Array(n);
    let i = 0;
    for (let k = 0; k < n; k++) {
      const r = R * k / (n - 1);
      while (i < N - 1 && 0.5 * (f[i + 1] + f[i + 2]) < r) i++;
      // interpolazione lineare fra i centri delle celle
      const c0 = 0.5 * (f[i] + f[i + 1]);
      const j = Math.min(N - 1, r > c0 ? i + 1 : i);
      const c1 = 0.5 * (f[j] + f[j + 1]);
      const t = j === i ? 0 : clamp((r - c0) / (c1 - c0), 0, 1);
      const gel = mix(s.gel[i], s.gel[j], t), L = mix(s.L[i], s.L[j], t), X = mix(s.X[i], s.X[j], t);
      const dr = 1 - sstep(0.1, 0.3, X);
      const lab = cellLab(gel, L, dr);
      const c = M.lab2rgb(lab[0], lab[1], lab[2]);
      rgb[3 * k] = c[0]; rgb[3 * k + 1] = c[1]; rgb[3 * k + 2] = c[2];
      const depth = R - r;
      pore[k] = sstep(0.0006, 0.004, depth) * mix(0.12, 1, sstep(0.12, 0.35, X)) * (0.7 + 0.3 * gel);
      dry[k] = dr;
      gas[k] = Math.cbrt(mix(s.gas[i], s.gas[j], t));
    }
    return { rgb, pore, dry, gas, n, R };
  }

  // ---- geometria delle forme (metri, y verso l'alto) ------------------------
  function shapeOf(sim) {
    const sh = sim.shape;
    if (sh === 'sfera') {
      // pagnotta un po' schiacciata, con la base appoggiata: le proporzioni sono riscalate perché
      // il volume disegnato sia uguale a quello della sfera simulata (4/3 π R³)
      const a = 1.12, bt = 0.92, bb = 0.95, cut = 0.62;
      const V = (2 / 3) * a * a * bt + a * a * (cut - cut ** 3 / (3 * bb * bb));
      const k = Math.cbrt((4 / 3) / V);
      return { a: a * k, bt: bt * k, bb: bb * k, cut: cut * k };
    }
    if (sh === 'cilindro') return { a: 1.2, bt: 0.95, bb: 0.85, cut: 0.7 };
    return null; // lastra
  }
  // profondità dal contorno (m) e copertura per l'antialias
  function sectionDepth(x, y, R, g, px) {
    const b = y >= 0 ? g.bt * R : g.bb * R;
    const rho = Math.sqrt((x / (g.a * R)) ** 2 + (y / b) ** 2);
    const d1 = (1 - rho) * Math.min(g.a * R, b);
    const d2 = y + g.cut * R;
    const d = Math.min(d1, d2);
    return { d, cov: clamp(d / px + 0.5, 0, 1) };
  }
  function maxDepth(R, g) {
    let best = 0;
    for (let k = 0; k <= 200; k++) {
      const y = -g.cut * R + (g.bt + g.cut) * R * k / 200;
      const d = sectionDepth(0, y, R, g, 1).d;
      if (d > best) best = d;
    }
    return best;
  }

  // ---- forno -----------------------------------------------------------------
  function glow(T) {
    const t = clamp((T - 120) / 180, 0, 1);
    const r = Math.round(mix(110, 255, sstep(0, 0.6, t)));
    const g = Math.round(mix(25, 150, sstep(0.3, 1, t)));
    const b = Math.round(mix(10, 60, sstep(0.6, 1, t)));
    return `rgb(${r},${g},${b})`;
  }
  function drawOven(ctx, w, h, s, sim, anim) {
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#2a1812'); g.addColorStop(0.55, '#1a0f0b'); g.addColorStop(1, '#0e0806');
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    // calore diffuso
    const hot = clamp((s.Ta - 100) / 200, 0, 1);
    const rg = ctx.createRadialGradient(w * 0.5, h * 0.45, 10, w * 0.5, h * 0.45, w * 0.7);
    rg.addColorStop(0, `rgba(255,120,40,${0.10 + 0.12 * hot})`); rg.addColorStop(1, 'rgba(255,90,20,0)');
    ctx.fillStyle = rg; ctx.fillRect(0, 0, w, h);
    // resistenze
    const col = glow(s.Ta + (sim.params.oven === 'refrattario' ? 30 : 0));
    ctx.save();
    ctx.lineCap = 'round';
    ctx.shadowColor = col; ctx.shadowBlur = 18;
    ctx.strokeStyle = col; ctx.lineWidth = Math.max(3, h * 0.012);
    for (const yy of [h * 0.07, h * 0.1]) {
      ctx.beginPath(); ctx.moveTo(w * 0.06, yy); ctx.lineTo(w * 0.94, yy); ctx.stroke();
    }
    ctx.restore();
    // piano: pietra refrattaria o griglia
    const base = h * 0.86;
    if (sim.params.oven === 'refrattario') {
      const sg = ctx.createLinearGradient(0, base, 0, h);
      sg.addColorStop(0, '#6b4a39'); sg.addColorStop(1, '#3a261d');
      ctx.fillStyle = sg; ctx.fillRect(0, base, w, h - base);
      ctx.fillStyle = 'rgba(255,255,255,0.06)'; ctx.fillRect(0, base, w, 2);
    } else {
      ctx.strokeStyle = 'rgba(200,190,180,0.35)'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(0, base + 1); ctx.lineTo(w, base + 1); ctx.stroke();
      ctx.strokeStyle = 'rgba(200,190,180,0.12)'; ctx.lineWidth = 1;
      for (let x = 10; x < w; x += 18) { ctx.beginPath(); ctx.moveTo(x, base + 1); ctx.lineTo(x - 30, h); ctx.stroke(); }
    }
    // vapore
    if (s.steam) {
      ctx.save();
      for (let k = 0; k < 46; k++) {
        const x = w * hash(k, 1, 5);
        const sp = 18 + 30 * hash(k, 2, 5);
        const y = h - ((h * hash(k, 3, 5) + (s.t * 0.6 + anim) * sp) % (h * 1.2));
        const r = h * (0.05 + 0.08 * hash(k, 4, 5));
        const rg2 = ctx.createRadialGradient(x, y, 0, x, y, r);
        rg2.addColorStop(0, 'rgba(255,255,255,0.13)'); rg2.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = rg2; ctx.beginPath(); ctx.arc(x, y, r, 0, 6.3); ctx.fill();
      }
      ctx.restore();
    }
    return base;
  }

  // ---- buffer offscreen ----------------------------------------------------
  const bufs = {};
  function buffer(key, w, h) {
    let b = bufs[key];
    if (!b) b = bufs[key] = { c: document.createElement('canvas') };
    if (b.c.width !== w || b.c.height !== h) { b.c.width = w; b.c.height = h; b.ctx = b.c.getContext('2d'); b.img = b.ctx.createImageData(w, h); }
    return b;
  }

  // ---- strati di alveoli dalla distribuzione simulata -----------------------
  // Le bolle visibili sono divise in tre strati per volume (piccole, medie, grandi).
  // Ogni strato è un rumore cellulare con una bolla per cella: la spaziatura è scelta perché
  // la frazione d'area in sezione eguagli la frazione di volume (principio di Delesse), e il
  // raggio di taglio è r·√(1−z²), come per sfere tagliate da un piano a quota casuale.
  const layerCache = new WeakMap();
  function poreLayers(sim, ppm) {
    const key = Math.round(ppm);
    let c = layerCache.get(sim);
    if (c && c.key === key) return c.layers;
    const bub = sim.bub;
    if (!bub) return null;
    const por = Math.min(0.95, Math.max(0.05, sim.summary.porosity));
    const dmin = Math.max(0.3e-3, 2.2 / ppm);
    const all = Array.from(bub.diam).sort((a, b) => a - b);
    let vt = 0; for (const d of all) vt += d * d * d;
    const vis = all.filter(d => d >= dmin);
    let vv = 0; for (const d of vis) vv += d * d * d;
    const fracVis = vt ? vv / vt : 0;
    const layers = [];
    const Tvis = por * fracVis;   // frazione d'area degli alveoli visibili (principio di Delesse)
    if (vis.length) {
      const cuts = [0];
      let acc = 0, next = 1 / 3;
      for (let i = 0; i < vis.length; i++) { acc += vis[i] ** 3 / vv; if (acc >= next && cuts.length < 3) { cuts.push(i + 1); next += 1 / 3; } }
      cuts.push(vis.length);
      for (let L = 0; L < cuts.length - 1; L++) {
        const part = vis.slice(cuts[L], cuts[L + 1]);
        if (!part.length) continue;
        let vf = 0, r2 = 0;
        for (const d of part) { vf += d * d * d; r2 += d * d / 4; }
        vf /= vt; r2 /= part.length;
        // strati indipendenti: l'unione delle aree è 1 − Π(1 − c_i); ogni strato riceve la sua
        // quota così che l'area totale degli alveoli sia Tvis
        const AF = 1 - Math.pow(1 - Math.min(0.95, Tvis), vf / Math.max(1e-9, vv / vt));
        const sp = Math.sqrt(Math.PI * (2 / 3) * r2 / Math.max(1e-4, AF));
        const tab = new Float32Array(64);
        for (let k = 0; k < 64; k++) tab[k] = part[Math.min(part.length - 1, Math.floor((k + 0.5) / 64 * part.length))] / 2;
        layers.push({ sp, tab, seed: 11 + 17 * L, warp: 0.35 + 0.25 * L });
      }
    }
    layers.reverse();      // prima le grandi
    layers.fracVis = fracVis;
    layers.invis = por * (1 - fracVis);   // porosità fatta di alveoli più piccoli di un pixel
    layerCache.set(sim, { key, layers });
    return layers;
  }

  // ---- sezione --------------------------------------------------------------
  function drawSection(ctx, box, sim, s, scale, q) {
    const N = sim.N, R = s.faces[N], R0 = sim.params.R0;
    const lut = buildLUT(sim, s, 600);
    const w = Math.max(2, Math.round(box.w * q)), h = Math.max(2, Math.round(box.h * q));
    const B = buffer('sec', w, h), data = B.img.data;
    data.fill(0);
    const ppm = scale * q;            // pixel per metro nel buffer
    const px = 1 / ppm;
    const grow = R / R0;              // espansione: coordinate materiali
    const hyd = sim.params.hydration;
    const cell = sim.bubble0 * 2.1;   // spaziatura delle bolle (coordinate materiali)
    const layers = poreLayers(sim, ppm);   // risoluzione reale del disegno (pixel del buffer)
    const growF = sim.snaps[sim.snaps.length - 1].faces[N] / R0;
    const cbGc = sim.bub ? Math.cbrt(sim.bub.Gc) : 1;
    const g = shapeOf(sim);
    const cx = w / 2;
    let cy, Dmax = 1, Wh = 0;
    if (g) { cy = h - box.pad * q - g.cut * R * ppm; Dmax = maxDepth(R, g); }
    else { Wh = sim.params.R0 * 5.5; cy = h - box.pad * q - R * ppm; }
    for (let j = 0; j < h; j++) {
      const y = (cy - j - 0.5) * px;
      for (let i = 0; i < w; i++) {
        const x = (i + 0.5 - cx) * px;
        let d, cov;
        if (g) { const r = sectionDepth(x, y, R, g, px); d = r.d; cov = r.cov; }
        else {
          // lastra: rettangolo arrotondato
          const ex = Math.abs(x) - (Wh - R * 0.8), ey = Math.abs(y) - (R - R * 0.8);
          const out = Math.hypot(Math.max(ex, 0), Math.max(ey, 0)) + Math.min(Math.max(ex, ey), 0) - R * 0.8;
          d = -out; cov = clamp(d / px + 0.5, 0, 1);
          d = Math.min(d, R);
        }
        if (cov <= 0) continue;
        // profondità -> raggio del modello (fedele vicino alla crosta, scalata verso il cuore)
        let r;
        if (g) { const u = Math.min(1, d / Dmax); r = R - d * (1 + (R / Dmax - 1) * u * u); }
        else r = R - d;
        // il bordo esterno, più sottile di un pixel, prende comunque il colore della superficie
        const k = d < 1.5 * px ? lut.n - 1 : clamp(Math.round((Math.max(0, r) / R) * (lut.n - 1)), 0, lut.n - 1);
        let cr = lut.rgb[3 * k], cg = lut.rgb[3 * k + 1], cb = lut.rgb[3 * k + 2];
        // alveoli
        const pf = lut.pore[k];
        let shade = 1;
        if (pf > 0.02 && layers && (layers.length || layers.invis > 0)) {
          // coordinate materiali (in metri della mollica finale) e scala locale del gas
          const local = lut.gas[k] / cbGc;
          const ux = x / grow * growF, uy = y / grow * growF / 1.2;
          let best = 1e9, bestRad = 0, bdy = 0;
          for (const Lr of layers) {
            const mx = ux / Lr.sp, my = uy / Lr.sp;
            const wa = Lr.warp;
            const wx = mx + wa * (vnoise(mx * 0.8, my * 0.8, Lr.seed + 3) - 0.5), wy = my + wa * (vnoise(mx * 0.8, my * 0.8, Lr.seed + 9) - 0.5);
            const P = worley(wx, wy, Lr.seed);
            const rad = Lr.tab[Math.min(63, Math.floor(P.r * 64))] * Math.sqrt(1 - P.z * P.z) / Lr.sp * local * pf;
            const rel = P.d / Math.max(1e-6, rad);
            if (rel < best) { best = rel; bestRad = rad; bdy = P.dy / Math.max(1e-6, rad); }
            if (rel < 1) break;
          }
          if (best < 1) shade = 0.5 + 0.22 * clamp(-bdy, -1, 1) + 0.12 * best;    // luce dall'alto
          else shade = 1 - 0.14 * (1 - sstep(1, 1.4, best));
          // alveoli sotto la risoluzione: grana più scura in proporzione alla loro porosità
          if (best >= 1) shade *= 1 - layers.invis * pf * 0.55 * (0.35 + vnoise(i * 0.8, j * 0.8, 5));
        } else if (pf > 0.02) {
          const mx = x / grow / cell, my = y / grow / cell * 1.25;
          const P = worley(mx, my, 11);
          const rad = (0.14 + 0.3 * P.r * P.r) * pf * clamp(lut.gas[k] / grow, 0.6, 1.8);
          if (P.d < rad) shade = 0.5 + 0.22 * clamp(-P.dy / rad, -1, 1) + 0.12 * (P.d / rad);
          else shade = 1 - 0.13 * (1 - sstep(rad, rad * 1.45, P.d));
        }
        const grain = 0.96 + 0.08 * fbm(x * 900, y * 900, 4);
        shade *= grain * (1 - 0.1 * lut.dry[k]);
        const o = 4 * (j * w + i);
        data[o] = cr * shade; data[o + 1] = cg * shade; data[o + 2] = cb * shade;
        data[o + 3] = 255 * cov;
      }
    }
    B.ctx.putImageData(B.img, 0, 0);
    ctx.drawImage(B.c, box.x, box.y, box.w, box.h);
    return { cx: box.x + box.w / 2, cy: box.y + cy / q, R, ppm: scale, Dmax, g, Wh };
  }

  // ---- vista esterna ------------------------------------------------------
  const brownCache = new Map();
  function meanBrown(g) {
    const key = g.a + ',' + g.cut;
    if (brownCache.has(key)) return brownCache.get(key);
    let sum = 0, n = 0;
    for (let i = 0; i < 200; i++) for (let j = 0; j < 200; j++) {
      const ux = -1 + (i + 0.5) / 100, y = -g.cut + (g.bt + g.cut) * (j + 0.5) / 200;
      const uy = y / (y >= 0 ? g.bt : g.bb);
      if (ux * ux + uy * uy >= 1) continue;
      sum += 0.86 + 0.2 * clamp(uy, 0, 1); n++;
    }
    const m = sum / n; brownCache.set(key, m); return m;
  }
  function drawExterior(ctx, box, sim, s, scale, q) {
    const N = sim.N, R = s.faces[N];
    const w = Math.max(2, Math.round(box.w * q)), h = Math.max(2, Math.round(box.h * q));
    const B = buffer('ext', w, h), data = B.img.data;
    data.fill(0);
    const ppm = scale * q, px = 1 / ppm;
    const Ls = s.L[N - 1];
    const vol = s.volRatio;
    const open = clamp((vol - 1) / 0.35, 0, 1.2);  // apertura delle incisioni
    const Lcut = M.L0 - (M.L0 - s.L[Math.max(0, N - 4)]) * 0.9;
    const lx = -0.45, ly = 0.65, lz = 0.62, ln = Math.hypot(lx, ly, lz);
    const shape = sim.shape;
    const g = shapeOf(sim);
    const cx = w / 2;
    let cy;
    if (shape === 'sfera') cy = h - box.pad * q - g.cut * R * ppm;
    else if (shape === 'cilindro') cy = h - box.pad * q - 0.7 * R * ppm;
    else cy = h - box.pad * q;
    const Lh = shape === 'cilindro' ? Math.min(4.6 * R, (w * 0.47) / ppm) : 0;
    const slab = shape === 'lastra' ? { Wh: sim.params.R0 * 5.5 } : null;
    const steamy = sim.params.steamMin > 0;
    // la parte alta, più esposta all'irraggiamento, è più scura; il fattore è normalizzato perché
    // la media sulla superficie visibile sia la luminosità L* simulata
    const brownMean = g ? meanBrown(g) : 1;

    for (let j = 0; j < h; j++) {
      const y = (cy - j - 0.5) * px;
      for (let i = 0; i < w; i++) {
        const x = (i + 0.5 - cx) * px;
        let cov = 0, nx = 0, ny = 0, nz = 1, Lloc = Ls, cut = 0, side = 0;
        if (shape === 'sfera') {
          const b = y >= 0 ? g.bt * R : g.bb * R;
          const ux = x / (g.a * R), uy = y / b;
          const rho2 = ux * ux + uy * uy;
          if (rho2 >= 1.02 || y < -g.cut * R - px) continue;
          cov = Math.min(clamp((1 - Math.sqrt(rho2)) * Math.min(g.a * R, b) / px + 0.5, 0, 1), clamp((y + g.cut * R) / px + 0.5, 0, 1));
          nx = ux; ny = uy; nz = Math.sqrt(Math.max(0.02, 1 - rho2));
          // grigna: un taglio curvo sulla calotta che si apre con l'oven spring
          if (uy > 0.2 && Math.abs(ux) < 0.62) {
            const yc = 0.58 + 0.16 * ux * ux + 0.03 * Math.sin(7 * ux);
            const wdt = 0.07 * open * (1 - (ux / 0.62) ** 2);
            const c = Math.abs(uy - yc);
            if (c < wdt) cut = 1 - c / wdt;
          }
        } else if (shape === 'cilindro') {
          const b = y >= 0 ? 0.95 * R : 0.7 * R;
          const ux = x / Lh, uy = y / b;
          const e = ux ** 6 + uy * uy;
          if (e >= 1.03) continue;
          cov = clamp((1 - Math.sqrt(e)) * b / px + 0.5, 0, 1);
          ny = uy; nx = 0.6 * Math.sign(ux) * Math.abs(ux) ** 5; nz = Math.sqrt(Math.max(0.02, 1 - ny * ny - nx * nx));
          // grigne diagonali
          if (uy > -0.1) {
            for (let k = 0; k < 5; k++) {
              const xc = (-0.64 + 0.32 * k) * Lh;
              const xr = (x - xc) * 0.94 + y * 0.34, yr = -(x - xc) * 0.34 + y * 0.94;
              const len = 0.17 * Lh;
              const wdt = 0.16 * R * open * Math.sqrt(Math.max(0, 1 - (xr / len) ** 2));
              const dy = Math.abs(yr - 0.45 * R);
              if (Math.abs(xr) < len && dy < wdt) { cut = Math.max(cut, 1 - dy / wdt); }
            }
          }
        } else {
          // focaccia: lastra vista dall'alto a circa 40°: bordo frontale accorciato + piano superiore
          const th = 2 * R * 0.75, Dt = 0.62 * slab.Wh;
          const ax = Math.abs(x);
          if (y < 0 || ax > slab.Wh + px) continue;
          const edge = clamp((slab.Wh - ax) / px + 0.5, 0, 1);
          if (y <= th) {
            cov = edge * clamp(y / px + 0.5, 0, 1);
            nz = 1; ny = -0.2 + 0.6 * (y / th); nx = 0.5 * Math.sign(x) * sstep(slab.Wh - 0.005, slab.Wh, ax);
            Lloc = Ls - 6 * (1 - y / th);   // il fondo sulla teglia scurisce di più
            side = 1;
          } else {
            const v = (y - th) / Dt;
            if (v > 1) continue;
            // angoli posteriori arrotondati (nel piano, prima dello scorcio)
            const rc = 0.18 * slab.Wh, ux2 = Math.max(0, ax - (slab.Wh - rc)) / rc, uv2 = Math.max(0, v * Dt / 0.64 - (Dt / 0.64 - rc)) / rc;
            const rq = Math.hypot(ux2, uv2);
            if (rq > 1) continue;
            cov = edge * clamp((1 - v) * Dt / px + 0.5, 0, 1) * clamp((1 - rq) * rc / px + 0.5, 0, 1);
            nx = 0; ny = 0.85; nz = 0.55;
            const P = worley(x / 0.018, (y - th) / 0.64 / 0.018, 41);
            const rr = 0.2 + 0.08 * P.r;
            if (P.d < rr) {
              const t = P.d / rr;
              nx = P.dx / rr * 0.8 * (1 - t); ny = 0.85 + P.dy / rr * 0.8 * (1 - t);
              Lloc = Ls - 8 * (1 - t);      // l'olio nelle fossette frigge e imbrunisce
            }
            side = -1;
          }
        }
        if (cov <= 0) continue;
        // colore della superficie: più scuro dove arriva più irraggiamento (parte alta)
        const nfx = fbm(x * 90, y * 90, 7);
        const beta = (M.L0 - Lloc);
        let L = M.L0 - beta * (0.86 + 0.2 * clamp(ny, 0, 1) + 0.14 * (nfx - 0.5)) / brownMean;
        if (cut > 0) L = mix(L, Lcut, sstep(0, 0.6, cut));
        let lab = M.crustLab(L);
        if (cut > 0) lab = [lab[0], lab[1] * 0.9, lab[2]];
        let c = M.lab2rgb(lab[0], lab[1], lab[2]);
        // ombreggiatura
        const dot = (nx * lx + ny * ly + nz * lz) / (ln * Math.hypot(nx, ny, nz));
        let shade = 0.5 + 0.62 * Math.max(0, dot);
        if (cut > 0) shade *= 0.78 + 0.22 * cut;
        // riflesso: lucido con il vapore (amido gelatinizzato in superficie), opaco senza
        const spec = Math.pow(Math.max(0, dot), 18) * (steamy ? 0.35 : 0.12) * (side === -1 ? 1.6 : 1);
        let r = c[0] * shade + 255 * spec, gg = c[1] * shade + 235 * spec, bb = c[2] * shade + 200 * spec;
        const o = 4 * (j * w + i);
        data[o] = r; data[o + 1] = gg; data[o + 2] = bb; data[o + 3] = 255 * cov;
      }
    }
    B.ctx.putImageData(B.img, 0, 0);
    ctx.drawImage(B.c, box.x, box.y, box.w, box.h);
  }

  // ---- scena completa ------------------------------------------------------
  function maxR(sim) {
    let m = 0;
    for (const s of sim.snaps) m = Math.max(m, s.faces[sim.N]);
    return m;
  }

  function label(ctx, text, x, y, align, color, size) {
    ctx.font = `600 ${size}px Inter, system-ui, sans-serif`;
    ctx.textAlign = align || 'left';
    ctx.textBaseline = 'middle';
    const m = ctx.measureText(text).width;
    let bx = align === 'right' ? x - m - 8 : align === 'center' ? x - m / 2 - 8 : x - 8;
    const cw = ctx.canvas.clientWidth, nb = Math.min(Math.max(4, bx), cw - m - 20);
    x += nb - bx; bx = nb;
    ctx.fillStyle = 'rgba(14,8,6,0.72)';
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(bx, y - size * 0.9, m + 16, size * 1.8, 6); else ctx.rect(bx, y - size * 0.9, m + 16, size * 1.8);
    ctx.fill();
    ctx.fillStyle = color || '#fff';
    ctx.fillText(text, x, y);
  }

  function drawScene(canvas, sim, idx, opt) {
    opt = opt || {};
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const s = sim.snaps[idx];
    const base = drawOven(ctx, w, h, s, sim, opt.anim || 0);
    const q = opt.fast ? 0.75 : Math.min(dpr, 1.5);
    // scala fissa per un dato peso d'impasto: una pagnotta più sviluppata appare più grande
    const Rfit = maxR(sim), mass = sim.params.mass;
    const Rm = mass ? Math.max(Rfit, Math.cbrt(3 * mass / (4 * Math.PI * 170))) : Rfit;
    const narrow = w < 560;
    // riquadri: esterno a sinistra, sezione a destra (in colonna sugli schermi stretti)
    const pad = 4;
    let ext, sec;
    if (!narrow) {
      ext = { x: w * 0.03, y: h * 0.16, w: w * 0.44, h: base - h * 0.16 + pad, pad };
      sec = { x: w * 0.5, y: h * 0.16, w: w * 0.47, h: base - h * 0.16 + pad, pad };
    } else {
      ext = { x: w * 0.04, y: h * 0.15, w: w * 0.44, h: base - h * 0.15 + pad, pad };
      sec = { x: w * 0.52, y: h * 0.15, w: w * 0.44, h: base - h * 0.15 + pad, pad };
    }
    const g = shapeOf(sim);
    let scale;
    if (g) scale = Math.min(sec.w * 0.92 / (2 * g.a * Rm), (sec.h - pad) * 0.92 / ((g.bt + g.cut) * Rm));
    else scale = Math.min(sec.w * 0.94 / (2 * sim.params.R0 * 5.5), (sec.h - pad) * 0.5 / (2 * Rm));
    let scaleExt = scale;
    if (sim.shape === 'cilindro') {
      scaleExt = Math.min(ext.w * 0.94 / (2 * 4.6 * Rm), (ext.h - pad) * 0.9 / (1.65 * Rm));
      scale = Math.min(scale, scaleExt * 1.7);
    }
    if (sim.shape === 'lastra') scaleExt = Math.min(ext.w * 0.94 / (2 * sim.params.R0 * 5.5), (ext.h - pad) * 0.8 / (1.5 * Rm + 0.62 * sim.params.R0 * 5.5));

    // ombra di contatto
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.filter = 'blur(8px)';
    for (const bx of [ext, sec]) {
      ctx.beginPath(); ctx.ellipse(bx.x + bx.w / 2, base, bx.w * 0.36, 7, 0, 0, 6.3); ctx.fill();
    }
    ctx.restore();

    drawExterior(ctx, ext, sim, s, scaleExt, q);
    const S = drawSection(ctx, sec, sim, s, scale, q);

    // sonda al cuore
    const tipX = S.cx, tipY = S.cy;
    const topY = sec.y + (narrow ? 30 : 4);
    ctx.strokeStyle = 'rgba(225,225,230,0.9)'; ctx.lineWidth = 2.2;
    ctx.beginPath(); ctx.moveTo(tipX + 28, topY - 6); ctx.lineTo(tipX, tipY); ctx.stroke();
    ctx.fillStyle = '#e6e6ea'; ctx.beginPath(); ctx.arc(tipX, tipY, 3, 0, 6.3); ctx.fill();
    const fs = narrow ? 11 : 13;
    const fmt = v => v.toLocaleString('it-IT', { maximumFractionDigits: 0 });
    label(ctx, `cuore ${fmt(s.Tcore)} °C`, tipX + 34, topY - 6, 'left', s.Tcore >= 96 ? '#9be79b' : '#fff', fs);
    label(ctx, 'esterno', ext.x + ext.w / 2, h * 0.96, 'center', '#f3e6d6', fs);
    label(ctx, 'sezione', sec.x + sec.w / 2, h * 0.96, 'center', '#f3e6d6', fs);
    const ovTxt = `forno ${fmt(s.Ta)} °C${s.steam ? ' · vapore' : ''}`;
    label(ctx, ovTxt, w * 0.03 + 8, h * 0.05 + 12, 'left', '#ffd2b0', fs);
    label(ctx, `${Math.floor(s.t / 60)}:${String(Math.round(s.t % 60)).padStart(2, '0')} min`, w * 0.97 - 8, h * 0.05 + 12, 'right', '#fff', fs);
  }

  root.BreadRender = { drawScene, cellLab };
})(typeof self !== 'undefined' ? self : this);
