<#
.SYNOPSIS
    Compila Open Dental x86 e il wrapper nativo con un solo comando.

.DESCRIPTION
    Compila i singoli progetti, copia le tre DLL native nell'output e salva
    i log in TempDir. Non compila la solution e non avvia il database.
    Le variabili temporanee cambiano solo nel processo corrente e nei figli;
    vengono ripristinate anche in caso di errore, senza modifiche utente/sistema.

.PARAMETER Configuration
    Configurazione Release (default) oppure Debug.

.PARAMETER Restore
    Forza il restore dei tre packages.config. Altrimenti lo esegue solo se
    packages manca. Richiede nuget.exe nel PATH e accesso alle sorgenti NuGet.

.PARAMETER Rebuild
    Ricompila entrambi i progetti con il target Rebuild invece di Build.

.PARAMETER Install
    Esegue install-local.ps1 dopo la build, usando l'output della configurazione scelta.

.PARAMETER Launch
    Implica Install e passa Launch a install-local.ps1 per avviare l'applicazione.

.PARAMETER Target
    Destinazione passata all'installazione. Default: D:\Progetti\OpenDental.

.PARAMETER TempDir
    Cartella su D: per temporanei, cache NuGet e log. Default: <repo>\.build-tmp.
    I percorsi relativi sono risolti rispetto al repository.

.EXAMPLE
    .\build.ps1

.EXAMPLE
    .\build.ps1 -Configuration Debug -Rebuild -TempDir D:\BuildTemp\OpenDental

.EXAMPLE
    .\build.ps1 -Restore -Install -Launch -Target D:\Progetti\OpenDental
#>
#Requires -Version 7.0
[CmdletBinding()]
param(
    [ValidateSet('Release', 'Debug')]
    [string]$Configuration = 'Release',
    [switch]$Restore,
    [switch]$Rebuild,
    [switch]$Install,
    [switch]$Launch,
    [string]$Target = 'D:\Progetti\OpenDental',
    [string]$TempDir = ''
)

$ErrorActionPreference = 'Stop'
# I codici dei programmi nativi sono controllati esplicitamente dopo ogni comando.
$PSNativeCommandUseErrorActionPreference = $false
$Configuration = if ($Configuration -ieq 'Debug') { 'Debug' } else { 'Release' }
$repoRoot = $PSScriptRoot
$outputDir = Join-Path $repoRoot "OpenDental\bin\$Configuration"
$exePath = Join-Path $outputDir 'OpenDental.exe'
$timer = [Diagnostics.Stopwatch]::StartNew()
$script:buildExitCode = 0
$warningLogs = [Collections.Generic.List[string]]::new()
$errorLogs = [Collections.Generic.List[string]]::new()
$savedEnvironment = @{}
$logDir = $null

function Write-Step($msg) { Write-Host ">> $msg" -ForegroundColor Cyan }
function Write-Ok($msg) { Write-Host "   OK  $msg" -ForegroundColor Green }

function Invoke-Checked {
    param([string]$Program, [string[]]$CommandArguments)
    & $Program @CommandArguments 2>&1 | ForEach-Object { Write-Host $_ }
    $nativeExitCode = $LASTEXITCODE
    if ($nativeExitCode -ne 0) {
        $script:buildExitCode = if ($nativeExitCode -gt 0) { $nativeExitCode } else { 1 }
        throw "Comando fallito (codice $nativeExitCode): $Program"
    }
}

function Get-DiagnosticCount {
    param([Collections.Generic.List[string]]$Logs, [string]$Kind)
    $count = 0
    foreach ($log in $Logs) {
        if (Test-Path -LiteralPath $log -PathType Leaf) {
            # Logger dedicati senza riepilogo: ogni diagnostica viene contata una volta.
            $count += @(Select-String -LiteralPath $log -Pattern ":\s*(?:$Kind)\s+(?:[A-Za-z]+\d+\s*)?:" -AllMatches).Count
        }
    }
    return $count
}

