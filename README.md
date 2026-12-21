# Fisica-cottura

Simulatore fisico della cottura del pane al forno, generato interamente da codice: modello numerico, forno, pane, alveoli della mollica e grafici. Non usa immagini né librerie esterne.

## Avvio

Apri `simulatore/index.html` nel browser, oppure servi la cartella:

```bash
cd simulatore && python3 -m http.server 8000
```

Poi visita http://localhost:8000. Per i test del modello (Node 18 o successivo):

```bash
cd simulatore && node --test test/model.test.js
```

## Struttura

| File | Contenuto |
|---|---|
| `simulatore/model.js` | Modello fisico e solutore numerico (funziona nel browser e in Node) |
| `simulatore/render.js` | Rendering procedurale di forno, pane e sezione su canvas |
| `simulatore/app.js` | Interfaccia: controlli, riproduzione, grafici SVG, tabella |
| `simulatore/index.html` | Pagina e spiegazione del modello |
| `simulatore/test/model.test.js` | Test di plausibilità fisica e di bilancio di massa |

## Il modello

Il pane è un mezzo poroso igroscopico in 1D con simmetria piana (focaccia), cilindrica (filone) o sferica (pagnotta). La griglia è lagrangiana: 60 volumi finiti a massa secca costante, che si dilatano con l'oven spring. Temperatura `T` e umidità `X` (base secca) sono risolte insieme con uno schema implicito linearizzato, con un sistema block-tridiagonale 2×2 e un passo di 1 s.

- **Calore**: conduzione con conducibilità di Maxwell-Eucken, più evaporazione-condensazione. Il vapore diffonde nei pori trasportando calore latente (Thorvaldsson & Janestad 1999; Zhang & Datta 2006).
- **Acqua**: diffusione del vapore e del liquido; isoterma GAB per `aw(X)`.
- **Fronte di evaporazione**: la temperatura non supera l'ebollizione locale `p_sat(T)·aw = P`. L'eccesso di calore vaporizza l'acqua, come nel problema a frontiera mobile di Purlis & Salvadori (2009).
- **Crosta**: lo strato secco è compatto e poco permeabile al vapore (Vanin et al. 2009). Il suo spessore è la zona con umidità sotto il 13 % b.u.
- **Superficie**: convezione, irraggiamento dalle pareti ed evaporazione o condensazione (analogia di Chilton-Colburn). Il vapore in camera fa condensare acqua sull'impasto freddo.
- **Cinetiche**:
  - gelatinizzazione dell'amido di primo ordine, con `k0 = 2,8·10¹⁸ s⁻¹` ed `Ea = 138 kJ/mol` (Zanoni et al. 1993);
  - morte dei lieviti con valore D/z;
  - produzione di CO₂ con il modello a temperature cardinali (Rosso et al. 1993);
  - imbrunimento L* di primo ordine con legge di Arrhenius, frenato ad `aw` alta (Zanoni et al. 1995; Purlis & Salvadori 2009).
- **Espansione**: legge dei gas su CO₂ e vapore. Ogni strato si ferma quando l'amido gelatinizza; tutto il pane si ferma quando una crosta rigida di 3 mm lo blocca. La frazione della spinta dei gas che diventa volume si ricava dal rapporto **P/L** dell'alveografo con una relazione empirica (`etaFromPL`). Cresce quando P/L scende, fino a circa 0,3; sotto, la maglia è debole e trattiene meno gas.
- **Alveoli**: il diametro medio parte dal valore dopo la lievitazione (`bubble0`) e cresce con la radice cubica dell'espansione del gas calcolata in ogni strato. Il valore di partenza dipende dal gas portato dalla lievitazione (densità) e, con un fattore empirico, dall'idratazione.

Con i valori predefiniti, una pagnotta di 6 cm di raggio a 230 °C arriva a 96 °C al cuore in circa 30 minuti. Perde circa il 9–10 % del peso e cresce del 25–30 %. La soluzione è convergente rispetto al passo temporale e al numero di celle.

**Limiti.** Il modello è 1D: non distingue la base appoggiata alla pietra dalla calotta. Non calcola la pressione del gas nei pori. I parametri dell'imbrunimento, dell'espansione e della permeabilità al vapore sono calibrati su valori tipici, non misurati su un impasto specifico.

## Fonti

- Mondal & Datta (2008), *Bread baking – A review*, J. Food Eng. 86. https://www.sciencedirect.com/science/article/pii/S0260877407005869
- Purlis (2011), *Bread baking: technological considerations based on process modelling and simulation*, J. Food Eng. 103. https://www.sciencedirect.com/science/article/pii/S0260877410004899
- Vanin, Lucas & Trystram (2009), *Crust formation and its role during bread baking*, Trends Food Sci. Technol. 20. https://www.sciencedirect.com/science/article/pii/S0924224409001307
- https://pubmed.ncbi.nlm.nih.gov/37010110/
- https://www.sciencedirect.com/science/article/pii/S0733521010000809
- Purlis & Salvadori (2009), *Bread baking as a moving boundary problem*, J. Food Eng. 91; *Modelling the browning of bread during baking*, Food Res. Int. 42.
- Zhang & Datta (2006), *Mathematical modeling of bread baking process*, J. Food Eng. 75.
- Zanoni, Peri & Pierucci (1993), J. Food Eng. 19; Zanoni, Peri & Bruno (1995), LWT 28.
- Thorvaldsson & Janestad (1999), J. Food Eng. 40; Broyart et al. (1998), J. Food Eng. 35; Rosso et al. (1993), J. Theor. Biol. 162.

Gli abbinamenti fra i link ScienceDirect e i titoli sono dedotti dagli identificativi, perché le pagine non erano raggiungibili da questo ambiente.
