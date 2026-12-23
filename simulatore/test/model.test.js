// Test di plausibilità fisica del modello: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const M = require('../model.js');

const boule = M.simulate({ shape: 'sfera', R0: 0.06, Toven: 230, tEnd: 40 * 60 });

test('isoterma GAB: aw cresce con X ed è limitata a 1', () => {
  let prev = 0;
  for (let X = 0.01; X < 1.2; X += 0.01) {
    const a = M.aw(X);
    assert.ok(a >= prev - 1e-12 && a <= 1);
    prev = a;
  }
  // inversa coerente
  for (const a of [0.2, 0.5, 0.8]) assert.ok(Math.abs(M.aw(M.xEq(a)) - a) < 1e-6);
});

test('pressione di saturazione a 100 °C ≈ 1 atm', () => {
  assert.ok(Math.abs(M.psat(373.15) - 101325) / 101325 < 0.01);
});

test('il cuore raggiunge 96 °C ma non supera ~100 °C (fronte di evaporazione)', () => {
  const S = boule.summary;
  assert.ok(S.coreDoneTime !== null, 'il cuore deve cuocere');
  assert.ok(S.coreDoneTime > 15 * 60 && S.coreDoneTime < 40 * 60, 'tempo plausibile: ' + S.coreDoneTime);
  for (const s of boule.snaps) assert.ok(s.Tcore < 100.6, 'cuore sopra 100 °C: ' + s.Tcore);
});

test('la crosta supera 100 °C e resta sotto la temperatura delle pareti', () => {
  const last = boule.snaps[boule.snaps.length - 1];
  assert.ok(last.Tsurf > 150 && last.Tsurf < 240);
});

test('bilancio di massa dell\'acqua', () => {
  const S = boule.summary;
  const lost = S.water0 - S.waterEnd;
  const out = S.evapSurf + S.evapFlash;
  assert.ok(Math.abs(lost - out) / lost < 0.02, `perso ${lost}, uscito ${out}`);
});

test('calo peso e oven spring in intervalli tipici', () => {
  const S = boule.summary;
  assert.ok(S.weightLoss > 6 && S.weightLoss < 16, 'calo peso ' + S.weightLoss);
  assert.ok(S.volRatio > 1.1 && S.volRatio < 1.6, 'volume ' + S.volRatio);
});

test('temperatura monotona: forno più caldo → crosta più scura e cuore cotto prima', () => {
  const a = M.simulate({ R0: 0.05, Toven: 200, tEnd: 30 * 60 }).summary;
  const b = M.simulate({ R0: 0.05, Toven: 250, tEnd: 30 * 60 }).summary;
  assert.ok(b.Lsurf < a.Lsurf);
  assert.ok(b.coreDoneTime < a.coreDoneTime);
});

test('il vapore iniziale riduce il calo peso dei primi minuti', () => {
  const dry = M.simulate({ R0: 0.05, tEnd: 8 * 60 });
  const wet = M.simulate({ R0: 0.05, tEnd: 8 * 60, steamMin: 8 });
  assert.ok(wet.summary.weightLoss < dry.summary.weightLoss);
});

test('tutte le geometrie girano e il solutore è stabile', () => {
  for (const shape of ['sfera', 'cilindro', 'lastra']) {
    const r = M.simulate({ shape, R0: shape === 'lastra' ? 0.012 : 0.03, tEnd: 20 * 60 });
    for (const s of r.snaps) {
      for (const T of s.T) assert.ok(Number.isFinite(T) && T > 0 && T < 300);
      for (const X of s.X) assert.ok(Number.isFinite(X) && X >= 0 && X < 1.5);
    }
  }
});

test('P/L più basso → più oven spring e alveoli più grandi (fino a P/L ≈ 0,3)', () => {
  const ten = M.simulate({ R0: 0.05, tEnd: 20 * 60, PL: 1.2 }).summary;
  const ext = M.simulate({ R0: 0.05, tEnd: 20 * 60, PL: 0.4 }).summary;
  assert.ok(ext.volRatio > ten.volRatio);
  assert.ok(ext.alveoloMm > ten.alveoloMm);
});

