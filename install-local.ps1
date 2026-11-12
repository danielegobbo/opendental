<#
.SYNOPSIS
    Installa il build locale di Open Dental e lo collega al database Docker.

.DESCRIPTION
    Copia OpenDental\bin\Release nel percorso di destinazione, salvando una copia
    della versione precedente, e scrive FreeDentalConfig.xml con i parametri di
    connessione al container MariaDB (vedi docker/README.md).

    Al primo avvio OpenDental aggiorna da solo lo schema 24.1 al 24.3.

.PARAMETER Target
    Cartella di installazione. Default: D:\Progetti\OpenDental

.PARAMETER Source
    Cartella del build. Default: OpenDental\bin\Release accanto a questo script.

.PARAMETER DbHost / DbPort / DbName / DbUser / DbPassword
    Parametri del database. Default: localhost:3306, opendental, root, opendental

.PARAMETER ResetConfig
    Sovrascrive un FreeDentalConfig.xml gia' presente.

.PARAMETER Launch
    Avvia OpenDental al termine.

.PARAMETER StartDb
    Se il database non risponde, esegue `docker compose up -d` in docker\.

.EXAMPLE
    .\install-local.ps1 -Target D:\Progetti\OpenDental -Launch

.EXAMPLE
    .\install-local.ps1 -Target D:\OD -DbPort 3307 -DbPassword "segreta" -ResetConfig
#>
[CmdletBinding()]
param(
    [string]$Target = "D:\Progetti\OpenDental",
    [string]$Source = "",
    [string]$DbHost = "localhost",
    [int]$DbPort = 3306,
    [string]$DbName = "opendental",
    [string]$DbUser = "root",
    [string]$DbPassword = "opendental",
    [switch]$ResetConfig,
    [switch]$Launch,
    [switch]$StartDb
)

$ErrorActionPreference = "Stop"

function Write-Step($msg) { Write-Host ">> $msg" -ForegroundColor Cyan }
function Write-Ok($msg)   { Write-Host "   OK  $msg" -ForegroundColor Green }
function Write-Warn($msg) { Write-Host "   !   $msg" -ForegroundColor Yellow }

# ---------------------------------------------------------------- percorsi
$repoRoot = $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($Source)) {
    $Source = Join-Path $repoRoot "OpenDental\bin\Release"
}

if (-not (Test-Path $Source)) {
    throw "Cartella del build non trovata: $Source`nCompila prima con:`n  msbuild OpenDental\OpenDental.csproj /p:Configuration=Release /p:Platform=x86"
}
$exeName = "OpenDental.exe"
if (-not (Test-Path (Join-Path $Source $exeName))) {
    throw "OpenDental.exe assente in $Source"
}

# ---------------------------------------------------------------- privilegi
$targetRoot = [IO.Path]::GetPathRoot([IO.Path]::GetFullPath($Target))
$needsAdmin = $Target -like "*Program Files*"
if ($needsAdmin) {
    $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
        [Security.Principal.WindowsBuiltInRole]::Administrator)
    if (-not $isAdmin) {
        throw "La destinazione '$Target' richiede privilegi di amministratore.`nApri PowerShell come amministratore, oppure usa -Target D:\Progetti\OpenDental"
    }
}

Write-Step "Origine : $Source"
Write-Step "Destinazione : $Target"

# ---------------------------------------------------------------- database
$dbEndpointHost = $DbHost
if ($DbPort -ne 3306) { $dbEndpointHost = "$DbHost`:$DbPort" }

function Test-DbPort {
    param([string]$HostName, [int]$Port, [int]$TimeoutMs = 2000)
    try {
        $client = New-Object System.Net.Sockets.TcpClient
        $iar = $client.BeginConnect($HostName, $Port, $null, $null)
        $done = $iar.AsyncWaitHandle.WaitOne($TimeoutMs, $false)
        if (-not $done) { $client.Close(); return $false }
        $client.EndConnect($iar)
        $client.Close()
        return $true
    } catch { return $false }
}

Write-Step "Verifico il database su ${DbHost}:${DbPort}"
$dbUp = Test-DbPort -HostName $DbHost -Port $DbPort
if (-not $dbUp -and $StartDb) {
    $composeDir = Join-Path $repoRoot "docker"
    if (Test-Path (Join-Path $composeDir "docker-compose.yml")) {
        Write-Warn "database non raggiungibile, avvio il container"
        Push-Location $composeDir
        try { & docker compose up -d 2>&1 | Out-Null } finally { Pop-Location }
        for ($i = 0; $i -lt 20 -and -not $dbUp; $i++) {
            Start-Sleep -Seconds 3
            $dbUp = Test-DbPort -HostName $DbHost -Port $DbPort
        }
    }
}
if ($dbUp) { Write-Ok "database raggiungibile" }
else {
    Write-Warn "database NON raggiungibile su ${DbHost}:${DbPort}"
    Write-Warn "avvia il container con:  cd docker; docker compose up -d"
    if (-not $Launch) { Write-Warn "l'installazione procede comunque" }
}

