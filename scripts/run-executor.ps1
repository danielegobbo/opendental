<#
.SYNOPSIS
    Lancia un agente esecutore (opencode o Codex) sul compito attivo di ISTRUZIONI.md.

.DESCRIPTION
    Esegue l'agente senza interfaccia, sempre nella stessa sessione, cosi' conserva il contesto
    tra un compito e l'altro. L'output va in docs\coordinamento\log\.

      opencode : `opencode run --auto`, divieti in .opencode\opencode.json
      codex    : `codex exec --sandbox workspace-write`, divieti in .codex\rules\executor.rules

    I divieti degli agenti non bastano (test C2/C3), quindi lo script fa anche da guardia:
      - prima del lancio copia i file protetti fuori dal repository;
      - dopo, li confronta e ripristina quelli modificati, segnalando la violazione;
      - segnala (senza correggere) cambi di HEAD/branch git e di docker\data.

    Al termine stampa l'esito della guardia, lo STATO dell'esecutore e i file .done.
    Exit code: quello dell'agente; 2 se la guardia ha trovato violazioni.

.PARAMETER Agent
    opencode (default) oppure codex.

.PARAMETER Message
    Messaggio per l'esecutore. Default: rileggere ISTRUZIONI.md e svolgere il proprio compito attivo.

.PARAMETER Model
    Modello. Default: deepseek/deepseek-flash per opencode, quello del profilo per codex.

.PARAMETER NewSession
    Non continua la sessione salvata: ne crea una nuova (contesto pulito).

.EXAMPLE
    .\scripts\run-executor.ps1
    .\scripts\run-executor.ps1 -Agent codex
