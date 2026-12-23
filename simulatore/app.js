/* Interfaccia del simulatore: controlli, riproduzione, grafici SVG, tabella. */
{
  const mark = s => { try { window.__mark && window.__mark(s); } catch (e) { /* nulla */ } };
  mark('interfaccia inizio');
  const M = window.BreadModel, Rn = window.BreadRender;
  const $ = id => document.getElementById(id);
  const nf = (v, d = 0) => Number(v).toLocaleString('it-IT', { minimumFractionDigits: d, maximumFractionDigits: d });
  const mmss = t => `${Math.floor(t / 60)}:${String(Math.round(t % 60)).padStart(2, '0')}`;
  const KEY = 'pane-sim-v2';
  const esc = t => String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const NOPREF = { preferment: 'nessuno', prefFrac: 0.3, prefHyd: 0.45, prefYeast: 1, prefH: 16, prefT: 18 };
  const BIGA = { preferment: 'biga', prefFrac: 0.5, prefHyd: 0.45, prefYeast: 1, prefH: 16, prefT: 18 };
  const POOLISH = { preferment: 'poolish', prefFrac: 0.3, prefHyd: 1.0, prefYeast: 0.2, prefH: 14, prefT: 20 };
  const PRESETS = {
    pagnotta: Object.assign({ nome: 'Pagnotta', shape: 'sfera', R0: 60, Toven: 230, oven: 'statico', steamMin: 10, tEnd: 40, hydration: 70, W: 280, PL: 0.55, yeast: 0.8, Tferm: 26, bulkH: 2, autoFinal: true, finalH: 1, enzymes: [] }, NOPREF),
    baguette: Object.assign({ nome: 'Baguette', shape: 'cilindro', R0: 28, Toven: 250, oven: 'refrattario', steamMin: 8, tEnd: 22, hydration: 70, W: 260, PL: 0.5, yeast: 0.6, Tferm: 25, bulkH: 1.5, autoFinal: true, finalH: 1, enzymes: [] }, POOLISH),
    panino: Object.assign({ nome: 'Panino', shape: 'sfera', R0: 40, Toven: 220, oven: 'ventilato', steamMin: 3, tEnd: 18, hydration: 58, W: 220, PL: 0.8, yeast: 2, Tferm: 27, bulkH: 1, autoFinal: true, finalH: 1, enzymes: ['amilasiFungina', 'xilanasiFungina'] }, NOPREF),
    focaccia: Object.assign({ nome: 'Focaccia', shape: 'lastra', R0: 12, Toven: 230, oven: 'statico', steamMin: 0, tEnd: 22, hydration: 75, W: 320, PL: 0.5, yeast: 0.3, Tferm: 26, bulkH: 2, autoFinal: true, finalH: 1, enzymes: [] }, BIGA),
  };
  // lievito madre liquido (resa 200) rinfrescato 1:1:1 a 25 °C per 5 h, come in Tolu et al. 2022
  const MADRE = { preferment: 'madre', prefFrac: 0.2, prefHyd: 1.0, prefYeast: 0.8, prefH: 5, prefT: 25, yeast: 0 };
  const PREFS = { nessuno: NOPREF, biga: BIGA, poolish: POOLISH, madre: MADRE };
  const PREF_NAME = { biga: 'Biga', poolish: 'Poolish', madre: 'Lievito madre' };
  const ADV = { vapF: 1, crustPerm: 0.03, steamFrac: 0.8 };
  const RANGES = { sfera: [25, 90, 'Raggio della pagnotta'], cilindro: [15, 50, 'Raggio del filone'], lastra: [6, 30, 'Metà dello spessore'] };
  const SLIDERS = ['R0', 'Toven', 'steamMin', 'tEnd', 'hydration', 'W', 'PL', 'yeast', 'Tferm', 'bulkH', 'finalH', 'prefFrac', 'prefHyd', 'prefYeast', 'prefH', 'prefT', 'vapF', 'crustPerm', 'steamFrac'];
  const hrs = v => { const mm = Math.round(v * 60), h = Math.floor(mm / 60), m = mm % 60; return m ? `${h} h ${m} min` : `${h} h`; };
  const FMT = {
    R0: v => `${v} mm`, Toven: v => `${v} °C`, steamMin: v => (+v ? `${v} min` : 'no'), tEnd: v => `${v} min`,
    hydration: v => `${v} %`, PL: v => `${nf(v, 2)} · ${plWord(+v)}`, W: v => `${v} · ${wWord(+v)}`,
    yeast: v => `${nf(v, 2)} %`, Tferm: v => `${v} °C`, bulkH: v => hrs(+v), finalH: v => hrs(+v),
    prefFrac: v => `${Math.round(v * 100)} %`, prefHyd: v => `${Math.round(v * 100)} %`, prefYeast: v => `${nf(v, 2)} %`, prefH: v => `${v} h`, prefT: v => `${v} °C`,
    vapF: v => nf(v, 1), crustPerm: v => nf(v, 2), steamFrac: v => `${Math.round(v * 100)} %`,
  };

  function wWord(x) {
    if (x < 170) return 'debole';
    if (x < 260) return 'media';
    if (x < 340) return 'forte';
    return 'molto forte';
  }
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
    if (p.preferment) $('preferment').value = p.preferment;
    if (p.autoFinal !== undefined) $('autoFinal').checked = !!p.autoFinal;
    if (p.enzymes) document.querySelectorAll('#enzList input').forEach(c => { c.checked = p.enzymes.includes(c.value); });
    toggles();
  }
  function toggles() {
    $('finalH').disabled = $('autoFinal').checked;
    document.querySelector('.pref').style.display = $('preferment').value === 'nessuno' ? 'none' : '';
  }
  function enzymes() { return [...document.querySelectorAll('#enzList input:checked')].map(c => c.value); }
  function read() {
    const v = k => parseFloat($(k).value);
    return {
      shape: shape(), R0: v('R0') / 1000, Toven: v('Toven'), oven: $('oven').value, steamMin: v('steamMin'),
      tEnd: v('tEnd') * 60, hydration: v('hydration') / 100, W: v('W'), PL: v('PL'),
      yeast: v('yeast'), Tferm: v('Tferm'), bulkH: v('bulkH'), autoFinal: $('autoFinal').checked, finalH: v('finalH'),
      preferment: $('preferment').value, prefFrac: v('prefFrac'), prefHyd: v('prefHyd'), prefYeast: v('prefYeast'), prefH: v('prefH'), prefT: v('prefT'),
      enzymes: enzymes(),
      vapF: v('vapF'), crustPerm: v('crustPerm'), steamFrac: v('steamFrac'),
    };
  }
  function outputs() { for (const k of SLIDERS) $(k + 'o').textContent = FMT[k]($(k).value); }
  function save() {
    try {
      const o = { shape: shape(), oven: $('oven').value, presetName, preferment: $('preferment').value, autoFinal: $('autoFinal').checked, enzymes: enzymes() };
      for (const k of SLIDERS) o[k] = $(k).value;
      localStorage.setItem(KEY, JSON.stringify(o));
    } catch (e) { /* archiviazione non disponibile */ }
  }

  // ---- simulazione -----------------------------------------------------------
  // Un errore non deve lasciare la pagina vuota: lo mostriamo al posto del risultato.
  let stage = 'avvio';
  const setStage = s => { stage = s; window.__stage = s; };
  function canvasMsg(t) {
    const c = $('scene'), g = c.getContext('2d');
    g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = '#140b08'; g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = '#f2e8dc'; g.font = `${Math.max(12, Math.round(c.width / 45))}px system-ui, sans-serif`; g.textAlign = 'center';
    g.fillText(t, c.width / 2, c.height / 2);
  }
  // Un errore non deve lasciare la pagina ferma: lo mostriamo in alto, con dove è successo.
  function fail(e) {
    try { console.error(e); } catch (x) { /* nulla */ }
    const msg = String(e && e.message || e);
    const at = String(e && e.stack || '').split('\n').map(l => l.trim()).filter(l => /\d+:\d+/.test(l))[0] || '';
    const where = at.replace(/https?:\/\/[^\s)]*\//g, '').slice(0, 120);
    const ua = (navigator.userAgent || '').replace(/\s+/g, ' ').slice(0, 160);
    const txt = `Il simulatore si è fermato durante: ${stage}. Errore: ${msg}${where ? ' [' + where + ']' : ''}. Dispositivo: ${ua}`;
    try { $('finding').textContent = txt; } catch (x) { /* nulla */ }
    try { $('warn').innerHTML = `<div>${esc(txt)}</div>`; } catch (x) { /* nulla */ }
    try { canvasMsg('Errore nel calcolo: il messaggio è sopra'); } catch (x) { /* nulla */ }
  }
  function run(keepTime) {
    try { setStage('calcolo'); runSim(keepTime); setStage('pronto'); } catch (e) { fail(e); }
  }
  // Primo avvio a tappe: lievitazione, cottura, disegno. Fra una tappa e l'altra la pagina
  // si aggiorna, così si vede dove si ferma, se si ferma.
  let booted = false;
  function boot() {
    if (booted) return;
    booted = true;
    mark('avvio');
    let P, fer;
    const step = (name, msg, fn, next) => {
      setStage(name);
      try { $('finding').textContent = msg; canvasMsg(msg); } catch (x) { /* nulla */ }
      setTimeout(() => { try { fn(); if (next) next(); } catch (e) { fail(e); } }, 30);
    };
    step('lettura dei controlli', 'Lettura dei controlli…', () => { P = read(); },
      () => step('lievitazione', 'Calcolo della lievitazione…', () => { fer = M.ferment(Object.assign({}, M.DEFAULTS, P)); },
        () => step('cottura', 'Calcolo della cottura…', () => { sim = M.simulate(Object.assign({ _fer: fer }, P)); },
          () => step('disegno', 'Disegno del pane…', () => { after(false); setStage('pronto'); }))));
  }
  function runSim(keepTime) {
    lastFrac = sim ? idx / (sim.snaps.length - 1) : 1;
    sim = M.simulate(read());
    after(keepTime);
  }
  let lastFrac = 1;
  function after(keepTime) {
    const frac = lastFrac;
    $('time').max = sim.snaps.length - 1;
    idx = keepTime ? Math.round(frac * (sim.snaps.length - 1)) : sim.snaps.length - 1;
    $('time').value = idx;
    finding();
    fermUI();
    table();
    show(true);
  }


  // ---- lievitazione ------------------------------------------------------------
  function fermUI() {
    const f = sim.fer, p = sim.params;
    const warns = f.warnings.slice();
    if (sim.staling.gummy) warns.push("L'amilasi batterica è termostabile: a dosi alte la mollica può diventare gommosa.");
    $('warn').innerHTML = warns.map(w => `<div>${w}</div>`).join('');
    const pref = p.preferment === 'nessuno' ? 'Impasto diretto' : `${PREF_NAME[p.preferment]} con il ${nf(p.prefFrac * 100)} % della farina, ${p.preferment === 'madre' ? 'rinfrescato' : 'maturata'} ${nf(p.prefH)} h a ${nf(p.prefT)} °C`;
    $('fermText').textContent = `${pref}; ${nf(p.yeast, 2)} % di lievito fresco, lievitazione a ${nf(p.Tferm)} °C. Puntata ${hrs(p.bulkH)}, appretto ${hrs(f.finalH)}${p.autoFinal ? ' (calcolato)' : ''}: in tutto ${hrs(f.totalH)} dall'impasto al forno. L'impasto entra in forno ${f.status}, a ${nf(f.E, 1)} volte il volume iniziale su un massimo di ${nf(f.Emax, 1)}.`;
    const rows = [
      ['Densità', `${nf(f.density)} kg/m³`],
      ['Lieviti attivi', `${nf(f.Y / 10, 2)} % equivalente`],
      ['Zuccheri fermentescibili', `${nf(f.S / 10, 2)} %`],
      ['W effettivo', nf(f.Weff)],
      ['P/L effettivo', nf(f.PLeff, 2)],
      ['pH', nf(f.pH, 2)],
      ['TTA (mL NaOH 0,1 N su 10 g)', nf(f.TTA, 1)],
      ['Proteolisi (indice)', nf(f.D, 2)],
      ['Spinta disponibile η', nf(f.eta, 2)],
    ];
    if (f.madreStart) rows.push(['Lievito madre maturo: pH', nf(f.madreStart.pH, 2)], ['Lievito madre maturo: TTA', nf(f.madreStart.TTA, 1)]);
    else if (f.pref) rows.push(['Prefermento maturo: pH', nf(f.pref.pH, 2)], ['Prefermento maturo: TTA', nf(f.pref.TTA, 1)]);
    if (f.pref) rows.push(['Lieviti cresciuti nel prefermento', `×${nf(f.pref.growth, 1)}`], ['Zuccheri rimasti nel prefermento', `${nf(f.pref.S / 10, 2)} %`]);
    $('fermFacts').innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');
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
    $('finding').textContent = `${what}: ${core}. A fine cottura la crosta è ${crustWord(S.Lsurf)} (L* ${nf(S.Lsurf)}) e spessa ${nf(S.crustMm, 1)} mm, il pane ha perso il ${nf(S.weightLoss, 1)} % del peso ed è cresciuto in forno del ${nf((S.volRatio - 1) * 100)} %. Metà del volume degli alveoli è in bolle sopra ${nf(S.alveoloMm, 1)} mm.`;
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
      [`${nf(S.alveoloMm, 1)} mm`, 'alveoli: mediana in volume (Dv50)'],
      [`${nf(sim.bub ? sim.bub.stats.dv90 * 1000 : 0, 1)} mm`, 'alveoli grandi (Dv90)'],
      [`${nf(s.porosity * 100)} %`, 'porosità della mollica'],
      [nf(S.acrIndex), 'acrilammide, indice (100 = riferimento)'],
      [`${nf(s.gelCore * 100)} %`, 'amido gelatinizzato al cuore'],
      [`${nf(s.yeastAlive * 100)} %`, 'lieviti ancora vivi'],
    ];
    $('kpis').innerHTML = items.map(([b, sp]) => `<div class="kpi"><b>${b}</b><span>${sp}</span></div>`).join('');
  }

  // ---- grafici ---------------------------------------------------------------
  function ticks(a, b, n) {
    if (!Number.isFinite(a) || !Number.isFinite(b)) return [];
    const span = b - a || 1, step0 = span / n, mag = 10 ** Math.floor(Math.log10(step0));
    const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= step0);
    const out = [];
    for (let v = Math.ceil(a / step) * step, k = 0; v <= b + 1e-9 && k < 40; v += step, k++) out.push(+v.toFixed(10));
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
    if (cfg.hband) out += `<rect x="${m.l}" y="${Y(cfg.hband[1])}" width="${w - m.l - m.r}" height="${Math.max(0, Y(cfg.hband[0]) - Y(cfg.hband[1]))}" fill="var(--wheat)" opacity="0.9"/>`;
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

  // istogramma a barre raggruppate (classi logaritmiche di diametro)
  function bars(svg, edges, series) {
    const w = svg.clientWidth, h = svg.clientHeight;
    if (!w) return;
    const m = { l: 42, r: 10, t: 10, b: 30 };
    const n = edges.length - 1;
    let ymax = 0; for (const s of series) for (const v of s.y) ymax = Math.max(ymax, v);
    const yt = ticks(0, ymax * 1.08, 4), y1 = yt[yt.length - 1] || 1;
    const bw = (w - m.l - m.r) / n, gap = 2, sw = (bw - 2 * gap) / series.length;
    const Y = v => h - m.b - v / y1 * (h - m.t - m.b);
    let out = '<g class="axis">';
    for (const t of yt) out += `<line x1="${m.l}" x2="${w - m.r}" y1="${Y(t)}" y2="${Y(t)}" stroke="var(--grid)"/><text x="${m.l - 6}" y="${Y(t) + 4}" text-anchor="end">${nf(t * 100)} %</text>`;
    for (let k = 0; k < n - 1; k += 2) out += `<text x="${m.l + k * bw}" y="${h - 10}" text-anchor="middle">${nf(edges[k] * 1000, edges[k] < 1e-3 ? 2 : 1)}</text>`;
    out += `<text x="${w - m.r}" y="${h - 10}" text-anchor="end">mm</text></g>`;
    series.forEach((s, j) => s.y.forEach((v, k) => {
      if (v <= 0) return;
      const x = m.l + k * bw + gap + j * sw, y = Y(v);
      out += `<path d="M${x},${h - m.b}V${y + 3}q0,-3 3,-3h${Math.max(0, sw - 8)}q3,0 3,3V${h - m.b}Z" fill="${s.color}"><title>${s.name}: ${nf(v * 100, 1)} % del volume fra ${nf(edges[k] * 1000, 2)} e ${nf(edges[k + 1] * 1000, 2)} mm</title></path>`;
    }));
    svg.innerHTML = out;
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

  // grafici che non cambiano con il tempo di cottura: si ridisegnano solo a calcolo nuovo
  let staticFor = null;
  function staticCharts() {
    if (staticFor === sim) return;
    staticFor = sim;
    // lievitazione
    const tl = sim.fer.timeline;
    const Emax = tl.map(q => q.Emax);
    chart($('cE'), {
      x: tl.map(q => q.t), xFmt: v => `${nf(v, v < 10 ? 1 : 0)} h`, tipX: v => `${nf(v, 2)} h (${tl.find(q => q.t >= v - 1e-6)?.phase || ''})`,
      series: [
        { name: 'Volume', color: css('s1'), y: tl.map(q => q.E) },
        { name: 'Massimo trattenibile', short: 'Massimo', color: css('ink2'), y: Emax, dash: true },
      ],
      band: undefined, yFmt: v => `${nf(v, 1)}×`, yTip: v => `${nf(v, 2)}×`, yMin: 1,
      hband: [1 + 0.55 * (Emax[Emax.length - 1] - 1), 1 + 0.9 * (Emax[Emax.length - 1] - 1)],
    });
    // acidità dell'impasto
    chart($('cPH'), {
      x: tl.map(q => q.t), xFmt: v => `${nf(v, v < 10 ? 1 : 0)} h`,
      tipX: v => { const q = tl.find(r => r.t >= v - 1e-6) || tl[tl.length - 1]; return `${nf(v, 2)} h · TTA ${nf(q.TTA, 1)} mL`; },
      series: [{ name: 'pH', color: css('s2'), y: tl.map(q => q.pH) }],
      yFmt: v => nf(v, 1), yTip: v => nf(v, 2), yMin: 4, yMax: 6.2,
    });
    // distribuzione degli alveoli
    if (sim.bub) {
      const e = sim.bub.entry, fi = sim.bub.stats;
      bars($('cB'), e.edges, [{ name: "All'infornata", color: css('s3'), y: e.hist }, { name: 'A fine cottura', color: css('s1'), y: fi.hist }]);
    }
    const st = sim.staling;
    chart($('cS'), {
      x: st.days, xFmt: v => `${nf(v)} g`, tipX: v => `giorno ${nf(v, 2)}`,
      series: [{ name: 'Durezza', color: css('s2'), y: st.firm }],
      yFmt: v => `${nf(v, 1)}×`, yTip: v => `${nf(v, 2)}× rispetto al pane appena sfornato`, yMin: 1, yMax: 3,
    });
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
    if (full || now - lastCharts > 900) { charts(s); lastCharts = now; }
    if (full) staticCharts();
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
    if (!sim) return;
    if (playing) { stop(); show(true); return; }
    if (idx >= sim.snaps.length - 1) idx = 0;
    tPlay = sim.snaps[idx].t; lastFrame = 0; playing = true;
    $('play').textContent = '❚❚ Pausa'; $('play').setAttribute('aria-label', 'Metti in pausa');
    requestAnimationFrame(frame);
  });
  $('time').addEventListener('input', () => { if (!sim) return; idx = +$('time').value; if (playing) tPlay = sim.snaps[idx].t; show(!playing); });

  // ---- eventi dei controlli ------------------------------------------------------
  let timer = 0;
  const changed = () => { outputs(); clearTimeout(timer); timer = setTimeout(() => { run(true); save(); }, 120); };
  $('controls').addEventListener('input', e => {
    if (e.target.name === 'shape') {
      setShapeRange(shape());
      const pr = Object.values(PRESETS).find(p => p.shape === shape());
      $('R0').value = pr.R0;
    }
    if (e.target.id === 'preferment') apply(Object.assign({}, PREFS[e.target.value], { preferment: e.target.value }));
    if (e.target.id === 'autoFinal') toggles();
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

  let roT = 0;
  const ro = new ResizeObserver(() => { clearTimeout(roT); roT = setTimeout(() => { staticFor = null; if (sim) try { show(true); } catch (e) { fail(e); } }, 150); });
  ro.observe($('scene'));
  ro.observe(document.querySelector('.charts'));
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => { staticFor = null; if (sim) show(true); });

  // ---- avvio --------------------------------------------------------------------
  $('enzList').innerHTML = M.ENZYMES.map(z => `<label class="enz"><input type="checkbox" id="enz-${z.id}" value="${z.id}"><b>${esc(z.nome)} · <span style="font-weight:500">${esc(z.gruppo)}</span></b><span>${esc(z.azione)}</span><i>Es. ${esc(z.esempi)}</i></label>`).join('');
  let init = Object.assign({}, ADV, PRESETS.pagnotta);
  try {
    const sv = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (sv && RANGES[sv.shape]) { init = Object.assign(init, sv); presetName = sv.presetName || 'Pane'; }
  } catch (e) { /* nulla */ }
  try { apply(init); } catch (e) { apply(Object.assign({}, ADV, PRESETS.pagnotta)); }
  outputs();
  // prima si mostra la pagina, poi si calcola: su un telefono lento il calcolo dura qualche secondo
  (function loading() {
    const c = $('scene'), r = c.getBoundingClientRect(), d = Math.min(window.devicePixelRatio || 1, 2);
    c.width = Math.max(2, Math.round(r.width * d)); c.height = Math.max(2, Math.round(r.height * d));
    const g = c.getContext('2d');
    g.fillStyle = '#140b08'; g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = '#f2e8dc'; g.font = `${Math.round(16 * d)}px system-ui, sans-serif`; g.textAlign = 'center';
    g.fillText('Calcolo della lievitazione e della cottura…', c.width / 2, c.height / 2);
  })();
  // Solo un timer: requestAnimationFrame e l'evento load possono non arrivare mai
  // quando la pagina è in una cornice nascosta (anteprima dell'app).
  window.__boot = () => { if (!sim) boot(); };
  mark('timer');
  setTimeout(() => { mark('timer scattato'); if (!sim) boot(); }, 60);
}
