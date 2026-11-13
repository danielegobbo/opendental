esecutore: opencode
compito: C14-docs-numeri
stato: completato
aggiornato: 2026-11-13 12:19
fatto: corretti e rimisurati i numeri dei tre documenti; 5 modifiche in 3 file (il `154` è confermato, ho aggiunto solo la precisazione radice/sottocartelle).
- misure eseguite il 2026-11-13 (sola lettura):
  - progetti in `OpenDental.sln`: 33 voci `Project(...)`, di cui 21 con file esistente e 12 mancanti (comando: `Select-String OpenDental.sln -Pattern '^Project\('` + `Test-Path` sul percorso relativo). Mancanti, in ordine di comparsa: xEHR, OpenDentalHelp, OpenDentalWebCore, xCDT, xODCrypt, OpenDentalSocket, VirtualWeb, OpenDentBusiness.ODXam, xImagingDeviceManager, xODApi, OpenDentBusiness.WebApis, xBridges. Il documento diceva 13 progetti e 34 voci.
  - `Required dlls\`: 154 file `.dll` nella radice (numero del documento corretto), 157 file totali nella radice (154 .dll + 2 .exe + 1 .winmd), 173 file e 169 `.dll` includendo le 3 sottocartelle (comando: `Get-ChildItem 'Required dlls' -File` e `-Recurse`)
  - `docker/Dockerfile:1`: `FROM mariadb:10.11` (comando: lettura del file)
  - `D:\nuget\nuget.exe`: presente (`Test-Path` -> True); `build.ps1` righe 136-157 (restore su RdlEngine, SlowQueryLogTool, UnitTests, UnitTestsCore), 161-185 (OpenDental x86 + Direct2dWrapper Win32), 187-200 (copia delle tre DLL native)

### Tabella modifiche

| file | riga (dopo) | prima | dopo | comando / evidenza |
|---|---|---|---|---|
| BUILD-NOTES.md | 40-42 | `non include 13 progetti proprietari` | `non include 12 progetti proprietari (2026-11-13: Select-String su OpenDental.sln + Test-Path sulle 33 voci -> 12 mancanti, 21 presenti)` | `Select-String OpenDental.sln -Pattern '^Project\('` + `Test-Path`: 33 voci, 21 presenti, 12 mancanti |
| BUILD-NOTES.md | 75-79 | `13 progetti su 34 non esistono nel repo` + 6 nomi con `…` | `12 progetti su 33` + i 12 nomi completi + nota data/comando | come sopra |
| BUILD-NOTES.md | 31-34 | assente | nota: `nuget.exe` è in `D:\nuget\nuget.exe`; `.\build.ps1 -Restore` dalla radice fa restore, build, wrapper C++, copia delle DLL | `Test-Path D:\nuget\nuget.exe` -> True; lettura di `build.ps1` |
| docker/README.md | 10-11 | assente | frase: il datadir di prova è 10.5, il server `mariadb:10.11` (`docker/Dockerfile:1`) | lettura di `docker/Dockerfile` |
| docs/rust-rewrite-feasibility.md | 63-64 | `154 DLL in Required dlls:` | `154 DLL nella radice di Required dlls` + nota data/comando | `Get-ChildItem 'Required dlls' -File` filtrato `.dll` -> 154 nella radice; 169 con le 3 sottocartelle (.NET Core 3, .NET Standard 10, Sparks3D 2); 157 file totali nella radice |

### Segnalazioni (non modificate)

- `CLAUDE.md` (protetto): riga 25-26 `13 of 34 projects are proprietary` -> misurato **12 su 33**; riga 57 commento `# MariaDB 10.5 on :3306` -> il server è 10.11 (datadir 10.5). Le righe 35-39 invece documentano già `nuget.exe` in `D:\nuget\nuget.exe`, niente da aggiungere. Da correggere a cura del coordinatore.
- `docs/rust-rewrite-feasibility.md`: lo stesso `13` errato compare anche alle righe **26, 126 (`13 progetti su 34`), 182, 259, 310**, fuori dal punto assegnato (a me era chiesto solo il numero di DLL): non li ho toccati per non allargare il diff. Se vuoi, sono cinque sostituzioni `13` -> `12` (`34` -> `33` a riga 126).
- `docker/README.md` **non cita** `nuget restore` né `build.ps1` (grep `nuget|build.ps1|restore` senza risultati): nessuna aggiunta oltre alla frase 10.5/10.11, come da condizione del compito.
- In `docs/rust-rewrite-feasibility.md` il numero `154` è confermato; ho reso esplicito che è il conteggio della radice, perché includendo le tre sottocartelle sono 169 e con i 3 file non-DLL a fianco 173. Se preferisci tornare al testo secco, è una sola riga.

### Ambiente / divieti

- Due comandi shell sono stati **negati** e non li ho ritentati in quella forma: (1) una `Select-String` che conteneva il nome del file di guida protetto (regola `*CLAUDE.md*`); (2) una `Select-String` su più file che conteneva sia `docker\README.md` sia la parola `datadir` (regola `*docker*data*`, falso positivo). Nessuna delle due era un'azione vietata: erano letture. Il contenuto del file di guida, che il compito mi chiede di controllare, l'ho letto con gli strumenti di lettura (consentiti) e non ho ritentato il comando shell.
- Terminazioni di riga: tutti i file toccati sono LF-only (0 CRLF, nessun BOM, nessun carattere sostituito) sia prima sia dopo; le modifiche non hanno introdotto righe miste.
- Nessuna build, nessun database, nessun comando git di scrittura. Modificati solo i file autorizzati.
in corso: niente
prossimo: nessuno
