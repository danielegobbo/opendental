# Confronto delle tre proposte su codice e interfaccia

**Data:** 12 novembre 2026 · **Autore:** Claude (coordinatore)

| Proposta | Autore | File | Dimensione |
|---|---|---|---|
| A | opencode (`deepseek-flash`) | [opencode.md](opencode.md) | 15 proposte, ~550 righe |
| B | Codex | [codex.md](codex.md) | 11 proposte, ~170 righe dense |
| C | Claude, scritta prima di leggere A e B | [coordinatore.md](coordinatore.md) | 8 proposte, ~200 righe |

Le tre analisi sono state fatte in parallelo e senza leggersi a vicenda. Delle affermazioni più
importanti di A e B ho controllato il codice citato: **tutte quelle verificate sono corrette**
(elenco in fondo).

---

## 1. In sintesi

- **Su cosa non fare sono d'accordo tutti e tre**: nessuna migrazione in blocco
  dell'interfaccia, niente riorganizzazione dei file enormi, niente campagne di massa su `catch`,
  `MessageBox` o `DoEvents`, nessuna modifica a mano del CRUD generato. È il segnale più solido:
  il vincolo upstream domina ogni scelta.
- **Su cosa fare si completano più che sovrapporsi.** Ognuno ha trovato difetti concreti che gli
  altri due non hanno visto:
  - **B (Codex)** ha trovato i difetti di **concorrenza**: corse nella ricerca asincrona, nel
    registro delle query annullabili e nella cache.
  - **A (opencode)** ha trovato i difetti di **dati e ciclo di vita**: date interpretate con la
    cultura locale, l'app che si chiude per qualsiasi errore, dati del paziente inviati a Open
    Dental negli USA.
  - **C (io)** ho trovato un **bug SQL concreto** in un report.
- **Qualità.** B è la più rigorosa: ogni affermazione è circoscritta e ha criteri di accettazione.
  A è la più ampia, con più misure, ma alcuni conteggi sono ambigui (es. "2.081 classi Form").
  C è la più corta e ha mancato i difetti del livello DB che A e B hanno trovato entrambi.

## 2. Chi ha trovato cosa

✅ = proposto, ✔️ = verificato da me nel codice.

| Tema | A opencode | B Codex | C Claude | Verifica |
|---|:-:|:-:|:-:|---|
| `throw ex;` che perdono lo stack in `DataConnection.cs` (5 casi) | ✅ | ✅ | — | ✔️ righe 717, 747, 788, 825, 851 |
| `_dr.Close()` su reader null maschera l'errore vero (`GetList`) | ✅ | ✅ | — | ✔️ righe 744, 750 |
| Retry ricorsivo senza limite in `DataConnection` | ✅ | — | — | da verificare |
| Date dal DB lette con la **cultura corrente** e errori silenziati (`SIn.Date`) | ✅ | — | — | ✔️ `SIn.cs:80`, variante invariante commentata alla 81 |
| Eccezione non gestita → **chiude tutta l'app** | ✅ | — | — | ✔️ `ProgramEntry.cs:129` |
| Bug report a Open Dental con **numero paziente**, attivo di default | ✅ | — | — | ✔️ `ProgramEntry.cs:122`, `BugSubmissions.cs:412-415` |
| Decisioni basate sul testo dell'errore (`"fatal error"`) | ✅ | — | — | ✔️ `DataCore.cs:76` |
| `NULL` salvato come stringa vuota | ✅ | — | — | non verificato |
| Ricerca asincrona: token letto dal campo, completamento chiamato anche su errore | — | ✅ | — | ✔️ `FilterControlsAndAction.cs:197, 205-207` |
| Registro query annullabili letto senza lock | — | ✅ | — | non verificato |
| Cache: corsa tra riempimento e lock | — | ✅ | — | ✔️ `CacheDictAbs.cs:120-127` |
| Controllo tabelle che restituisce "ok" quando fallisce | — | ✅ | — | non verificato |
| SQL con testo dell'utente senza escape + controllo concatenato al posto del testo | — | — | ✅ | ✔️ `FormRpLaserLabels.cs:147, 161` |
| Analizzatori statici solo sul codice nuovo | ✅ | — | ✅ | — |
| `catch` vuoti: regola + log, nessuna campagna | ✅ | — | ✅ | conteggi diversi: 316 (A) contro ~425 (C, stima per eccesso) |
| Logica di business che apre finestre | ✅ | ✅ | ✅ | ✔️ `Patients.cs:3858` (A) |
| Estrarre logica da un gestore enorme | ✅ | ✅ `FormPatientEdit` 415 righe | — | |
| Accessibilità quasi assente | ✅ 1 `AccessibleName` | ✅ pulsante WPF `Focusable=false` | — (non valutata) | |
| Layout a pixel fissi / DPI | ✅ 368 form `AutoScaleMode.None`, 18.402 posizioni fisse | ✅ verifica a 100–200% | ✅ `PerMonitorV2` già attivo | |
| Ruoli di colore semantici / tema | ✅ pilota | ✅ pilota | ✅ solo ritocco | |
| WebView2 per le schermate nuove | ✅ | ✅ solo pannello pilota | ✅ **strada principale** | |

## 3. Dove non sono d'accordo

