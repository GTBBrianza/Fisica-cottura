/* Interfaccia del simulatore: controlli, riproduzione, grafici SVG, tabella. */
{
  const M = window.BreadModel, Rn = window.BreadRender;
  const $ = id => document.getElementById(id);
  const nf = (v, d = 0) => Number(v).toLocaleString('it-IT', { minimumFractionDigits: d, maximumFractionDigits: d });
  const mmss = t => `${Math.floor(t / 60)}:${String(Math.round(t % 60)).padStart(2, '0')}`;
  const KEY = 'pane-sim-v1';

  const PRESETS = {
    pagnotta: { nome: 'Pagnotta', shape: 'sfera', R0: 60, Toven: 230, oven: 'statico', steamMin: 10, tEnd: 40, hydration: 68, density: 400, PL: 0.55, T0: 26 },
    baguette: { nome: 'Baguette', shape: 'cilindro', R0: 28, Toven: 250, oven: 'refrattario', steamMin: 8, tEnd: 22, hydration: 68, density: 350, PL: 0.45, T0: 25 },
    panino: { nome: 'Panino', shape: 'sfera', R0: 40, Toven: 220, oven: 'ventilato', steamMin: 3, tEnd: 18, hydration: 60, density: 380, PL: 0.7, T0: 26 },
    focaccia: { nome: 'Focaccia', shape: 'lastra', R0: 12, Toven: 230, oven: 'statico', steamMin: 0, tEnd: 22, hydration: 75, density: 450, PL: 0.5, T0: 26 },
  };
  const ADV = { vapF: 1, crustPerm: 0.03, steamFrac: 0.8 };
  const RANGES = { sfera: [25, 90, 'Raggio della pagnotta'], cilindro: [15, 50, 'Raggio del filone'], lastra: [6, 30, 'Metà dello spessore'] };
  const SLIDERS = ['R0', 'Toven', 'steamMin', 'tEnd', 'hydration', 'density', 'PL', 'T0', 'vapF', 'crustPerm', 'steamFrac'];
  const FMT = {
    R0: v => `${v} mm`, Toven: v => `${v} °C`, steamMin: v => (+v ? `${v} min` : 'no'), tEnd: v => `${v} min`,
    hydration: v => `${v} %`, density: v => `${v} kg/m³`, PL: v => `${nf(v, 2)} · ${plWord(+v)}`, T0: v => `${v} °C`,
    vapF: v => nf(v, 1), crustPerm: v => nf(v, 2), steamFrac: v => `${Math.round(v * 100)} %`,
  };

  function plWord(x) {
    if (x < 0.35) return 'molto estensibile';
    if (x < 0.7) return 'equilibrata';
    if (x < 1.2) return 'tenace';
    return 'molto tenace';
  }

  let sim = null, idx = 0, playing = false, tPlay = 0, lastFrame = 0, presetName = 'Pagnotta', lastCharts = 0;

  // ---- lettura / scrittura dei controlli ----------------------------------
  function shape() { return document.querySelector('input[name=shape]:checked').value; }
  function setShapeRange(sh) {
    const r = RANGES[sh], el = $('R0');
    el.min = r[0]; el.max = r[1];
    $('R0lab').textContent = r[2];
  }
  function apply(p) {
    const sh = p.shape || shape();
    document.querySelector(`input[name=shape][value=${sh}]`).checked = true;
    setShapeRange(sh);
    for (const k of SLIDERS) if (p[k] !== undefined) $(k).value = p[k];
    if (p.oven) $('oven').value = p.oven;
  }
  function read() {
    const v = k => parseFloat($(k).value);
    return {
      shape: shape(), R0: v('R0') / 1000, Toven: v('Toven'), oven: $('oven').value, steamMin: v('steamMin'),
      tEnd: v('tEnd') * 60, hydration: v('hydration') / 100, density: v('density'), PL: v('PL'), T0: v('T0'),
      vapF: v('vapF'), crustPerm: v('crustPerm'), steamFrac: v('steamFrac'),
    };
  }
  function outputs() { for (const k of SLIDERS) $(k + 'o').textContent = FMT[k]($(k).value); }
  function save() {
    try {
      const o = { shape: shape(), oven: $('oven').value, presetName };
      for (const k of SLIDERS) o[k] = $(k).value;
      localStorage.setItem(KEY, JSON.stringify(o));
    } catch (e) { /* archiviazione non disponibile */ }
  }

  // ---- simulazione -----------------------------------------------------------
  function run(keepTime) {
    const frac = sim ? idx / (sim.snaps.length - 1) : 1;
    sim = M.simulate(read());
    $('time').max = sim.snaps.length - 1;
    idx = keepTime ? Math.round(frac * (sim.snaps.length - 1)) : sim.snaps.length - 1;
    $('time').value = idx;
    finding();
    table();
    show(true);
  }

  function crustWord(L) {
    if (L > 68) return 'pallida';
    if (L > 56) return 'dorata';
    if (L > 44) return 'ambrata';
    if (L > 32) return 'bruna';
    if (L > 24) return 'molto scura';
    return 'bruciata';
  }

  function finding() {
    const S = sim.summary, p = sim.params;
    const what = `${presetName} a ${nf(p.Toven)} °C per ${nf(p.tEnd / 60)} min`;
    const core = S.coreDoneTime !== null
      ? `il cuore arriva a 96 °C dopo ${nf(S.coreDoneTime / 60)} minuti`
      : `il cuore non arriva a 96 °C (si ferma a ${nf(S.Tcore)} °C): serve più tempo`;
    $('finding').textContent = `${what}: ${core}. A fine cottura la crosta è ${crustWord(S.Lsurf)} (L* ${nf(S.Lsurf)}) e spessa ${nf(S.crustMm, 1)} mm, il pane ha perso il ${nf(S.weightLoss, 1)} % del peso ed è cresciuto del ${nf((S.volRatio - 1) * 100)} %, con alveoli di ${nf(S.alveoloMm, 1)} mm in media.`;
  }

  // ---- indicatori -------------------------------------------------------------
  function kpis(s) {
    const S = sim.summary;
    const lab = M.crustLab(s.Lsurf), rgb = M.lab2rgb(lab[0], lab[1], lab[2]);
    const items = [
      [`${nf(s.Tcore)} °C`, s.Tcore >= 96 ? 'cuore: cotto' : `cuore: ${S.coreDoneTime !== null ? 'cotto a ' + mmss(S.coreDoneTime) : 'non arriva a 96 °C'}`],
      [`${nf(s.Tsurf)} °C`, `superficie · forno ${nf(s.Ta)} °C`],
      [`${nf(s.weightLoss, 1)} %`, 'calo peso'],
      [`+${nf((s.volRatio - 1) * 100)} %`, s.locked ? `volume · crosta rigida a ${mmss(S.lockTime)}` : 'volume · ancora in crescita'],
      [`${nf(s.crustMm, 1)} mm`, 'crosta (umidità < 13 %)'],
      [`<i style="background:rgb(${rgb})"></i>${nf(s.Lsurf)}`, `L* crosta · ${crustWord(s.Lsurf)}`],
      [`${nf(s.alveoloMm, 1)} mm`, 'alveolo medio della mollica'],
      [`${nf(s.porosity * 100)} %`, 'porosità della mollica'],
      [`${nf(s.gelCore * 100)} %`, 'amido gelatinizzato al cuore'],
      [`${nf(s.yeastAlive * 100)} %`, 'lieviti ancora vivi'],
    ];
    $('kpis').innerHTML = items.map(([b, sp]) => `<div class="kpi"><b>${b}</b><span>${sp}</span></div>`).join('');
  }

  // ---- grafici ---------------------------------------------------------------
  function ticks(a, b, n) {
    const span = b - a || 1, step0 = span / n, mag = 10 ** Math.floor(Math.log10(step0));
    const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= step0);
    const out = [];
    for (let v = Math.ceil(a / step) * step; v <= b + 1e-9; v += step) out.push(+v.toFixed(10));
    return out;
  }

  function chart(svg, cfg) {
    svg._cfg = cfg;
    const w = svg.clientWidth, h = svg.clientHeight;
    if (!w) return;
    const multi = cfg.series.length > 1;
    const m = { l: 42, r: multi ? 96 : 14, t: 10, b: 30 };
    const xs = cfg.x;
    const x0 = cfg.xMin ?? xs[0], x1 = cfg.xMax ?? xs[xs.length - 1];
    let y0 = Infinity, y1 = -Infinity;
    for (const s of cfg.series) for (const v of s.y) { if (v < y0) y0 = v; if (v > y1) y1 = v; }
    if (cfg.yMin !== undefined) y0 = Math.min(y0, cfg.yMin);
    if (cfg.yMax !== undefined) y1 = Math.max(y1, cfg.yMax);
    const pad = (y1 - y0) * 0.06 || 1; y0 -= pad; y1 += pad;
    const yt = ticks(y0, y1, h > 180 ? 5 : 3); y0 = Math.min(y0, yt[0]); y1 = Math.max(y1, yt[yt.length - 1]);
    const X = v => m.l + (v - x0) / (x1 - x0 || 1) * (w - m.l - m.r);
    const Y = v => h - m.b - (v - y0) / (y1 - y0 || 1) * (h - m.t - m.b);
    let out = "";
    if (cfg.band) out += `<rect x="${X(cfg.band[0])}" y="${m.t}" width="${Math.max(0, X(cfg.band[1]) - X(cfg.band[0]))}" height="${h - m.t - m.b}" fill="${cfg.bandColor || 'var(--wheat)'}" opacity="0.8"/>`;
    out += '<g class="axis">';
    for (const t of yt) out += `<line x1="${m.l}" x2="${w - m.r}" y1="${Y(t)}" y2="${Y(t)}" stroke="var(--grid)"/><text x="${m.l - 6}" y="${Y(t) + 4}" text-anchor="end">${cfg.yFmt(t)}</text>`;
    for (const t of ticks(x0, x1, Math.max(3, Math.floor((w - m.l - m.r) / 70)))) out += `<text x="${X(t)}" y="${h - 10}" text-anchor="middle">${cfg.xFmt(t)}</text>`;
    out += `<line x1="${m.l}" x2="${w - m.r}" y1="${h - m.b}" y2="${h - m.b}" stroke="var(--ink2)" opacity=".5"/>`;
    out += '</g>';
    for (const s of cfg.series) {
      let d = '';
      for (let i = 0; i < xs.length; i++) d += (i ? 'L' : 'M') + X(xs[i]).toFixed(1) + ',' + Y(s.y[i]).toFixed(1);
      out += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round" ${s.dash ? 'stroke-dasharray="5 4"' : ''}/>`;
    }
    if (multi) {
      // etichette dirette a fine linea, senza sovrapposizioni
      const labs = cfg.series.map(s => ({ s, y: Y(s.y[s.y.length - 1]) })).sort((a, b) => a.y - b.y);
      for (let i = 1; i < labs.length; i++) if (labs[i].y - labs[i - 1].y < 15) labs[i].y = labs[i - 1].y + 15;
      for (const l of labs) out += `<line x1="${w - m.r + 6}" x2="${w - m.r + 16}" y1="${l.y}" y2="${l.y}" stroke="${l.s.color}" stroke-width="3" ${l.s.dash ? 'stroke-dasharray="3 2"' : ''}/><text x="${w - m.r + 20}" y="${l.y + 4}" font-size="12" fill="var(--ink)">${l.s.short || l.s.name}</text>`;
    }
    if (cfg.cursor !== undefined) out += `<line x1="${X(cfg.cursor)}" x2="${X(cfg.cursor)}" y1="${m.t}" y2="${h - m.b}" stroke="var(--accent)" stroke-width="2"/>`;
    out += `<g class="hov" style="display:none"><line class="hx" y1="${m.t}" y2="${h - m.b}" stroke="var(--ink2)" stroke-dasharray="3 3"/>${cfg.series.map(s => `<circle r="4.5" fill="${s.color}" stroke="var(--panel)" stroke-width="2"/>`).join('')}</g>`;
    out += `<rect class="hit" x="${m.l}" y="0" width="${w - m.l - m.r}" height="${h}" fill="transparent" style="cursor:${cfg.onPick ? 'pointer' : 'crosshair'}"/>`;
    svg.innerHTML = out;
    svg._map = { X, Y, m, w, h };
    if (!svg._bound) bindHover(svg);
  }

  function bindHover(svg) {
    svg._bound = true;
    const box = svg.closest('.chart');
    const tip = document.createElement('div'); tip.className = 'tip'; box.appendChild(tip);
    const near = ev => {
      const cfg = svg._cfg, mp = svg._map, r = svg.getBoundingClientRect();
      const px = ev.clientX - r.left;
      const xs = cfg.x; let best = 0, bd = Infinity;
      for (let i = 0; i < xs.length; i++) { const d = Math.abs(mp.X(xs[i]) - px); if (d < bd) { bd = d; best = i; } }
      return best;
    };
    svg.addEventListener('pointermove', ev => {
      const cfg = svg._cfg, mp = svg._map, i = near(ev);
      const g = svg.querySelector('.hov'); if (!g) return;
      g.style.display = '';
      const x = mp.X(cfg.x[i]);
      const hx = g.querySelector('.hx'); hx.setAttribute('x1', x); hx.setAttribute('x2', x);
      g.querySelectorAll('circle').forEach((c, k) => { c.setAttribute('cx', x); c.setAttribute('cy', mp.Y(cfg.series[k].y[i])); });
      tip.innerHTML = `<div>${cfg.tipX(cfg.x[i])}</div>` + cfg.series.map(s => `<div><i style="background:${s.color}"></i>${s.name}: ${cfg.yTip(s.y[i])}</div>`).join('');
      tip.style.opacity = 1;
      const br = box.getBoundingClientRect(), sr = svg.getBoundingClientRect();
      let left = sr.left - br.left + x + 12;
      if (left + tip.offsetWidth > br.width - 4) left = sr.left - br.left + x - tip.offsetWidth - 12;
      tip.style.left = Math.max(4, left) + 'px';
      tip.style.top = (sr.top - br.top + 6) + 'px';
    });
    svg.addEventListener('pointerleave', () => { const g = svg.querySelector('.hov'); if (g) g.style.display = 'none'; tip.style.opacity = 0; });
    svg.addEventListener('click', ev => { const cfg = svg._cfg; if (cfg.onPick) cfg.onPick(near(ev)); });
  }

  const css = n => `var(--${n})`;
  function charts(s) {
    const sn = sim.snaps, tm = sn.map(q => q.t / 60), cur = s.t / 60;
    const pick = i => { idx = i; $('time').value = i; show(true); };
    const steamBand = sim.params.steamMin > 0 ? [0, Math.min(sim.params.steamMin, sim.params.tEnd / 60)] : null;
    const timeCfg = { x: tm, cursor: cur, xFmt: v => `${nf(v)}′`, tipX: v => `minuto ${nf(v, 1)}`, onPick: pick, band: steamBand, bandColor: 'var(--grid)' };
    chart($('cT'), Object.assign({}, timeCfg, {
      series: [
        { name: 'Superficie', color: css('s2'), y: sn.map(q => q.Tsurf) },
        { name: 'Metà raggio', short: 'Metà', color: css('s3'), y: sn.map(q => q.Tmid) },
        { name: 'Cuore', color: css('s1'), y: sn.map(q => q.Tcore) },
        { name: 'Aria del forno', short: 'Forno', color: css('ink2'), y: sn.map(q => q.Ta), dash: true },
      ],
      yFmt: v => `${nf(v)}°`, yTip: v => `${nf(v, 1)} °C`, yMin: 0,
    }));
    $('lgT').innerHTML = [['s2', 'Superficie'], ['s3', 'Metà raggio'], ['s1', 'Cuore'], ['ink2', 'Aria del forno', 1]]
      .map(([c, n, d]) => `<span class="${d ? 'dash' : ''}" style="--c:var(--${c})">${n}</span>`).join('') + (steamBand ? `<span style="--c:var(--grid)">fase con vapore</span>` : '');

    // profili radiali
    const N = sim.N, f = s.faces, R = f[N];
    const rc = Array.from({ length: N }, (_, i) => 500 * (f[i] + f[i + 1]));
    const crustBand = s.crustMm > 0.05 ? [R * 1000 - s.crustMm, R * 1000] : null;
    const radCfg = { x: rc, xMin: 0, xMax: R * 1000, xFmt: v => `${nf(v)} mm`, tipX: v => `${nf(v, 1)} mm dal centro`, band: crustBand };
    chart($('cTr'), Object.assign({}, radCfg, {
      series: [{ name: 'Temperatura', color: css('s2'), y: Array.from(s.T) }],
      yFmt: v => `${nf(v)}°`, yTip: v => `${nf(v, 1)} °C`, yMin: 0, yMax: 110,
    }));
    chart($('cXr'), Object.assign({}, radCfg, {
      series: [{ name: 'Umidità', color: css('s1'), y: Array.from(s.X, x => 100 * x / (1 + x)) }],
      yFmt: v => `${nf(v)} %`, yTip: v => `${nf(v, 1)} %`, yMin: 0, yMax: 50,
    }));
    chart($('cWL'), Object.assign({}, timeCfg, { band: null, series: [{ name: 'Calo peso', color: css('s1'), y: sn.map(q => q.weightLoss) }], yFmt: v => `${nf(v)} %`, yTip: v => `${nf(v, 1)} %`, yMin: 0 }));
    chart($('cV'), Object.assign({}, timeCfg, { band: null, series: [{ name: 'Volume', color: css('s1'), y: sn.map(q => q.volRatio) }], yFmt: v => `${nf(v, 2)}×`, yTip: v => `${nf(v, 2)}×`, yMin: 1 }));
    chart($('cL'), Object.assign({}, timeCfg, { band: null, series: [{ name: 'L* crosta', color: css('s1'), y: sn.map(q => q.Lsurf) }], yFmt: v => nf(v), yTip: v => nf(v, 1), yMin: 20, yMax: 80 }));
  }

  // ---- tabella e CSV -----------------------------------------------------------
  const COLS = ['Minuto', 'Cuore °C', 'Metà °C', 'Superficie °C', 'Forno °C', 'Calo peso %', 'Volume ×', 'Crosta mm', 'L* crosta'];
  function rows() {
    const every = Math.round(60 / sim.params.snapEvery);
    return sim.snaps.filter((_, i) => i % every === 0 || i === sim.snaps.length - 1)
      .map(q => [q.t / 60, q.Tcore, q.Tmid, q.Tsurf, q.Ta, q.weightLoss, q.volRatio, q.crustMm, q.Lsurf]);
  }
  function table() {
    const dg = [1, 1, 1, 1, 0, 2, 2, 1, 1];
    $('table').innerHTML = `<thead><tr>${COLS.map(c => `<th>${c}</th>`).join('')}</tr></thead><tbody>` +
      rows().map(r => `<tr>${r.map((v, i) => `<td>${nf(v, dg[i])}</td>`).join('')}</tr>`).join('') + '</tbody>';
  }
  $('copyCsv').addEventListener('click', async () => {
    const csv = [COLS.join(';')].concat(rows().map(r => r.map(v => String(+v.toFixed(3)).replace('.', ',')).join(';'))).join('\n');
    try { await navigator.clipboard.writeText(csv); $('copyMsg').textContent = 'Copiato.'; }
    catch (e) { $('copyMsg').textContent = 'Copia non consentita in questa finestra.'; }
  });

  // ---- disegno -----------------------------------------------------------------
  function show(full) {
    const s = sim.snaps[idx];
    Rn.drawScene($('scene'), sim, idx, { fast: playing && !full, anim: performance.now() / 1000 });
    $('tread').textContent = `${mmss(s.t)} / ${mmss(sim.params.tEnd)}`;
    kpis(s);
    const now = performance.now();
    if (full || now - lastCharts > 200) { charts(s); lastCharts = now; }
  }

  function frame(ts) {
    if (!playing) return;
    const dtR = lastFrame ? Math.min(0.1, (ts - lastFrame) / 1000) : 0;
    lastFrame = ts;
    tPlay += dtR * parseFloat($('speed').value);
    const n = sim.snaps.length - 1;
    idx = Math.min(n, Math.floor(tPlay / sim.params.snapEvery));
    $('time').value = idx;
    if (idx >= n) { stop(); show(true); return; }
    show(false);
    requestAnimationFrame(frame);
  }
  function stop() { playing = false; $('play').textContent = '▶ Cuoci'; $('play').setAttribute('aria-label', 'Avvia la cottura'); }
  $('play').addEventListener('click', () => {
    if (playing) { stop(); show(true); return; }
    if (idx >= sim.snaps.length - 1) idx = 0;
    tPlay = sim.snaps[idx].t; lastFrame = 0; playing = true;
    $('play').textContent = '❚❚ Pausa'; $('play').setAttribute('aria-label', 'Metti in pausa');
    requestAnimationFrame(frame);
  });
  $('time').addEventListener('input', () => { idx = +$('time').value; if (playing) tPlay = sim.snaps[idx].t; show(!playing); });

  // ---- eventi dei controlli ------------------------------------------------------
  let timer = 0;
  const changed = () => { outputs(); clearTimeout(timer); timer = setTimeout(() => { run(true); save(); }, 120); };
  $('controls').addEventListener('input', e => {
    if (e.target.name === 'shape') {
      setShapeRange(shape());
      const pr = Object.values(PRESETS).find(p => p.shape === shape());
      $('R0').value = pr.R0;
    }
    presetName = 'Pane';
    changed();
  });
  $('controls').addEventListener('submit', e => e.preventDefault());
  document.querySelectorAll('[data-preset]').forEach(b => b.addEventListener('click', () => {
    const p = PRESETS[b.dataset.preset];
    presetName = p.nome; apply(Object.assign({}, ADV, p)); outputs(); stop(); run(false); save();
  }));
  $('reset').addEventListener('click', () => {
    presetName = PRESETS.pagnotta.nome; apply(Object.assign({}, ADV, PRESETS.pagnotta)); outputs(); stop(); run(false);
    try { localStorage.removeItem(KEY); } catch (e) { /* nulla */ }
  });

  const ro = new ResizeObserver(() => { if (sim) show(true); });
  ro.observe($('scene'));
  ro.observe(document.querySelector('.charts'));
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => sim && charts(sim.snaps[idx]));

  // ---- avvio --------------------------------------------------------------------
  let init = Object.assign({}, ADV, PRESETS.pagnotta);
  try {
    const sv = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (sv && RANGES[sv.shape]) { init = Object.assign(init, sv); presetName = sv.presetName || 'Pane'; }
  } catch (e) { /* nulla */ }
  apply(init);
  outputs();
  run(false);
}
