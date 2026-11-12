# AGENTS.md

## Project

- Private fork of **Open Dental 24.3** (dental practice management; C# / .NET Framework 4.8,
  WinForms + WPF, MySQL/MariaDB). Upstream is `OpenDental/opendental`, branch `24_3`.
- Upstream does **not** accept outside contributions. All changes live here and must stay easy
  to rebase onto future upstream releases — keep diffs to upstream files minimal.
- Project docs and `BUILD-NOTES.md` are in Italian. `BUILD-NOTES.md` is the authoritative
  record of the local build adaptation; read it before changing any `.csproj`.
- Current work branch: `cleanup/warnings` (based on `24_3`). `origin` is the private fork;
  `upstream` is OpenDental.

## Environment

- Windows 11 + PowerShell 7. `git` is **not on PATH**: use
  `C:\Users\a068515\Desktop\Tools\GitPortable\cmd\git.exe`.
- `core.autocrlf=false` at repo level. Sources are CRLF; don't let tools rewrite line endings.
- `C:` has roughly 3 GB free. Avoid redundant full builds and repo copies.
- `.opencode/` is the local agent harness and is gitignored. Don't commit it.

## Build

The full `OpenDental.sln` **does not build**: it references proprietary projects that are
absent from the public fork (e.g. `xEHR`, `xCDT`, `xODCrypt`, `OpenDentalSocket`,
`OpenDentalWebCore`, `xBridges`). Their compiled DLLs live in `Required dlls\`; the affected
references were converted to `Reference` + `HintPath` in commit `2194a54`. Build individual
projects instead:

```powershell
$msb = "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\MSBuild\Current\Bin\MSBuild.exe"

# Main app (pulls in OpenDentBusiness, CodeBase, DataConnectionBase, WpfControlsOD, ...)
& $msb OpenDental\OpenDental.csproj /p:Configuration=Release /p:Platform=x86 /m

# Native C++ Direct2D wrapper, required at runtime
& $msb Direct2dWrapper\Direct2dWrapper.vcxproj /p:Configuration=Release /p:Platform=Win32
```

- Platform is always **x86** (Win32 for the C++ project). Output: `OpenDental\bin\Release\`.
- NuGet packages are already restored under `packages\`. Only restore if one is missing;
  `nuget.exe` is not currently on PATH. Package files exist for `RdlEngine`,
  `SlowQueryLogTool`, and `UnitTests` (`nuget restore <project>\packages.config -PackagesDirectory packages`).
- `Hunspellx86.dll`, `Hunspellx64.dll`, and `Direct2dWrapper.dll` are not copied by the build;
  `install-local.ps1` adds them.
- `Makefile` and `BUILDING.Linux` are obsolete (2007 Mono/NAnt). Ignore them.

## Run locally

```powershell
cd docker
copy .env.example .env      # then change MARIADB_ROOT_PASSWORD if desired
docker compose up -d
cd ..
.\install-local.ps1 -Target D:\Progetti\OpenDental -Launch
```

- The container is MariaDB 10.5 with the official Trial datadir at schema **24.1.60**.
  On first connect the app runs `PrefL.ConvertDB` and upgrades to 24.3 (normal upgrade path).
  The client refuses a database newer than itself.
- Server flags in `docker-compose.yml` (`sql-mode=''`, `default-storage-engine=MyISAM`,
  `lower-case-table-names=1`) are required. They only apply when the volume is created;
  use `docker compose down -v` to reset.
- `install-local.ps1` never copies `FreeDentalConfig.xml`; it writes connection settings
  pointing at the container and backs up the previous install to `<Target>.backup-<timestamp>`.

## Tests

`UnitTests\UnitTests.csproj` is the main suite and uses **MSTest**
(`Microsoft.VisualStudio.QualityTools.UnitTestFramework`). `OpenDentBusiness.Tests` is a legacy
NUnit 2.4 project, not the main suite. `UnitTestsCore` is a helper library (DB setup, `*T`
factory classes), not tests.

The MSTest suite is an integration test against a real MySQL database
(`UnitTests\Misc\TestBase.cs`):

- connects to `localhost:3306` as `root` with an **empty password** (hardcoded);
- database `unittest<Major><Minor>` (e.g. `unittest243`), created/cleared automatically;
- must run in a **Debug** build (`AssemblyInitialize` throws otherwise);
- can run through Middle Tier via `RunTestsAgainstMiddleTier()`.

The Docker DB uses a non-empty root password, so tests need either a container with an empty
root password or an edit to `TestBase.Initialize`. `UnitTests` references `OpenDental` and
`CentralManager`, so expect the same missing-DLL constraints as the app.

```powershell
& $msb UnitTests\UnitTests.csproj /p:Configuration=Debug /p:Platform=x86
$vstest = "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\Common7\IDE\Extensions\TestPlatform\vstest.console.exe"

