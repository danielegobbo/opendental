# Strategia per applicare le migliorie

**Data:** 12 novembre 2026 · **Stato:** approvata nelle scelte di fondo (vedi §8 *Decisioni*)

Mette in ordine, in un unico piano, le proposte di:
- `docs/proposta-miglioramenti.md` — build, test, CI, sicurezza, upstream (P1–P10);
- `docs/proposte-codice/confronto.md` — robustezza del codice e interfaccia (priorità combinate);
- `docs/localizzazione-pt-AO-fattibilita.md` — pilota per l'Angola;
- la valutazione dell'interfaccia fatta sul programma in esecuzione.

---

## 1. Principi

1. **Prima la rete di sicurezza, poi le modifiche.** Oggi i test non compilano e la build
   richiede passaggi a mano. Finché non si può verificare una modifica in modo ripetibile, si
   correggono solo bug evidenti e circoscritti.
2. **Restare aggiornabili da upstream.** Ogni modifica a un file di Open Dental è un possibile
   conflitto al prossimo rilascio. Si preferisce, in quest'ordine: file nuovi → configurazione →
   poche righe in file upstream → modifiche estese (solo con motivo forte).
3. **Commit piccoli e separati per natura**: un commit = un intervento. Mai mescolare pulizia,
   correzioni e funzionalità. I commit che toccano file upstream sono marcati (vedi §5).
4. **Ogni fase ha un cancello**: si passa alla successiva solo quando i suoi criteri sono
   soddisfatti.
5. **Gli agenti eseguono, il coordinatore verifica, l'utente approva.** Nessun commit senza
   revisione del diff; nessun push senza approvazione.

## 2. Le fasi in sintesi

| Fase | Obiettivo | Durata | Cancello per uscire |
|---|---|---|---|
| **0. Consolidare** | mettere al sicuro il lavoro fatto e decidere i branch | 1 g | lavoro di oggi committato; strategia branch decisa |
| **1. Rete di sicurezza** | build con un comando, test che girano | 1–2 sett. | `build.ps1` funziona da zero; smoke test verde contro il DB Docker |
| **2. Correzioni ad alto valore** | bug e fragilità già verificati | 1–2 sett. | tutte le correzioni con test; nessun warning nuovo |
| **3. Protezione** | dipendenze, upstream, CI | 2–3 sett. | 0 vulnerabilità note HIGH/MODERATE; CI verde; prova di merge upstream |
| **4. Robustezza** | concorrenza, crash, errori silenziati | 2–3 sett. | test di concorrenza; un errore di finestra non chiude l'app |
| **5. Interfaccia** | fondamenta grafiche e primo pilota | 3–4 sett. | ruoli colore, DPI verificato, ricerca pazienti migliorata |
| **L. Angola (binario parallelo)** | pilota pt-AO | 3–4 mesi-persona | parte dopo la fase 2; vedi §4 |

Durate in calendario, con un coordinatore e due agenti; ordini di grandezza.

## 3. Le fasi nel dettaglio

### Fase 0 — Consolidare (1 giorno)

| # | Intervento | Chi | Note |
|---|---|---|---|
| 0.1 | Committare il lavoro di oggi in commit separati: infrastruttura agenti, skill, `AGENTS.md`/`CLAUDE.md`, analisi e proposte, correzione `BUILD-NOTES.md` | coordinatore | serve l'approvazione dell'utente |
| 0.2 | Aggiornare i percorsi di installazione a `D:\Progetti\OpenDental` (`install-local.ps1`, `BUILD-NOTES.md`, `docker/README.md`, `CLAUDE.md`) | opencode | sola documentazione + un default |
| 0.3 | Decidere la strategia dei branch (§5) e creare i branch | coordinatore + utente | decisione aperta |
| 0.4 | Spostare i file temporanei di build fuori da `C:` se possibile | utente | `C:` ha ~2 GB liberi: una build di prova completa può non starci |

### Fase 1 — Rete di sicurezza (1–2 settimane)

| # | Intervento | Fonte | Chi |
|---|---|---|---|
| 1.1 | `build.ps1`: restore, build Release x86, wrapper C++, DLL native, opzionale install | P2 | Codex (rete abilitata per il restore) |
| 1.2 | `UnitTests` compilabili: MSTest da NuGet al posto del riferimento rotto; `OpenDentBusiness.Tests` archiviato | P3 | Codex |
| 1.3 | Connessione dei test configurabile da variabili d'ambiente (`OD_TEST_DB_*`), default invariati | P3 | Codex |
| 1.4 | Uno smoke test (es. `CarriersTests`) che gira contro un container MariaDB dedicato ai test | P3 | Codex + coordinatore |
| 1.5 | Numeri e percorsi corretti nella documentazione | P10 | opencode |

**Cancello:** da un checkout pulito, `build.ps1` produce `OpenDental.exe` funzionante; lo smoke
test passa; il coordinatore lo ha rieseguito da sé.

### Fase 2 — Correzioni ad alto valore (1–2 settimane)

Tutte già verificate nel codice; ognuna con un test che fallisce prima e passa dopo.

