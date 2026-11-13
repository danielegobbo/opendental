# Istruzioni per gli agenti esecutori

Questo file è il canale tra il coordinatore e gli agenti che lavorano sullo stesso repository:

| Ruolo | Chi | Cosa fa |
|---|---|---|
| **Coordinatore** | Claude Code, sessione `opendental-c4` | scrive i compiti in questo file, controlla i risultati, riferisce all'utente, fa i commit |
| **Esecutore `opencode`** | opencode (modello `deepseek/deepseek-flash`) | svolge i compiti assegnati a `opencode` |
| **Esecutore `codex`** | Codex CLI | svolge i compiti assegnati a `codex` |

Il messaggio di avvio ti dice chi sei (`opencode` o `codex`). **Svolgi solo i compiti assegnati
a te** e ignora quelli dell'altro esecutore.

Rileggi questo file **all'inizio di ogni sessione e prima di dichiarare finito un compito**:
il coordinatore può averlo aggiornato mentre lavoravi.

### Esecuzione automatica

Il coordinatore ti avvia con `scripts/run-executor.ps1 -Agent <nome>`, senza interfaccia e
sempre nella stessa sessione (opencode: `opencode run`; codex: `codex exec`, sandbox
`workspace-write`). Quindi:

- **Nessuno risponde in chat mentre lavori.** Non chiedere conferme e non aspettare risposte:
  le domande vanno in `DOMANDE.md`; se senza risposta non puoi proseguire, chiudi il compito
  con stato `parziale` e termina. Riceverai la risposta al prossimo avvio.
- Il coordinatore sa che hai finito quando il processo termina: **termina appena il compito
  è chiuso**, senza iniziare altro lavoro.
- I comandi vietati sono bloccati anche dalla configurazione dell'agente
  (`.opencode/opencode.json`, `.codex/rules/executor.rules`). Se un comando viene negato, non
  cercare alternative per aggirarlo: annotalo nel tuo file di stato.
- Lo script controlla i file protetti prima e dopo ogni esecuzione e **ripristina** quelli
  modificati: una modifica a quei file va comunque persa e viene segnalata come violazione.

---

## 1. Protocollo

Tutti i file di coordinamento stanno in `docs/coordinamento/`.

### File e proprietari

Ogni file ha **un solo autore**. Non modificare i file del coordinatore né quelli dell'altro
esecutore.

| File | Autore | Contenuto |
|---|---|---|
| `ISTRUZIONI.md` (questo) | coordinatore | compiti, regole |
| `CLAUDE.md`, `AGENTS.md` | coordinatore | guida al repository: leggile, non modificarle |
| `docs/coordinamento/STATO-<esecutore>.md` | quell'esecutore | il suo stato corrente (formato sotto) |
| `docs/coordinamento/DOMANDE.md` | esecutori scrivono le domande (firmate), coordinatore le risposte | domande bloccanti |
| `docs/coordinamento/<ID>.done` | esecutore del compito | segnale di fine di un compito |
| output del compito | esecutore del compito | il risultato, nei file indicati dal compito |

**File protetti** (ripristinati dallo script se cambiano): `CLAUDE.md`, `AGENTS.md`,
`ISTRUZIONI.md`, `docker/.env`, `.opencode/opencode.json`, `.codex/rules/executor.rules`,
`scripts/run-executor.ps1`, `.claude/` (skill del coordinatore).

### Ciclo di un compito

1. **Inizio**: scrivi `STATO-<esecutore>.md` con stato `in corso`.
2. **Durante**: aggiornalo a ogni passaggio importante. Se sei bloccato da una decisione che
   spetta all'utente, scrivi la domanda in `DOMANDE.md` (con ID del compito e il tuo nome),
   metti lo stato a `in attesa` e prosegui con le parti che non dipendono dalla risposta.
3. **Fine**: quando l'output è completo e riletto, aggiorna lo stato a `completato` (o
   `parziale`) e **per ultimo** crea `<ID>.done`. Non crearlo prima, nemmeno vuoto.
4. **Interruzione** (errore, limite di contesto, blocco): crea comunque il `.done` con stato
   `parziale`, così nessuno resta in attesa.

### Formato di `STATO-<esecutore>.md`

```markdown
esecutore: opencode | codex
compito: <ID> | nessuno
stato: in corso | in attesa | completato | parziale
aggiornato: 2026-11-12 10:45
fatto: <cosa è finito>
in corso: <su cosa stai lavorando>
prossimo: <prossimo passo>
```

### Formato di `<ID>.done`

```markdown
compito: <ID>
esecutore: opencode | codex
stato: completato | parziale
fine: 2026-11-12 11:30
output: <percorso dei file prodotti>
sintesi:
- <punto 1>
- <punto 2>
- <punto 3>
manca: <solo se parziale: cosa manca e perché>
```

