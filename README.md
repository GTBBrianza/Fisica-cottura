# Fisica-cottura

Simulatore fisico della cottura del pane al forno, generato interamente da codice: modello numerico, forno, pane, alveoli della mollica e grafici. Non usa immagini, caratteri scaricati né librerie esterne: tutto è disegnato dal codice con i caratteri di sistema.

## Avvio

Apri `simulatore/index.html` nel browser, oppure servi la cartella:

```bash
cd simulatore && python3 -m http.server 8000
```

Poi visita http://localhost:8000. Per i test del modello (Node 18 o successivo):

```bash
cd simulatore && node --test test/model.test.js
```

`index.html` contiene tutto il codice in un solo file: alcune anteprime, come quella dei file nell'app di Claude, bloccano gli script caricati da file separati. Si modificano `sorgente.html`, `model.js`, `render.js` e `app.js`, poi si rigenera la pagina:

```bash
cd simulatore && python3 unico.py
```

## Struttura

| File | Contenuto |
|---|---|
| `simulatore/model.js` | Modello fisico e solutore numerico (funziona nel browser e in Node) |
| `simulatore/render.js` | Rendering procedurale di forno, pane e sezione su canvas |
| `simulatore/app.js` | Interfaccia: controlli, riproduzione, grafici SVG, tabella |
| `simulatore/sorgente.html` | Pagina e spiegazione del modello, con gli script come file separati |
| `simulatore/index.html` | La pagina completa in un solo file, generata da `unico.py` |
| `simulatore/unico.py` | Rigenera `index.html` da `sorgente.html` e dai file `.js` |
| `simulatore/test/model.test.js` | Test di plausibilità fisica e di bilancio di massa |

## Il modello

Il pane è un mezzo poroso igroscopico in 1D con simmetria sferica (pagnotta tonda; il modello supporta anche filone e lastra, non esposti nella pagina). La griglia è lagrangiana: 60 volumi finiti a massa secca costante, che si dilatano con l'oven spring. Temperatura `T` e umidità `X` (base secca) sono risolte insieme con uno schema implicito linearizzato, con un sistema block-tridiagonale 2×2 e un passo di 1 s.

- **Calore**: conduzione con conducibilità di Maxwell-Eucken, più evaporazione-condensazione. Il vapore diffonde nei pori trasportando calore latente (Thorvaldsson & Janestad 1999; Zhang & Datta 2006).
- **Acqua**: diffusione del vapore e del liquido; isoterma GAB per `aw(X)`.
- **Fronte di evaporazione**: la temperatura non supera l'ebollizione locale `p_sat(T)·aw = P`. L'eccesso di calore vaporizza l'acqua, come nel problema a frontiera mobile di Purlis & Salvadori (2009).
- **Crosta**: lo strato secco è compatto e poco permeabile al vapore (Vanin et al. 2009). Il suo spessore è la zona con umidità sotto il 13 % b.u.
- **Superficie**: convezione, irraggiamento dalle pareti ed evaporazione o condensazione (analogia di Chilton-Colburn). Il vapore in camera fa condensare acqua sull'impasto freddo.
- **Cinetiche**:
  - gelatinizzazione dell'amido di primo ordine, con `k0 = 2,8·10¹⁸ s⁻¹` ed `Ea = 138 kJ/mol` (Zanoni, Peri & Bruno 1995);
  - morte dei lieviti con valore D/z;
  - produzione di CO₂ con il modello a temperature cardinali (Rosso et al. 1993);
  - imbrunimento L* di primo ordine con legge di Arrhenius, frenato ad `aw` alta (Zanoni et al. 1995; Purlis & Salvadori 2009).
- **Espansione**: legge dei gas su CO₂ e vapore. Ogni strato si ferma quando l'amido gelatinizza; tutto il pane si ferma quando una crosta rigida di 3 mm lo blocca. La frazione della spinta dei gas che diventa volume si ricava dal rapporto **P/L** dell'alveografo con una relazione empirica (`etaFromPL`). Cresce quando P/L scende, fino a circa 0,3; sotto, la maglia è debole e trattiene meno gas.
  La spinta dipende anche dalla forza **W** e dalla riserva di espansione rimasta dopo la lievitazione.

### Lievitazione e prefermenti (`ferment`)

Simulata a passi di 2 minuti prima dell'infornata. I lieviti consumano gli zuccheri liberi e quelli liberati dall'amilasi; la CO₂ prima si scioglie nell'acqua, poi gonfia le bolle. La velocità dipende da lievito, temperatura (temperature cardinali) e idratazione. Il volume massimo che la maglia trattiene dipende da W e dall'idratazione, con un calo oltre l'assorbimento della farina; oltre il massimo il gas sfugge e l'impasto cede. Alla formatura si perde il 70 % del gas. L'appretto può essere calcolato (si inforna al 75 % della capacità).