# Single test / class by name substring
& $vstest UnitTests\bin\Debug\UnitTests.dll /Tests:CarriersTests
& $vstest UnitTests\bin\Debug\UnitTests.dll /TestCaseFilter:"FullyQualifiedName~UnitTests.Carriers"
```

## Architecture

Layering, bottom to top:

- **`CodeBase`** — generic utilities (logging, threading, `ODException`, extensions). No DB.
- **`DataConnectionBase`** — raw MySQL connection handling.
- **`OpenDentBusiness`** — all business logic and data access. The core of the system.
- **`OpenDental`** — the WinForms client (`Forms\`, `Main Modules\` for the main tabs such as
  Appointments/Family/Account/Chart). `WpfControlsOD` / `OpenDentalWpf` hold newer WPF UI.
- **`OpenDentalServer`** — the Middle Tier web service.

Other notable areas: `Bridges\` (third-party imaging/practice integrations), `Eclaims\` +
`X12\` (EDI insurance claims), `HL7\` + `OpenDentHL7` (HL7 service), `SheetFramework\`
(printable/fillable forms), `Reports\` + `Rdl*` projects (reporting), `xCrudGenerator`
(code generation).

`docs/rust-rewrite-feasibility.md` and `docs/rewrite-architecture-proposal.md` are analyses
of a possible rewrite, **not** the current architecture. Don't treat them as implemented.

## Data access pattern in OpenDentBusiness

Each database table `foo` is represented by three pieces:

| Folder | File | Role |
|---|---|---|
| `TableTypes\` | `Foo.cs` | row class (`: TableBase`); fields are columns, annotated with `[CrudTable]` / `[CrudColumn(IsPriKey=true)]` |
| `Crud\` | `FooCrud.cs` | **generated** CRUD (`SelectOne`, `Insert`, `Update`, `TableToList`, ...). Header says do not edit |
| `Data Interface\` | `Foos.cs` (plural, static) | hand-written business methods; optional cache |

Rules that follow:

- **Never edit `Crud\*.cs` by hand.** Change the `TableTypes` class and regenerate with
  `xCrudGenerator` (WinForms tool `CrudGenerator.exe`; also emits Data Interface snippets).
- **Middle Tier guard**: every public `Data Interface` method that touches the DB begins with:
  ```csharp
  if(RemotingClient.MiddleTierRole==MiddleTierRole.ClientMT) {
      return Meth.GetTable(MethodBase.GetCurrentMethod(),arg1,arg2); // GetLong/GetVoid/GetObject<T>/...
  }
  ```
  This serializes the call to `OpenDentalServer` by reflection. New DB-touching methods must
  keep this pattern, and their arguments/return values must be serializable.
- **Caching**: cached tables use a nested `CacheDictAbs<T,TKey,TValue>` / `CacheListAbs<T>`
  subclass (see `Carriers.cs`), refreshed via `Cache\` and `InvalidType` signals.
- SQL is built as strings with `POut.*` (escape/format values) and read with `PIn.*`.
- **Schema changes** go in `OpenDentBusiness\Misc\ConvertDatabases*.cs` (versioned upgrade
  steps; the newest file, currently `ConvertDatabases8.cs`, holds the current version's
  methods) plus the `TableTypes` class.

## Code style

Match the existing upstream style: **tabs**, no spaces around `=` or after `if`/`for`
(`if(x==1) {`, `string command="SELECT ...";`), `///<summary>` doc comments without spaces,
opening brace on the same line. Variable names spell out the type (`listCarriers`,
`dictCarriers`, `carrierOld`). Preserve CRLF.

## Start here

- `BUILD-NOTES.md` — toolchain, csproj adaptations, build and git details.
- `docker/README.md` — database container, required server flags, schema upgrade.
- `install-local.ps1` — copy build, write config, launch.
- `CLAUDE.md` — older, more detailed agent notes; this file overrides it where they conflict.
- `ISTRUZIONI.md` — **if you were started as an executor agent (opencode or codex), read it
  first**: it holds the coordination protocol, the rules and your active task, and it takes
  precedence over this file for anything about your task. Coordination files live in
  `docs/coordinamento/`.