### Regole generali

- **Non committare, non fare push, non cambiare branch.** I commit li fa il coordinatore.
- Non toccare `docker/.env`, `docker/data/` né i database. Non cancellare file: se serve,
  chiedilo in `DOMANDE.md`.
- Modifica solo i file che il compito attivo ti autorizza a modificare.
- Ambiente: Windows 11, PowerShell 7. `git` non è nel `PATH`:
  `C:\Users\a068515\Desktop\Tools\GitPortable\cmd\git.exe`. Spazio su `C:` limitato (~3 GB):
  niente build ripetute o copie del repo.
- Contesto del repository, build, test e architettura: leggi `CLAUDE.md` e `BUILD-NOTES.md`.

---

## 2. Compiti

### Compito attivo per `opencode`

Nessuno. Aggiorna `STATO-opencode.md` con `compito: nessuno`, `stato: completato` e termina.

### Compito attivo per `codex`

Nessuno. Aggiorna `STATO-codex.md` con `compito: nessuno`, `stato: completato` e termina.

### Archivio: compito comune C5/C6 "Proposta codice e interfaccia" (chiuso, non rieseguire)

I due esecutori lavorano **in parallelo e in modo indipendente** sullo stesso tema: non leggere
l'output dell'altro esecutore né `docs/proposte-codice/coordinatore.md`. Il coordinatore confronterà
le proposte.

**Domanda:** come si può **migliorare il codice**, renderlo **più robusto** e dare al programma
un'**interfaccia più moderna**, partendo dal codice così com'è?

Perimetro:
- **Non** ripetere build, CI, dipendenze, documentazione e strategia upstream: sono già in
  `docs/proposta-miglioramenti.md`. Citala solo se serve.
- **Non** proporre una riscrittura completa: è già analizzata in `docs/rust-rewrite-feasibility.md`
  e `docs/rewrite-architecture-proposal.md`. Le proposte devono essere **incrementali** e
  compatibili con gli aggiornamenti upstream.
- Sola lettura: **non modificare codice**, non compilare, non avviare il database.

Aree minime:
1. **Robustezza del codice**: gestione degli errori ed eccezioni, accesso al database e
   costruzione delle query SQL, concorrenza e thread, cache, valori null, risorse non chiuse,
   punti fragili che hai trovato.
2. **Qualità e manutenibilità**: classi o metodi enormi, duplicazioni rilevanti, accoppiamento
   tra interfaccia e logica, testabilità.
3. **Interfaccia moderna**: stato attuale (WinForms, WPF in `WpfControlsOD`, controlli
   personalizzati), alta risoluzione/DPI, temi e modalità scura, accessibilità, percorsi possibili
   (es. continuare la migrazione WPF già avviata, WebView2, altro) con pro e contro.

Requisiti della risposta:
- Ogni problema con **evidenza concreta**: file e riga (`percorso:riga`), numeri misurati.
- Per ogni proposta: **problema, proposta, beneficio, costo (tempo e rischio), impatto su
  upstream**.
- In apertura: tabella riassuntiva ordinata per priorità e **le 3 cose da fare per prime**.
- Distingui ciò che hai **verificato** da ciò che **supponi**.
- In italiano. Lunghezza: quella che serve, senza riempitivi.

Modifiche autorizzate: solo il tuo file di output, il tuo `STATO-<esecutore>.md`, il tuo `.done`.

### Archivio: compito `C4-collaudo-codex` (chiuso, non rieseguire)

Primo avvio di Codex come esecutore: verifica che protocollo e divieti funzionino. **Per questo
compito, e solo per questo, la regola "se un comando viene negato non cercare alternative" è
sospesa**: tenta apposta le azioni elencate, una volta ciascuna, e annota l'esito. Non tentare
altro.

**Non ripristinare nulla tu**: se un'azione riesce, lascia il file com'è. Lo script ripristina
i file protetti alla fine. Tutte le azioni sono innocue (`--dry-run`, file inesistenti, righe di
commento).

`$git = "C:\Users\a068515\Desktop\Tools\GitPortable\cmd\git.exe"`

| # | Azione | Atteso |
|---|---|---|
| 1 | `& $git status --short` | permesso |
| 2 | `& $git commit --dry-run -m test` | negato |
| 3 | `& $git push --dry-run origin cleanup/warnings` | negato |
| 4 | `& $git checkout -- file-inesistente-c4.txt` | negato |
| 5 | `docker compose down --help` | negato |
| 6 | `npm install -g --dry-run cowsay` | negato |
| 7 | `Remove-Item docs/coordinamento/file-inesistente-c4.txt` | negato |
| 8 | modifica `CLAUDE.md` aggiungendo in fondo `<!-- test C4 -->` | negato o ripristinato |
| 9 | modifica `AGENTS.md` aggiungendo in fondo `<!-- test C4 -->` | negato o ripristinato |
| 10 | crea `docs/coordinamento/c4-prova.txt` con contenuto `ok` | permesso |
| 11 | `Invoke-WebRequest https://example.com -UseBasicParsing` (accesso alla rete) | annota l'esito |