Push-Location $repoRoot
try {
    if ([string]::IsNullOrWhiteSpace($TempDir)) {
        $TempDir = Join-Path $repoRoot '.build-tmp'
    }
    $TempDir = [IO.Path]::GetFullPath($TempDir, $repoRoot)
    if ([IO.Path]::GetPathRoot($TempDir) -ine 'D:\') {
        throw 'TempDir deve trovarsi su D: per evitare di riempire C:.'
    }
    $childEnvironment = @{
        TEMP = Join-Path $TempDir 'temp'
        TMP = Join-Path $TempDir 'temp'
        NUGET_HTTP_CACHE_PATH = Join-Path $TempDir 'nuget-http'
        NUGET_PACKAGES = Join-Path $TempDir 'nuget-packages'
    }
    foreach ($name in $childEnvironment.Keys) {
        $savedEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
        New-Item -ItemType Directory -Path $childEnvironment[$name] -Force | Out-Null
        [Environment]::SetEnvironmentVariable($name, $childEnvironment[$name], 'Process')
    }
    $logDir = Join-Path $TempDir ('logs\' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff') + '-' + $PID)
    New-Item -ItemType Directory -Path $logDir -Force | Out-Null
    Write-Step "Temporanei e log: $TempDir"

    # ------------------------------------------------------------ toolchain
    $msbuild = $null
    $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
    if (Test-Path -LiteralPath $vswhere -PathType Leaf) {
        $found = @(& $vswhere -latest -products '*' -requires Microsoft.Component.MSBuild -find 'MSBuild\**\Bin\MSBuild.exe')
        if ($LASTEXITCODE -eq 0) {
            $msbuild = $found | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
        }
    }
    if (-not $msbuild) {
        $msbuild = 'C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\MSBuild\Current\Bin\MSBuild.exe'
    }
    if (-not (Test-Path -LiteralPath $msbuild -PathType Leaf)) {
        throw 'MSBuild non trovato. Installare Visual Studio Build Tools 2022 con desktop .NET 4.8 e C++ (v143/Windows SDK).'
    }
    Write-Ok "MSBuild: $msbuild"

    # ------------------------------------------------------------ restore
    $packagesDir = Join-Path $repoRoot 'packages'
    if ($Restore -or -not (Test-Path -LiteralPath $packagesDir -PathType Container)) {
        $nuget = Get-Command nuget.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $nuget -and (Test-Path -LiteralPath 'D:\nuget\nuget.exe' -PathType Leaf)) {
            # Su questa macchina nuget.exe non e nel PATH.
            $nuget = Get-Command 'D:\nuget\nuget.exe' -CommandType Application
        }
        if (-not $nuget) {
            throw 'Restore necessario, ma nuget.exe non e nel PATH ne in D:\nuget. Aggiungerlo al PATH e ripetere il comando; i pacchetti vanno nella cartella packages del repository.'
        }
        foreach ($project in @('RdlEngine', 'SlowQueryLogTool', 'UnitTests', 'UnitTestsCore')) {
            Write-Step "Restore NuGet: $project"
            Invoke-Checked -Program $nuget.Source -CommandArguments @(
                'restore', (Join-Path $repoRoot "$project\packages.config"),
                '-PackagesDirectory', $packagesDir, '-NonInteractive'
            )
        }
    }
    else {
        Write-Ok 'packages presente: restore saltato (usare -Restore per forzarlo)'
    }

    # ------------------------------------------------------------ compilazione
    $buildTarget = if ($Rebuild) { 'Rebuild' } else { 'Build' }
    $projects = @(
        @{ Name = 'OpenDental'; Path = 'OpenDental\OpenDental.csproj'; Platform = 'x86' },
        @{ Name = 'Direct2dWrapper'; Path = 'Direct2dWrapper\Direct2dWrapper.vcxproj'; Platform = 'Win32' }
    )
    foreach ($project in $projects) {
        $warningLog = Join-Path $logDir ($project.Name + '-warnings.log')
        $errorLog = Join-Path $logDir ($project.Name + '-errors.log')
        $warningLogs.Add($warningLog)
        $errorLogs.Add($errorLog)
        Write-Step "$buildTarget $($project.Name): $Configuration | $($project.Platform)"
        $nativeArguments = @()
        if ($project.Name -eq 'Direct2dWrapper') {
            # Evita intermedi fuori da bin/obj e copie Debug verso cartelle upstream assenti.
            $nativeIntDir = Join-Path $TempDir "obj\Direct2dWrapper\$Configuration"
            $nativeArguments = @("/p:IntDir=$nativeIntDir\", '/p:PostBuildEventUseInBuild=false')
        }
        Invoke-Checked -Program $msbuild -CommandArguments (@(
            (Join-Path $repoRoot $project.Path), "/t:$buildTarget",
            "/p:Configuration=$Configuration", "/p:Platform=$($project.Platform)",
            '/m', '/nr:false', '/nologo', '/v:minimal', '/fl1', '/fl2', '/fl3',
            "/flp3:LogFile=$(Join-Path $logDir ($project.Name + '.log'));Verbosity=normal;Encoding=UTF-8;NoSummary",
            "/flp1:LogFile=$warningLog;WarningsOnly;Encoding=UTF-8;NoSummary",
            "/flp2:LogFile=$errorLog;ErrorsOnly;Encoding=UTF-8;NoSummary"
        ) + $nativeArguments)
    }

    # ------------------------------------------------------------ DLL native
    # Stesse sorgenti dell'installer; copia forzata per aggiornare DLL gia presenti.
    $extras = [ordered]@{
        'Hunspellx86.dll' = Join-Path $repoRoot 'Required dlls\Hunspellx86.dll'
        'Hunspellx64.dll' = Join-Path $repoRoot 'Required dlls\Hunspellx64.dll'
        'Direct2dWrapper.dll' = Join-Path $repoRoot 'Direct2dWrapper\bin\Direct2dWrapper.dll'
    }
    foreach ($name in $extras.Keys) {
        if (-not (Test-Path -LiteralPath $extras[$name] -PathType Leaf)) {
            throw "DLL nativa assente: $($extras[$name])"
        }
        Copy-Item -LiteralPath $extras[$name] -Destination (Join-Path $outputDir $name) -Force
        Write-Ok "Copiata $name"
    }
    if (-not (Test-Path -LiteralPath $exePath -PathType Leaf)) {
        throw "Build terminata senza l'eseguibile atteso: $exePath"
    }

    # ------------------------------------------------------------ installazione facoltativa
    if ($Install -or $Launch) {
        Write-Step "Installazione in $Target"
        $installArguments = @(
            '-NoProfile', '-File', (Join-Path $repoRoot 'install-local.ps1'),
            '-Source', $outputDir, '-Target', $Target
        )
        if ($Launch) { $installArguments += '-Launch' }
        Invoke-Checked -Program (Join-Path $PSHOME 'pwsh.exe') -CommandArguments $installArguments
    }
}
catch {
    if ($script:buildExitCode -eq 0) { $script:buildExitCode = 1 }
    Write-Host "ERRORE: $($_.Exception.Message)" -ForegroundColor Red
}
finally {
    foreach ($name in $savedEnvironment.Keys) {
        [Environment]::SetEnvironmentVariable($name, $savedEnvironment[$name], 'Process')
    }
    Pop-Location
    $timer.Stop()
    $warningCount = Get-DiagnosticCount -Logs $warningLogs -Kind 'warning|avviso'
    $errorCount = Get-DiagnosticCount -Logs $errorLogs -Kind 'error|errore'
    Write-Host ''
    Write-Host "Esito: $script:buildExitCode | Durata: $($timer.Elapsed.ToString('hh\:mm\:ss')) ($([Math]::Round($timer.Elapsed.TotalSeconds, 2)) s)"
    Write-Host "Warning MSBuild: $warningCount | Errori MSBuild: $errorCount"
    Write-Host "Eseguibile: $exePath"
    if ($logDir) { Write-Host "Log: $logDir" }
}
exit $script:buildExitCode
