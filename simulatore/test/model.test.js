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
