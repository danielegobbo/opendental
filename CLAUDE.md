# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this repository is

A private fork of **Open Dental 24.3** (dental practice management; C# on .NET Framework 4.8,
WinForms + WPF, MySQL/MariaDB). Upstream is `OpenDental/opendental`, branch `24_3`, base commit
`d804c19` (*version 24.3.63.0*). Remotes: `origin` = private fork, `upstream` = OpenDental.
Upstream does not accept outside contributions, so all changes live here and must stay easy to
rebase onto future upstream releases — keep diffs to upstream files minimal.

`BUILD-NOTES.md` (Italian) is the authoritative record of the local build adaptation; read it
before touching any `.csproj`. `docker/README.md` covers the database. Project docs are in Italian.

## Environment quirks

- Windows, PowerShell 7. `git` is **not on PATH**: use
  `C:\Users\a068515\Desktop\Tools\GitPortable\cmd\git.exe`.
- `core.autocrlf=false` at repo level — the source uses CRLF; don't let tools rewrite line endings.
- Disk space on `C:` is tight (~3 GB free). Avoid redundant full builds or repo copies.

## Build

The full solution (`OpenDental.sln`) **does not build**: 12 of 33 projects are proprietary and
absent from the public repo (`xEHR`, `xODCrypt`, `OpenDentalSocket`, `OpenDentalWebCore`, …).
Their compiled DLLs live in `Required dlls\`, and the affected `ProjectReference`s were converted
to `Reference` + `HintPath` in six `.csproj` files (listed in `BUILD-NOTES.md`). Build individual
projects instead:

```powershell
$msb = "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\MSBuild\Current\Bin\MSBuild.exe"

# NuGet restore (packages.config style, shared packages\ folder)
# nuget.exe is NOT on PATH: it is D:\nuget\nuget.exe (alias below)
Set-Alias nuget D:\nuget\nuget.exe
nuget restore RdlEngine\packages.config        -PackagesDirectory packages
nuget restore SlowQueryLogTool\packages.config -PackagesDirectory packages
nuget restore UnitTests\packages.config        -PackagesDirectory packages

# Main app (pulls in OpenDentBusiness, CodeBase, DataConnectionBase, WpfControlsOD, ...)
& $msb OpenDental\OpenDental.csproj /p:Configuration=Release /p:Platform=x86 /m