Biga e poolish maturano a parte, con lievito, acqua, tempo e temperatura propri. Portano lieviti moltiplicati, zuccheri residui, acidità (maglia un po' più tenace) e proteolisi (più estensibile): W e P/L effettivi cambiano di conseguenza.

### Da dove vengono i numeri

La pagina ha una sezione "Da dove vengono i numeri" che divide le costanti tra quelle con una fonte e le stime non verificate.

### pH e TTA

L'acido prodotto (mmol per kg di farina) viene dai lieviti (poco) e dai batteri lattici del lievito madre (molto). Il pH segue il tampone della farina, `pH = 3,5 + (pH0 − 3,5)/(1 + a/40)`; la TTA è in mL di NaOH 0,1 N per 10 g di impasto fino a pH 8,5. Il lievito madre è rinfrescato 1:1:1 alle condizioni scelte fino a regime. Costanti tarate su Tolu et al. 2022 (lievito madre liquido di semola, resa 200: pH 4,0–4,7, TTA 5,5–9).

### Alveoli: popolazione di bolle

Il modello segue 3000 bolle (Monte Carlo), partendo da una log-normale di nuclei d'aria (mediana 44 µm, Koksel et al. 2016). Il gas va alle bolle in proporzione al raggio e all'apporto locale di CO₂, meno la sovrapressione di Laplace. Le bolle si fondono quando la frazione di gas supera il 50 %: più spesso con molta acqua, proteolisi e farina debole, e le bolle grandi, con più superficie, si fondono di più. Ne nasce una distribuzione con una coda di alveoli grandi. La formatura spezza le bolle più grosse; in forno le bolle si espandono come il gas della mollica e si fondono ancora fino al blocco della crosta. Il simulatore riporta D10/D50/D90 in numero e Dv50/Dv90 in volume. La sezione disegnata usa il principio di Delesse (frazione di area = frazione di volume) e il diametro apparente delle sfere tagliate a caso.

### Enzimi, acrilammide, raffermamento

Gli enzimi e l'acido ascorbico (amilasi fungina, batterica, amiloglucosidasi, maltogenica, xilanasi, cellulasi, glucosio ossidasi, transglutaminasi, fosfolipasi, lipasi, asparaginasi, proteasi) agiscono come moltiplicatori sui meccanismi del modello, a dose tipica e senza dosaggi. L'acrilammide è un indice relativo (100 = pagnotta di riferimento) con cinetica di Arrhenius nella crosta; il raffermamento segue una legge di Avrami a 20 °C. Questi effetti sono stime basate sul meccanismo, da tarare con prove.

Con i valori predefiniti, una pagnotta di 6 cm di raggio a 230 °C arriva a 96 °C al cuore in circa 30 minuti. Perde circa il 9–10 % del peso e cresce del 25–30 %. La soluzione è convergente rispetto al passo temporale e al numero di celle.

**Limiti.** Lievitazione, fusione delle bolle, enzimi e raffermamento usano costanti stimate, non misurate. Il modello è 1D: non distingue la base appoggiata alla pietra dalla calotta. Non calcola la pressione del gas nei pori. I parametri dell'imbrunimento, dell'espansione e della permeabilità al vapore sono calibrati su valori tipici, non misurati su un impasto specifico.

## Fonti

- Mondal & Datta (2008), *Bread baking – A review*, J. Food Eng. 86. https://www.sciencedirect.com/science/article/pii/S0260877407005869
- Purlis (2011), *Bread baking: technological considerations based on process modelling and simulation*, J. Food Eng. 103. https://www.sciencedirect.com/science/article/pii/S0260877410004899
- Vanin, Lucas & Trystram (2009), *Crust formation and its role during bread baking*, Trends Food Sci. Technol. 20. https://www.sciencedirect.com/science/article/pii/S0924224409001307
- https://pubmed.ncbi.nlm.nih.gov/37010110/
- https://www.sciencedirect.com/science/article/pii/S0733521010000809
- Purlis & Salvadori (2009), *Bread baking as a moving boundary problem*, J. Food Eng. 91; *Modelling the browning of bread during baking*, Food Res. Int. 42.
- Zhang & Datta (2006), *Mathematical modeling of bread baking process*, J. Food Eng. 75.
- Zanoni, Peri & Pierucci (1993), J. Food Eng. 19; Zanoni, Peri & Bruno (1995), LWT 28 (gelatinizzazione 314–318, imbrunimento 604–609).
- Choi & Okos (1986), proprietà termiche degli alimenti; Salvadó et al. (2011), AEM 77; Koksel et al. (2016), Food Res. Int. 80; Gänzle et al. (1998), AEM 64; Brandt et al. (2004), Eur. Food Res. Technol. 218.
- Tolu et al. (2022), *Dynamics of microbiota in three backslopped liquid sourdoughs…*, Fermentation 8, 571. https://www.mdpi.com/2311-5637/8/10/571
- Chiotellis & Campbell (2003), *Proving of bread dough I e II*, Food Bioprod. Process. 81; Shah et al. (1998), Food Bioprod. Process. 76.
- van Vliet (2008), J. Cereal Sci. 48; Goesaert et al. (2005), Trends Food Sci. Technol. 16.
- Thorvaldsson & Janestad (1999), J. Food Eng. 40; Broyart et al. (1998), J. Food Eng. 35; Rosso et al. (1993), J. Theor. Biol. 162.

Gli abbinamenti fra i link ScienceDirect e i titoli sono dedotti dagli identificativi, perché le pagine non erano raggiungibili da questo ambiente.