// ---- lievitazione, bolle, enzimi
const F = o => M.ferment(Object.assign({}, M.DEFAULTS, o));

test('più lievito o più caldo → appretto più breve', () => {
  const base = F({ yeast: 1, Tferm: 26 }).finalH;
  assert.ok(F({ yeast: 2, Tferm: 26 }).finalH < base);
  assert.ok(F({ yeast: 1, Tferm: 30 }).finalH < base);
  assert.ok(F({ yeast: 1, Tferm: 20 }).finalH > base);
});

test('idratazione più alta → fermentazione più rapida, ma oltre l\'assorbimento la maglia trattiene meno', () => {
  assert.ok(F({ hydration: 0.75, W: 380 }).finalH < F({ hydration: 0.55, W: 380 }).finalH);
  assert.ok(M.capacity(260, 0.85).Emax < M.capacity(260, 0.65).Emax);
  assert.ok(M.capacity(350, 0.65).Emax > M.capacity(200, 0.65).Emax);
});

test('poolish: più estensibile (P/L effettivo più basso) della biga e dell\'impasto diretto', () => {
  const dir = F({ preferment: 'nessuno' });
  const pol = F({ preferment: 'poolish', prefFrac: 0.3, prefHyd: 1.0, prefYeast: 0.2, prefH: 14, prefT: 20 });
  const big = F({ preferment: 'biga', prefFrac: 0.3, prefHyd: 0.45, prefYeast: 1, prefH: 16, prefT: 18 });
  assert.ok(pol.PLeff < dir.PLeff);
  assert.ok(pol.PLeff < big.PLeff);
  assert.ok(pol.pref.growth > 1);
});

test('sovralievitazione → stato e spinta in forno ridotta', () => {
  const ok = F({ autoFinal: true });
  const over = F({ autoFinal: false, finalH: 8 });
  assert.equal(over.status, 'sovralievitato');
  assert.ok(over.eta < ok.eta);
});

test('popolazione di bolle: la fusione allarga la distribuzione, più con farina debole', () => {
  const s0 = M.bubbleStats(F({ autoFinal: false, finalH: 1 }).bubbles);
  const s1 = M.bubbleStats(F({ autoFinal: false, finalH: 3 }).bubbles);
  assert.ok(s1.span > s0.span && s1.dv50 > s0.dv50);
  const strong = F({ W: 380, autoFinal: false, finalH: 2 }), weak = F({ W: 180, autoFinal: false, finalH: 2 });
  assert.ok(weak.merges > strong.merges);
});

test('enzimi: asparaginasi riduce l\'acrilammide, maltogenica rallenta il raffermamento', () => {
  const o = { R0: 0.05, tEnd: 30 * 60 };
  const base = M.simulate(o);
  const asp = M.simulate(Object.assign({ enzymes: ['asparaginasi'] }, o));
  const mal = M.simulate(Object.assign({ enzymes: ['amilasiMaltogenica'] }, o));
  assert.ok(asp.summary.acrIndex < 0.5 * base.summary.acrIndex);
  assert.ok(mal.staling.doubleDays === null || mal.staling.doubleDays > (base.staling.doubleDays ?? 99));
  const gox = F({ enzymes: ['glucosioOssidasi'] }), pro = F({ enzymes: ['proteasi'] });
  assert.ok(gox.Weff > F({}).Weff && pro.Weff < F({}).Weff);
});

test('index.html contiene il codice aggiornato (rigenerarlo con python3 unico.py)', () => {
  const fs = require('node:fs'), path = require('node:path');
  const dir = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  assert.ok(!/<script src=/.test(html), 'index.html non deve caricare file .js separati');
  for (const f of ['model.js', 'render.js', 'app.js']) assert.ok(html.includes(fs.readFileSync(path.join(dir, f), 'utf8')), `${f} non è aggiornato in index.html`);
});

