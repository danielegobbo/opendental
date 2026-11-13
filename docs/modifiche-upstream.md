# File di Open Dental modificati dal fork

Aggiornato: 12 novembre 2026. Base upstream `vendor/24_3` = `d804c19` (*version 24.3.63.0*);
fork `local/24_3` (HEAD `f91acd9`).

Serve a chi fa il merge del prossimo rilascio: dice quali file di Open Dental il fork ha toccato,
con quale commit, perché, e quanto è probabile un conflitto. I file **nuovi** del fork (docker,
script, docs, agenti) non si scontrano con upstream: sono solo elencati in fondo.
Conteggi presi dallo stato **committato** di `local/24_3`: il lavoro non ancora committato
(`build.ps1`, `docs/piano-azione.md`, `docker/docker-compose.test.yml`) non è incluso.

## Comandi usati

```powershell
$git = "C:\Users\a068515\Desktop\Tools\GitPortable\cmd\git.exe"
cd D:\Progetti\opendental-src
& $git diff --stat --diff-filter=M d804c19 local/24_3                      # elenco + righe
& $git diff --numstat --diff-filter=M d804c19 local/24_3                   # +/-
& $git diff --name-status --diff-filter=DRT d804c19 local/24_3             # cancellati/rinominati
& $git diff -U0 d804c19 local/24_3 -- "*.cs"                               # righe cambiate
& $git log --oneline d804c19..local/24_3 -- <file>                         # commit per file
& $git log --oneline d804c19..local/24_3                                   # 18 commit del fork
& $git diff --name-status --diff-filter=A d804c19 local/24_3               # file nuovi
```

Risultato: **32 file** modificati (7 `.csproj`, 24 `.cs`, 1 `packages.config`), **350 righe
aggiunte / 258 rimosse** (14 file al 12/11; il 13/11 `FormRpLaserLabels.cs` di C10,
`DataConnection.cs` di C15, i 5 file di C18, i 4 file di C17 e i file dei test di C11, C12, C15,
C16, C17, C18, C20; `UnitTests.csproj` e `OpenDentBusiness.csproj` compaiono più volte in
tabella, una per commit).
Nessun file upstream cancellato o rinominato (`--diff-filter=DRT`: vuoto). Nessun altro file
modificato (`.gitignore`, `README.md`, ecc.).

## I 32 file

