# Note di build locale — Open Dental 24.3

Build **Release | x86** riproducibile su questa macchina. Non è una build ufficiale:
il repository pubblico è incompleto e va adattato (vedi *Modifiche*).

## Origine

| Voce | Valore |
|---|---|
| Repo | `OpenDental/opendental` (GitHub) |
| Branch | `24_3` (il più recente; `main` contiene solo README e LICENSE) |
| Commit | `d804c19` — *version 24.3.63.0* (2025-04-01) |
| File | 8.428 |

## Toolchain installata

- Visual Studio 2022 **Build Tools** 17.14.37906.3
  in `C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools`
- Workload: `ManagedDesktopBuildTools`, `VCTools`
- Componenti: `Microsoft.Net.Component.4.8.SDK`, `4.8.TargetingPack`,
  `4.7.2.TargetingPack`, `VC.Tools.x86.x64`, `Windows11SDK.22621`

## Dipendenze

```powershell
nuget restore RdlEngine\packages.config        -PackagesDirectory packages
nuget restore SlowQueryLogTool\packages.config -PackagesDirectory packages
nuget restore UnitTests\packages.config        -PackagesDirectory packages
```

`nuget.exe` non è nel `PATH`: su questa macchina è in `D:\nuget\nuget.exe`. Il restore lo fa anche
`.\build.ps1 -Restore` dalla radice, che compila `OpenDental` e il wrapper C++
(`Direct2dWrapper`, Win32), copia le tre DLL native (`Hunspellx86.dll`, `Hunspellx64.dll`,
`Direct2dWrapper.dll`) nell'output e, senza `-Restore`, esegue il restore solo se `packages\` manca.

16 pacchetti (MySql.Data 6.9.9, LightGBM 2.3.1, Microsoft.ML 1.7.1, Newtonsoft.Json 10.0.3, Mono.Cecil 0.10.3, System.* 8).

## Modifiche applicate ai sorgenti

Il repo pubblico non include 12 progetti proprietari (2026-11-13: `Select-String` su
`OpenDental.sln` + `Test-Path` sulle 33 voci -> 12 mancanti, 21 presenti). Le loro DLL sono in
`Required dlls\`.

1. **`ProjectReference` → `Reference` + `HintPath`** verso `Required dlls\`
   - `OpenDental\OpenDental.csproj`: xCDT, xBridges, xImagingDeviceManager→ImagingDeviceManager,
     xODApi, OpenDentalHelp, VirtualWeb
   - `OpenDentBusiness\OpenDentBusiness.csproj`: xCDT
   - `DataConnectionBase\xDataConnectionBase.csproj`: xCDT
   - `OpenDentalServer\OpenDentalServer.csproj`: xCDT
   - `WpfControlsOD\WpfControlsOD.csproj`: xCDT, OpenDentalHelp, VirtualWeb
   - `UnitTests\UnitTests.csproj`: OpenDentalHelp

   Attenzione: il progetto `xImagingDeviceManager` produce `ImagingDeviceManager.dll`
   (namespace `ImagingDeviceManager`), **non** `xImageDeviceManager.dll` (DLL diversa, 9,95 MB,
   già referenziata separatamente da `OpenDental.csproj`).

2. **`WpfControlsOD\WpfControlsOD.csproj`**: aggiunte le configurazioni `Debug|x86` e
   `Release|x86` (mancavano; senza di esse MSBuild fallisce con
   *BaseOutputPath/OutputPath non è impostata*).

Backup degli csproj originali: `%TEMP%\opencode\csproj-backup\`.

## Build

```powershell
$msb = "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\MSBuild\Current\Bin\MSBuild.exe"

# applicazione gestita (tira dentro 9 progetti)
& $msb OpenDental\OpenDental.csproj /p:Configuration=Release /p:Platform=x86 /m

# wrapper Direct2D nativo (C++), richiesto a runtime
& $msb Direct2dWrapper\Direct2dWrapper.vcxproj /p:Configuration=Release /p:Platform=Win32
```

Build della solution intera **non** possibile: 12 progetti su 33 non esistono nel repo —
`xEHR`, `xCDT`, `xODCrypt`, `xBridges`, `xODApi`, `xImagingDeviceManager`, `OpenDentalHelp`,
`VirtualWeb`, `OpenDentalSocket`, `OpenDentalWebCore`, `OpenDentBusiness.ODXam`,
`OpenDentBusiness.WebApis` (2026-11-13: `Select-String OpenDental.sln -Pattern '^Project\('` +
`Test-Path`). Vanno scaricati dalla solution, come farebbe Visual Studio.

## Output

`OpenDental\bin\Release\` — 147 file, 145,2 MB, `OpenDental.exe` 17,12 MB.
Avvio verificato: il processo resta attivo con finestra *Open Dental*.

File aggiunti a mano nell'output (non copiati automaticamente):
`Hunspellx86.dll`, `Hunspellx64.dll`, `Direct2dWrapper.dll` (da `Direct2dWrapper\bin\`).

## Installazione

L'installazione **non** è automatizzabile. Per documentazione OpenDental l'unico modo per
creare le tabelle del database è il programma di setup della Trial Version:

Con il database in Docker (vedi `docker/README.md`) il setup della Trial non serve più:
lo schema arriva dal container e viene aggiornato dal programma stesso.

```powershell
.\install-local.ps1 -Target D:\Progetti\OpenDental -Launch
```

Lo script copia `OpenDental\bin\Release`, salva la versione precedente in
`<Target>.backup-<data>`, scrive `FreeDentalConfig.xml` puntando al container e,
se richiesto, avvia il programma (primo avvio = upgrade schema 24.1 -> 24.3).

Senza Docker servirebbe invece il programma di setup della Trial:

1. Scaricare e installare la Trial da <https://www.opendental.com/trial.html>
   (installa MySQL e crea lo schema).
2. Chiudere Open Dental.
3. Sostituire i file in `C:\Program Files (x86)\OpenDental\` (o nella cartella
   configurata in `FreeDentalConfig.xml`) con il contenuto di `OpenDental\bin\Release\`,
   mantenendo `FreeDentalConfig.xml` generato dal setup.
4. Avviare `OpenDental.exe`.

## Repository git

Il 2026-11-11 la cartella è stata convertita in un clone vero:

- git portable: `C:\Users\a068515\Desktop\Tools\GitPortable\cmd\git.exe` (2.56.1)
- clone `--single-branch --branch 24_3`, HEAD `d804c19` (*version 24.3.63.0*)
- `core.autocrlf` impostato a `false` a livello di repo: il clone iniziale aveva
  convertito 789 file in CRLF, sporcando `git status`
- remote: `origin` = `danielegobbo/opendental` (fork, privato),
  `upstream` = `OpenDental/opendental`
- credential helper: Git Credential Manager incluso nel GitPortable
  (`ucrt64\bin\git-credential-manager.exe`), credenziali nel Windows Credential Manager

Le sole modifiche non committate sono i 6 `.csproj` descritti sopra, più
`.gitignore` e questo file (untracked). `git diff` mostra esattamente l'adattamento.

## Note

- Spazio libero su `C:` dopo toolchain, build e clone: ~2,9 GB.
- `git` non è nel `PATH`: usare il percorso completo oppure aggiungere
  `C:\Users\a068515\Desktop\Tools\GitPortable\cmd` alle variabili d'ambiente.
