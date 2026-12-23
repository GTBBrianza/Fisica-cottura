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
 *   - cinetiche: gelatinizzazione (Zanoni, Peri & Bruno 1995), morte dei lieviti (valore D/z),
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
  // Sostanza secca della farina: correlazioni di Choi & Okos (1986) a 25 °C per componente,
  // pesate sulla composizione della farina di frumento (USDA SR 20081, base secca).
  const FLOUR_DRY = { pro: 0.1173, fat: 0.0111, ash: 0.0053, fib: 0.0307, cho: 0.8356 };
  const CO = {   // [k W/(m K), rho kg/m3, cp J/(kg K)] a T °C
    pro: T => [0.17881 + 1.1958e-3 * T - 2.7178e-6 * T * T, 1329.9 - 0.5184 * T, 1000 * (2.0082 + 1.2089e-3 * T - 1.3129e-6 * T * T)],
    fat: T => [0.18071 - 2.7604e-4 * T - 1.7749e-7 * T * T, 925.59 - 0.41757 * T, 1000 * (1.9842 + 1.4733e-3 * T - 4.8008e-6 * T * T)],
    ash: T => [0.32962 + 1.4011e-3 * T - 2.9069e-6 * T * T, 2423.8 - 0.28063 * T, 1000 * (1.0926 + 1.8896e-3 * T - 3.6817e-6 * T * T)],
    fib: T => [0.18331 + 1.2497e-3 * T - 3.1683e-6 * T * T, 1311.5 - 0.36589 * T, 1000 * (1.8459 + 1.8306e-3 * T - 4.6509e-6 * T * T)],
    cho: T => [0.20141 + 1.3874e-3 * T - 4.3312e-6 * T * T, 1599.1 - 0.31046 * T, 1000 * (1.5488 + 1.9625e-3 * T - 5.9399e-6 * T * T)],
  };
  const dryProps = (() => {
    let vol = 0, cp = 0;
    for (const c in FLOUR_DRY) { const [, r, c_] = CO[c](25); vol += FLOUR_DRY[c] / r; cp += FLOUR_DRY[c] * c_; }
    let k = 0;   // modello in parallelo sulle frazioni di volume (Choi & Okos 1986)
    for (const c in FLOUR_DRY) { const [k_, r] = CO[c](25); k += (FLOUR_DRY[c] / r) / vol * k_; }
    return { rho: 1 / vol, cp, k };
  })();
  const RHO_S = dryProps.rho;  // ≈ 1530 kg/m3
  const RHO_W = 997;       // acqua a 25 °C kg/m3
  const CP_S = dryProps.cp;    // ≈ 1640 J/(kg K)
  const CP_W = 4180;       // J/(kg K) acqua
  const K_S = dryProps.k;      // ≈ 0.23 W/(m K)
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
    [0.2275, 64.35, 11.0, 34.7],   // misurato: crosta di pane bianco, media di 3 (Verbeke et al. 2024, Foods 13:2582, dati Zenodo 13341839)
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
    ventilato: { nome: 'Ventilato', h: 65, dWall: 0, eps: 0.85 },   // h tarato: 25 % del calore per irraggiamento (20–30 %, Zeelandia/AMF 2023)
    refrattario: { nome: "Refrattario / a legna", h: 9, dWall: 30, eps: 0.9 },
  };

  const DEFAULTS = {
    shape: 'sfera',        // 'sfera' | 'cilindro' | 'lastra'
    mass: null,            // kg di impasto: se indicato (pagnotta tonda) fissa R0 dalla densità
    R0: 0.07,              // m: raggio (sfera, cilindro) o semispessore (lastra)
    Toven: 230,            // °C aria del forno
    oven: 'statico',
    steamMin: 0,           // minuti di vapore all'inizio
    steamFrac: 0.8,        // frazione molare di vapore durante il vapore
    hydration: 0.65,       // acqua / farina
    density: 400,          // kg/m3 impasto lievitato
    T0: 28,                // °C impasto all'infornata
    PL: 0.55,              // rapporto P/L dell'alveografo di Chopin (tenacità / estensibilità)
    W: 260,                // forza della farina (alveografo, 10^-4 J)
    eta: null,             // se indicato, sostituisce la conversione da P/L
    // lievitazione (se ferment è false si usano density e T0 così come sono)
    ferment: true,
    yeast: 1.0,            // % lievito di birra fresco sulla farina totale (nell'impasto finale)
    Tferm: 26,             // °C puntata (e appretto, se Tproof non è indicata)
    Tproof: null,          // °C appretto (anche temperatura dell'impasto all'infornata)
    bulkH: 1.5,            // h puntata
    folds: 0,              // pieghe durante la puntata
    autoPct: 0,            // % della farina in autolisi
    autoMin: 0,            // min di autolisi
    shaping: 'normale',    // formatura: energica, normale, delicata
    autoFinal: true,       // appretto fino al punto giusto
    finalH: 1,             // h appretto se non automatico
    preferment: 'nessuno', // 'nessuno' | 'biga' | 'poolish'
    prefFrac: 0.3,         // frazione della farina nel prefermento
    prefHyd: 0.45,         // idratazione del prefermento
    prefYeast: 1.0,        // % lievito sulla farina del prefermento
    prefH: 16,             // h maturazione del prefermento
    prefT: 18,             // °C maturazione del prefermento
    coalK: 10,             // 1/h costante di coalescenza delle bolle in lievitazione
    coalOven: 75,          // 1/h coalescenza in forno: tarata sugli alveoli di pane in cassetta (area media 0,07–0,16 mm², Vandenbosch et al. 2026, Zenodo 20120702)
    enzymes: [],           // id della tabella ENZYMES
    acrA: 1.2e9, acrEa: 120e3,           // formazione di acrilammide (indice relativo)
    tEnd: 40 * 60,         // s
    N: 60,                 // celle
    snapEvery: 5,          // s tra un'istantanea e l'altra
    dt: 1,                 // s passo di integrazione (schema implicito)
    vapF: 1,               // fattore di permeabilità al vapore della mollica (pori aperti / tortuosità)
    crustPerm: 0.03,       // permeabilità relativa della crosta secca
    Dw: 8e-10,             // m2/s diffusività dell'acqua liquida
    // cinetiche
    gelK0: 2.8e18, gelEa: 138e3,         // Zanoni, Peri & Bruno 1995, LWT 28:314
    yeastD55: 180, yeastZ: 6,            // s, °C
    co2Rate: 4e-4, co2Tmin: 2, co2Topt: 38, co2Tmax: 52,
    desorb: 0.2,                         // gas extra da CO2 che si libera dalla fase liquida
    brownA: 3.2e6, brownEa: 90e3,        // imbrunimento (Arrhenius)
    brownAw: 0.6,                        // aw sopra cui l'imbrunimento si ferma (Purlis & Salvadori 2009)
    lockMm: 3.0,                         // spessore crosta rigida che blocca l'espansione
    flourMoisture: 0.14,
  };

  // ---- enzimi (effetto alla dose tipica, senza dosaggi) ----------------------
  // Moltiplicatori qualitativi su parametri del modello. Sono stime basate sul meccanismo
  // d'azione di ogni classe, non misure: vanno calibrati su prove di panificazione.
  const ENZYMES = [
    { id: 'amilasiFungina', nome: 'Amilasi fungina', gruppo: 'Correzione farina', esempi: 'Fungamyl 4000 SG',
      azione: "Libera maltosio dall'amido danneggiato: più gas, più spinta in forno, crosta più colorita.",
      kAm: 2.0, coal: 0.9, brown: 1.1 },
    { id: 'amilasiBatterica', nome: 'Amilasi batterica', gruppo: 'Anti-raffermamento', esempi: 'BAN 800 MG',
      azione: 'Termostabile, agisce durante la cottura: mollica più morbida a lungo, ma può diventare gommosa.',
      staleK: 0.6, staleInf: 0.7, gummy: true },
    { id: 'amiloglucosidasi', nome: 'Amiloglucosidasi', gruppo: 'Aspetto', esempi: 'AMG 1100 BG, GoldCrust 3300 BG',
      azione: 'Produce glucosio: crosta più colorita in meno tempo, più zuccheri per i lieviti.',
      sugarGen: 1.2, brown: 1.35, acr: 1.15 },
    { id: 'amilasiMaltogenica', nome: 'Amilasi maltogenica', gruppo: 'Anti-raffermamento', esempi: 'Novamyl G, Novamyl 3D G, Novamyl Rye, Bakezyme Master, Novamyl BestBite',
      azione: "Rallenta la retrogradazione dell'amido: mollica morbida ed elastica per più giorni.",
      staleK: 0.5, staleInf: 0.55 },
    { id: 'xilanasiFungina', nome: 'Xilanasi fungina', gruppo: 'Condizionamento', esempi: 'Veron 191, Bakezyme HS 20.000 BG, Bakezyme real-X, Pentopan mono BG, Bakezyme HSP 6000 BG',
      azione: "Ridistribuisce l'acqua legata agli arabinoxilani: impasto più lavorabile, più spinta, mollica più uniforme.",
      eta: 1.12, coal: 0.85, Emax: 1.03 },
    { id: 'xilanasiBatterica', nome: 'Xilanasi batterica', gruppo: 'Condizionamento', esempi: 'Panzea BG, Veron RL',
      azione: 'Come la fungina, con più tolleranza alla fermentazione.',
      eta: 1.12, coal: 0.85, Emax: 1.06, collapse: 0.6 },
    { id: 'cellulasi', nome: 'Cellulasi', gruppo: 'Condizionamento', esempi: 'Veron CP',
      azione: 'Per farine integrali e di segale: impasto più asciutto e stabile, più volume.',
      eta: 1.08, Emax: 1.04 },
    { id: 'glucosioOssidasi', nome: 'Glucosio ossidasi', gruppo: 'Rinforzo glutine', esempi: 'Veron Oxibake, Bakezyme GoPure',
      azione: 'Ossida il glutine: maglia più forte e meno appiccicosa, più tolleranza alla lievitazione.',
      W: 1.15, PL: 1.12, Emax: 1.06, collapse: 0.6, coal: 0.8 },
    { id: 'transglutaminasi', nome: 'Transglutaminasi', gruppo: 'Rinforzo glutine', esempi: 'Veron TG, Activa TG',
      azione: 'Lega lisina e glutammina: impasto più stabile e più tenace.',
      W: 1.1, PL: 1.25, coal: 0.85 },
    { id: 'acidoAscorbico', nome: 'Acido ascorbico (E300)', gruppo: 'Ossidante, non enzima', esempi: 'acido ascorbico puro o nei miglioranti',
      azione: 'In impastatura diventa deidroascorbico e blocca il glutatione: maglia più forte e tenace, trattiene più gas, più volume e mollica più fine.',
      // W e P/L misurati, coalescenza e collasso tarati su volume e alveoli: Franco et al. 2022 (Foods 11, 1366), farina bianca, 0,01 %
      W: 1.47, PL: 1.36, Emax: 1.08, eta: 1.05, collapse: 0.5, coal: 0.5 },
    { id: 'fosfolipasi', nome: 'Fosfolipasi', gruppo: 'Rinforzo impasto', esempi: 'Veron Hyperbake ST Flex ZL, Lipopan Max BG',
      azione: 'Lipidi polari che stabilizzano i film tra le bolle: meno fusioni, più volume e tolleranza.',
      eta: 1.1, Emax: 1.05, collapse: 0.7, coal: 0.7 },
    { id: 'lipasi', nome: 'Lipasi neutra', gruppo: 'Rinforzo impasto', esempi: 'Lipopan 50 BG',
      azione: 'Mollica più fine e affettabile.',
      coal: 0.85 },
    { id: 'asparaginasi', nome: 'Asparaginasi', gruppo: 'Riduzione acrilammide', esempi: 'Preventase M',
      azione: "Trasforma l'asparagina in acido aspartico: molta meno acrilammide, stesso colore e gusto.",
      acr: 0.25 },
    { id: 'proteasi', nome: 'Proteasi', gruppo: 'Indebolimento glutine', esempi: 'Bakezyme PPU 95.000',
      azione: 'Taglia il glutine: impasto più estensibile, meno tenace.',
      W: 0.8, PL: 0.6, Dadd: 0.1 },
  ];
  function enzymeEffects(list) {
    const e = { kAm: 1, sugarGen: 0, brown: 1, acr: 1, coal: 1, eta: 1, Emax: 1, collapse: 1, W: 1, PL: 1, staleK: 1, staleInf: 1, Dadd: 0, gummy: false };
    for (const id of list || []) {
      const z = ENZYMES.find(x => x.id === id);
      if (!z) continue;
      for (const k of ['kAm', 'brown', 'acr', 'coal', 'eta', 'Emax', 'collapse', 'W', 'PL', 'staleK', 'staleInf']) if (z[k]) e[k] *= z[k];
      if (z.sugarGen) e.sugarGen += z.sugarGen;
      if (z.Dadd) e.Dadd += z.Dadd;
      if (z.gummy) e.gummy = true;
    }
    return e;
  }

  // =====================================================================
  //  LIEVITAZIONE: prefermento (biga / poolish), puntata, formatura, appretto
  // =====================================================================
  //
  // Per kg di farina: lieviti Y [g di lievito fresco equivalente], zuccheri fermentescibili S [g],
  // amido danneggiato accessibile all'amilasi Ad [g], CO2 prodotta [m3 a 25 °C],
  // acidità A [0..1] e proteolisi D [0..1] (indici adimensionali).
  // La CO2 prima satura l'acqua dell'impasto, poi gonfia le bolle. Il volume massimo che la maglia
  // trattiene dipende dalla forza W (alveografo) e dall'idratazione rispetto all'assorbimento.

  const FERM = {
    qRef: 0.075e-3,     // m3 CO2 /(g lievito · h) a 27 °C, idratazione 65 %
    muOpt: 0.368,       // 1/h crescita di S. cerevisiae all'ottimo (Salvadó et al. 2011, media di 10 ceppi)
    Ymax: 30,           // g/kg farina
    S0: 15,             // g/kg farina zuccheri liberi iniziali: 1–2 % (Lesaffre/BakingWeb), 1–3 % (Lesaffre CT 15)
    Ad0: 60,            // g/kg farina amido danneggiato: 5–10 % dei granuli (Lesaffre/BakingWeb), minimo 5 %
    kAm: 0.035,         // 1/h amilasi a 27 °C
    Ks: 2,              // g/kg Monod
    co2PerSugar: 0.27e-3, // m3 CO2 per g di zucchero
    kD: 0.074,          // 1/h a 25 °C: proteolisi
    // acidità (tarata su Tolu et al. 2022, lievito madre liquido di semola, resa 200)
    pH0: 6.5,           // pH dell'impasto appena fatto: semola cruda 6,5 (Tolu et al. 2022)
    QF: 4.6,            // quoziente di fermentazione lattico/acetico dei batteri lattici: 93,3 / 20,3 mmol/kg
                        // (Polo & Gobbetti, in Gobbetti & Rizzello 2024)
    pHmin: 3.5,         // limite del tampone
    Kb: 40,             // mmol di acido per kg di farina che dimezzano la distanza da pHmin
    acid0: 25,          // acidità propria della farina, mmol/kg (TTA circa 1,2 a resa 200)
    yAcY: 1.2,          // mmol di acidi per g di zucchero fermentato dai lieviti
    kLA: 110,           // mmol/(kg farina · h): acidificazione dei batteri lattici al massimo
    muL: 0.55,          // 1/h crescita dei batteri lattici all'ottimo (stima). Con rinfreschi 1:1:1 ogni 5 h a 25 °C
                        // (Tolu et al. 2022) i batteri restano solo se μ(25 °C) ≥ ln 3 / 5 h = 0,22 h⁻¹
    pHstop: 3.4,        // pH a cui i batteri lattici smettono di acidificare (3,4–3,9 dopo 48 h, Bartkiene et al. 2017 in Ceresino et al. 2024)
    air0: 0.06,         // frazione d'aria inglobata dall'impastamento
    keepDegas: 0.3,     // frazione di gas che resta dopo la formatura (normale, stima)
    // pieghe in puntata (stime): ogni piega fa uscire un po' di gas senza spezzare le bolle e
    // organizza la maglia, che trattiene più gas; l'effetto si satura dopo 3–4 pieghe
    foldKeep: 0.85, foldEmax: 0.15, foldN0: 2,
    // autolisi (stime): il glutine si idrata e si organizza senza impastare (W fino a +8 %, quasi
    // pieno in 45–60 min, come il riposo ottimale in letteratura) e l'impasto diventa più estensibile
    // (P/L fino a −15 %, Calvel). Amidi e proteine sono intanto attaccati dagli enzimi della farina
    // con le stesse cinetiche della fermentazione; oltre 90 min la proteolisi indebolisce la maglia.
    autoW: 0.08, autoPL: 0.15, autoT0: 0.33,
    target: 0.75,       // appretto "al punto giusto": 75 % della capacità di espansione
  };
  const clampN = (v, a, b) => Math.max(a, Math.min(b, v));
  const sstepM = (a, b, x) => { const t = clampN((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const q10 = (T, Tref, Q) => Math.pow(Q, (T - Tref) / 10);
  const fq = h => clampN(0.55 + 0.65 * (h - 0.45) / 0.55, 0.5, 1.3);
  // Produzione di gas dei lieviti rispetto a 27 °C. Fino all'ottimo: legge di Arrhenius con
  // Ea = 78,5 kJ/mol (formazione di etanolo, e quindi di CO2 in rapporto 1:1, di S. cerevisiae:
  // Effects of temperature on microbial ethanol production I, TU München); ottimo in impasto a 40 °C
  // (Chiotellis & Campbell 2003). Sopra l'ottimo la produzione cala fino a zero a 50 °C, dove i lieviti
  // muoiono (45–50 °C, Zeelandia/AMF 2023, formazione sul processo di cottura); forma del calo: CTMI.
  const EA_GAS = 78.5e3, T_GAS_OPT = 40, T_GAS_MAX = 50;
  const arrG = T => Math.exp(-EA_GAS / RG * (1 / (T + K0) - 1 / (27 + K0)));
  const fQ = T => T <= T_GAS_OPT ? arrG(T) : arrG(T_GAS_OPT) * ctmi(T, 2, T_GAS_OPT, T_GAS_MAX) / ctmi(T_GAS_OPT, 2, T_GAS_OPT, T_GAS_MAX);

  // generatore pseudo-casuale riproducibile
  function rng(seed) {
    let a = seed >>> 0;
    return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }

  // Capacità di espansione (volume massimo / volume dell'impasto appena impastato)
  function capacity(W, h) {
    const hCap = 0.48 + 0.9 * W / 1000;               // assorbimento tipico della farina
    const over = Math.max(0, h - hCap);
    return { Emax: 1 + 2.0 * Math.pow(W / 250, 0.7) * Math.max(0.55, 1 - 1.5 * over), hCap, over };
  }

  // Un passo delle cinetiche di fermentazione (stato per kg di farina)
  // pH dell'impasto dall'acido prodotto (mmol/kg di farina), con il tampone della farina
  const phOf = Ac => FERM.pHmin + (FERM.pH0 - FERM.pHmin) / (1 + Ac / FERM.Kb);
  // TTA: mL di NaOH 0,1 N per 10 g di impasto, fino a pH 8,5
  const ttaOf = (Ac, h) => (FERM.acid0 + Ac) / (1 + h) / 10;
  // acido lattico e acetico dei batteri lattici, mmol per kg di impasto (farina + acqua)
  const acids = (Lb, h) => ({ lactic: Lb * FERM.QF / (1 + FERM.QF) / (1 + h), acetic: Lb / (1 + FERM.QF) / (1 + h) });
  function fermStep(st, T, h, dt, enz) {
    enz = enz || { kAm: 1, sugarGen: 0 };
    const Sm = st.S / (FERM.Ks + st.S);
    const prod = FERM.qRef * fQ(T) * fq(h) / fq(0.65) * st.Y * Sm * dt;              // m3 CO2
    const mu = FERM.muOpt * ctmi(T, 2.84, 32.27, 45.39) * clampN((h - 0.35) / 0.5, 0.15, 1.2) * Sm;
    st.Y += mu * st.Y * (1 - st.Y / FERM.Ymax) * dt;
    const am = FERM.kAm * enz.kAm * q10(T, 27, 2.2) * st.Ad * dt;
    st.Ad -= am;
    const amg = enz.sugarGen * q10(T, 27, 2.2) * dt;     // glucosio dall'amiloglucosidasi
    const used = prod / FERM.co2PerSugar;
    st.S = Math.max(0, st.S + am + amg - used);
    // acidi: pochi dai lieviti, molti dai batteri lattici (lievito madre)
    let acid = FERM.yAcY * used;
    if (st.L > 0) {
      const pH = phOf(st.Ac), fT = ctmi(T, 4, 32, 42);   // Topt 32 °C L. sanfranciscensis (Brandt et al. 2004); Tmin e Tmax non verificati
      st.L += FERM.muL * fT * clampN((pH - 3.9) / 1.1, 0, 1) * Sm * st.L * (1 - st.L) * dt;
      const la = FERM.kLA * fT * clampN((pH - FERM.pHstop) / (4.6 - FERM.pHstop), 0, 1) * (0.6 + 0.4 * clampN(h, 0, 1.2)) * st.L * Sm * dt;
      st.S = Math.max(0, st.S - la / 11);                // 11 mmol di acido lattico per g di zucchero
      acid += la;
      st.Lb = (st.Lb || 0) + la;                       // acido prodotto dai batteri lattici
    }
    st.Ac += acid;
    st.A = 1 - Math.exp(-st.Ac / 80);                    // indice 0–1 per l'effetto sulla maglia
    st.D += FERM.kD * q10(T, 25, 2.2) * Math.pow(clampN((h - 0.35) / 0.65, 0, 1.2), 2) * (1 - st.D) * dt;
    return prod;
  }

  // ---- popolazione di bolle (Monte Carlo) --------------------------------
  // Ogni elemento rappresenta "w" bolle reali di pari volume. La crescita per diffusione è
  // proporzionale al raggio, meno un termine di Laplace che fa sparire le bolle piccole;
  // la coalescenza dipende dalla frazione di gas, dalla forza della maglia e dall'idratazione.
  function Bubbles(seed, n, Vair) {
    const r = rng(seed);
    const v = [], f = [];
    const gauss = () => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());
    for (let i = 0; i < n; i++) {
      // lognormale: mediana 80 µm, sigma 0,5 (bolle dopo l'impastamento)
      const d = 44.2e-6 * Math.exp(0.5 * gauss());   // mediana 2 × 22,1 µm (Koksel et al. 2016); σ non verificata
      v.push(Math.PI / 6 * d * d * d);
      // apporto locale di CO2: lieviti e zuccheri non sono distribuiti in modo uniforme
      f.push(Math.exp(0.45 * gauss()));
    }
    let sum = v.reduce((a, b) => a + b, 0);
    return { v, f, w: Vair / sum, r, merges: 0 };
  }
  const bTotal = B => B.w * B.v.reduce((a, b) => a + b, 0);
  function bGrow(B, dV, dt) {
    // dV: gas totale da distribuire (m3); termine di Laplace: perdita di volume fissa per bolla
    const kap = 3e-15 * dt;
    const v = B.v, f = B.f;
    let sr = 0;
    for (let i = 0; i < v.length; i++) sr += Math.cbrt(v[i]) * f[i];
    const lam = (dV / B.w + kap * v.length) / sr;
    const out = [], fo = [];
    for (let i = 0; i < v.length; i++) {
      const nv = v[i] + lam * Math.cbrt(v[i]) * f[i] - kap;
      if (nv > 1e-16) { out.push(nv); fo.push(f[i]); }
    }
    B.v = out; B.f = fo;
    B.v.length < 400 && bRefill(B);
  }
  function bScale(B, f) { for (let i = 0; i < B.v.length; i++) B.v[i] *= f; }
  function bRefill(B) { // mantiene il campione abbastanza numeroso
    const n = B.v.length;
    for (let i = 0; i < n; i++) { B.v.push(B.v[i]); B.f.push(B.f[i]); }
    B.w /= 2;
  }
  function bCoalesce(B, rate, dt) {
    // Fusioni attese nel passo: la bolla che si rompe è scelta in proporzione alla sua
    // superficie (più vicine), il partner è una vicina qualsiasi. Così le bolle grandi
    // crescono assorbendo le piccole, con velocità proporzionale alla loro superficie.
    const v = B.v;
    const lam = rate * v.length * dt;
    let k = Math.floor(lam); if (B.r() < lam - k) k++;
    if (!k) return;
    const n = v.length, cum = new Float64Array(n);
    let tot = 0;
    for (let i = 0; i < n; i++) { tot += Math.pow(v[i], 2 / 3); cum[i] = tot; }
    const dead = new Uint8Array(n);
    const vmax = Math.PI / 6 * Math.pow(B.dmax || 0.025, 3);
    for (let m = 0; m < k; m++) {
      let u = B.r() * tot, lo = 0, hi = n - 1;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] < u) lo = mid + 1; else hi = mid; }
      const i = lo, j = Math.floor(B.r() * n);
      if (i === j || dead[i] || dead[j] || v[i] + v[j] > vmax) continue;
      B.f[i] = (v[i] * B.f[i] + v[j] * B.f[j]) / (v[i] + v[j]);
      v[i] += v[j]; dead[j] = 1; B.merges++;
    }
    B.v = v.filter((_, i) => !dead[i]);
    B.f = B.f.filter((_, i) => !dead[i]);
    if (B.v.length < 400) bRefill(B);
  }
  // formatura (stime): gas che resta e bolle grandi spezzate (sopra "at" volte la mediana, in "parts" parti)
  const SHAPING = {
    energica: { keep: 0.15, at: 1.5, parts: 8 },
    normale: { keep: 0.3, at: 2, parts: 8 },
    delicata: { keep: 0.6, at: 4, parts: 2 },
  };
  function bDegas(B, keep, at, parts) {
    at = at || 2; parts = parts || 8;
    // la formatura spezza le bolle grandi (sopra "at" volte la mediana) in "parts" parti e libera gas
    const ds = B.v.map(x => Math.cbrt(6 * x / Math.PI)).sort((a, b) => a - b);
    const dMed = ds[Math.floor(ds.length / 2)];
    const out = [], fo = [];
    B.v.forEach((x, i) => {
      const d = Math.cbrt(6 * x / Math.PI);
      if (d > at * dMed) for (let k = 0; k < parts; k++) { out.push(x / parts); fo.push(B.f[i]); }
      else { out.push(x); fo.push(B.f[i]); }
    });
    // il gas esce da tutte le bolle, che si rimpiccioliscono; il numero di bolle non cala
    // (la sgasatura suddivide le bolle e non toglie nuclei: mollica più fine)
    B.v = out.map(x => x * keep); B.f = fo;
    // campione troppo numeroso: sottocampiona tenendo il peso coerente
    while (B.v.length > 6000) { B.v = B.v.filter((_, i) => i % 2 === 0); B.f = B.f.filter((_, i) => i % 2 === 0); B.w *= 2; }
  }
  // Statistiche: diametri in numero e in volume, istogramma per classi logaritmiche
  function bubbleStats(diam, scale) {
    const d = Array.from(diam, x => x * (scale || 1)).sort((a, b) => a - b);
    const n = d.length;
    const qn = q => d[Math.min(n - 1, Math.floor(q * n))];
    let vt = 0; const vol = d.map(x => { const v = x * x * x; vt += v; return v; });
    const qv = q => { let acc = 0; for (let i = 0; i < n; i++) { acc += vol[i]; if (acc >= q * vt) return d[i]; } return d[n - 1]; };
    const edges = []; for (let k = 0; k <= 16; k++) edges.push(0.05e-3 * Math.pow(2, k / 2));
    const hist = new Array(16).fill(0);
    for (let i = 0; i < n; i++) { const k = Math.floor(2 * Math.log2(d[i] / 0.05e-3)); hist[clampN(k, 0, 15)] += vol[i] / vt; }
    return { d10: qn(0.1), d50: qn(0.5), d90: qn(0.9), dv50: qv(0.5), dv90: qv(0.9), span: (qv(0.9) - qv(0.1)) / qv(0.5), edges, hist };
  }

  function ferment(p) {
    const out = { warnings: [] };
    const enz = enzymeEffects(p.enzymes);
    out.enz = enz;
    const X0 = (p.hydration + p.flourMoisture) / (1 - p.flourMoisture);
    const rhoMat = (1 + X0) / (1 / RHO_S + X0 / RHO_W);
    const rhoUnp = rhoMat * (1 - FERM.air0);
    const Md = 1 + p.hydration + 0.02;               // kg impasto per kg farina
    const Vd0 = Md / rhoUnp, Vair = FERM.air0 * Vd0, Vmat = Vd0 - Vair;
    const dt = 1 / 30;                               // h (2 minuti)

    // ---- prefermento
    const pf = p.preferment === 'nessuno' ? 0 : clampN(p.prefFrac, 0, 1);
    const madre = p.preferment === 'madre';
    const pre = { Y: p.prefYeast * 10, S: FERM.S0, Ad: FERM.Ad0, A: 0, D: 0, Ac: 0, L: 0, Lb: 0 };
    if (madre) {
      // lievito madre a regime: rinfreschi 1:1:1 (madre, farina, acqua) ripetuti alle stesse condizioni
      let Ac = 150, L = 1, Lb = 150;
      for (let c = 0; c < 8; c++) {
        const s = { Y: 0, S: FERM.S0, Ad: FERM.Ad0, A: 0, D: 0, Ac: Ac / 3, L: L / 3, Lb: Lb / 3 };
        for (let t = 0; t < p.prefH - 1e-9; t += dt) fermStep(s, p.prefT, p.prefHyd, dt, enz);
        Ac = s.Ac; L = s.L; Lb = s.Lb;
      }
      pre.Ac = Ac / 3; pre.L = L / 3; pre.Lb = Lb / 3;
      out.madreStart = { pH: phOf(Ac), TTA: ttaOf(Ac, p.prefHyd), ...acids(Lb, p.prefHyd) };
    }
    if (pf > 0) {
      for (let t = 0; t < p.prefH - 1e-9; t += dt) fermStep(pre, p.prefT, p.prefHyd, dt, enz);
      out.pref = { Y: pre.Y, S: pre.S, A: pre.A, D: pre.D, growth: pre.Y / Math.max(1e-9, p.prefYeast * 10),
        Ac: pre.Ac, pH: phOf(pre.Ac), TTA: ttaOf(pre.Ac, p.prefHyd) };
      if (pre.S < 3) out.warnings.push('Il prefermento ha esaurito gli zuccheri: è troppo maturo.');
    }

    // ---- autolisi: farina e acqua senza lievito, per una parte della farina dell'impasto finale
    const aF = clampN((p.autoPct || 0) / 100, 0, 1) * (1 - pf), aH = Math.max(0, p.autoMin || 0) / 60;
    const au = { Y: 0, S: FERM.S0, Ad: FERM.Ad0, A: 0, D: 0, Ac: 0, L: 0, Lb: 0 };
    if (aF > 0 && aH > 0) for (let t = 0; t < aH - 1e-9; t += dt) fermStep(au, p.Tferm, p.hydration, dt, enz);
    const aDev = aF * (1 - Math.exp(-aH / FERM.autoT0));
    out.autolysis = aF > 0 && aH > 0 ? { frac: aF, h: aH, D: au.D, dS: au.S - FERM.S0, Wgain: FERM.autoW * aDev, PLgain: -FERM.autoPL * aDev } : null;

    // ---- impasto finale
    const st = {
      Y: pf * pre.Y + p.yeast * 10, S: pf * pre.S + aF * au.S + (1 - pf - aF) * FERM.S0, Ad: pf * pre.Ad + aF * au.Ad + (1 - pf - aF) * FERM.Ad0,
      A: 0, D: pf * pre.D + aF * au.D + enz.Dadd,
      Ac: pf * pre.Ac, Lb: pf * pre.Lb, L: pf * pre.L * (1 + p.prefHyd) / (1 + p.hydration),
    };
    st.A = 1 - Math.exp(-st.Ac / 80);
    if (pf * p.prefHyd > p.hydration + 1e-9) out.warnings.push("L'acqua del prefermento supera quella totale dell'impasto.");
    const Wf = () => p.W * enz.W * (1 + FERM.autoW * aDev) * (1 + 0.2 * st.A - 0.6 * st.D);
    const PLf = () => Math.max(0.15, p.PL * enz.PL * (1 - FERM.autoPL * aDev) * (1 + 0.3 * st.A - 1.0 * st.D));
    const B = Bubbles(12345, 3000, Vair);
    let Cd = 0, Cg = 0, escaped = 0, E = 1, overflow = false;
    let T = p.Tferm;          // puntata; l'appretto può avere una sua temperatura
    const Tproof = p.Tproof != null ? p.Tproof : p.Tferm;
    const Csol = () => 0.76e-3 * (p.hydration + 0.14) * Math.exp(-0.025 * (T - 25));
    const gasVol = () => Cg * (T + K0) / 298;
    const tl = [];   // linea del tempo
    let phase = 'puntata', t = 0, tShape = p.bulkH, tEnd = null, autoT = null;
    const maxFinal = 48;
    let folds = 0;   // pieghe già fatte
    const nFolds = Math.max(0, Math.round(p.folds || 0));
    const cap = () => { const c = capacity(Wf(), p.hydration); c.Emax = 1 + (c.Emax - 1) * enz.Emax * (1 + FERM.foldEmax * (1 - Math.exp(-folds / FERM.foldN0))); return c; };
    const step = () => {
      const prod = fermStep(st, T, p.hydration, dt, enz);
      // CO2: prima si scioglie, poi gonfia le bolle
      let dG = prod;
      if (Cd < Csol()) { const s = Math.min(Csol() - Cd, dG); Cd += s; dG -= s; }
      Cg += dG;
      const { Emax } = cap();
      let Epot = (Vd0 + gasVol()) / Vd0;
      if (Epot > Emax) {
        // la maglia non trattiene oltre: il gas in eccesso sfugge e la struttura cede
        const Ecol = Emax * (1 - 0.25 * enz.collapse * (1 - Math.exp(-escaped / (0.5 * Vd0))));
        const Gtarget = (Ecol - 1) * Vd0 * 298 / (T + K0);
        escaped += Math.max(0, Cg - Gtarget);
        Cg = Math.min(Cg, Gtarget);
        overflow = true;
        Epot = (Vd0 + gasVol()) / Vd0;
      }
      // bolle: il gas aggiunto (o perso) si distribuisce sulla popolazione
      const Vb = bTotal(B), Vtarget = Vair + gasVol();
      if (Vtarget > Vb) bGrow(B, Vtarget - Vb, dt); else bScale(B, Vtarget / Vb);
      E = Epot;
      const phi = (Vair + gasVol()) / (Vd0 + gasVol());
      const fphi = phi > 0.5 ? ((phi - 0.5) / 0.5) ** 2 : 0;
      const g = Math.pow(250 / Wf(), 1.5) * Math.exp(3 * (p.hydration - 0.65)) * (1 + 2 * st.D) * q10(T, 25, 1.5);
      out.coalG = g;
      bCoalesce(B, p.coalK * enz.coal * fphi * g, dt);
      t += dt;
    };
    const record = () => {
      const { Emax } = cap();
      tl.push({ t, E, Emax, pr: (E - 1) / (Emax - 1), phase, S: st.S, Y: st.Y, pH: phOf(st.Ac), TTA: ttaOf(st.Ac, p.hydration) });
    };
    record();
    const foldAt = []; for (let k = 1; k <= nFolds; k++) foldAt.push(tShape * k / (nFolds + 1));
    while (t < tShape - 1e-9) {
      step(); if (Math.round(t / dt) % 5 === 0) record();
      if (folds < nFolds && t >= foldAt[folds] - 1e-9) {
        // piega: esce parte del gas, le bolle si accorciano ma non si spezzano
        const before = Vair + gasVol(); Cg *= FERM.foldKeep;
        bScale(B, (Vair + gasVol()) / before); folds++;
        E = (Vd0 + gasVol()) / Vd0; record();
      }
    }
    // formatura: sgasatura
    const Ebulk = E;
    if (overflow) out.warnings.push('La puntata è troppo lunga: l\'impasto supera il massimo che la maglia trattiene prima della formatura e perde forza.');
    else if (p.autoFinal && p.bulkH > 0 && !nFolds && (Ebulk - 1) / (cap().Emax - 1) < 0.15) out.warnings.push('Puntata molto breve: il gas prodotto si è appena sciolto nell\'impasto, quasi tutta la lievitazione avviene in appretto.');
    const sh = SHAPING[p.shaping] || SHAPING.normale;
    Cg *= sh.keep; escaped = 0;
    bDegas(B, (Vair + gasVol()) / (Vair + gasVol() / sh.keep), sh.at, sh.parts);
    E = (Vd0 + gasVol()) / Vd0;
    phase = 'appretto';
    T = Tproof;
    record();
    const tFinalStart = t;
    const target = FERM.target;
    const finalH = p.autoFinal ? maxFinal : p.finalH;
    while (t < tFinalStart + finalH - 1e-9) {
      step();
      if (Math.round(t / dt) % 5 === 0) record();
      const pr = (E - 1) / (cap().Emax - 1);
      if (autoT === null && pr >= target) { autoT = t - tFinalStart; if (p.autoFinal) break; }
    }
    record();
    if (p.autoFinal && autoT === null) out.warnings.push("L'impasto non raggiunge il punto giusto in 48 ore: troppo poco lievito o temperatura troppo bassa.");
    const { Emax, hCap, over } = cap();
    out.coalBase = Math.pow(250 / Wf(), 1.5) * Math.exp(3 * (p.hydration - 0.65)) * (1 + 2 * st.D) * enz.coal;
    if (over > 0) out.warnings.push(`Idratazione oltre l'assorbimento della farina (circa ${Math.round(hCap * 100)} % con W ${Math.round(p.W)}): l'impasto trattiene meno gas.`);
    const pr = (E - 1) / (Emax - 1);
    const reserve = overflow ? -Math.min(0.5, 0.5 * escaped / (0.5 * Vd0) + 0.1) : 1 - pr;
    const resF = clampN((0.35 + 0.65 * reserve) / (0.35 + 0.65 * (1 - target)), 0.2, 1.8);
    const W = Wf(), PL = PLf();
    const Vgas = Vair + gasVol();
    const Sm = st.S / (FERM.Ks + st.S);
    Object.assign(out, {
      timeline: tl, Ebulk, E, Emax, pr, overflow, hCap,
      density: Md / (Vd0 * E),
      Weff: W, PLeff: PL, A: st.A, D: st.D, Y: st.Y, S: st.S,
      Ac: st.Ac, pH: phOf(st.Ac), TTA: ttaOf(st.Ac, p.hydration), lab: st.L, ...acids(st.Lb || 0, p.hydration),
      finalH: t - tFinalStart, autoT, totalH: t,
      eta: clampN(etaFromPL(PL) * Math.pow(W / 250, 0.3) * resF * enz.eta, 0.05, 0.85),
      // produzione relativa di CO2 in forno all'ottimo (1/s), rispetto al gas presente
      co2Rate: FERM.qRef * fQ(38) * fq(p.hydration) / fq(0.65) * st.Y * Sm / Vgas / 3600,
      // CO2 sciolta nell'acqua dell'impasto, rispetto al gas nelle bolle: in forno si libera (legge di Henry)
      dissolvedRel: Cd / Vgas,
      sugarF: (0.5 + st.S / (st.S + 8)) / (0.5 + 15 / 23) * enz.brown,
      bubbles: Float64Array.from(B.v, x => Math.cbrt(6 * x / Math.PI)),
      B,
      merges: B.merges,
    });
    out.status = overflow ? 'sovralievitato' : pr < 0.55 ? 'sottolievitato' : pr > 0.9 ? 'al limite' : 'al punto giusto';
    return out;
  }

  const GEOM = { sfera: 2, cilindro: 1, lastra: 0 };
  const ACR_REF = 0.0087; // tarato sulla pagnotta di riferimento (230 °C, 40 min, 6 cm)

  function simulate(opts) {
    const p = Object.assign({}, DEFAULTS, opts || {});
    let fer = null;
    if (p.ferment) {
      fer = (opts && opts._fer) || ferment(p);
      p.density = fer.density;
      p.T0 = p.Tproof != null ? p.Tproof : p.Tferm;
      if (opts.eta == null) p.eta = fer.eta;
      p.co2Rate = fer.co2Rate;
      p.brownA = p.brownA * fer.sugarF;
    }
    // pagnotta tonda di peso dato: il raggio segue la densità raggiunta in lievitazione
    if (p.mass && p.shape === 'sfera') p.R0 = Math.cbrt(3 * p.mass / (4 * Math.PI * p.density));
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
      L = new Float64Array(N), isSet = new Uint8Array(N), acr = new Float64Array(N);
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
        const prod = p.co2Rate * fQ(Tc) / fQ(38) * yv[i];   // stessa curva della lievitazione
        nG[i] += prod * dt;
        yv[i] *= Math.exp(-Math.LN10 / D * dt);
        // imbrunimento
        const a = aw(X[i]);
        // l'imbrunimento parte sopra 110–120 °C (destrine gialle, Zeelandia/AMF 2023; T > 120 °C,
        // Purlis & Salvadori 2009) e con aw sotto 0,6 (Purlis & Salvadori 2009)
        const fa = 1 / (1 + Math.exp((a - p.brownAw) / 0.04)) * sstepM(110, 120, Tc);
        const kb = p.brownA * Math.exp(-p.brownEa / (RG * Tk)) * fa;
        L[i] = LINF + (L[i] - LINF) * Math.exp(-kb * dt);
        acr[i] += p.acrA * Math.exp(-p.acrEa / (RG * Tk)) * fa * dt;
        if (gel[i] > 0.6) isSet[i] = 1;
      }

      // ---- espansione (oven spring)
      if (!locked) {
        let changed = false;
        for (let i = 0; i < N; i++) {
          if (isSet[i]) continue;
          const Tk = T[i], Tc = Tk - K0;
          // CO2 che lascia l'acqua scaldandosi: solubilità ∝ exp(−0,025 ΔT) (legge di Henry)
          const des = (fer ? fer.dissolvedRel : p.desorb) * (1 - Math.exp(-0.025 * Math.max(0, Tc - p.T0)));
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

    // ---- acrilammide: indice relativo (100 = pagnotta di riferimento senza enzimi)
    let acrTot = 0;
    for (let i = 0; i < N; i++) acrTot += mD[i] * acr[i];
    let acrIndex = 100 * acrTot / dry / ACR_REF;
    if (fer) acrIndex *= fer.enz.acr * (0.5 + fer.S / (fer.S + 8)) / (0.5 + 15 / 23);

    // ---- bolle: espansione in forno e rottura dei film (coalescenza durante l'espansione)
    let bub = null;
    if (fer) {
      let gv = 0, vv = 0;
      for (let i = 0; i < N; i++) if (X[i] > 0.25) { gv += V[i] * last.gas[i]; vv += V[i]; }
      const Gc = vv ? gv / vv : 1;
      const B = { v: fer.B.v.slice(), f: fer.B.f.slice(), w: fer.B.w, r: rng(777), merges: 0 };
      bScale(B, Gc);
      const phi = last.porosity;
      const fphi = phi > 0.5 ? ((phi - 0.5) / 0.5) ** 2 : 0;
      const window = (lockTime !== null ? lockTime : p.tEnd) / 3600;
      const steps = 20;
      for (let k = 0; k < steps; k++) bCoalesce(B, p.coalOven * fphi * fer.coalBase, window / steps);
      const diam = Float64Array.from(B.v, x => Math.cbrt(6 * x / Math.PI));
      bub = { diam, Gc, entry: bubbleStats(fer.bubbles), stats: bubbleStats(diam), mergesOven: B.merges };
    }

    // ---- raffermamento nei giorni dopo la cottura (Avrami, n = 1, 20 °C)
    const enzE = fer ? fer.enz : enzymeEffects([]);
    const moist = last.moistCoreWb;
    const kSt = 0.3 * enzE.staleK * Math.pow(44 / Math.max(30, moist), 1.5);
    const Finf = 1 + 2 * enzE.staleInf;
    const days = [], firm = [];
    for (let d = 0; d <= 7.0001; d += 0.25) { days.push(d); firm.push(1 + (Finf - 1) * (1 - Math.exp(-kSt * d))); }
    const doubleDays = Finf > 2 ? -Math.log(1 - 1 / (Finf - 1)) / kSt : null;

    return {
      params: p,
      shape: p.shape,
      N,
      eta,
      bubble0: d0,
      fer,
      bub,
      staling: { days, firm, doubleDays, gummy: enzE.gummy },
      snaps,
      summary: {
        coreDoneTime,
        lockTime,
        weightLoss: last.weightLoss,
        volRatio: last.volRatio,
        crustMm: last.crustMm,
        Lsurf: last.Lsurf,
        Tcore: last.Tcore,
        alveoloMm: bub ? bub.stats.dv50 * 1000 : last.alveoloMm,
        porosity: last.porosity,
        acrIndex,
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

  return { phOf, ttaOf, FERM, simulate, ferment, bubbleStats, capacity, ENZYMES, enzymeEffects, DEFAULTS, OVENS, etaFromPL, bubble0, aw, xEq, psat, crustLab, lab2rgb, L0, LINF };
});