# Native C++ Direct2D wrapper, needed at runtime
& $msb Direct2dWrapper\Direct2dWrapper.vcxproj /p:Configuration=Release /p:Platform=Win32
```

Platform is always **x86** (Win32 for the C++ project). Output: `OpenDental\bin\Release\`.
`Hunspellx86.dll`, `Hunspellx64.dll` and `Direct2dWrapper.dll` are not copied by the build;
`install-local.ps1` adds them.

`Makefile` / `BUILDING.Linux` are obsolete (2007 Mono/NAnt) — ignore them.

## Run locally

```powershell
cd docker; copy .env.example .env; docker compose up -d; cd ..   # MariaDB 10.5 on :3306
.\install-local.ps1 -Target D:\Progetti\OpenDental -Launch         # copy build, write FreeDentalConfig.xml, start
```

The container ships the official Trial datadir at schema **24.1.60**; on first connect the app
runs `PrefL.ConvertDB` and upgrades it to 24.3 (normal upgrade path). The client refuses a
database *newer* than itself. Server flags in `docker-compose.yml` (`sql-mode=''`,
`default-storage-engine=MyISAM`, `lower-case-table-names=1`) are all required — see the table in
`docker/README.md` for why. They only apply when the volume is created (`docker compose down -v`
to reset).

## Tests

`UnitTests\UnitTests.csproj` uses **MSTest 2.2.10** from NuGet (`packages.config`);
`OpenDentBusiness.Tests` uses NUnit 2.4 and does not build (out of the solution, .NET 4.0).
`UnitTestsCore` is a helper library (DB setup, `*T` factory classes), not tests.

The MSTest tests are integration tests against a real MySQL database
(`UnitTests\Misc\TestBase.cs`):
- connection from env vars `OD_TEST_DB_HOST/PORT/USER/PASSWORD`, defaults
  `localhost`/`3306`/`root`/empty; database `unittest<Major><Minor>` (e.g. `unittest243`),
  created/cleared automatically;
- must run in a **Debug** build (`AssemblyInitialize` throws otherwise);
- can run through the Middle Tier via `RunTestsAgainstMiddleTier()` (mock server).

Run them against the dedicated test container, never the dev DB:
`docker compose -f docker/docker-compose.test.yml up -d` (MariaDB on `127.0.0.1:3308`, root
without password; 3307 is taken by another local container, `opendental-db-demo`). The output is
an **exe**, `UnitTests\bin\Debug\Unit Tests.exe`. 3 classes are skipped by MSTest 2 discovery
(`SetupTest` not public: Adjustments, LimitedBetaFeature, ChartModules).

```powershell
& $msb UnitTests\UnitTests.csproj /p:Configuration=Debug /p:Platform=x86
$env:OD_TEST_DB_PORT = "3308"
$vstest = "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\Common7\IDE\Extensions\TestPlatform\vstest.console.exe"
& $vstest "UnitTests\bin\Debug\Unit Tests.exe" /Platform:x86 /TestCaseFilter:"FullyQualifiedName~CarrierTests"
```

## Architecture

Layering, bottom to top:

- **`CodeBase`** — generic utilities (logging, threading, `ODException`, extensions). No DB.
- **`DataConnectionBase`** — raw MySQL connection handling.
- **`OpenDentBusiness`** — all business logic and data access. The core of the system.
- **`OpenDental`** — the WinForms client (`Forms\`, `Main Modules\` for the main tabs such as
  Appointments/Family/Account/Chart). `WpfControlsOD` / `OpenDentalWpf` hold newer WPF UI.
- **`OpenDentalServer`** — the Middle Tier web service.

### Data access pattern in OpenDentBusiness (spans several folders)

Each database table `foo` is represented by three pieces:

| Folder | File | Role |
|---|---|---|
| `TableTypes\` | `Foo.cs` | the row class (`: TableBase`), fields = columns, annotated with `[CrudTable]` / `[CrudColumn(IsPriKey=true)]` |
| `Crud\` | `FooCrud.cs` | **generated** CRUD (`SelectOne`, `Insert`, `Update`, `TableToList`, …). Header says *do not edit* |
| `Data Interface\` | `Foos.cs` (plural, static) | hand-written business methods; optional cache |

Rules that follow from this:
- **Never edit `Crud\*.cs` by hand.** Change the `TableTypes` class and regenerate with
  `xCrudGenerator` (WinForms tool; `CrudGenDataInterface.cs` also emits Data Interface snippets).
- **Middle Tier guard**: every public method in `Data Interface` that touches the DB begins with
  ```csharp
  if(RemotingClient.MiddleTierRole==MiddleTierRole.ClientMT) {
      return Meth.GetTable(MethodBase.GetCurrentMethod(),arg1,arg2);   // GetLong/GetVoid/GetObject<T>/...
  }
  ```
  which serializes the call to `OpenDentalServer` by reflection. New DB-touching methods must keep
  this pattern, and their arguments/return values must be serializable.
- **Caching**: cached tables use a nested `CacheDictAbs<T,TKey,TValue>` / `CacheListAbs<T>`
  subclass (see `Carriers.cs`), refreshed via `Cache\` and `InvalidType` signals.
- SQL is built as strings with `POut.*` (escape/format values) and read with `PIn.*`.
- **Schema changes** go in `OpenDentBusiness\Misc\ConvertDatabases*.cs` (versioned upgrade
  steps, the newest file holds the current version's methods) plus the `TableTypes` class.

Other notable areas: `Bridges\` (integrations with third-party imaging/practice software),
`Eclaims\` + `X12\` (electronic insurance claims, EDI), `HL7\` + `OpenDentHL7` (HL7 interface
service), `SheetFramework\` (printable/fillable forms), `Reports\` + `Rdl*` projects (reporting).

### Code style

Match the existing upstream style: **tabs**, no spaces around `=` or after `if`/`for`
(`if(x==1) {`, `string command="SELECT ...";`), `///<summary>` doc comments without spaces,
opening brace on the same line. Variable names spell out the type (`listCarriers`,
`dictCarriers`, `carrierOld`).
