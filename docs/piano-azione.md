# Piano d'azione

**Data:** 12 novembre 2026 · **Autore:** Claude (coordinatore) · **Base:** `docs/strategia-migliorie.md`

La strategia dice **cosa** fare e in che ordine (fasi 0–5 e binario Angola, scelte approvate il
12/11). Questo piano dice **come**: i compiti da dare agli agenti, uno per riga, con chi li fa,
quali file possono toccare e quando si considerano finiti. Non riapre le decisioni della
strategia.

Regole di esecuzione (dalla skill `gestione-agenti`):
- un compito per esecutore alla volta; due esecutori in parallelo solo su file diversi;
- il testo del compito si scrive in `ISTRUZIONI.md` al momento dell'assegnazione, non prima;
- l'esecutore non committa: il coordinatore verifica il diff e propone il commit all'utente;
- Codex non ha rete: i compiti con `nuget restore` si lanciano con `-Network`;
- Codex non può usare `docker` né `Remove-Item`: avvio del DB ed eliminazioni le fa il
  coordinatore;
- **MSBuild non gira nella sandbox di Codex** (scoperto in C9): Codex scrive il codice, il
  coordinatore compila con `.\build.ps1` ed esegue i test. Vale per C10–C19.

---

## 1. Dove siamo (fase 0)