| # | Intervento | File | Fonte |
|---|---|---|---|
| 2.1 | `throw;` invece di `throw ex;`, reader null-safe, retry con limite, `using` | `DataConnectionBase/DataConnection.cs` | opencode + Codex |
| 2.2 | Bug report a Open Dental: disattivato di default, senza `PatNum` | `ProgramEntry.cs`, `BugSubmissions.cs` | opencode |
| 2.3 | Escape e `.Text` mancante nel report etichette | `FormRpLaserLabels.cs:147,161` | coordinatore |
| 2.4 | Test di `SIn.Date`/`SIn.Decimal` con culture `en-US`, `it-IT`, `pt-AO`; poi lettura invariante dei dati dal DB | `DataConnectionBase/SIn.cs` | opencode |
| 2.5 | Analizzatori solo sul codice nuovo/modificato (SQL da input, risorse, `catch` vuoti, `DoEvents`, `MessageBox` nella logica) | `Directory.Build.props` del fork | tutti |
| 2.6 | `install-local.ps1` scrive la password già cifrata (`MySQLPassHash`) | `install-local.ps1` | — |

**Cancello:** test verdi; `git diff --stat` di ogni commit limitato ai file previsti; nessun
warning nuovo nella build.

### Fase 3 — Protezione (2–3 settimane)

| # | Intervento | Fonte |
|---|---|---|
| 3.1 | `Newtonsoft.Json` 13.x; verifica dell'avviso su `MySqlConnector` e aggiornamento; `adminer` a versione fissa | P1 |
| 3.2 | Utente MySQL dedicato all'applicazione; `root` solo per l'inizializzazione | P1 |
| 3.3 | Isolare gli adattamenti di build (`Directory.Build.targets` al posto delle modifiche ai 6 `.csproj`), prototipo e prova | P5 |
| 3.4 | Prova di aggiornamento: `git fetch upstream`, merge di un rilascio successivo in un branch di prova, misura dei conflitti | P5 |
| 3.5 | CI su runner self-hosted (questa macchina, Docker): build + smoke test + controllo vulnerabilità | P4 |

**Cancello:** scansione delle dipendenze pulita; CI verde su due commit consecutivi; la prova di
merge upstream ha conflitti solo nei file di adattamento noti.

### Fase 4 — Robustezza (2–3 settimane)

| # | Intervento | Fonte |
|---|---|---|
| 4.1 | Ricerca asincrona: token locale, errori visibili, risultati superati scartati | Codex 1 (`FilterControlsAndAction.cs`) |
| 4.2 | Registro delle query annullabili sotto lock uniforme | Codex 3 |
| 4.3 | Corsa della cache tra riempimento e lock | Codex 5 (`CacheDictAbs.cs:120`) |
| 4.4 | Errore in una finestra ≠ chiusura dell'applicazione; log locale sempre | opencode R4 |
| 4.5 | `catch` vuoti nei moduli critici (Data Interface, conti): classificare e loggare | tutti |
| 4.6 | Errori del driver letti dal codice, non dal testo | opencode R7 |

**Cancello:** test di concorrenza deterministici per 4.1–4.3; prova manuale di 4.4.

### Fase 5 — Interfaccia (3–4 settimane)

| # | Intervento | Note |
|---|---|---|
| 5.1 | Regola scritta "quale tecnologia per cosa": WinForms per l'esistente, WPF dove upstream lo usa, WebView2 per funzioni nuove e autonome | decisione, 1 g |
| 5.2 | Ruoli di colore semantici e ritocco centralizzato (palette, icone, font di griglia e pulsanti) | solo file centrali; niente tema scuro globale |
| 5.3 | Primo avvio: ridurre le 4 finestre in sequenza a una procedura guidata | osservato dal vivo |
| 5.4 | Verifica a 100/125/150/200% delle 10 schermate principali; correzione dei testi tagliati | necessaria anche per il portoghese |
| 5.5 | Ricerca pazienti: stesso percorso per digitazione e pulsante, stato di caricamento, errori visibili | dopo 4.1 |
| 5.6 | Accessibilità del pulsante condiviso e di una griglia pilota | Codex 8 |

**Cancello:** confronto prima/dopo con screenshot; nessuna regressione nelle schermate toccate.

### Più avanti (non pianificato ora)

Rimozione del codice morto (P7), campagna warning reali (P6), estrazioni dai file enormi solo dove
il fork deve modificare, modernizzazione incrementale (P9).

## 4. Binario parallelo: pilota per l'Angola

Parte **dopo la fase 2** (serve 2.4 sulle date) e procede in parallelo alle fasi 3–5, perché
tocca soprattutto dati, non codice.

| Passo | Contenuto | Prerequisito |
|---|---|---|
| L1 | Parere fiscale/legale angolano (fatturazione AGT, IVA, dati sanitari) | — (va chiesto subito: è il più lento) |
| L2 | Scelta dell'ortografia e glossario con uno studio pilota | — |
| L3 | Catalogo statico delle stringhe dai sorgenti | strumento nuovo, nessun conflitto |
| L4 | Prototipo: cultura `pt-AO`, numerazione FDI, 10 schermate tradotte, 30 procedure in Kwanza | 2.4, L2 |
| L5 | Traduzione completa e contenuti (moduli, definizioni, codici) | L3, esito di L4 |
| L6 | Esportazione per il software di fatturazione certificato | esito di L1 |