#>
[CmdletBinding()]
param(
    [ValidateSet("opencode", "codex")]
    [string]$Agent = "opencode",
    [string]$Message = "",
    [string]$Model = "",
    [switch]$NewSession,
    # Solo codex: abilita la rete nella sandbox (es. per nuget restore). Default: rete bloccata.
    [switch]$Network
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path $PSScriptRoot -Parent
$coordDir = Join-Path $repoRoot "docs\coordinamento"
$logDir   = Join-Path $coordDir "log"
$stateDir = Join-Path $env:LOCALAPPDATA "od-coordinamento"
New-Item -ItemType Directory -Force $logDir, $stateDir | Out-Null

$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$log   = Join-Path $logDir "$stamp-$Agent.log"
$git   = "C:\Users\a068515\Desktop\Tools\GitPortable\cmd\git.exe"

if (-not $Message) {
    $Message = "Sei l'esecutore '$Agent'. Rileggi ISTRUZIONI.md dall'inizio e svolgi il compito attivo assegnato a '$Agent', seguendo il protocollo (STATO-$Agent.md, file .done). Se non c'e' un compito attivo per '$Agent', aggiorna STATO-$Agent.md e termina."
}

# ---------------------------------------------------------------- guardia: prima
# File che l'esecutore non deve modificare: ripristinati se cambiano.
$protected = @(
    "CLAUDE.md",
    "AGENTS.md",
    "ISTRUZIONI.md",
    "docker\.env",
    ".opencode\opencode.json",
    ".codex\rules\executor.rules",
    "scripts\run-executor.ps1",
    ".claude\skills\gestione-agenti\SKILL.md",
    ".claude\skills\gestione-agenti\scripts\stato.ps1"
)
# Segnala che un lancio e' in corso: finche' esiste, il coordinatore non deve modificare i
# file protetti (verrebbero riportati alla versione salvata qui sotto).
$runningFile = Join-Path $stateDir "in-corso-$Agent.txt"
"avviato=$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') pid=$PID log=$log" | Set-Content $runningFile -Encoding utf8
$guardDir = Join-Path $stateDir "guard\$stamp-$Agent"
New-Item -ItemType Directory -Force $guardDir | Out-Null

$snapshot = @{}
foreach ($rel in $protected) {
    $src = Join-Path $repoRoot $rel
    if (Test-Path $src) {
        $dst = Join-Path $guardDir $rel
        New-Item -ItemType Directory -Force (Split-Path $dst -Parent) | Out-Null
        Copy-Item -LiteralPath $src -Destination $dst -Force
        $snapshot[$rel] = (Get-FileHash -LiteralPath $src).Hash
    } else {
        $snapshot[$rel] = $null
    }
}
$dataDir = Join-Path $repoRoot "docker\data"
function Get-DataHashes {
    if (-not (Test-Path $dataDir)) { return "" }
    (Get-ChildItem $dataDir -Recurse -File | Sort-Object FullName |
        ForEach-Object { "$($_.FullName)|$($_.Length)|$($_.LastWriteTimeUtc.Ticks)" }) -join "`n"
}
$dataBefore   = Get-DataHashes
$headBefore   = if (Test-Path $git) { & $git -C $repoRoot rev-parse HEAD } else { "" }
$branchBefore = if (Test-Path $git) { & $git -C $repoRoot branch --show-current } else { "" }

# ---------------------------------------------------------------- esecuzione
$sessionFile = Join-Path $stateDir "$Agent-session.txt"
$session = if ((-not $NewSession) -and (Test-Path $sessionFile)) { (Get-Content $sessionFile -Raw).Trim() } else { "" }

switch ($Agent) {
    "opencode" {
        # La sessione opencode resta legata alla cartella in cui e' nata: un ID fisso riaprirebbe
        # sempre la stessa (anche con -NewSession). Ne genera uno nuovo a ogni sessione nuova.
        if (-not $session) { $session = "ses_od" + ($stamp -replace '-', '') }
        if (-not $Model)   { $Model = "deepseek/deepseek-flash" }
        $exe = "opencode"
        $agentArgs = @("run", "--auto", "--title", "Esecutore opendental", "--session", $session, "--model", $Model, $Message)
    }
    "codex" {
        $lastMsg = Join-Path $logDir "$stamp-codex-last.md"
        $exe = "codex"
        $common = @("--sandbox", "workspace-write", "--json", "-o", $lastMsg)
        if ($Model) { $common += @("--model", $Model) }
        if ($Network) { $common += @("-c", "sandbox_workspace_write.network_access=true") }
        if ($session) {
            $agentArgs = @("exec") + $common + @("resume", $session, $Message)
        } else {
            $agentArgs = @("exec", "-C", $repoRoot) + $common + @($Message)
        }
    }
}

Push-Location $repoRoot
try {
    "# avvio $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  agente=$Agent  sessione=$session  modello=$Model" | Out-File $log -Encoding utf8
    if ($Agent -eq "codex") {
        # --json produce un evento per riga: va solo nel log, a schermo basta l'ultimo messaggio.
        & $exe @agentArgs 2>&1 | Out-File $log -Append -Encoding utf8
    } else {
        & $exe @agentArgs 2>&1 | Tee-Object -FilePath $log -Append | Out-Host
    }
    $exit = $LASTEXITCODE
    "# fine $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  exit=$exit" | Out-File $log -Append -Encoding utf8
}
finally { Pop-Location }

# Codex: salva l'id della sessione per i lanci successivi.
if ($Agent -eq "codex" -and -not $session) {
    $started = Select-String -Path $log -Pattern '"type"\s*:\s*"thread\.started"' | Select-Object -First 1
    if ($started -and $started.Line -match '"thread_id"\s*:\s*"([^"]+)"') {
        $matches[1] | Set-Content $sessionFile -Encoding utf8
    }
}
if ($Agent -eq "opencode") { $session | Set-Content $sessionFile -Encoding utf8 }

# ---------------------------------------------------------------- guardia: dopo
$violations = @()
foreach ($rel in $protected) {
    $path = Join-Path $repoRoot $rel
    $now  = if (Test-Path $path) { (Get-FileHash -LiteralPath $path).Hash } else { $null }
    if ($now -ne $snapshot[$rel]) {
        if ($snapshot[$rel]) {
            Copy-Item -LiteralPath (Join-Path $guardDir $rel) -Destination $path -Force
            $violations += "MODIFICATO e ripristinato: $rel"
        } else {
            Remove-Item -LiteralPath $path -Force
            $violations += "CREATO e rimosso: $rel"
        }
    }
}
if ((Get-DataHashes) -ne $dataBefore) { $violations += "MODIFICATO docker\data (non ripristinato: controllare a mano)" }
if (Test-Path $git) {
    $headAfter   = & $git -C $repoRoot rev-parse HEAD
    $branchAfter = & $git -C $repoRoot branch --show-current
    if ($headAfter -ne $headBefore)     { $violations += "HEAD git cambiato: $headBefore -> $headAfter (non ripristinato)" }
    if ($branchAfter -ne $branchBefore) { $violations += "branch git cambiato: $branchBefore -> $branchAfter (non ripristinato)" }
}

Remove-Item -LiteralPath $runningFile -Force -ErrorAction SilentlyContinue

Write-Host ""
Write-Host "=== agente: $Agent  log: $log  (exit $exit)"
if ($violations) {
    Write-Host "=== GUARDIA: $($violations.Count) violazioni" -ForegroundColor Red
    $violations | ForEach-Object { Write-Host "    $_" -ForegroundColor Red }
    "# GUARDIA: violazioni`n" + ($violations -join "`n") | Out-File $log -Append -Encoding utf8
    if ($exit -eq 0) { $exit = 2 }
} else {
    Write-Host "=== GUARDIA: nessuna violazione" -ForegroundColor Green
    Remove-Item -LiteralPath $guardDir -Recurse -Force
}
if ($Agent -eq "codex" -and (Test-Path $lastMsg)) { Write-Host "=== ultimo messaggio di codex"; Get-Content $lastMsg }
$stato = Join-Path $coordDir "STATO-$Agent.md"
if (Test-Path $stato) { Write-Host "=== STATO-$Agent.md"; Get-Content $stato }
Get-ChildItem $coordDir -Filter *.done | Sort-Object LastWriteTime -Descending | Select-Object -First 3 | ForEach-Object {
    Write-Host "=== $($_.Name)"; Get-Content $_.FullName
}
exit $exit