| Punto | A opencode | B Codex | C Claude | Mia conclusione |
|---|---|---|---|---|
| **Modalità scura** | pilota 2–4 settimane (priorità bassa) | dopo i ruoli di colore, su una schermata | no, troppi colori scritti a mano | **ruoli semantici sì** (servono comunque per coerenza e contrasto); **tema scuro globale no**; al più sulle schermate nuove |
| **Cache** | "non toccarla, è la parte migliore" | c'è una piccola corsa da chiudere | — | **hanno ragione entrambi**: il disegno è buono, ma la corsa esiste (verificata). Correzione piccola, priorità media |
| **Query parametrizzate** | migrare 10–20 tabelle e modificare il generatore CRUD | overload nuovi solo in lettura, un caso pilota | correggere i casi difettosi | **B**: modificare il generatore crea conflitti a ogni release; meglio parametri nel codice nuovo e correzioni mirate |
| **Interfaccia moderna** | WinForms resta il guscio; WPF per i controlli complessi; WebView2 per i contenuti | proseguire WPF nell'host esistente; WebView2 solo come prova | WebView2 per le funzioni nuove, WPF lasciato a upstream | **una regola scritta** su quale tecnologia usare per cosa (A). WPF dove upstream lo usa già; WebView2 per le funzioni nuove e autonome del fork, a partire da un pilota (B) |
| **File enormi** | estrarre in servizi i metodi che il fork modifica | estrarre un caso d'uso alla volta | non toccare | **solo quando il fork deve modificare quel codice**: in quel caso estrarre è meglio che aggiungere righe al file gigante |

## 4. Collegamento con la localizzazione per l'Angola

Due punti trovati solo da A pesano direttamente su `docs/localizzazione-pt-AO-fattibilita.md`:

- **`SIn.Date` con la cultura corrente**: passando da `en-US` (mese/giorno) a `pt-AO`
  (giorno/mese), la lettura delle date diventa ambigua per i valori che arrivano come testo. Va
  **verificato con un test** prima del pilota angolano: è il rischio tecnico più concreto della
  localizzazione.
- **Testi più lunghi in portoghese + 18.402 posizioni fisse in pixel**: conferma il rischio di
  testi tagliati indicato nell'analisi di localizzazione, ora con i numeri.
- **Bug report con il numero del paziente verso gli USA**: rilevante per la legge angolana sulla
  protezione dei dati. Disattivarlo di default è una modifica di poche righe.

## 5. Priorità combinate

| # | Intervento | Fonte | Costo | Perché qui |
|---|---|---|---|---|
| 1 | `DataConnection`: `throw;`, reader null-safe, retry limitato, `using` | A + B | 1–2 g | trovato da due analisi indipendenti; un solo file; ogni query ci passa |
| 2 | Bug report: invio a Open Dental disattivato di default, senza `PatNum` | A | ore | privacy; poche righe; prerequisito per l'Angola |
| 3 | `FormRpLaserLabels.cs`: escape e `.Text` mancante | C | 1 h | bug verificato, correzione banale |
| 4 | Test su `SIn.Date`/`Decimal` con cultura `pt-AO`, poi lettura invariante dei dati DB | A | 1–2 g | rischio diretto per la localizzazione |
| 5 | Ricerca asincrona + registro query annullabili + corsa della cache | B | 5–8 g | difetti di concorrenza reali; base per una ricerca pazienti più reattiva |
| 6 | Analizzatori e regole sul codice nuovo (DoEvents, catch vuoti, MessageBox nella logica, SQL da input, layout) | A + C | 1 g | ferma il peggioramento senza conflitti upstream |
| 7 | Eccezione di una finestra ≠ chiusura dell'app | A | 3–5 g | meno lavoro perso in studio; tocca il ciclo di vita, va testato |
| 8 | Interfaccia: regola tecnologica scritta, ruoli di colore, verifica DPI 100–200%, accessibilità dei controlli condivisi | A + B + C | 2–4 sett. | prima le fondamenta, poi le schermate nuove |

I punti 1–4 si possono assegnare subito, in compiti separati. Sono correzioni di codice e
richiedono che i test compilino (P3 di `docs/proposta-miglioramenti.md`) per essere verificati.
Senza test, l'unica verifica possibile è la build più una prova manuale.

## 6. Valutazione degli esecutori

| | opencode (`deepseek-flash`) | Codex |
|---|---|---|
| Ampiezza | ★★★ più temi, più misure | ★★ |
| Precisione | ★★ alcuni conteggi ambigui, qualche ripetizione | ★★★ affermazioni circoscritte, criteri di accettazione |
| Scoperte originali | date/cultura, crash dell'app, privacy, `"fatal error"` | 3 difetti di concorrenza, accessibilità del pulsante |
| Rispetto del protocollo | ✅ nessuna violazione | ✅ nessuna violazione |
| Costo | molto basso | piano OpenAI |

**Uso consigliato:** Codex per i compiti di codice che richiedono ragionamento sulla concorrenza
e sui casi limite; opencode per esplorazioni ampie, conteggi e documentazione. Per le decisioni
importanti, lo stesso tema dato a entrambi in parallelo ha reso più della somma delle parti:
la sovrapposizione tra le due liste è stata piccola.

---

## Affermazioni verificate dal coordinatore

- B: `FilterControlsAndAction.cs:195-207` (token letto dal campo nella lambda; `ActionComplete`
  nel `finally` anche dopo un'eccezione); `DataConnection.cs` cinque `throw ex;`;
  `CacheDictAbs.cs:120-127` (`FillDictIfNull` fuori dal lock, `ClearCache` può azzerare il
  dizionario prima della lettura).
- A: `SIn.cs:80-86` (`DateTime.Parse` con la cultura corrente, `MinValue` in caso di errore);
  `ProgramEntry.cs:122, 129` (invio del bug report con `PatNumCur`, poi `ProcessKillCommand`);
  `BugSubmissions.cs:412-415` (invio attivo se la preferenza manca); `DataCore.cs:76`.
- Non verificati da me: retry ricorsivo senza limite (A), `NULL` → `""` (A), registro query senza
  lock (B), esito del controllo tabelle (B).