## 5. Branch e commit

**Adottato (§8):**

| Branch | Contenuto |
|---|---|
| `vendor/24_3` | copia fedele di Open Dental (`d804c19`, *version 24.3.63.0*), mai modificata. Non si chiama `upstream/24_3` perché il remote di Open Dental si chiama già `upstream` e i due nomi si confonderebbero |
| `local/24_3` | il fork: adattamenti di build, infrastruttura, migliorie approvate |
| `fase-N/<tema>` | lavoro di una fase o di un intervento; si integra in `local/24_3` a cancello superato |

Stato attuale e passaggio (fase 0.3):
- `24_3` (anche su `origin`) = `d804c19` + 8 commit del fork (build, Docker, install, analisi);
- `cleanup/warnings` = `24_3` + 2 commit di pulizia warning + il lavoro non committato di oggi.
- Passaggio: `vendor/24_3` creato su `d804c19`; `local/24_3` creato da `24_3`, poi merge di
  `cleanup/warnings` dopo i commit della fase 0.1. `24_3` resta com'è finché `local/24_3` non è
  pubblicato su `origin`, poi si decide se eliminarlo.
- Rilascio upstream nuovo: `git fetch upstream` → aggiornare `vendor/<versione>` → merge in
  `local/<versione>` in un branch di prova.
- Messaggi di commit con prefisso: `build:`, `test:`, `fix:`, `sec:`, `ui:`, `docs:`, `infra:`.
  Se il commit modifica file di Open Dental, aggiungere `[upstream]` nel titolo.
- `docs/modifiche-upstream.md`: elenco dei file di Open Dental modificati, con motivo e commit.
  È il documento che rende rapido il merge del prossimo rilascio.

## 6. Come si lavora un intervento (con gli agenti)

1. Il coordinatore scrive il compito (`/gestione-agenti assegna`), con file autorizzati e
   criterio di accettazione presi da questo piano.
2. L'esecutore lavora nella copia di lavoro; non committa.
3. Il coordinatore verifica: `git diff`, build, test, affermazioni nel codice.
4. Il coordinatore propone il commit; l'utente approva.
5. Il compito si chiude e si aggiorna la tabella di avanzamento (§7).

Assegnazione: **Codex** per codice e concorrenza (fasi 1, 2, 4); **opencode** per
documentazione, conteggi e catalogo stringhe (0.2, 1.5, L3). In parallelo solo su file diversi.

## 7. Come misurare l'avanzamento

| Indicatore | Oggi | Fine fase 2 | Fine fase 5 |
|---|---|---|---|
| Comandi per build + install | 4 + copie manuali | 1 | 1 |
| Test che girano | 0 | smoke test | suite di caratterizzazione |
| Vulnerabilità note nelle dipendenze | 2 | 2 | 0 |
| `throw ex;` in `DataConnection` | 5 | 0 | 0 |
| Warning della build Release | 1.178 | ≤ 1.178 (nessuno nuovo) | < 200 reali |
| File di Open Dental modificati dal fork | 6 `.csproj` | elencati in `modifiche-upstream.md` | 0 `.csproj` (fase 3.3) |
| Finestre al primo avvio | 4 | 4 | 1 |

## 8. Decisioni (prese il 12 novembre 2026)

| # | Tema | Decisione | Effetto sul piano |
|---|---|---|---|
| 1 | Obiettivo prioritario | **miglioramento generale** | fasi 0→5 in ordine; il pilota Angola parte dopo la fase 2, in parallelo |
| 2 | Branch e upstream | **schema del §5, con merge** dei rilasci upstream | fase 0.3 crea `vendor/24_3` e `local/24_3`; i conflitti si risolvono una volta per rilascio |
| 3 | CI | **macchina propria con Docker** (runner self-hosted) | fase 3.5 usa lo stesso container MariaDB dello sviluppo; la macchina deve essere accesa e il runner aggiornato |
| 4 | Prove manuali dell'interfaccia | **il coordinatore, con automazione, a PC libero** | prima di ogni prova il coordinatore chiede conferma che il PC non sia in uso; l'utente riceve gli screenshot |

## 9. Rischi del piano

| Rischio | Mitigazione |
|---|---|
| I test esistenti dipendono da servizi esterni e non si stabilizzano | partire da uno smoke test e allargare; categorie per i test lenti |
| Spazio disco su `C:` | build e pacchetti su `D:` dove possibile |
| Un rilascio upstream arriva a metà fase | merge solo a cancello superato; `modifiche-upstream.md` sempre aggiornato |
| Gli agenti producono modifiche estese non richieste | file autorizzati espliciti; guardia dello script; revisione del diff |
| Requisiti angolani diversi dal previsto | L1 subito, prima di investire nella traduzione |