| # | Intervento | Stato | Evidenza |
|---|---|---|---|
| 0.1 | Committare il lavoro del 12/11 | ✅ fatto | commit `d975a13` … `e470e39` |
| 0.2 | Percorsi di installazione su `D:\Progetti\OpenDental` | ✅ fatto (C7) | commit `f91acd9` |
| 0.3 | Branch `vendor/24_3` e `local/24_3` | ✅ fatto | entrambi pubblicati su `origin` il 12/11 (corretto il percorso dell'helper credenziali in `.git/config`) |
| 0.4 | Spazio su `C:` | ✅ aggirato | 1,4 GB liberi su `C:`; i temporanei di build vanno in `.build-tmp\` (su `D:`, escluso da git in `.git/info/exclude`), impostati da `build.ps1` |
| — | `docs/modifiche-upstream.md` | ❌ manca | il fork modifica già **14 file** di Open Dental (6 `.csproj` + 8 `.cs` della pulizia warning) |

**Il blocco vero è lo spazio su `C:`**: con 1,4 GB una build Debug di `UnitTests` più il restore
NuGet rischia di fallire a metà. Va risolto prima della fase 1.

## 2. Cosa serve dall'utente

| # | Azione | Quando | Perché |
|---|---|---|---|
| U1 | Liberare spazio su `C:` (obiettivo ≥ 5 GB) **oppure** autorizzare lo spostamento di `TEMP`/`TMP` e della cache NuGet (`NUGET_PACKAGES`) su `D:` per le sessioni di build | **subito** | prerequisito di C9 e C10 |
| U2 | Approvare il push di `local/24_3` e `vendor/24_3` su `origin` | subito | chiude 0.3; senza push il lavoro esiste solo su questa macchina |
| U3 | Approvare un secondo container MariaDB solo per i test (porta `3308`, root senza password, volume separato) | prima di C11 | i test usano root con password vuota; il container di sviluppo no |
| U4 | ~~Parere fiscale/legale angolano (L1)~~ | **saltato** (decisione del 12/11) | il binario Angola resta senza L1: L6 (fatturazione) non si pianifica finché non c'è |
| U5 | Approvare ogni commit proposto | a ogni compito chiuso | regola del protocollo |

## 3. Compiti

Legenda: **R** = lanciare con `-Network`. "∥" = può girare in parallelo con il compito indicato.

### Ondata 1 — subito (non richiede i test)

| ID | Esecutore | Obiettivo | Modifiche autorizzate | Criterio di accettazione | Dipende da |
|---|---|---|---|---|---|
| `C8-modifiche-upstream` | opencode | Creare l'elenco dei file di Open Dental modificati dal fork, con motivo e commit (§5 della strategia) | `docs/modifiche-upstream.md` (nuovo) | i 14 file di `git diff --stat d804c19 local/24_3 -- *.cs *.csproj` ci sono tutti, ciascuno con commit e motivo; nessun file in più | — ∥ C9 |
| `C9-build-script` | Codex **R** | `build.ps1` alla radice (P2): MSBuild via `vswhere` o percorso noto, restore solo se `packages\` manca, `OpenDental.csproj` Release x86, `Direct2dWrapper` Win32, copia delle 3 DLL native, `-Install`/`-Launch`/`-Configuration Debug`, exit code ≠ 0 al primo errore | `build.ps1` (nuovo) | il coordinatore esegue `.\build.ps1` e ottiene `OpenDental\bin\Release\OpenDental.exe` con le 3 DLL native; 0 errori; warning ≤ 1.178 | U1 ∥ C8 |
| `C10-etichette-sql` | Codex | Bug del report etichette (strategia 2.3): escape del testo dell'utente e `.Text` mancante | `OpenDental\Forms Reports\FormRpLaserLabels.cs` | diff limitato alle righe 147 e 161 (± contesto); build ok; prova manuale del report | C9 |

`C10` anticipa un intervento della fase 2 perché è un bug verificato, di due righe, che non
richiede test automatici (principio 1 della strategia).

### Ondata 2 — rete di sicurezza (fase 1)

| ID | Esecutore | Obiettivo | Modifiche autorizzate | Criterio di accettazione | Dipende da |
|---|---|---|---|---|---|
| `C11-test-compilabili` | Codex **R** | `UnitTests` e `UnitTestsCore` compilabili: MSTest da NuGet (`MSTest.TestFramework`/`TestAdapter`, versione per net48) al posto del riferimento 10.0.0.0 | `UnitTests\UnitTests.csproj`, `UnitTests\packages.config`, `UnitTestsCore\UnitTestsCore.csproj`, `UnitTestsCore\packages.config` (nuovo) | `build.ps1 -Configuration Debug` + build di `UnitTests` con **0 errori**; `vstest` elenca i test (`/ListTests`) | C9, U1 |
| `C12-test-db-config` | Codex | Connessione dei test da variabili `OD_TEST_DB_HOST/PORT/USER/PASSWORD`, default invariati | `UnitTests\Misc\TestBase.cs`, `UnitTestsCore\Misc\DatabaseTools.cs` | senza variabili il comportamento è identico (diff letto); con le variabili punta al container di test | C11 |
| `C13-verifica-affermazioni` | opencode | Sola analisi: verificare le 4 affermazioni non verificate del confronto (retry ricorsivo senza limite, `NULL` → `""`, registro query senza lock, controllo tabelle che risponde "ok" quando fallisce) | `docs/proposte-codice/verifica-aperte.md` (nuovo) | per ognuna: confermata / smentita / incerta, con `percorso:riga`; il coordinatore ricontrolla le confermate | — ∥ C11/C12 |
| `C14-docs-numeri` | opencode | Numeri e percorsi nella documentazione (P10): progetti proprietari 12 o 13, DLL 169, MariaDB 10.5 → 10.11 spiegato | `BUILD-NOTES.md`, `docker/README.md`, `docs/rust-rewrite-feasibility.md` | ogni numero cambiato ha accanto il comando di misura; `CLAUDE.md` lo aggiorna il coordinatore (file protetto) | — ∥ C11/C12 |
| coordinatore | — | Container di test (U3) e smoke test `CarriersTests` | `docker/docker-compose.test.yml` (nuovo) | **cancello fase 1**: `CarriersTests` verde, rieseguito dal coordinatore | C12, U3 |

### Ondata 3 — correzioni ad alto valore (fase 2)

Ogni correzione con un test che fallisce prima e passa dopo. Codex in sequenza; opencode in
parallelo solo su `SIn`.

| ID | Esecutore | Obiettivo | Modifiche autorizzate | Criterio di accettazione |
|---|---|---|---|---|
| `C15-dataconnection` | Codex | `throw;` al posto dei 5 `throw ex;`, reader null-safe, retry con limite (se C13 lo conferma), `using` | `DataConnectionBase\DataConnection.cs`, un file di test nuovo in `UnitTests` | `throw ex;` = 0; test sul reader null; smoke test verde |
| `C16-sin-cultura` | opencode | Test di `SIn.Date`/`SIn.Decimal` con `en-US`, `it-IT`, `pt-AO` (solo test, nessuna correzione) | file di test nuovo in `UnitTests` | i test documentano il comportamento attuale; quelli che falliscono con `pt-AO` sono il caso per C18 |
| `C17-bugreport-privacy` | Codex | Invio dei bug report a Open Dental disattivato se la preferenza manca; mai il `PatNum` | `OpenDental\Main Modules\ProgramEntry.cs`, `OpenDentBusiness\Data Interface\BugSubmissions.cs` | test sul default; diff di poche righe |
| `C18-sin-invariante` | Codex | Lettura dei dati dal DB con cultura invariante, guidata dai test di C16 | `DataConnectionBase\SIn.cs` | test di C16 verdi con tutte e tre le culture |
| `C19-analizzatori` | Codex | Analizzatori solo sul codice nuovo/modificato (strategia 2.5) via `Directory.Build.props`, senza toccare i `.csproj` | `Directory.Build.props` (nuovo), `.editorconfig` (nuovo) | build ok; numero di warning invariato sul codice esistente |

L'intervento 2.6 della strategia (password cifrata in `install-local.ps1`) resta **in attesa di
una verifica**: suppongo, senza averlo controllato, che l'algoritmo di `MySQLPassHash` stia in
una DLL proprietaria. Prima di assegnarlo va controllato dove si trova.

**Cancello fase 2:** test verdi; `git diff --stat` di ogni commit limitato ai file autorizzati;
nessun warning nuovo; `docs/modifiche-upstream.md` aggiornato a ogni commit `[upstream]`.

### Ondate successive (fasi 3–5)

I compiti di queste fasi si dettagliano quando si arriva al cancello precedente, con i risultati
delle ondate 1–3. Ordine previsto:

| Fase | Compiti | Esecutore |
|---|---|---|
| 3 Protezione | dipendenze (`Newtonsoft.Json` 13.x, `MySqlConnector`, `adminer` fissato) **R**; utente MySQL dedicato; prototipo `Directory.Build.targets` al posto dei 6 `.csproj` modificati; prova di merge di un rilascio upstream; runner self-hosted | Codex; coordinatore per Docker e runner |
| 4 Robustezza | ricerca asincrona; registro query sotto lock; corsa della cache; errore di finestra ≠ chiusura dell'app; `catch` vuoti nei moduli critici; errori del driver letti dal codice | Codex, uno alla volta |
| 5 Interfaccia | regola "quale tecnologia per cosa" (decisione, coordinatore + utente); ruoli di colore; verifica DPI 100–200% (coordinatore, a PC libero); ricerca pazienti; accessibilità del pulsante condiviso | Codex; opencode per gli inventari |
| L Angola | catalogo statico delle stringhe (L3) può partire durante la fase 2; il prototipo (L4) dopo C18 | opencode per L3 |

## 4. Calendario indicativo

| Settimana | Codex | opencode | Coordinatore / utente |
|---|---|---|---|
| 1 | C9, C10 | C8 | U1–U4; revisione e commit |
| 2 | C11, C12 | C13, C14 | container di test, smoke test → **cancello fase 1** |
| 3–4 | C15, C17, C18, C19 | C16, poi L3 | revisione; **cancello fase 2** |
| 5–7 | fase 3 | inventari, L3 | runner self-hosted, prova di merge upstream |
| 8+ | fasi 4–5 | | prove dell'interfaccia a PC libero |

Ordini di grandezza, come nella strategia. Il percorso critico è **U1 → C9 → C11 → C12 →
smoke test**: finché non c'è, la fase 2 si limita a bug evidenti come C10.

## 5. Avanzamento

Aggiornata a ogni compito chiuso.

| ID | Esecutore | Stato | Commit |
|---|---|---|---|
| C8-modifiche-upstream | opencode | ✅ chiuso 12/11 — verificato | `12c2eee` |
| C9-build-script | codex | ✅ chiuso 12/11 — build eseguita dal coordinatore: exit 0, 89 s | `f91d47b` |
| C10-etichette-sql | codex | ✅ chiuso 13/11 — diff e build verificati; prova manuale del report da fare | `4a6797b` |
| C11-test-compilabili | codex | ✅ chiuso 13/11 — 0 errori, 1.986 test elencati; 3 classi con `SetupTest` non pubblico | `b433eb3` |
| C12-test-db-config | codex | ✅ chiuso 13/11 — **cancello fase 1 superato**: `CarrierTests` 6/6 in 33 s sul container 3308 | `79ad02c` |
| C13-verifica-affermazioni | opencode | ✅ chiuso 13/11 — 4 su 4 confermate; C15 si allarga a retry a ciclo + `IsTableCrashed` a tre stati | `c7ffca4` |
| C14-docs-numeri | opencode | ✅ chiuso 13/11 — numeri rimisurati e verificati | `b83a15e` |
| C15-dataconnection | codex | ✅ verificato 13/11 — diff letto, 17/17 test mirati; suite completa: 187 falliti con C15 contro 198 senza; i 3 che fallivano solo con C15 passano rieseguiti da soli (instabilità); limite di **3 tentativi deciso dall'utente** | da committare |
| C16-sin-cultura | opencode | ✅ chiuso 13/11 — 14 test, 5 `_BugAttuale` falliscono come previsto | da committare |
| C17-bugreport-locale | codex | ✅ chiuso 13/11 — invio a HQ rimosso, `CrashReportLocal` (log in `%LOCALAPPDATA%\OpenDental\CrashReports`, avviso `Generic` al direttore); il coordinatore ha corretto 7 `StringAssert.DoesNotContain` (non esiste in MSTest 2.2.10); 30/30 test | da committare |
| C25-mappa-connessioni-hq | opencode | ✅ chiuso 13/11 — mappa in `docs/proposte-codice/connessioni-hq.md`; **decisione dell'utente in sospeso** su come bloccare le connessioni a Open Dental USA | da committare |
| C18-culture-scrittura | codex | ✅ chiuso 13/11 — diff letto, build ok, 74/79 test (falliscono solo i 5 `_BugAttuale` di C16, per scelta) | `0135c66` |
| C22-catalogo-stringhe | opencode | ✅ chiuso 13/11 — L3: 20.683 chiavi; CSV rigenerabili in `.build-tmp\` (non versionati) | `1466e1a` |
| C23-sincultura-comportamento | codex | ✅ chiuso 13/11 — `SInCultureTests` 16/16 | da committare |
| C24-catalogo-xaml | opencode | ✅ chiuso 13/11 — +1.025 chiavi XAML, totale 21.708 | da committare |
| C19-analizzatori | codex | — | |
| C20-setuptest-pubblici | codex | ✅ chiuso 13/11 — 3 classi recuperate; 1 test upstream fallisce (preesistente) | `aa4b0fa` |
| C21-culture-percorsi | opencode | ✅ chiuso 13/11 — giro DB sicuro; C18 = 4 scritture invarianti (classe A) + lettura esplicita ai confini (classe B: listino, X835) | da committare |

### Ripresa del lavoro (stato al 13/11, pomeriggio)

**Aggiornamento 13/11 ore 15:00** — i passi 0–3 sotto sono **fatti** (C15, C21 committati; C18 e
C22 chiusi, commit da approvare). Prossimi passi proposti all'utente:
- convertire i 5 test `_BugAttuale` di `SInCultureTests.cs` in test del comportamento accettato
  (dopo C21 non sono difetti da correggere: `SIn` resta com'è), così la suite non ha rossi fissi;
- C17 (bug report: invio disattivato di default, senza `PatNum`), Codex;
- estrattore XAML per il catalogo (seguito di C22), opencode;
- C19 (analizzatori sul codice nuovo).

Storico:
0. **Esito (fatto)**: confronto completato. Con C15 187 falliti, senza 198; 7 dei 14 "solo senza"
   sono i test nuovi di C15; i 3 "solo con" (Recalls_MultipleInsSubsAndRecallTypes,
   PaymentEdit_..._InsPayPlanTest3_Open/Closed) passano rieseguiti da soli due volte: suite con
   test instabili (dipendono dall'ordine). **Baseline: ~185-198 test upstream falliscono già.**
   C15 è ripristinato e la build Debug di `UnitTests` è con C15. C15 e C21 **chiusi** in
   `ISTRUZIONI.md` alle 14:40; resta il commit (serve l'approvazione dell'utente).
   **C18 ridefinito da C21**: non toccare `SIn`; (A) scrivere invariante in
   `CentralSyncHelper.cs:54`, `FormAvaTax.cs:179`, `FeeScheds.cs:244`,
   `UserControlAccountAdjustments.cs:105`; (B) leggere con formato esplicito il testo esterno:
   `FeeL.cs:68,77` (listino, priorità per l'Angola) e `X835.cs:778-780` (ERA).
   Storico del passo: suite completa **con** C15 = 2.043 test, 1.856 superati, **187 non
   superati** (elenco in `.build-tmp\failed-c15.txt`, dettaglio in `suite-c15.trx`). Lanciata la
   suite **senza** C15 (`suite-base.txt`/`.trx`): `DataConnection.cs` è stato rimesso
   all'originale e poi **ripristinato alla versione C15** dalla copia `.build-tmp\DataConnection.C15.cs`.
   Prima di tutto controllare che `git diff --stat DataConnectionBase/DataConnection.cs` mostri
   ancora ~270 righe; se no, ricopiarlo da quella copia. Poi confrontare i falliti delle due
   suite: contano solo quelli che falliscono **con** C15 e passano **senza**. Ricordarsi di
   ricompilare `UnitTests` dopo il ripristino.
1. **Suite completa con C15**: leggere `.build-tmp\suite-c15.txt` (riepilogo) e `.build-tmp\suite-c15.trx`
   (dettaglio). Se il file non c'è o è incompleto, rilanciare (comando in `CLAUDE.md` §Tests, senza
   filtro, `OD_TEST_DB_PORT=3308`). Per ogni test fallito: rieseguirlo su una build **senza** C15
   (`git stash push DataConnectionBase/DataConnection.cs`, build Debug di `UnitTests`, test,
   `git stash pop`) per capire se il fallimento è preesistente. Fallimento preesistente noto:
   `Adjustments_CreateAdjustmentForSalesTax_UsesClinicProvIfNoSalesTaxDefaultProv`.
2. **Chiudere C15**: riga in `ISTRUZIONI.md` (compiti chiusi), compito attivo di codex → "Nessuno",
   riga in `docs/modifiche-upstream.md` (`DataConnectionBase/DataConnection.cs`, `[upstream]`,
   rischio **alto**: ~270 righe in un file centrale; `UnitTests.csproj` quarta modifica;
   `DataConnectionRobustnessTests.cs` è file nuovo del fork). Proporre commit
   `fix [upstream]: DataConnection, stack conservato, retry a ciclo (max 3), controllo tabelle a tre esiti`.
3. **Verificare C21** quando arriva il `.done`; chiuderlo; decidere C18 con l'utente.
4. Poi: C17 (bug report senza `PatNum`, Codex), C19 (analizzatori), e il binario L3 (catalogo stringhe, opencode).

Punti aperti da ricordare:
- C15 cambia il comportamento: dopo 3 perdite di connessione di fila sulla stessa query l'errore
  esce (prima: attesa infinita). Scelta dell'utente del 13/11.
- `IsTableCrashed` ora restituisce `true` anche quando il controllo non riesce; unico chiamante
  esterno `FormOpenDentalThreads.cs:296` (pulsante Riprova): la finestra resta aperta.
- C16: il caso "importo come testo con il punto" (→ 15 in it-IT, 0 in pt-AO) è dimostrato nei test
  ma la sua frequenza reale non è verificata: è la domanda 1 di C21.
- Il test upstream `Adjustments_..._UsesClinicProvIfNoSalesTaxDefaultProv` fallisce (37 invece di
  38): probabilmente passa `proc` invece di `updatedProc` alla riga 95. Non corretto.
- Container: `opendental-db` (3306, sviluppo), `opendental-db-demo` (3307, **dell'utente**, non
  toccare), `opendental-db-test` (3308, test). Docker Desktop va avviato a mano se è spento
  (`%LOCALAPPDATA%\Programs\DockerDesktop\Docker Desktop.exe`).
