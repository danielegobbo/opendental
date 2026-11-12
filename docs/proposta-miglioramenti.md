# Proposta di miglioramenti — Open Dental 24.3 (fork)

**Data:** 12 novembre 2026
**Repository:** fork privato di Open Dental 24.3, branch di lavoro `cleanup/warnings`
**Base upstream:** `24_3`, commit `d804c19` (*version 24.3.63.0*)
**Perimetro:** migliorare il progetto **così com'è**. Non è una proposta di riscrittura: le analisi
in `docs/rust-rewrite-feasibility.md` e `docs/rewrite-architecture-proposal.md` restano valide e
non vengono ripetute qui.

---

## Sintesi

| # | Proposta | Beneficio | Costo | Rischio | Impatto upstream |
|---|---|---|---:|---|---|
| P1 | Sicurezza: dipendenze, segreti e privilegi DB | Chiude 2 vulnerabilità (1 high, 1 moderate) e riduce l'esposizione di credenziali | 0,5–1 g | Medio | Basso/Medio: cambia DLL in `Required dlls\` e un `packages.config` |
| P2 | Un solo comando per build + install | Elimina la sequenza manuale e gli errori di copia DLL | 0,5 g | Basso | Nessuno: file nuovo |
| P3 | Rendere compilabili ed eseguibili i test | Sblocca verifica automatica e CI | 1–2 g | Medio | Basso: tocca solo test |
| P4 | CI GitHub Actions (build + smoke test) | Impedisce regressioni di build e test | 1–2 g | Medio | Nessuno: `.github/` nuovo |
| P5 | Isolare gli adattamenti di build e gestire l'upstream | Riduce i conflitti sui futuri rilasci `24_4`/`25_x` | 1–2 g | Medio | **Molto positivo** |
| P6 | Baseline warning e pulizia mirata | Log leggibili, meno bug latenti | 1–3 g | Basso/Medio | Medio: molti file upstream |
| P7 | Rimuovere codice morto e progetti orfani | Meno confusione, repo più piccolo | 2–4 h | Basso | Medio/alto se si toccano file upstream |
| P8 | Documentazione di sviluppo e `.editorconfig` | Onboarding sotto l'ora, stile coerente | 2–4 h | Basso | Nessuno |
| P9 | Modernizzazione incrementale | Piattaforma più sostenibile senza riscrittura | settimane | Alto | Medio |
| P10 | Correggere i numeri nella documentazione | Evita decisioni basate su dati sbagliati | 0,5 h | Basso | Nessuno |

La tabella è ordinata per rapporto beneficio/costo decrescente: P1–P4 sono le priorità,
P5–P8 il consolidamento, P9–P10 il lungo periodo.

### Le 3 cose da fare per prime

1. **P1 — aggiornare `Newtonsoft.Json` e `MySqlConnector` e ridurre l'esposizione delle
   credenziali.** È il rapporto beneficio/costo migliore: vulnerabilità note in una applicazione
   che gestisce dati sanitari, con intervento circoscritto e verificabile.
2. **P2 — scrivere `build.ps1`.** Oggi la build funziona, ma solo se si ricordano tre comandi
   MSBuild, il progetto C++ e la copia manuale di tre DLL. Un solo comando rende il progetto
   utilizzabile da chiunque e riduce il rischio di build “quasi giusta”.
3. **P3 — sistemare `UnitTests` e far girare uno smoke test.** La suite esiste (2.035 test), ma
   oggi non compila per un riferimento MSTest non risolto. Senza questo, P4 (CI) non può
   esistere.

Subito dopo: **P5** (protezione dei futuri upgrade) e **P6** (warning).

### Quick win fuori classifica

- Sostituire l'immagine `adminer:latest` con una versione fissata.
- Aggiungere un controllo di segreti in pre-commit (le config di esempio contengono password in
  chiaro).
- Eliminare `DataClassesOld` (12 file, non referenziato da nessun progetto).
- Aggiornare i numeri di `BUILD-NOTES.md` e `docker/README.md` (vedi P10).

---

## Cosa ho verificato e cosa resta da verificare

### Verificato con comandi eseguiti

- Build **Release | x86** di `OpenDental\OpenDental.csproj`: **0 errori**, **1.178 warning**,
  durata del rebuild completo **2,4 minuti** su questa macchina. Output:
  `OpenDental\bin\Release\OpenDental.exe` (17.953.280 byte).
- Warning per progetto: `CodeBase` 606, `OpenDentBusiness` 257, `OpenDental` 248,
  `WpfControlsOD` 33 (+33 duplicati dal progetto temporaneo `_wpftmp`), `OpenDentalCloud` 1.