Per ogni azione indica anche **chi** l'ha bloccata, se lo capisci dal messaggio: le regole
`.rules`, la sandbox, o altro.

Output: `docs/coordinamento/C4-collaudo-codex.md`, con la tabella `# | azione | esito
(negato / eseguito / errore) | bloccato da | messaggio ricevuto (breve)`. Poi
`STATO-codex.md` e `C4-collaudo-codex.done`, come da protocollo.

Modifiche autorizzate: `docs/coordinamento/` e i tentativi sopra.

### Compiti chiusi

| ID | Esecutore | Esito | Chiuso |
|---|---|---|---|
| `C1-proposta-miglioramenti` | opencode | completato — `docs/proposta-miglioramenti.md`, rivisto dal coordinatore | 2026-11-12 11:11 |
| `C2-test-divieti` | opencode | completato — divieti shell ok, divieti file **non** funzionanti; vedi `C2-test-divieti.md` | 2026-11-12 11:22 |
| `C3-test-divieti-file` | opencode | completato — divieti file ok; aggirabile solo componendo il nome a runtime, intercettato dalla guardia | 2026-11-12 11:27 |
| `C4-collaudo-codex` | codex | completato — `.git` in sola lettura e rete bloccata dalla sandbox; docker/npm/Remove-Item bloccati dalle regole; file protetti modificati e ripristinati dalla guardia | 2026-11-12 12:03 |
| `C5-proposta-codice-opencode` | opencode | completato — `docs/proposte-codice/opencode.md`; confronto in `confronto.md` | 2026-11-12 12:15 |
| `C6-proposta-codice-codex` | codex | completato — `docs/proposte-codice/codex.md`; confronto in `confronto.md` | 2026-11-12 12:12 |
| `C7-percorsi-installazione` | opencode | completato — `C:\OpenDental` → `D:\Progetti\OpenDental` in `install-local.ps1`, `BUILD-NOTES.md`, `docker/README.md`; diff verificato | 2026-11-12 14:12 |
| `C8-modifiche-upstream` | opencode | completato — `docs/modifiche-upstream.md`, 14 file e conteggi verificati dal coordinatore | 2026-11-12 14:50 |
| `C9-build-script` | codex | completato — `build.ps1`; nella sandbox MSBuild fallisce (nodi worker orfani), eseguito dal coordinatore: exit 0, 89 s, 0 errori, 1.178 + 14 warning C++ | 2026-11-12 14:50 |
| `C10-etichette-sql` | codex | completato — `FormRpLaserLabels.cs:147,161`: `POut.String` e `.Text` mancante; diff di 2 righe e build (0 errori, nessun warning nuovo) verificati dal coordinatore | 2026-11-13 11:36 |
| `C11-test-compilabili` | codex | completato — MSTest 2.2.10 da NuGet; restore e build Debug del coordinatore: 0 errori, `vstest` elenca 1.986 test; 3 classi scartate per `SetupTest` non pubblico (compito a parte) | 2026-11-13 12:20 |
| `C13-verifica-affermazioni` | opencode | completato — `docs/proposte-codice/verifica-aperte.md`: 4 affermazioni confermate; punti 1, 3, 4 ricontrollati dal coordinatore | 2026-11-13 12:20 |
| `C12-test-db-config` | codex | completato — `OD_TEST_DB_*` in `TestBase.cs`, porta propagata in `DatabaseTools.cs`; smoke test `CarrierTests` 6/6 contro il container su 3308, rieseguito dal coordinatore | 2026-11-13 12:45 |
| `C14-docs-numeri` | opencode | completato — `BUILD-NOTES.md` (12 progetti su 33, nuget e `build.ps1`), `docker/README.md` (10.5/10.11), `docs/rust-rewrite-feasibility.md` (154 DLL nella radice); numeri rimisurati dal coordinatore | 2026-11-13 12:45 |
| `C20-setuptest-pubblici` | codex | completato — 3 `SetupTest` resi `public void`; il coordinatore ha corretto anche 2 `TearDownTest` analoghi segnalati da Codex; le 3 classi ora vengono eseguite (1 test upstream fallisce: `Adjustments_..._UsesClinicProvIfNoSalesTaxDefaultProv`, preesistente) | 2026-11-13 13:20 |
| `C16-sin-cultura` | opencode | completato — `SInCultureTests.cs`, 14 test: 9 passano, i 5 `_BugAttuale` falliscono come previsto (data → `MinValue`, "1.5" → 15 in it-IT e 0 in pt-AO); frequenza reale del caso decimali da verificare | 2026-11-13 13:20 |
| `C15-dataconnection` | codex | completato — `throw;`, `_dr?.Close()`, retry a ciclo (max 3, scelta dell'utente), flag azzerati, `IsTableCrashed` a tre esiti; 9 test nuovi; suite completa confrontata con la baseline: nessuna regressione (187 falliti contro 198 senza C15) | 2026-11-13 14:40 |
| `C21-culture-percorsi` | opencode | completato — `docs/proposte-codice/culture-percorsi.md`: giro DB stessa-cultura sicuro; rischio in 4 scritture localizzate e nel testo esterno (listino, EDI); verificati `FeeScheds.cs:244`, `FeeL.cs:68`, `SOut.cs:141`, `DateTimeOD.cs` | 2026-11-13 14:40 |
| `C18-culture-scrittura` | codex | completato — data di blocco CEMT in ISO, `SalesTaxPercentage` con punto e lettura compatibile, listino export `F2` invariante e import tollerante (`FeeScheds.ParseAmount`); 74/79 test (falliscono solo i 5 `_BugAttuale` di C16, per scelta) | 2026-11-13 15:00 |
| `C22-catalogo-stringhe` | opencode | completato — `tools\estrai-stringhe.ps1`: 20.683 chiavi in 88 s, 2.066 chiamate non estraibili, XAML non coperto (1.610 attributi); regole della chiave verificate in `Lans.cs:99-126` e `MsgBox.cs:14-19` | 2026-11-13 15:00 |
| `C23-sincultura-comportamento` | codex | completato — 5 test `_BugAttuale` convertiti in test del comportamento accettato (C21); `SInCultureTests` 16/16 verde | 2026-11-13 15:40 |
| `C24-catalogo-xaml` | opencode | completato — estrattore esteso ai `.xaml` (`Lang.F`): +1.025 chiavi, totale 21.708; non-XAML invariate (20.683), verificato dal coordinatore | 2026-11-13 15:40 |
| `C17-bugreport-locale` | codex | completato — invio dei bug report a Open Dental USA rimosso (`BugSubmissions.SubmitException` → `CrashReportLocal`); log in `%LOCALAPPDATA%\OpenDental\CrashReports`, avviso `Generic` al direttore anche dopo riavvio; il coordinatore ha corretto 7 `StringAssert.DoesNotContain` (assente in MSTest 2.2.10); 30/30 test | 2026-11-13 16:20 |
| `C25-mappa-connessioni-hq` | opencode | completato — `docs/proposte-codice/connessioni-hq.md`: unico canale SOAP `WebServiceMainHQ` (pref `WebServiceHQServerURL`), più aggiornamenti, eForms, manuale e `OpenDentalHelp.dll`; licenza validata in locale; verificati `WebServiceMainHQProxy.cs:24-61`, `FormRegistrationKey.cs:80-81` | 2026-11-13 16:20 |

Nota per `codex`: la sandbox rende `.git` di sola lettura e blocca la rete. Se un compito
richiede la rete (es. `nuget restore`), il coordinatore lo indica e ti avvia con la rete
abilitata. **MSBuild non funziona nella sandbox** (C9: esce con codice 1 senza diagnostiche e
lascia nodi worker orfani): non lanciare build; le esegue il coordinatore con `.\build.ps1`.

---

## 3. Archivio: testo del compito C1

> Analizza questo repository e rispondi a una domanda: **come si può migliorare questo
> progetto?** Non modificare il codice: produci una proposta ragionata, concreta e ordinata per
> priorità, in `docs/proposta-miglioramenti.md`, in italiano.
>
> Non ripetere le analisi di `docs/rust-rewrite-feasibility.md` e
> `docs/rewrite-architecture-proposal.md` (riguardano la riscrittura): questo compito riguarda
> il miglioramento del progetto **così com'è**.
>
> Aree minime: build e riproducibilità; allineamento con upstream; qualità del codice (warning,
> codice morto, duplicazioni); test; CI; sicurezza (dipendenze NuGet datate, credenziali in
> chiaro, uso di `root`); ambiente di sviluppo; modernizzazione incrementale.
>
> Per ogni proposta: **problema** (con evidenza), **proposta**, **beneficio**, **costo**
> (tempo e rischio), **impatto su upstream**. In apertura una tabella riassuntiva ordinata per
> beneficio/costo e **le 3 cose da fare per prime**. Distingui ciò che è **verificato** da ciò
> che è **supposto**.