test('acido ascorbico: maglia più forte, più volume e mollica più fine', () => {
  const o = { R0: 0.05, tEnd: 30 * 60 };
  const base = M.simulate(o), asc = M.simulate(Object.assign({ enzymes: ['acidoAscorbico'] }, o));
  assert.ok(asc.fer.Weff > base.fer.Weff && asc.fer.PLeff > base.fer.PLeff);
  // volume specifico del pane (lievitazione × crescita in forno)
  const vs = x => x.summary.volRatio / x.fer.density;
  assert.ok(vs(asc) > vs(base));
  assert.ok(asc.summary.alveoloMm < base.summary.alveoloMm);
});

test('pH e TTA: lievito di birra acidifica poco, lievito madre come in Tolu et al. 2022', () => {
  const dir = F({});
  assert.ok(dir.pH > 5.2 && dir.pH < 6.0 && dir.TTA < 4);
  const m = F({ preferment: 'madre', prefFrac: 0.2, prefHyd: 1.0, prefYeast: 0.8, prefH: 5, prefT: 25, yeast: 0 });
  assert.ok(m.madreStart.pH >= 4.0 && m.madreStart.pH <= 4.7, 'pH madre ' + m.madreStart.pH);
  assert.ok(m.madreStart.TTA >= 5.5 && m.madreStart.TTA <= 9, 'TTA madre ' + m.madreStart.TTA);
  assert.ok(m.pH < dir.pH - 0.8 && m.TTA > 2 * dir.TTA);
  assert.ok(m.finalH < 12, 'appretto con lievito madre ' + m.finalH);
});

test('lievito madre: protocollo Gobbetti & Rizzello 2024 e acidificazione lunga', () => {
  const m = o => F(Object.assign({ preferment: 'madre', prefFrac: 0.2, prefYeast: 0.8, yeast: 0 }, o)).madreStart;
  const g = m({ prefHyd: 0.6, prefT: 30, prefH: 8 });          // resa 160, 30 °C, 8 h: pH 4,0–4,3
  assert.ok(g.pH >= 4.0 && g.pH <= 4.3, 'pH ' + g.pH);
  const l = m({ prefHyd: 1, prefT: 30, prefH: 48 });           // 48 h: pH 3,4–3,9
  assert.ok(l.pH >= 3.4 && l.pH <= 3.9, 'pH 48 h ' + l.pH);
});

test("temperatura dell'appretto separata: al freddo l'appretto è più lungo e il pane entra in forno freddo", () => {
  const caldo = F({ Tferm: 26, Tproof: 28 }), freddo = F({ Tferm: 26, Tproof: 6 });
  assert.ok(freddo.finalH > 3 * caldo.finalH, `${freddo.finalH} vs ${caldo.finalH}`);
  const s = M.simulate(Object.assign({}, M.DEFAULTS, { Tferm: 26, Tproof: 6, tEnd: 60 }));
  assert.equal(s.snaps[0].T[0], 6);
});

test('pieghe e formatura: le pieghe salvano un impasto molto idratato, la formatura energica affina', () => {
  const o = { R0: 0.05, tEnd: 30 * 60, hydration: 0.85, bulkH: 4 };
  const no = M.simulate(o), pi = M.simulate(Object.assign({ folds: 4 }, o));
  assert.ok(pi.fer.Emax > no.fer.Emax && pi.summary.porosity > no.summary.porosity);
  const en = F({ shaping: 'energica' }), de = F({ shaping: 'delicata' });
  assert.ok(de.finalH < en.finalH, 'con più gas trattenuto l\'appretto è più breve');
});

test('autolisi: impasto più forte ed estensibile, più zuccheri; troppo lunga indebolisce', () => {
  const no = F({}), a60 = F({ autoPct: 100, autoMin: 60 }), a240 = F({ autoPct: 100, autoMin: 240 });
  assert.ok(a60.Weff > no.Weff && a60.PLeff < no.PLeff);
  assert.ok(a240.Weff < a60.Weff, 'oltre 90 min la proteolisi indebolisce');
  assert.ok(a60.autolysis.dS > 0);
});