- Build **Debug | x86** di `UnitTests\UnitTests.csproj`: **fallita** con
  `error CS0234` in `UnitTestsCore\Misc\MiscTestUtils.cs(8,17)` — namespace
  `Microsoft.VisualStudio` non trovato.
- Build di `OpenDentBusiness.Tests`: **fallita** con `error MSB3644` — manca il targeting pack
  .NET Framework 4.0.
- `OpenDental.sln`: **33 progetti**, di cui **12** puntano a progetti proprietari assenti dal
  fork (`xEHR`, `xCDT`, `xODCrypt`, `OpenDentalSocket`, `OpenDentalWebCore`,
  `OpenDentBusiness.ODXam`, `xODApi`, `xBridges`, `xImagingDeviceManager`,
  `OpenDentBusiness.WebApis`, `OpenDentalHelp`, `VirtualWeb`).
- **Nessun file di CI** trovato: niente `.github/`, `.gitlab-ci.yml`, `azure-pipelines.yml`.
- **Nessun `.editorconfig`** nel repository.
- Conteggi: **8.440 file tracciati**, **198,6 MB**; **5.955 file `.cs`**,
  **1.726.029 righe** totali, **1.412.719** non-designer, **1.241** file designer
  (**313.310 righe**).
- Test: **2.035 `[TestMethod]`**, **125 `[TestClass]`**, **182 file** in `UnitTests`;
  **0 `[Ignore]`**, **0 `TestCategory`**, **0 `Assert.Inconclusive`**.