# ---------------------------------------------------------------- backup
# La configurazione di connessione sopravvive all'aggiornamento, salvo -ResetConfig.
$cfgPath = Join-Path $Target "FreeDentalConfig.xml"
$savedConfig = $null
if ((Test-Path $cfgPath) -and -not $ResetConfig) {
    $savedConfig = [IO.File]::ReadAllText($cfgPath)
}

if (Test-Path $Target) {
    $existing = Get-ChildItem $Target -Force -ErrorAction SilentlyContinue
    if ($existing) {
        $stamp = Get-Date -Format "yyyyMMdd-HHmmss"
        $backup = "$Target.backup-$stamp"
        Write-Step "Backup della versione precedente in $backup"
        Move-Item -LiteralPath $Target -Destination $backup
        Write-Ok "backup creato"
    }
}
if (-not (Test-Path $Target)) {
    New-Item -ItemType Directory -Path $Target -Force | Out-Null
}

# ---------------------------------------------------------------- copia
Write-Step "Copio i file"
# FreeDentalConfig.xml non viene mai copiato: contiene i dati di connessione.
$rcArgs = @($Source, $Target, "/E", "/NFL", "/NDL", "/NJH", "/NJS", "/NP", "/XF", "FreeDentalConfig.xml")
$rcOutput = & robocopy @rcArgs 2>&1
$rc = $LASTEXITCODE
if ($rc -ge 8) {
    $rcOutput | Select-Object -Last 20 | ForEach-Object { Write-Host $_ }
    throw "robocopy ha fallito (codice $rc)"
}
$fileCount = (Get-ChildItem $Target -Recurse -File -Force | Measure-Object).Count
Write-Ok "$fileCount file copiati"
# robocopy lascia $LASTEXITCODE a 1..7 anche quando va tutto bene
$global:LASTEXITCODE = 0

# DLL native che il build non copia da solo
$extras = @{
    "Hunspellx86.dll"     = Join-Path $repoRoot "Required dlls\Hunspellx86.dll"
    "Hunspellx64.dll"     = Join-Path $repoRoot "Required dlls\Hunspellx64.dll"
    "Direct2dWrapper.dll" = Join-Path $repoRoot "Direct2dWrapper\bin\Direct2dWrapper.dll"
}
foreach ($name in $extras.Keys) {
    $dst = Join-Path $Target $name
    if (-not (Test-Path $dst) -and (Test-Path $extras[$name])) {
        Copy-Item $extras[$name] $dst -Force
        Write-Ok "aggiunto $name"
    }
}

# ---------------------------------------------------------------- config
if ($savedConfig -and -not $ResetConfig) {
    Write-Step "Ripristino il FreeDentalConfig.xml precedente"
    [IO.File]::WriteAllText($cfgPath, $savedConfig, (New-Object System.Text.UTF8Encoding($false)))
    Write-Ok "configurazione di connessione preservata"
}
elseif ((Test-Path $cfgPath) -and -not $ResetConfig) {
    Write-Warn "FreeDentalConfig.xml gia' presente, lasciato invariato (usa -ResetConfig per rigenerarlo)"
}
else {
    Write-Step "Scrivo FreeDentalConfig.xml"
    $xml = @"
<?xml version="1.0" encoding="utf-8"?>
<ConnectionSettings>
  <DatabaseConnection>
    <ComputerName>$dbEndpointHost</ComputerName>
    <Database>$DbName</Database>
    <User>$DbUser</User>
    <Password>$DbPassword</Password>
    <NoShowOnStartup>True</NoShowOnStartup>
  </DatabaseConnection>
</ConnectionSettings>
"@
    [IO.File]::WriteAllText($cfgPath, $xml, (New-Object System.Text.UTF8Encoding($false)))
    Write-Ok "connessione: $dbEndpointHost / $DbName / $DbUser"
}

# ---------------------------------------------------------------- fine
Write-Host ""
Write-Host "Installazione completata: $Target" -ForegroundColor Green
Write-Host "Primo avvio: OpenDental aggiorna lo schema 24.1 -> 24.3 (richiede qualche decina di secondi)."
Write-Host ""

if ($Launch) {
    if (-not $dbUp) {
        throw "Impossibile avviare OpenDental: database non raggiungibile."
    }
    Write-Step "Avvio OpenDental"
    Start-Process -FilePath (Join-Path $Target $exeName) -WorkingDirectory $Target
}
else {
    Write-Host "Avvia con:  & '$Target\$exeName'"
}