| File | Commit | +/- | Motivo | Rischio di conflitto |
|---|---|---|---|---|
| `DataConnectionBase/xDataConnectionBase.csproj` | `2194a54`<br>build: adapt public 24_3 sources for local x86 build | +3/-4 | `ProjectReference` a `..\..\CDT\xCDT.csproj` (progetto proprietario assente dal fork) sostituito da `Reference` + `HintPath` a `Required dlls\CDT.dll`. | **medio** — hunk unico e meccanico, ma se si perde la build locale fallisce subito (progetto referenziato inesistente) |
| `OpenDentBusiness/OpenDentBusiness.csproj` | `2194a54`<br>build: adapt public 24_3 sources for local x86 build | +3/-4 | Come sopra: `xCDT` → `Required dlls\CDT.dll`. | **medio** — file da 3.018 righe ma hunk isolato nei `ProjectReference` |
| `OpenDental/OpenDental.csproj` | `2194a54`<br>build: adapt public 24_3 sources for local x86 build | +18/-24 | Sei `ProjectReference` proprietari (`xBridges`, `xCDT`, `xImagingDeviceManager`, `xODApi`, `OpenDentalHelp`, `VirtualWeb`) convertiti in `Reference` + `HintPath` alle DLL in `Required dlls\` (già presenti in upstream). | **alto** — file da 11.191 righe, cambia a ogni rilascio; i 6 riferimenti stanno in un unico `ItemGroup` che upstream può estendere con un nuovo progetto |
| `OpenDentalServer/OpenDentalServer.csproj` | `2194a54`<br>build: adapt public 24_3 sources for local x86 build | +3/-4 | Come sopra: `xCDT` → `Required dlls\CDT.dll`. | **basso** — file da 145 righe, toccato raramente |
| `UnitTests/UnitTests.csproj` | `2194a54`<br>build: adapt public 24_3 sources for local x86 build | +3/-4 | `ProjectReference` a `OpenDentalHelp.csproj` → `Reference` a `Required dlls\OpenDentalHelp.dll`. | **basso** — upstream aggiunge file di test al gruppo `Compile`, non ai `ProjectReference` |
| `WpfControlsOD/WpfControlsOD.csproj` | `2194a54`<br>build: adapt public 24_3 sources for local x86 build | +28/-12 | Tre `ProjectReference` (`VirtualWeb`, `xCDT`, `OpenDentalHelp`) convertiti in `Reference`; **inoltre** aggiunte le configurazioni `Debug\|x86` e `Release\|x86` (prima c'erano solo `AnyCPU`) perché la soluzione compila x86. | **medio** — se upstream aggiunge a sua volta le configurazioni x86 si duplicano i `PropertyGroup` (MSBuild non fallisce, vince l'ultimo) e va tenuto il loro; l'output passa a `bin\x86\Release\` |
| `OpenDental/Forms/FormCounties.designer.cs` | `ef7a130`<br>chore(cleanup): remove duplicate using directives (CS0105) | +0/-1 | Duplicato di `using System;` (era la riga 2) rimosso. | **basso** — riga singola; se il designer viene rigenerato torna il duplicato (e il warning, innocuo) |
| `OpenDental/User Controls/Preferences/UserControlChartGeneral.cs` | `ef7a130`<br>chore(cleanup): remove duplicate using directives (CS0105) | +0/-1 | Riga 13: `using OpenDentBusiness;` duplicato rimosso. | **basso** — riga singola, area stabile |
| `OpenDental/User Controls/Preferences/UserControlFamilyInsurance.cs` | `ef7a130`<br>chore(cleanup): remove duplicate using directives (CS0105) | +0/-1 | Riga 12: `using OpenDentBusiness;` duplicato rimosso. | **basso** — riga singola, area stabile |
| `OpenDental/Forms/FormMessageToPayEdit.cs` | `3b8359b`<br>chore(cleanup): remove unused catch variables and dead locals (CS0168) | +1/-1 | Riga 148: `catch(Exception ex)` → `catch(Exception)`, la variabile non era usata. | **basso** — riga singola |
| `OpenDental/Forms/FormPayment.cs` | `3b8359b`<br>chore(cleanup): remove unused catch variables and dead locals (CS0168) | +0/-1 | Riga 1018: rimosso il locale `long provNum;` mai usato in `GetProvNum()`. | **basso** — metodo molto modificato da upstream, ma la riga non serve: se ricompare è solo un warning |
| `OpenDental/InternalTools/Job Manager/FormJobManager.cs` | `3b8359b`<br>chore(cleanup): remove unused catch variables and dead locals (CS0168) | +3/-3 | Righe 357, 366, 2109: `catch(Exception ex)` → `catch(Exception)`. | **basso/medio** — il Job Manager cambia spesso: se upstream riscrive quei blocchi la modifica si perde senza danni (solo CS0168) |
| `OpenDental/User Controls/Preferences/UserControlManageGeneral.cs` | `3b8359b`<br>chore(cleanup): remove unused catch variables and dead locals (CS0168) | +3/-3 | Righe 45, 55, 65: `catch(Exception ex)` → `catch(Exception)` nei tre `Process.Start` dei manuali. | **basso** — blocchi stabili |
| `OpenDental/User Controls/UserControlSecurityTree.cs` | `3b8359b`<br>chore(cleanup): remove unused catch variables and dead locals (CS0168) | +0/-1 | Riga 746: rimosso il locale `GroupPermission perm;` inutilizzato. | **basso** — riga singola |
| `UnitTests/UnitTests.csproj` (seconda modifica) | da committare<br>test [upstream]: MSTest da NuGet (C11) | +17/-1 | Riferimento `Microsoft.VisualStudio.QualityTools.UnitTestFramework` 10.0 (non risolvibile con Build Tools 2022) sostituito da `MSTest.TestFramework` 2.2.10; import di `.props`/`.targets` di `MSTest.TestAdapter` e target `EnsureNuGetPackageBuildImports`. | **medio** — upstream può cambiare il riferimento MSTest; i nostri import stanno in testa e in coda al file |
| `UnitTests/packages.config` | da committare<br>test [upstream]: MSTest da NuGet (C11) | +2/-0 | Aggiunti `MSTest.TestAdapter` e `MSTest.TestFramework` 2.2.10. | **basso** |
| `UnitTestsCore/UnitTestsCore.csproj` | da committare<br>test [upstream]: MSTest da NuGet (C11) | +11/-1 | Come `UnitTests.csproj`, solo `MSTest.TestFramework` (il progetto non contiene test); aggiunto `packages.config` (file nuovo del fork). | **basso** |
| `UnitTests/Misc/TestBase.cs` | da committare<br>test [upstream]: connessione dei test da variabili d'ambiente (C12) | +11/-3 | Host, porta, utente e password del DB di test da `OD_TEST_DB_*`, default invariati (`localhost`, `3306`, `root`, vuota). | **basso** — righe 54-56 e quattro campi statici |
| `UnitTestsCore/Misc/DatabaseTools.cs` | da committare<br>test [upstream]: connessione dei test da variabili d'ambiente (C12) | +5/-1 | `SetDbConnection` (MySQL) ignorava `port`: ora passa `host:porta` a `SetDb`. | **basso** |
| `UnitTests/UnitTests/AdjustmentsTests.cs` | da committare<br>test [upstream]: SetupTest/TearDownTest pubblici (C20) | +2/-2 | `protected static` → `public void` su `SetupTest` e `TearDownTest`: con MSTest 2 la classe veniva scartata. | **basso** |
| `UnitTests/UnitTests/LimitedBetaFeatureTests.cs` | da committare<br>test [upstream]: SetupTest/TearDownTest pubblici (C20) | +2/-2 | Come sopra. | **basso** |
| `UnitTests/UnitTests/ChartModulesTests.cs` | da committare<br>test [upstream]: SetupTest/TearDownTest pubblici (C20) | +1/-1 | `private` → `public` su `SetupTest`. | **basso** |
| `UnitTests/UnitTests.csproj` (terza modifica) | da committare<br>test: SInCultureTests (C16) | +1/-0 | `Compile` del file nuovo `UnitTests\SInCultureTests.cs`. | **basso** — riga nell'elenco dei `Compile` |
| `DataConnectionBase/DataConnection.cs` | da committare<br>fix [upstream]: DataConnection, stack conservato, retry a ciclo, controllo tabelle a tre esiti (C15) | +157/-115 | `throw ex;` → `throw;` (5); `_dr?.Close()` in `GetList`; retry ricorsivo → ciclo con `_maxQueryAttempts=3` (scelta dell'utente: dopo 3 perdite di fila l'errore esce); `_isConnectionRestored`/`_isCrashedTableOK` azzerati a ogni attesa; `IsTableCrashed` restituisce `true` anche per "non verificata" (helper privato `bool?`). | **alto** — file centrale, i cinque metodi sono reindentati dentro `while(true)`: un cambiamento upstream in questi metodi va riapplicato a mano |
| `UnitTests/UnitTests.csproj` (quarta modifica) | da committare<br>test: DataConnectionRobustnessTests (C15) | +1/-0 | `Compile` del file nuovo `UnitTests\DataConnectionRobustnessTests.cs`. | **basso** |
| `CentralManager/Db/CentralSyncHelper.cs` | da committare<br>fix [upstream]: date e importi scritti in formato invariante (C18) | +1/-1 | Riga 54: `SecurityLockDate` sincronizzata con `POut.Date(...,false)` (ISO) invece di `ToShortDateString()` (locale), come fa già il client. | **basso** |
| `OpenDentBusiness/Cache/PrefC.cs` | da committare<br>fix [upstream]: (C18) | +6/-0 | `GetDouble`: caso speciale per `SalesTaxPercentage`, letta con `FeeScheds.ParseAmount` (accetta il punto e i valori già salvati in formato locale). | **medio** — file centrale della cache; caso speciale per una sola preferenza |
| `OpenDentBusiness/Data Interface/FeeScheds.cs` | da committare<br>fix [upstream]: (C18) | +37/-1 | Export del listino con `"F2"` invariante (prima `"n"` locale); nuovo `public static double ParseAmount(string,bool)`: invariante, poi cultura corrente, poi en-US/it-IT/pt-AO, con regex che rifiutano gruppi malformati. | **basso** — metodo nuovo in coda, una riga cambiata |
| `OpenDental/Logic/FeeL.cs` | da committare<br>fix [upstream]: (C18) | +2/-2 | Import del listino (righe 68, 77) con `FeeScheds.ParseAmount` invece di `PIn.Double`. | **basso** |
| `OpenDental/User Controls/Preferences/UserControlAccountAdjustments.cs` | da committare<br>fix [upstream]: (C18) | +1/-1 | `SalesTaxPercentage` scritta con `doUseEnUSFormat:true` (punto decimale). | **basso** |
| `UnitTests/UnitTests.csproj` (quinta modifica) | da committare<br>test: CultureWriteTests (C18) | +1/-0 | `Compile` del file nuovo `UnitTests\CultureWriteTests.cs`. | **basso** |
| `OpenDentBusiness/Data Interface/BugSubmissions.cs` | da committare<br>fix [upstream]: bug report a Open Dental USA rimossi; log locale e avviso al direttore (C17) | +6/-37 | `SubmitException` non costruisce più `BugSubmission` e non chiama `WebServiceMainHQ.SubmitUnhandledException`: delega a `CrashReportLocal.Report` (file nuovo del fork). Firme invariate; `patNumCur` ignorato. Decisione dell'utente del 13/11. | **medio** — se upstream cambia `SubmitException` va riapplicata la sostituzione del corpo |
| `OpenDentBusiness/OpenDentBusiness.csproj` (seconda modifica) | da committare<br>(C17) | +1/-0 | `Compile` di `Misc\CrashReportLocal.cs`. | **basso** |
| `OpenDental/Main Modules/ProgramEntry.cs` | da committare<br>(C17) | +10/-17 | Gestore delle eccezioni non gestite: niente `PatNumCur`, niente "una sola segnalazione per istanza"; `AppDomain.UnhandledException` registrato; errore di inizializzazione registrato in locale. | **medio** — punto d'ingresso dell'app |
| `OpenDental/Main Modules/FormOpenDental.cs` | da committare<br>(C17) | +6/-5 | `CrashReportLocal.FlushPending()` dopo il login (avvisi in sospeso); due chiamate a `SubmitException` senza `PatNumCur`. | **medio** — file enorme e molto modificato da upstream, ma righe isolate |
| `OpenDental/User Controls/Preferences/UserControlMainWindowMisc.cs` | da committare<br>(C17) | +1/-2 | Casella "invia eccezioni a HQ" nascosta e non più salvata. | **basso** |
| `UnitTests/UnitTests.csproj` (sesta modifica) | da committare<br>test: CrashReportLocalTests (C17) | +1/-0 | `Compile` del file nuovo. | **basso** |
| `OpenDental/Forms Reports/FormRpLaserLabels.cs` | `4a6797b`<br>fix [upstream]: escape SQL e `.Text` mancante nel report etichette (C10) | +2/-2 | Righe 147 e 161: testo dell'utente passato per `POut.String` (un apostrofo rompeva la query); `labInsCoEndAddr` → `labInsCoEndAddr.Text` (in query finiva il nome del controllo). | **basso** — due righe in un report stabile; se upstream corregge per conto suo, tenere la sua versione |

Riepilogo: **2 file ad alto rischio** (`OpenDental.csproj`, `DataConnection.cs`), **3 a medio**, **18 a basso** (più la seconda modifica di `UnitTests.csproj`, medio).
In tutti i casi una modifica persa si nota subito: i `.csproj` fanno fallire la build (progetti
proprietari assenti), le pulizie `.cs` fanno solo ricomparire i warning CS0105/CS0168.

## Come aggiornare questo file

Quando arriva un rilascio upstream:
1. `git fetch upstream`; aggiornare `vendor/<versione>` al commit del rilascio.
2. Creare il branch di prova da `local/24_3` e lanciare il merge; risolvere i conflitti usando la
   tabella qui sopra (per i `.csproj` la regola è una sola: `<ProjectReference>` verso un progetto
   assente → `<Reference>` + `HintPath` in `Required dlls\`).
3. Rilanciare i comandi di sopra con `vendor/<versione>` al posto di `d804c19` e `local/<versione>`
   al posto di `local/24_3`; riscrivere tabella, conteggi e data.
4. Togliere dalla tabella i file che upstream ha corretto per conto suo (es. se upstream elimina i
   `using` duplicati, la riga di `ef7a130` sparisce).

Verifica per commit (oggi **nessun** commit porta il marcatore `[upstream]` previsto dalla
strategia §5, perché la convenzione è arrivata dopo; questi sono i tre che lo meriterebbero):

- `2194a54` build: adapt public 24_3 sources for local x86 build — controllare che nei 6 `.csproj` non siano tornati `ProjectReference` ai progetti proprietari (`..\..\CDT\xCDT.csproj`, `..\..\Bridges\xBridges.csproj`, `..\..\ImagingDeviceManager\xImagingDeviceManager.csproj`, `..\..\ODApi\xODApi.csproj`, `..\..\OpenDentalHelp\OpenDentalHelp\OpenDentalHelp.csproj`, `..\..\..\Unversioned\VirtualWeb\VirtualWeb.csproj`) e che `WpfControlsOD` abbia ancora `Debug|x86`/`Release|x86`.
- `ef7a130` chore(cleanup): remove duplicate using directives (CS0105) — verificare che i 3 `using` duplicati non siano ricomparsi (o togliere la riga se upstream li ha già eliminati).
- `3b8359b` chore(cleanup): remove unused catch variables and dead locals (CS0168) — verificare i 7 `catch(Exception)` e i 2 locali rimossi; se upstream ha toccato quelle righe, rifare la pulizia a mano (perderla non è un problema).

## File nuovi del fork

Nessun conflitto possibile: sono file che in `d804c19` non esistono (38 file, tutti committati;
cartelle raggruppate).

- `.gitignore`
- `AGENTS.md`
- `BUILD-NOTES.md`
- `CLAUDE.md`
- `ISTRUZIONI.md`
- `install-local.ps1`
- `.claude/skills/gestione-agenti/`
- `.codex/rules/executor.rules`
- `scripts/run-executor.ps1`
- `docker/`
- `docs/coordinamento/`
- `docs/proposte-codice/`
- `docs/localizzazione-pt-AO-fattibilita.md`
- `docs/proposta-miglioramenti.md`
- `docs/rust-rewrite-feasibility.md`
- `docs/rewrite-architecture-proposal.md`
- `docs/strategia-migliorie.md`