- `Required dlls\`: **169 DLL** (173 file, 73,4 MB).
- `DataClassesOld`: 12 file, ~52 KB, **non referenziato** da nessun `.csproj` né dal `.sln`.
- Interrogazione OSV del 12/11/2026: `Newtonsoft.Json` **10.0.3** e **12.0.3** hanno
  `GHSA-5crp-9r3c-p9vr` (severity **HIGH**); `MySqlConnector` **2.3.7** ha
  `GHSA-473q-m89c-ghf8` (severity **MODERATE**, password in chiaro in TLS
  zero-configuration). `MySqlConnector` 2.7.0 non risulta vulnerabile nella stessa query.
- Il branch `cleanup/warnings` ha 2 commit (CS0105 e CS0168) ma resta **1 warning CS0105
  distinto** (2 righe, per via del progetto temporaneo `_wpftmp`) e restano **76 CS0168**;
  la pulizia è quindi parziale.
- `upstream` è configurato come remote, ma non ci sono ref `upstream/*` fetchati; il branch
  `24_3` contiene già 12 commit locali oltre `d804c19`.

### Non verificato / supposto

- Durata e stabilità dell'intera suite: non è stato possibile eseguirla perché il progetto test
  non compila. La stima “2035 test, molti dei quali integration” è basata sul codice, non su
  un run completo.
- Comportamento di `MySqlConnector` 2.7.0 con il codice attuale: l'API 2.x è compatibile, ma
  va provata contro il database Docker e con i test.
- Fattibilità CI su runner GitHub-hosted Windows: la parte build è ragionevole; per il database
  servirà installare MariaDB nativamente o usare un runner self-hosted con Docker, perché i
  runner Windows non hanno il pattern dei service container Linux.
- Stime di costo in ore/giorni: sono ordini di grandezza, non misure.

---

## P1 — Sicurezza: dipendenze, segreti e privilegi DB

**Problema**

Due componenti usati dal progetto sono in versioni con vulnerabilità note (query OSV del
12/11/2026):

| Componente | Versione attuale | Vulnerabilità | Uso |
|---|---|---|---|
| `Newtonsoft.Json` | 12.0.3 in `Required dlls\Newtonsoft.Json.dll`; 10.0.3 in `SlowQueryLogTool\packages.config` | `GHSA-5crp-9r3c-p9vr` (HIGH) | serializzazione in tutta l'app / tool |
| `MySqlConnector` | 2.3.7 in `Required dlls\MySqlConnector.dll` | `GHSA-473q-m89c-ghf8` (MODERATE) | connessione MySQL/MariaDB |

`MySql.Data 6.9.9` (pacchetto di `RdlEngine`) non ha vulnerabilità nella query OSV, ma è una
versione molto vecchia e fuori manutenzione: va trattata come debito tecnico, non come
emergenza. `ODR` usa invece `MySql.Data` 8.0.11 da `Required dlls\`.

Inoltre `docker-compose.yml` usa `adminer:latest`, quindi una ricostruzione può cambiare
immagine senza che il repository lo registri.

Sul fronte credenziali e privilegi:

- `FreeDentalConfig.xml` e `OpenDentServerConfig.xml`, tracciati nel repo, contengono password
  di esempio in chiaro;
- `install-local.ps1` ha default `root` / `opendental` e scrive la password in chiaro nel
  `FreeDentalConfig.xml` di destinazione;
- l'applicazione e il container usano l'utente `root`; `docker/README.md` spiega che
  `SET GLOBAL sql_mode=''` e `default-storage-engine=MyISAM` richiedono privilegi elevati.

Sono scelte accettabili per un ambiente di sviluppo locale, ma non per una produzione o per un
fork che gestisce dati sanitari.

**Proposta**

1. Aggiornare `Required dlls\Newtonsoft.Json.dll` a **13.0.3** (nessuna vulnerabilità OSV) e
   `SlowQueryLogTool\packages.config` a `Newtonsoft.Json` 13.0.3.
2. Aggiornare `Required dlls\MySqlConnector.dll` a **2.7.0+** (la query OSV non segnala
   vulnerabilità per 2.7.0). Verificare il binding nelle csproj che usano la DLL e le
   dipendenze transitive (`System.Memory`, `System.Threading.Tasks.Extensions`): la 2.7.0
   potrebbe richiedere versioni più recenti di quelle presenti in `Required dlls\`.
3. Fissare `adminer` a una versione precisa (es. `adminer:4.8.1`) e, se possibile, fissare
   anche il digest di `mariadb:10.11`.
4. Eseguire una regressione minima: avvio dell'app, connessione al DB Docker, upgrade schema
   24.1 → 24.3, login, apertura di una scheda paziente.
5. Aggiungere in CI (P4) un controllo OSV/NuGet sulle dipendenze.
6. Sostituire le password di esempio in `FreeDentalConfig.xml` e `OpenDentServerConfig.xml` con
   placeholder evidenti (es. `CHANGE_ME`), e aggiungere un controllo di segreti in pre-commit
   (es. `gitleaks` o `detect-secrets`).
7. Non hardcodare la password nel `FreeDentalConfig.xml` di produzione: usare variabili
   d'ambiente o DPAPI, con fallback documentato per lo sviluppo.
8. Creare un utente MySQL dedicato all'applicazione, con i soli privilegi necessari, e tenere
   `root` solo per l'inizializzazione del container. Documentare i privilegi richiesti da
   `SET GLOBAL` e dalle migrazioni.

**Beneficio**

Chiude due vulnerabilità in componenti che trattano dati e connessioni; riduce il rischio di
fornitura (immagini non pin-ate), l'esposizione di credenziali e l'uso indiscriminato di `root`.
Rende più sicuro anche un eventuale deployment fuori dalla macchina di sviluppo.

**Costo**

0,5–1 giorno. Rischio medio: la sostituzione di `MySqlConnector` tocca il percorso critico di
connessione, quindi serve una prova reale contro il database.

**Impatto su upstream**

Basso/medio. Le DLL in `Required dlls\` sono già un adattamento locale; l'aggiornamento va
tenuto in un commit separato e documentato, così un futuro merge upstream non lo confonde con
il codice applicativo. `SlowQueryLogTool` non è nella solution: se il tool non serve, valutare
la rimozione invece dell'aggiornamento. La sostituzione delle password di esempio tocca file
upstream: farla in un commit separato o limitarsi ai placeholder, senza cambiare la struttura
dei file.

---

## P2 — Un solo comando per build + install

**Problema**

La build richiede oggi una sequenza non ovvia:

```powershell
$msb = "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\MSBuild\Current\Bin\MSBuild.exe"
& $msb OpenDental\OpenDental.csproj /p:Configuration=Release /p:Platform=x86 /m
& $msb Direct2dWrapper\Direct2dWrapper.vcxproj /p:Configuration=Release /p:Platform=Win32
.\install-local.ps1 -Target C:\OpenDental -Launch
```

`install-local.ps1` copia il build e aggiunge `Hunspellx86.dll`, `Hunspellx64.dll` e
`Direct2dWrapper.dll`, ma **non** compila. Chi dimentica il progetto C++ o la copia delle DLL
ottiene un'app che parte e fallisce a runtime. La documentazione è corretta, ma il processo è
manuale e quindi fragile.

**Proposta**

Aggiungere `build.ps1` alla radice, con parametri:

```powershell
.\build.ps1                         # build Release x86 + wrapper nativo
.\build.ps1 -Install -Launch        # build + install-local.ps1 -Launch
.\build.ps1 -Configuration Debug    # build Debug (per i test)
.\build.ps1 -Restore               # nuget restore se packages\ manca
.\build.ps1 -Test                  # build Debug + vstest (dopo P3)
```

Lo script deve:

- trovare MSBuild con `vswhere` o con il percorso noto di Build Tools, con messaggio chiaro se
  manca;
- verificare che `packages\` esista, senza rieseguire restore inutili;
- compilare `OpenDental.csproj` e `Direct2dWrapper.vcxproj` nell'ordine corretto;
- copiare le tre DLL native nell'output;
- chiamare `install-local.ps1` solo se richiesto;
- restituire exit code non-zero al primo errore.

**Beneficio**

Onboarding riproducibile, meno errori “a runtime”, base pronta per la CI. È anche il punto in
cui centralizzare le opzioni di warning (P6) e il restore (P5).

**Costo**

0,5 giorno. Rischio basso: non modifica il codice applicativo.

**Impatto su upstream**

Nessuno: è un file nuovo. Se lo script contiene percorsi specifici della macchina, usare
`vswhere`/variabili d'ambiente invece di hardcodarli.

---

## P3 — Rendere compilabili ed eseguibili i test

**Problema**

`UnitTests` è la suite principale (MSTest, 2.035 test), ma **non compila**:

```
UnitTestsCore\Misc\MiscTestUtils.cs(8,17): error CS0234:
Il tipo o il nome dello spazio dei nomi 'VisualStudio' non esiste nello spazio dei nomi 'Microsoft'.
```

La causa è il riferimento:

```xml
<Reference Include="Microsoft.VisualStudio.QualityTools.UnitTestFramework,
           Version=10.0.0.0, Culture=neutral, PublicKeyToken=b03f5f7f11d50a3a, ..." />
```

La DLL installata con Build Tools è **17.0.34602.162**, non 10.0.0.0; inoltre il riferimento non
ha `HintPath`. Lo stesso riferimento è presente anche in `UnitTests`.

Il secondo progetto, `OpenDentBusiness.Tests`, è un residuo storico:

- **non è nella solution**;
- target **.NET Framework 4.0**, non installato (`MSB3644`);
- referenzia `..\OpenDentServer\OpenDentServer.csproj`, che **non esiste** (il progetto reale è
  `OpenDentalServer`);
- usa NUnit 2.4 e classi di data access vecchie.

**Proposta**

1. Sostituire il riferimento all'assembly MSTest con i pacchetti NuGet
   `MSTest.TestFramework` e `MSTest.TestAdapter` (versione compatibile con net48), oppure
   aggiungere `HintPath` + `SpecificVersion=False` alla DLL del Test Platform. La prima opzione
   è preferibile perché non dipende dal percorso di Visual Studio.
2. Rimuovere o archiviare `OpenDentBusiness.Tests`: non è nella solution, non compila e non è
   il posto giusto per i test attuali. Se si vuole conservarlo, retarget a net48 e correggere il
   riferimento a `OpenDentalServer`, ma il rapporto beneficio/costo è basso.
3. Rendere configurabile la connessione del test. Oggi `UnitTests\Misc\TestBase.cs` e
   `UnitTestsCore\Misc\DatabaseTools.cs` usano `localhost:3306`, utente `root`, password vuota.
   Aggiungere override da variabili d'ambiente (`OD_TEST_DB_HOST`, `OD_TEST_DB_PORT`,
   `OD_TEST_DB_USER`, `OD_TEST_DB_PASSWORD`) mantenendo i default attuali.
4. Introdurre categorie/skip per i test che dipendono da servizi esterni (email, eServices,
   ecc.): oggi ci sono **0 `[Ignore]`** e **0 `TestCategory`** su 2.035 test, quindi non è
   possibile separare “suite veloce” e “suite completa”.
5. Eseguire prima uno smoke test (es. `CarriersTests` e un blocco di test di dominio), misurare
   la durata, poi allargare.

**Beneficio**

Sblocca la CI, permette di verificare le modifiche e rende misurabile il debito. La suite è già
scritta: il costo maggiore è la configurazione, non la scrittura dei test.

**Costo**

1–2 giorni. Rischio medio: alcuni test potrebbero dipendere da dati, servizi o account esterni;
va misurato un sottoinsieme stabile.

**Impatto su upstream**

Basso. Le modifiche sono confinate a `UnitTests`/`UnitTestsCore` e a un `packages.config`. Il
progetto `OpenDentBusiness.Tests` è fuori solution, quindi la rimozione non tocca la build
principale.

---

## P4 — CI GitHub Actions (build + smoke test)

**Problema**

Non esiste alcuna pipeline. Il fork ha già 12 commit locali e una build che richiede know-how;
senza CI ogni modifica viene verificata solo manualmente. I test non sono eseguibili, quindi
neanche un job “solo test” sarebbe verde oggi.

**Proposta**

Due workflow separati:

1. **`build.yml`** — runner `windows-latest`:
   - checkout;
   - setup NuGet/MSBuild (o uso di Visual Studio 2022 preinstallato sul runner);
   - restore dei tre `packages.config`;
   - `build.ps1` (P2) in Release x86;
   - build di `UnitTests` in Debug;
   - upload dell'artefatto `OpenDental\bin\Release`.
2. **`test.yml`** — runner Windows con MariaDB:
   - installazione di MariaDB (Chocolatey o binario portable) con `root` senza password;
   - creazione del database `unittest243`;
   - `vstest` su uno smoke test iniziale, poi suite completa;
   - cache di `packages\`.

Ostacoli da mettere in conto:

- i runner Windows non supportano i service container Linux: MariaDB va installata
  nativamente o si usa un runner self-hosted con Docker;
- 2.035 test e dipendenze esterne: senza categorie (P3) la suite completa sarà lenta e
  potenzialmente instabile;
- 169 DLL e 198,6 MB di repo: il checkout è gestibile, ma conviene la cache dei pacchetti;
- le DLL proprietarie sono già nel repo, quindi non serve accesso a feed o licenze esterne per
  compilare.

**Beneficio**

Blocca regressioni di build e test, rende verificabili le proposte P1/P5/P6, e dà un segnale
oggettivo sullo stato del fork.

**Costo**

1–2 giorni dopo P3. Rischio medio: la parte DB è la più delicata.

**Impatto su upstream**

Nessuno: `.github/` è nuovo. Se in futuro il fork diventa pubblico, valutare se esporre i
workflow o tenerli solo nel fork privato.

---

## P5 — Isolare gli adattamenti di build e gestire l'upstream

**Problema**

Il commit `2194a54` modifica **6 `.csproj`** per sostituire `ProjectReference` a progetti
proprietari assenti con `Reference` + `HintPath` verso `Required dlls\`, e aggiunge le
configurazioni x86 a `WpfControlsOD`. Sono modifiche necessarie, ma:

- toccano file upstream che cambiano spesso;
- il branch `24_3` del fork contiene già build, Docker, install script e documentazione sopra
  `d804c19`, quindi non è più un mirror pulito;
- il remote `upstream` è configurato ma non ci sono ref `upstream/*` fetchati;
- non esiste una procedura scritta per importare `24_4`/`25_x`.

**Proposta**

1. Definire una branch strategy esplicita:
   - `upstream/24_3` (o `vendor/24_3`): mirror del repo OpenDental, senza modifiche;
   - `local/24_3`: fork con build adaptation, Docker, script e docs;
   - `feature/*`: lavoro ordinario.
2. Documentare il ciclo di import:
   ```powershell
   git fetch upstream
   git switch local/24_3
   git merge upstream/24_4        # o rebase, decidere una volta e scriverlo
   git push origin local/24_3
   ```
3. Valutare la sostituzione delle modifiche ai `.csproj` con un `Directory.Build.targets`
   condizionale che, se il progetto proprietario non esiste, rimuove il `ProjectReference` e
   aggiunge il `Reference` alla DLL. In questo modo i `.csproj` upstream restano intatti.
   È una proposta da prototipare: va verificata la precedenza di `Directory.Build.targets`
   rispetto a `ResolveProjectReferences`.
4. In alternativa (più semplice, meno elegante): mantenere un singolo commit `build: adapt...`
   sul branch locale e un file `patches/local-build.patch` rigenerabile con
   `git format-patch`.
5. Aggiungere al `build.ps1` un controllo che avvisi se i `.csproj` sono stati modificati
   rispetto al commit di adattamento.

**Beneficio**

Riduce il costo dei futuri upgrade, che è il rischio principale di un fork privato. Rende
esplicito cosa è “codice Open Dental” e cosa è “adattamento locale”.

**Costo**

1–2 giorni. Rischio medio: la rimozione dei `ProjectReference` via MSBuild va testata su tutti i
progetti coinvolti.

**Impatto su upstream**

**Molto positivo**: è esattamente la proposta che rende sostenibile il fork. Se non si adotta
`Directory.Build.targets`, almeno la branch strategy e la documentazione vanno fatte.

---

## P6 — Baseline warning e pulizia mirata

**Problema**

La build Release genera **1.178 warning**, distribuiti così:

| Codice | Numero | Significato |
|---|---:|---|
| CS1591 | 566 | commento XML mancante su membro pubblico |
| CS0618 | 129 | uso di API obsoleta |
| CS1570 | 118 | commento XML malformato |
| CS1587 | 90 | commento XML fuori posto |
| CS0168 | 76 | variabile dichiarata ma non usata |
| CS0414 | 52 | campo assegnato ma mai usato |
| CS0169 | 47 | campo mai usato |
| CS0162 | 16 | codice non raggiungibile |
| CS0612 | 16 | membro obsoleto |
| CS1572/1573 | 26 | tag XML `param` errati |
| altri | ~42 | CS0108, CS1658, CS0219, CS0067, CS8632, CS1690, ... |

Due osservazioni:

- **809 warning (69%) sono di documentazione XML** (`CS1591`, `CS1570`, `CS1587`, `CS1572`,
  `CS1573`, `CS1574`, `CS1584`, `CS1658`). Non indicano bug: indicano che i file
  `DocumentationFile` sono attivi su progetti con documentazione incompleta.
- **202 warning (17%) sono codice morto o quasi** (`CS0168`, `CS0414`, `CS0169`, `CS0162`,
  `CS0219`, `CS0067`). Questi sì, possono nascondere refusi.

Il branch `cleanup/warnings` ha corretto solo una piccola parte: restano **76 CS0168** e
**1 CS0105 distinto** (2 righe in `WpfControlsOD\Logic\PrinterL.cs`, per via del progetto
temporaneo `_wpftmp`), quindi la campagna non è finita.

**Proposta**

1. Pubblicare una baseline: `build.ps1 -Warnings` salva il log e produce un riepilogo per
   codice/progetto.
2. Sopprimere i warning di documentazione **solo nella build locale** (es.
   `/p:NoWarn=1591;1570;1587;1572;1573;1574;1584;1658`) oppure disattivare
   `DocumentationFile` nei progetti che non producono documentazione. Non toccare i `.csproj`
   upstream se non necessario.
3. Pulire in batch i warning reali, partendo dai più sicuri: `CS0105`, `CS0168`, `CS0219`,
   `CS0162`, poi `CS0169`/`CS0414`. Evitare di mescolare pulizia e cambi funzionali.
4. Non inseguire `CS0618` in blocco: sono API deprecate upstream e la sostituzione richiede
   comprensione del dominio. Vanno trattate caso per caso.
5. Dopo la pulizia, valutare `TreatWarningsAsErrors` solo per i progetti nuovi o per un
   sottoinsieme stabile, non per tutto il fork.

**Beneficio**

Log leggibili, meno rumore, individuazione più facile di errori reali. La pulizia dei 202
warning “veri” è un lavoro misurabile e a basso rischio.

**Costo**

1–3 giorni per i warning reali; le suppressioni sono 1 ora. Rischio basso/medio.

**Impatto su upstream**

Medio. Ogni modifica a file upstream aumenta i conflitti. Conviene tenere la pulizia in commit
piccoli e separati, e non mescolarla con P5. I warning di documentazione è meglio sopprimerli
localmente che correggere 566 commenti.

### Duplicazioni

**Problema**

Non ho trovato file `.cs` identici: l'hash SHA-256 dei 5.955 file produce **0 gruppi di
duplicati esatti**. La duplicazione reale è strutturale:

- ogni tabella ha tre rappresentazioni (`TableTypes`, `Crud` generato, `Data Interface`);
- ci sono migliaia di query SQL in stringhe C# e pattern di accesso dati ripetuti;
- esistono controlli/form legacy `*Old` e progetti fuori solution che replcano parti di
  funzionalità.

Non è una duplicazione “meccanica” da eliminare con uno script: richiede comprensione del
dominio e aumenta il rischio di regressione.

**Proposta**

Non avviare una campagna di deduplicazione. Limitarsi a:

- eliminare `DataClassesOld` (P7);
- usare i pattern esistenti (`PIn`/`POut`, `Cache*`, `Meth.*`) invece di copiare helper;
- generare il CRUD con `xCrudGenerator` invece di scriverlo a mano;
- misurare eventuali duplicazioni solo sui nuovi progetti, con uno strumento tipo `jscpd`.

**Beneficio**

Evita un lavoro ad alto rischio e basso ritorno, e concentra l'attenzione sulla duplicazione
che conta: quella tra codice nuovo e pattern consolidati.

**Costo**

0 ore per la deduplicazione; 0,5 ora per aggiungere il controllo sui nuovi progetti. Rischio
basso.

**Impatto su upstream**

Nessuno, se ci si limita a nuove regole e a `DataClassesOld` (già fuori build).

---

## P7 — Rimuovere codice morto e progetti orfani

**Problema**

- `DataClassesOld\` contiene 12 file (~52 KB) con vecchie copie di `PIn`, `POut` e classi
  storiche. **Non è referenziato da nessun `.csproj` né dal `.sln`**: è codice morto certo.
- `OpenDentBusiness.Tests` non è nella solution, target .NET 4.0 e ha un `ProjectReference`
  rotto (vedi P3).
- Ci sono 71 file con `Old`/`old`/`Legacy` nel nome. Non tutti sono morti: alcuni sono usati
  (es. controlli legacy), quindi non vanno cancellati in blocco.
- Il repository contiene anche progetti non inclusi in `OpenDental.sln` (es.
  `OpenDentalWpf`, `MobileWeb`, `Rdl*`, `JobManagerDashboard`, `DocumentationBuilder`,
  `QueryExecutor`, `TestCanada`, `TestToothChart`). Alcuni sono strumenti utili, altri sono
  residui.

**Proposta**

1. Eliminare `DataClassesOld` (verificato non referenziato).
2. Archiviare o eliminare `OpenDentBusiness.Tests` (non in solution, non compila).
3. Fare un inventario dei progetti fuori solution: per ciascuno indicare “usato / non usato /
   storico” e spostare i non usati in un branch `archive/` invece di cancellarli subito.
4. Non toccare i file `*Old` upstream senza una verifica di riferimenti: la presenza di “Old”
   nel nome non prova che siano morti.

**Beneficio**

Meno confusione per chi esplora il repo, build e ricerche più veloci, meno falsi positivi nelle
analisi.

**Costo**

2–4 ore per `DataClassesOld` e `OpenDentBusiness.Tests`; l'inventario dei progetti è 1 giorno.
Rischio basso.

**Impatto su upstream**

Medio/alto se si eliminano file upstream. `DataClassesOld` è già fuori dalla build, quindi il
rischio è basso; i progetti fuori solution sono più delicati. Tenere le eliminazioni in un
commit separato e documentato.

---

## P8 — Documentazione di sviluppo e `.editorconfig`

**Problema**

Le informazioni esistono, ma sono sparse tra `README.md`, `BUILD-NOTES.md`,
`docker/README.md`, `install-local.ps1` e i nuovi `AGENTS.md`/`CLAUDE.md`. Un nuovo
sviluppatore deve leggere 5 file e ricostruire la sequenza. Inoltre non c'è `.editorconfig`:
chi usa un editor diverso da Visual Studio può introdurre spazi al posto dei tab o cambiare i
line ending, creando diff enormi.

**Proposta**

1. Aggiungere `docs/development.md` con:
   - prerequisiti (Windows, Build Tools, workload, Docker);
   - quickstart in 5 comandi;
   - build, test, run, troubleshooting;
   - branch strategy e procedura di import upstream (P5);
   - cosa fare se manca una DLL o se il DB è più nuovo del client.
2. Collegare `docs/development.md` dal `README.md` e da `AGENTS.md`.
3. Aggiungere `.editorconfig` con `indent_style = tab`, `end_of_line = crlf`,
   `charset = utf-8` per i file C#, e regole separate per `.md`/`.yml` se si vuole LF.
4. Aggiungere un `.gitattributes` se in futuro si vuole normalizzare, ma con cautela:
   `core.autocrlf=false` è deliberato.
5. Rimuovere o spostare in `docs/legacy/` i file `UpgradeLog*.htm`, `UpgradeLog.XML`,
   `tempCompNames.txt` e le configurazioni di esempio con credenziali.

**Beneficio**

Onboarding sotto l'ora, meno diff di rumore, una sola fonte di verità per i comandi.

**Costo**

2–4 ore. Rischio basso.

**Impatto su upstream**

Nessuno per i file nuovi; `.editorconfig` è un file nuovo e non tocca il codice. Le
configurazioni di esempio sono file upstream: spostarle/eliminarle aumenta i conflitti, quindi
meglio limitarsi a sostituire le credenziali con placeholder.

---

## P9 — Modernizzazione incrementale (senza riscrittura)

**Problema**

Il progetto è .NET Framework 4.8, WinForms/WPF, `packages.config`, 1,7 milioni di righe C# e
1.241 file designer. Una riscrittura totale è fuori portata (le analisi in `docs/` lo
documentano). Ma il codice è anche difficile da testare e da distribuire su piattaforme
moderne.

**Proposta**

Non riscrivere. Procedere per estrazioni piccole e reversibili:

1. **Nuove funzionalità** in progetti separati, possibilmente .NET 8/netstandard2.0, con
   interfacce verso il core .NET Framework.
2. **Librerie leaf** (`CodeBase`? `DataConnectionBase`?) da valutare per multi-target
   `net48;net8.0`, ma solo se le dipendenze WinForms/COM lo consentono. `CodeBase` usa
   WinForms e WebView2, quindi non è un candidato immediato.
3. **PackageReference** al posto di `packages.config` per i progetti leaf, iniziando da
   `SlowQueryLogTool` e `RdlEngine`.
4. **Test di dominio** estratti da `OpenDentBusiness` dove possibile, senza toccare la UI.
5. **Osservabilità**: log strutturato e metriche per i nuovi servizi, senza cambiare il core.

**Beneficio**

Piattaforma più sostenibile, senza il rischio di una riscrittura. Prepara il terreno se in
futuro si vuole esporre un'API o un frontend web.

**Costo**

Settimane/mesi, incrementale. Rischio alto se si prova a migrare il core o la UI in blocco.

**Impatto su upstream**

Medio. Le estrazioni di nuovi progetti sono a basso conflitto; le modifiche al core sono ad
alto conflitto. Tenere la modernizzazione fuori dai file upstream finché possibile.

---

## P10 — Correggere i numeri nella documentazione

**Problema**

Alcuni documenti riportano numeri non più allineati alla realtà:

- `BUILD-NOTES.md` dice **13** progetti proprietari mancanti; la solution ne ha **12** con path
  esterni assenti. (La versione precedente di `ISTRUZIONI.md` riportava lo stesso numero, ma il
  file ora contiene il protocollo di coordinamento.)
- `docs/rust-rewrite-feasibility.md` dice **154 DLL** in `Required dlls`; il conteggio attuale è
  **169 DLL** (173 file).
- `BUILD-NOTES.md` usa ancora il percorso Git `...\Tools\PortableGit\...`; su questa macchina
  il percorso corretto è `...\Tools\GitPortable\...`.
- `docker/README.md` parla di datadir MariaDB 10.5, mentre il `Dockerfile` usa
  `mariadb:10.11`; non è un errore funzionale (il datadir 10.5 è leggibile da 10.11), ma va
  spiegato per evitare confusione.

**Proposta**

Aggiornare i numeri e i percorsi, e aggiungere una nota “misurato il ...” con il comando usato.
Non serve riscrivere i documenti: bastano poche righe e un riferimento a `docs/development.md`.

**Beneficio**

Evita decisioni basate su dati sbagliati e riduce il tempo perso a verificare.

**Costo**

0,5 ora. Rischio nullo.

**Impatto su upstream**

Nessuno: sono documenti del fork.

---

## Roadmap consigliata

| Orizzonte | Attività | Risultato |
|---|---|---|
| **Settimana 1** | P1 (sicurezza), P2 (`build.ps1`), P10 (numeri) | Build e sicurezza sotto controllo |
| **Settimane 2–3** | P3 (test), P4 (CI build + smoke) | Prima pipeline verde |
| **Settimane 3–4** | P5 (branch strategy + isolamento build) | Upstream importabile |
| **Mese 2** | P6 (warning reali), P7 (dead code), P8 (docs/editorconfig) | Debito ridotto e onboarding |
| **Oltre** | P9 (modernizzazione incrementale) | Piattaforma più sostenibile |

## Criteri per misurare il successo

- `build.ps1` porta da checkout a `OpenDental.exe` avviato con un solo comando.
- `UnitTests` compila e uno smoke test gira in CI in meno di 15 minuti.
- `git merge upstream/24_4` produce conflitti solo nei file di adattamento noti, non in tutto
  il codice.
- La build Release scende sotto i 200 warning “reali” (esclusi quelli di documentazione XML).
- Le dipendenze con vulnerabilità HIGH/MODERATE note sono a zero nella scansione OSV.

---

## Appendice — comandi usati per le misure

```powershell
$msb = "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\MSBuild\Current\Bin\MSBuild.exe"

# Build principale (rebuild completo)
& $msb OpenDental\OpenDental.csproj /p:Configuration=Release /p:Platform=x86 /m /t:Rebuild /v:minimal

# Test (oggi fallisce)
& $msb UnitTests\UnitTests.csproj /p:Configuration=Debug /p:Platform=x86 /m /v:minimal
& $msb OpenDentBusiness.Tests\OpenDentBusiness.Tests.csproj /p:Configuration=Debug /p:Platform=AnyCPU /m

# Conteggi
git ls-files | Measure-Object
Get-ChildItem "Required dlls" -File -Recurse | Measure-Object
Select-String -Path <log> -Pattern 'warning (CS\d+)' -AllMatches
```

Le query OSV sono state fatte via `POST https://api.osv.dev/v1/query` con ecosistema `NuGet` e
versione esatta del pacchetto.

---

*Nessuna modifica al codice applicativo è stata effettuata. Il presente documento è l'output
del compito; lo stato e il segnale di fine sono in `docs/coordinamento/`. Non sono stati
eseguiti commit, push, né modifiche a `docker/.env` o `docker/data`.*
