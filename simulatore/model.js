/*
 * Modello fisico della cottura del pane al forno.
 *
 * Modello 1D (lastra / cilindro / sfera) a volumi finiti su griglia lagrangiana
 * (ogni cella contiene una massa di sostanza secca fissa e si dilata con la lievitazione in forno).
 *
 * Campi risolti in ogni cella:
 *   T   temperatura [K]
 *   X   contenuto d'acqua su base secca [kg acqua / kg secco]
 *   gel grado di gelatinizzazione dell'amido [0..1]
 *   yv  frazione di lieviti vivi [0..1]
 *   n   gas (CO2) relativo al gas iniziale [-]
 *   L   luminosità CIE L* (imbrunimento di Maillard e caramellizzazione)
 *
 * Meccanismi:
 *   - conduzione di calore (conducibilità efficace di Maxwell-Eucken per un mezzo poroso);
 *   - evaporazione-condensazione: diffusione del vapore nei pori e calore latente trasportato
 *     ("heat pipe", Thorvaldsson & Janestad 1999; Wagner et al. 2007; Zhang & Datta 2006);
 *   - diffusione dell'acqua liquida;
 *   - fronte di evaporazione: dove T supera la temperatura di ebollizione locale (funzione di aw)
 *     l'eccesso di calore sensibile vaporizza l'acqua, che lascia il pane
 *     (problema a frontiera mobile di Purlis & Salvadori 2009);
 *   - al contorno: convezione, irraggiamento dalle pareti, evaporazione o condensazione
 *     (vapore in forno) con analogia di Chilton-Colburn;
 *   - cinetiche: gelatinizzazione (Zanoni et al. 1993), morte dei lieviti (valore D/z),
 *     produzione di CO2 (modello a temperature cardinali di Rosso et al. 1993),
 *     imbrunimento di primo ordine con legge di Arrhenius e dipendenza da aw
 *     (Zanoni et al. 1995; Broyart et al. 1998; Purlis & Salvadori 2009);
 *   - espansione (oven spring): legge dei gas su CO2 e vapore, interrotta quando le cellule
 *     si fissano (amido gelatinizzato) e quando la crosta diventa rigida (Vanin et al. 2009).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BreadModel = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---- costanti fisiche -------------------------------------------------
  const RG = 8.314;        // J/(mol K)
  const MW = 0.018015;     // kg/mol, acqua
  const P0 = 101325;       // Pa
  const SIG = 5.670e-8;    // W/(m2 K4)
  const K0 = 273.15;
  const RHO_S = 1500;      // densità della sostanza secca (amido+proteine) kg/m3
  const RHO_W = 1000;      // acqua kg/m3
  const CP_S = 1600;       // J/(kg K) sostanza secca
  const CP_W = 4180;       // J/(kg K) acqua
  const K_S = 0.24;        // W/(m K) sostanza secca
  const K_W = 0.60;        // W/(m K) acqua
  const K_G = 0.026;       // W/(m K) gas nei pori
  const LAT = 2.257e6;     // J/kg calore latente a 100 °C

  // Pressione di saturazione del vapore (Antoine, T in K, risultato in Pa)
  const psat = T => Math.exp(23.1964 - 3816.44 / (T - 46.13));
  const dpsatdT = T => psat(T) * 3816.44 / ((T - 46.13) * (T - 46.13));
  // Temperatura a cui psat = p
  const tAtPsat = p => 3816.44 / (23.1964 - Math.log(p)) + 46.13;
  // Calore latente di vaporizzazione J/kg
  const latent = T => 2.501e6 - 2361 * (T - K0);
  // Diffusività vapore-aria m2/s
  const dAir = T => 2.26e-5 * Math.pow(T / K0, 1.81);

  // Isoterma di adsorbimento GAB (valori tipici per mollica di pane).
  const GAB = { Xm: 0.075, C: 6, K: 0.9 };
  function aw(X) {
    if (X <= 1e-9) return 0;
    const { Xm, C, K } = GAB;
    const b = (C - 2) * X - Xm * C;
    const y = (b + Math.sqrt(b * b + 4 * (C - 1) * X * X)) / (2 * (C - 1) * X);
    return Math.min(1, y / K);
  }
  // Umidità di equilibrio per una data aw (isoterma diretta)
  function xEq(a) {
    const { Xm, C, K } = GAB;
    const y = K * Math.min(a, 0.999);
    return Xm * C * y / ((1 - y) * (1 - y + C * y));
  }

  // Modello a temperature cardinali (CTMI, Rosso et al. 1993)
  function ctmi(T, Tmin, Topt, Tmax) {
    if (T <= Tmin || T >= Tmax) return 0;
    const num = (T - Tmax) * (T - Tmin) * (T - Tmin);
    const den = (Topt - Tmin) * ((Topt - Tmin) * (T - Topt) - (Topt - Tmax) * (Topt + Tmin - 2 * T));
    return Math.max(0, num / den);
  }

  // Rapporto P/L (alveografo) -> frazione della spinta dei gas che diventa espansione.
  // Relazione empirica: impasti estensibili (P/L basso) si dilatano di più; sotto P/L ≈ 0,35
  // la maglia è debole e trattiene peggio il gas, quindi il guadagno si riduce.
  function etaFromPL(PL) {
    const ext = 0.15 + 0.6 / (1 + Math.pow(PL / 0.6, 1.5));
    const ret = 1 - 0.35 * Math.exp(-((PL / 0.25) ** 2));
    return ext * ret;
  }
  // Diametro medio degli alveoli dopo la lievitazione (m): il numero di bolle è fissato
  // dall'impastamento, quindi il diametro cresce con la radice cubica del rapporto gas/matrice;
  // l'idratazione abbassa la viscosità e favorisce la coalescenza (fattore empirico).
  function bubble0(p, X0) {
    const rhoMat = (1 + X0) / (1 / RHO_S + X0 / RHO_W);
    const phi0 = Math.max(0.05, 1 - p.density / rhoMat);
    const e0 = phi0 / (1 - phi0);
    return 0.0014 * Math.cbrt(e0 / 2) * Math.exp(2.5 * (p.hydration - 0.65));
  }

  // Conducibilità di un mezzo poroso a matrice continua (Maxwell-Eucken)
  function kPorous(km, phi) {
    const d = km - K_G;
    return km * (2 * km + K_G - 2 * phi * d) / (2 * km + K_G + phi * d);
  }

  // ---- curva di colore della crosta --------------------------------------
  // Percorso tipico nello spazio CIELAB da impasto crudo a crosta bruciata,
  // parametrizzato dall'imbrunimento beta = (L0 - L) / (L0 - Linf).
  const L0 = 78, LINF = 18;
  const COLOR_PATH = [
    [0.00, 78, 1.5, 18],
    [0.22, 68, 8, 31],
    [0.42, 57, 14, 34],
    [0.60, 46, 16, 29],
    [0.78, 35, 13, 19],
    [1.00, 18, 3, 4],
  ];
  function crustLab(L) {
    const b = Math.max(0, Math.min(1, (L0 - L) / (L0 - LINF)));
    for (let i = 1; i < COLOR_PATH.length; i++) {
      const p = COLOR_PATH[i - 1], q = COLOR_PATH[i];
      if (b <= q[0]) {
        const s = (b - p[0]) / (q[0] - p[0]);
        return [L, p[2] + s * (q[2] - p[2]), p[3] + s * (q[3] - p[3])];
      }
    }
    return [L, 3, 4];
  }

  // ---- forni e preset -----------------------------------------------------
  const OVENS = {
    statico: { nome: "Statico elettrico", h: 15, dWall: 5, eps: 0.85 },
    ventilato: { nome: 'Ventilato', h: 32, dWall: 0, eps: 0.85 },
    refrattario: { nome: "Refrattario / a legna", h: 9, dWall: 30, eps: 0.9 },
  };

  const DEFAULTS = {
    shape: 'sfera',        // 'sfera' | 'cilindro' | 'lastra'
    R0: 0.07,              // m: raggio (sfera, cilindro) o semispessore (lastra)
    Toven: 230,            // °C aria del forno
    oven: 'statico',
    steamMin: 0,           // minuti di vapore all'inizio
    steamFrac: 0.8,        // frazione molare di vapore durante il vapore
    hydration: 0.65,       // acqua / farina
    density: 400,          // kg/m3 impasto lievitato
    T0: 28,                // °C impasto all'infornata
    PL: 0.55,              // rapporto P/L dell'alveografo di Chopin (tenacità / estensibilità)
    eta: null,             // se indicato, sostituisce la conversione da P/L
    tEnd: 40 * 60,         // s
    N: 60,                 // celle
    snapEvery: 5,          // s tra un'istantanea e l'altra
    dt: 1,                 // s passo di integrazione (schema implicito)
    vapF: 1,               // fattore di permeabilità al vapore della mollica (pori aperti / tortuosità)
    crustPerm: 0.03,       // permeabilità relativa della crosta secca
    Dw: 8e-10,             // m2/s diffusività dell'acqua liquida
    // cinetiche
    gelK0: 2.8e18, gelEa: 138e3,         // Zanoni et al. 1993
    yeastD55: 180, yeastZ: 6,            // s, °C
    co2Rate: 4e-4, co2Tmin: 2, co2Topt: 38, co2Tmax: 52,
    desorb: 0.2,                         // gas extra da CO2 che si libera dalla fase liquida
    brownA: 3.2e6, brownEa: 90e3,        // imbrunimento (Arrhenius)
    brownAw: 0.8,                        // aw sopra cui l'imbrunimento rallenta
    lockMm: 3.0,                         // spessore crosta rigida che blocca l'espansione
    flourMoisture: 0.14,
  };

  const GEOM = { sfera: 2, cilindro: 1, lastra: 0 };

  function simulate(opts) {
    const p = Object.assign({}, DEFAULTS, opts || {});
    const m = GEOM[p.shape];
    if (m === undefined) throw new Error('forma sconosciuta: ' + p.shape);
    const oven = OVENS[p.oven] || OVENS.statico;
    const N = p.N | 0;
    const stretch = 0.6;   // celle più fini verso la superficie

    const vol = (r1, r2) => (Math.pow(r2, m + 1) - Math.pow(r1, m + 1)) / (m + 1);
    const area = r => (m === 0 ? 1 : Math.pow(r, m));

    // condizioni iniziali
    const X0 = (p.hydration + p.flourMoisture) / (1 - p.flourMoisture);
    const T0 = p.T0 + K0;
    const f = new Float64Array(N + 1);
    for (let i = 0; i <= N; i++) {
      const xi = i / N;
      f[i] = p.R0 * (xi * (1 + stretch) - stretch * xi * xi);
    }
    const V = new Float64Array(N), V0 = new Float64Array(N), mD = new Float64Array(N),
      Vgas0 = new Float64Array(N), Vmat0 = new Float64Array(N), T = new Float64Array(N), X = new Float64Array(N),
      gel = new Float64Array(N), yv = new Float64Array(N), nG = new Float64Array(N),
      L = new Float64Array(N), isSet = new Uint8Array(N);
    const rhoDry0 = p.density / (1 + X0);
    let water0 = 0, dry = 0, V0tot = 0;
    for (let i = 0; i < N; i++) {
      V0[i] = V[i] = vol(f[i], f[i + 1]);
      mD[i] = rhoDry0 * V0[i];
      const Vmat = mD[i] * (1 / RHO_S + X0 / RHO_W);
      Vgas0[i] = Math.max(0, V0[i] - Vmat);
      Vmat0[i] = Vmat;
      T[i] = T0; X[i] = X0; gel[i] = 0; yv[i] = 1; nG[i] = 1; L[i] = L0;
      water0 += mD[i] * X0; dry += mD[i]; V0tot += V0[i];
    }
    const mass0 = dry + water0;
    const eta = p.eta != null ? p.eta : etaFromPL(p.PL);
    const d0 = bubble0(p, X0);
    // rapporto di espansione del gas di una cella rispetto all'impasto infornato
    const gasRatio = i => Math.max(0.2, (V[i] - Vmat0[i]) / Vgas0[i]);

    // lavoro
    const k = new Float64Array(N), cv = new Float64Array(N), Dv = new Float64Array(N),
      cap = new Float64Array(N), rhoD = new Float64Array(N), aW = new Float64Array(N),
      gT = new Float64Array(N), gX = new Float64Array(N), rc = new Float64Array(N),
      qH = new Float64Array(N + 1), qV = new Float64Array(N + 1), qW = new Float64Array(N + 1),
      phiA = new Float64Array(N),
      Dm = new Float64Array(4 * N), Lo = new Float64Array(4 * N), Up = new Float64Array(4 * N),
      E = new Float64Array(4 * N), rT = new Float64Array(N), rX = new Float64Array(N),
      gv = new Float64Array(2 * N), sol = new Float64Array(2 * N);
    let evapSurf = 0;

    const snaps = [];
    let t = 0, nextSnap = 0, locked = false, lockTime = null, coreDoneTime = null;
    let evapFlash = 0;   // kg (per unità geometrica) persi al fronte di evaporazione
    let iMid = 0;
    const midIndex = () => {
      const rm = 0.5 * f[N];
      for (let i = 0; i < N; i++) if ((f[i] + f[i + 1]) / 2 >= rm) return i;
      return N - 1;
    };

    function ovenAt(time) {
      const steam = time < p.steamMin * 60;
      const Ta = p.Toven + K0;
      const yv = steam ? p.steamFrac : 0.03;
      return { Ta, Tw: Ta + oven.dWall, pv: yv * P0, steam };
    }

    function crustThickness() {
      // spessore dello strato esterno con umidità < 13% b.u. (X < 0.15)
      let i = N - 1;
      while (i >= 0 && X[i] < 0.15) i--;
      return f[N] - f[i + 1];
    }
    function rigidThickness() {
      let i = N - 1;
      while (i >= 0 && gel[i] > 0.6 && X[i] < 0.35) i--;
      return f[N] - f[i + 1];
    }

    function snapshot() {
      let water = 0, vtot = 0, ysum = 0, dSum = 0, wSum = 0, gasC = 0, volC = 0;
      const gas = new Float32Array(N);
      for (let i = 0; i < N; i++) {
        water += mD[i] * X[i]; vtot += V[i]; ysum += yv[i] * mD[i];
        gas[i] = gasRatio(i);
        if (X[i] > 0.25) {             // solo mollica
          dSum += V[i] * d0 * Math.cbrt(gas[i]); wSum += V[i];
          gasC += V[i] - mD[i] * (1 / RHO_S + X[i] / RHO_W); volC += V[i];
        }
      }
      iMid = midIndex();
      const ov = ovenAt(t);
      snaps.push({
        t,
        Ta: ov.Ta - K0,
        steam: ov.steam,
        faces: Float32Array.from(f),
        T: Float32Array.from(T, v => v - K0),
        X: Float32Array.from(X),
        gel: Float32Array.from(gel),
        L: Float32Array.from(L),
        yeast: Float32Array.from(yv),
        gas,
        alveoloMm: wSum ? 1000 * dSum / wSum : 0,
        porosity: volC ? gasC / volC : 0,
        Tcore: T[0] - K0,
        Tmid: T[iMid] - K0,
        Tsurf: T[N - 1] - K0,
        weightLoss: 100 * (water0 - water) / mass0,
        volRatio: vtot / V0tot,
        crustMm: 1000 * crustThickness(),
        gelCore: gel[0],
        yeastAlive: ysum / dry,
        Lsurf: L[N - 1],
        moistCoreWb: 100 * X[0] / (1 + X[0]),
        locked,
      });
    }


    while (t < p.tEnd - 1e-9) {
      if (t >= nextSnap - 1e-9) { snapshot(); nextSnap += p.snapEvery; }
      const ov = ovenAt(t);
      let dt = Math.min(p.dt, nextSnap - t);

      // ---- proprietà delle celle e derivate della concentrazione di vapore
      for (let i = 0; i < N; i++) {
        const Tk = T[i], Xi = X[i];
        const a = aw(Xi); aW[i] = a;
        const Vmat = mD[i] * (1 / RHO_S + Xi / RHO_W);
        const phi = Math.min(0.95, Math.max(0.03, 1 - Vmat / V[i]));
        phiA[i] = phi;
        const ps = psat(Tk);
        const capped = a * ps >= P0;
        const fac = MW / (RG * Tk);            // densità del vapore nella fase gassosa dei pori
        cv[i] = fac * (capped ? P0 : a * ps);
        const vs = (mD[i] / RHO_S) / Vmat;
        const kmx = vs * K_S + (1 - vs) * K_W;
        k[i] = kPorous(kmx, phi);
        // la crosta secca e compatta è una barriera al vapore (Vanin et al. 2009):
        // la permeabilità scende dal valore della mollica a quello della crosta quando X cala
        const sw = Math.min(1, Math.max(0, (Xi - 0.1) / 0.4));
        const wet = sw * sw * (3 - 2 * sw);
        Dv[i] = dAir(Tk) * phi * p.vapF * (p.crustPerm + (1 - p.crustPerm) * wet);
        cap[i] = mD[i] * (CP_S + Xi * CP_W);
        rhoD[i] = mD[i] / V[i];
        if (capped) { gT[i] = 0; gX[i] = 0; }
        else {
          gT[i] = fac * a * dpsatdT(Tk);
          const h = 1e-4 + 1e-3 * Xi, lo = Math.max(0, Xi - h);
          gX[i] = fac * ps * (aw(Xi + h) - aw(lo)) / (Xi + h - lo);
        }
        rc[i] = 0.5 * (f[i] + f[i + 1]);
      }

      // ---- assemblaggio del sistema lineare a blocchi 2x2 (incognite dT, dX)
      // D: diagonale, Lo: accoppiamento con la cella interna, Up: con la cella esterna
      for (let i = 0; i < N; i++) {
        const o = 4 * i;
        Dm[o] = cap[i] / dt; Dm[o + 1] = 0; Dm[o + 2] = 0; Dm[o + 3] = mD[i] / dt;
        Lo[o] = Lo[o + 1] = Lo[o + 2] = Lo[o + 3] = 0;
        Up[o] = Up[o + 1] = Up[o + 2] = Up[o + 3] = 0;
        rT[i] = 0; rX[i] = 0;
      }
      for (let j = 1; j < N; j++) {
        // faccia fra cella i = j-1 (interna) e cella j (esterna)
        const i = j - 1;
        const d = rc[j] - rc[i];
        const A = area(f[j]);
        const a = 2 * k[j] * k[i] / (k[j] + k[i]) * A / d;
        const b = 2 * Dv[j] * Dv[i] / (Dv[j] + Dv[i] + 1e-30) * A / d;
        const W = p.Dw * Math.min(1, 0.5 * (X[j] + X[i]) / X0) * 0.5 * (rhoD[j] + rhoD[i]) * A / d;
        // flussi espliciti (verso la cella i, da j)
        const fh = a * (T[j] - T[i]) + LAT * b * (cv[j] - cv[i]);
        const fw = b * (cv[j] - cv[i]) + W * (X[j] - X[i]);
        rT[i] += fh; rX[i] += fw; rT[j] -= fh; rX[j] -= fw;
        // termini impliciti per la cella i (vicino j)
        let o = 4 * i;
        Dm[o] += a + LAT * b * gT[i]; Dm[o + 1] += LAT * b * gX[i];
        Dm[o + 2] += b * gT[i];       Dm[o + 3] += b * gX[i] + W;
        Up[o] = -(a + LAT * b * gT[j]); Up[o + 1] = -LAT * b * gX[j];
        Up[o + 2] = -b * gT[j];          Up[o + 3] = -(b * gX[j] + W);
        // termini impliciti per la cella j (vicino i)
        o = 4 * j;
        Dm[o] += a + LAT * b * gT[j]; Dm[o + 1] += LAT * b * gX[j];
        Dm[o + 2] += b * gT[j];       Dm[o + 3] += b * gX[j] + W;
        Lo[o] = -(a + LAT * b * gT[i]); Lo[o + 1] = -LAT * b * gX[i];
        Lo[o + 2] = -b * gT[i];          Lo[o + 3] = -(b * gX[i] + W);
      }

      // ---- superficie: convezione, irraggiamento, evaporazione / condensazione
      const iS = N - 1, Ts = T[iS], As = area(f[N]);
      const Tfilm = 0.5 * (Ts + ov.Ta);
      const rhoAir = P0 * 0.029 / (RG * Tfilm);
      const kmass = oven.h / (rhoAir * 1007 * Math.pow(0.85, 2 / 3));   // Chilton-Colburn, Le ≈ 0.85
      const psS = psat(Ts);
      const cappedS = aW[iS] * psS >= P0;
      const facS = MW / (RG * Ts);
      const cS = facS * (cappedS ? P0 : aW[iS] * psS);
      const sT = cappedS ? 0 : facS * aW[iS] * dpsatdT(Ts);
      const sX = cappedS ? 0 : gX[iS];
      const cInf = MW * ov.pv / (RG * ov.Ta);
      const qIn = oven.h * (ov.Ta - Ts) + oven.eps * SIG * (Math.pow(ov.Tw, 4) - Math.pow(Ts, 4));
      const mFlux = kmass * (cS - cInf);       // kg/(m2 s): >0 evapora, <0 condensa
      {
        const o = 4 * iS;
        rT[iS] += (qIn - LAT * mFlux) * As;
        rX[iS] += -mFlux * As;
        Dm[o] += (oven.h + 4 * oven.eps * SIG * Ts * Ts * Ts + LAT * kmass * sT) * As;
        Dm[o + 1] += LAT * kmass * sX * As;
        Dm[o + 2] += kmass * sT * As;
        Dm[o + 3] += kmass * sX * As;
      }

      // ---- algoritmo di Thomas a blocchi
      for (let i = 0; i < N; i++) {
        const o = 4 * i;
        let d0 = Dm[o], d1 = Dm[o + 1], d2 = Dm[o + 2], d3 = Dm[o + 3];
        let r0 = rT[i], r1 = rX[i];
        if (i > 0) {
          // D' = D - Lo * E_{i-1};  r' = r - Lo * g_{i-1}
          const q = 4 * (i - 1);
          const l0 = Lo[o], l1 = Lo[o + 1], l2 = Lo[o + 2], l3 = Lo[o + 3];
          const e0 = E[q], e1 = E[q + 1], e2 = E[q + 2], e3 = E[q + 3];
          d0 -= l0 * e0 + l1 * e2; d1 -= l0 * e1 + l1 * e3;
          d2 -= l2 * e0 + l3 * e2; d3 -= l2 * e1 + l3 * e3;
          r0 -= l0 * gv[2 * (i - 1)] + l1 * gv[2 * (i - 1) + 1];
          r1 -= l2 * gv[2 * (i - 1)] + l3 * gv[2 * (i - 1) + 1];
        }
        const det = d0 * d3 - d1 * d2;
        const i0 = d3 / det, i1 = -d1 / det, i2 = -d2 / det, i3 = d0 / det;
        const u0 = Up[o], u1 = Up[o + 1], u2 = Up[o + 2], u3 = Up[o + 3];
        E[o] = i0 * u0 + i1 * u2; E[o + 1] = i0 * u1 + i1 * u3;
        E[o + 2] = i2 * u0 + i3 * u2; E[o + 3] = i2 * u1 + i3 * u3;
        gv[2 * i] = i0 * r0 + i1 * r1; gv[2 * i + 1] = i2 * r0 + i3 * r1;
      }
      for (let i = N - 1; i >= 0; i--) {
        let dT = gv[2 * i], dX = gv[2 * i + 1];
        if (i < N - 1) {
          const o = 4 * i;
          dT -= E[o] * sol[2 * (i + 1)] + E[o + 1] * sol[2 * (i + 1) + 1];
          dX -= E[o + 2] * sol[2 * (i + 1)] + E[o + 3] * sol[2 * (i + 1) + 1];
        }
        sol[2 * i] = dT; sol[2 * i + 1] = dX;
      }
      // flusso superficiale effettivo (linearizzato al nuovo istante) per il bilancio di massa
      evapSurf += (mFlux + kmass * (sT * sol[2 * iS] + sX * sol[2 * iS + 1])) * As * dt;
      for (let i = 0; i < N; i++) {
        T[i] += sol[2 * i];
        X[i] = Math.max(1e-5, X[i] + sol[2 * i + 1]);
      }

      // ---- fronte di evaporazione (flash): T non può superare l'ebollizione locale finché c'è acqua
      for (let i = 0; i < N; i++) {
        for (let it = 0; it < 3; it++) {
          const a = aw(X[i]);
          if (a <= 1e-6) break;
          const Tb = tAtPsat(P0 / a);
          if (T[i] <= Tb) break;
          const cp = CP_S + X[i] * CP_W;
          let dX = cp * (T[i] - Tb) / latent(Tb);
          if (dX > X[i] - 1e-5) dX = X[i] - 1e-5;
          X[i] -= dX;
          T[i] -= dX * latent(Tb) / (CP_S + X[i] * CP_W);
          evapFlash += dX * mD[i];
        }
      }

      // ---- cinetiche
      for (let i = 0; i < N; i++) {
        const Tk = T[i], Tc = Tk - K0;
        // gelatinizzazione dell'amido (serve acqua)
        const kg = p.gelK0 * Math.exp(-p.gelEa / (RG * Tk)) * Math.min(1, X[i] / 0.6);
        gel[i] = 1 - (1 - gel[i]) * Math.exp(-kg * dt);
        // lieviti: morte termica (valore D, z) e produzione di CO2
        const D = p.yeastD55 * Math.pow(10, (55 - Tc) / p.yeastZ);
        const prod = p.co2Rate * ctmi(Tc, p.co2Tmin, p.co2Topt, p.co2Tmax) * yv[i];
        nG[i] += prod * dt;
        yv[i] *= Math.exp(-Math.LN10 / D * dt);
        // imbrunimento
        const a = aw(X[i]);
        const fa = 1 / (1 + Math.exp((a - p.brownAw) / 0.04));
        const kb = p.brownA * Math.exp(-p.brownEa / (RG * Tk)) * fa;
        L[i] = LINF + (L[i] - LINF) * Math.exp(-kb * dt);
        if (gel[i] > 0.6) isSet[i] = 1;
      }

      // ---- espansione (oven spring)
      if (!locked) {
        let changed = false;
        for (let i = 0; i < N; i++) {
          if (isSet[i]) continue;
          const Tk = T[i], Tc = Tk - K0;
          const des = p.desorb * Math.min(1, Math.max(0, (Tc - p.T0) / (65 - p.T0)));
          const pvr = Math.min(aw(X[i]) * psat(Tk) / P0, 0.9);
          const G = (nG[i] + des) * (Tk / T0) / (1 - 0.5 * pvr);
          const Vmat = mD[i] * (1 / RHO_S + X[i] / RHO_W);
          const Vt = Vmat + Vgas0[i] * (1 + eta * (G - 1));
          if (Vt > V[i]) { V[i] = Vt; changed = true; }
        }
        if (changed) {
          let acc = 0;
          for (let i = 0; i < N; i++) {
            acc += V[i];
            f[i + 1] = m === 0 ? acc : Math.pow((m + 1) * acc, 1 / (m + 1));
          }
        }
        if (rigidThickness() >= p.lockMm / 1000) { locked = true; lockTime = t; }
      }

      if (coreDoneTime === null && T[0] - K0 >= 96) coreDoneTime = t;
      t += dt;
    }
    snapshot();

    const last = snaps[snaps.length - 1];
    return {
      params: p,
      shape: p.shape,
      N,
      eta,
      bubble0: d0,
      snaps,
      summary: {
        coreDoneTime,
        lockTime,
        weightLoss: last.weightLoss,
        volRatio: last.volRatio,
        crustMm: last.crustMm,
        Lsurf: last.Lsurf,
        Tcore: last.Tcore,
        alveoloMm: last.alveoloMm,
        porosity: last.porosity,
        mass0,
        water0,
        waterEnd: (() => { let w = 0; for (let i = 0; i < N; i++) w += mD[i] * X[i]; return w; })(),
        evapSurf,
        evapFlash,
      },
    };
  }

  // ---- utilità colore (CIELAB D65 -> sRGB) ---------------------------------
  function lab2rgb(L, a, b) {
    let y = (L + 16) / 116, x = a / 500 + y, z = y - b / 200;
    const fi = v => (v ** 3 > 0.008856 ? v ** 3 : (v - 16 / 116) / 7.787);
    x = 0.95047 * fi(x); y = fi(y); z = 1.08883 * fi(z);
    let r = x * 3.2406 + y * -1.5372 + z * -0.4986;
    let g = x * -0.9689 + y * 1.8758 + z * 0.0415;
    let bb = x * 0.0557 + y * -0.2040 + z * 1.0570;
    const gam = v => (v > 0.0031308 ? 1.055 * Math.pow(v, 1 / 2.4) - 0.055 : 12.92 * v);
    const c = v => Math.max(0, Math.min(255, Math.round(255 * gam(v))));
    return [c(r), c(g), c(bb)];
  }

  return { simulate, DEFAULTS, OVENS, etaFromPL, bubble0, aw, xEq, psat, crustLab, lab2rgb, L0, LINF };
});
