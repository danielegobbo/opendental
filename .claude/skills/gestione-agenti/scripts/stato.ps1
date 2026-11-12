<#
.SYNOPSIS
    Riepilogo dello stato degli agenti esecutori (skill gestione-agenti).

.DESCRIPTION
    Mostra, senza modificare nulla:
      - lanci in corso (e se il processo che li ha avviati e' ancora vivo);
      - STATO-<esecutore>.md di ciascun esecutore;
      - gli ultimi file .done;
      - le domande in DOMANDE.md;
      - l'esito del controllo sui file protetti negli ultimi log;
      - le copie di sicurezza rimaste (indicano violazioni o lanci interrotti);
      - git status.

.PARAMETER Ultimi
    Quanti .done e log mostrare. Default 3.
#>
[CmdletBinding()]
param([int]$Ultimi = 3)

$ErrorActionPreference = "Continue"
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..\..\..")).Path
$coordDir = Join-Path $repoRoot "docs\coordinamento"
$logDir   = Join-Path $coordDir "log"
$stateDir = Join-Path $env:LOCALAPPDATA "od-coordinamento"
$git      = "C:\Users\a068515\Desktop\Tools\GitPortable\cmd\git.exe"
$agents   = @("opencode", "codex")

function Titolo($t) { Write-Host ""; Write-Host "== $t" -ForegroundColor Cyan }

# ---------------------------------------------------------------- lanci in corso
Titolo "Lanci in corso"
$any = $false
foreach ($a in $agents) {
    $f = Join-Path $stateDir "in-corso-$a.txt"
    if (Test-Path $f) {
        $any = $true
        $line = (Get-Content $f -Raw).Trim()
        $alive = $false
        if ($line -match 'pid=(\d+)') { $alive = [bool](Get-Process -Id ([int]$matches[1]) -ErrorAction SilentlyContinue) }
        $label = if ($alive) { "IN CORSO" } else { "INTERROTTO (processo non piu' attivo)" }
        Write-Host ("  {0,-9} {1}  {2}" -f $a, $label, $line) -ForegroundColor ($(if ($alive) { "Yellow" } else { "Red" }))
    }
}
if (-not $any) { Write-Host "  nessuno: si possono modificare i file protetti" -ForegroundColor Green }
else { Write-Host "  NON modificare i file protetti finche' un lancio e' in corso" -ForegroundColor Yellow }

# ---------------------------------------------------------------- stati
foreach ($a in $agents) {
    Titolo "STATO-$a.md"
    $s = Join-Path $coordDir "STATO-$a.md"
    if (Test-Path $s) { Get-Content $s | ForEach-Object { "  $_" } } else { Write-Host "  (assente)" }
}

# ---------------------------------------------------------------- .done
Titolo "Ultimi $Ultimi file .done"
Get-ChildItem $coordDir -Filter *.done -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending | Select-Object -First $Ultimi | ForEach-Object {
        $c = Get-Content $_.FullName
        $stato = ($c | Where-Object { $_ -match '^stato:' } | Select-Object -First 1)
        $esec  = ($c | Where-Object { $_ -match '^esecutore:' } | Select-Object -First 1)
        Write-Host ("  {0}  {1:yyyy-MM-dd HH:mm}  {2}  {3}" -f $_.BaseName, $_.LastWriteTime, $stato, $esec)
    }

# ---------------------------------------------------------------- domande
Titolo "DOMANDE.md"
$d = Join-Path $coordDir "DOMANDE.md"
if (Test-Path $d) { Get-Content $d | ForEach-Object { "  $_" } } else { Write-Host "  nessuna domanda" }

# ---------------------------------------------------------------- log e guardia
Titolo "Ultimi log ($Ultimi) ed esito del controllo sui file protetti"
Get-ChildItem $logDir -Filter *.log -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending | Select-Object -First $Ultimi | ForEach-Object {
        $fine  = Select-String -Path $_.FullName -Pattern '^# fine .*exit=(-?\d+)' | Select-Object -Last 1
        $viol  = Select-String -Path $_.FullName -Pattern '^(MODIFICATO|CREATO|HEAD|branch)' | ForEach-Object { $_.Line }
        $exit  = if ($fine) { $fine.Matches[0].Groups[1].Value } else { "?" }
        $color = if ($viol) { "Red" } else { "Green" }
        Write-Host ("  {0}  exit={1}  violazioni={2}" -f $_.Name, $exit, @($viol).Count) -ForegroundColor $color
        $viol | ForEach-Object { Write-Host "      $_" -ForegroundColor Red }
    }

$guard = Join-Path $stateDir "guard"
if (Test-Path $guard) {
    $left = Get-ChildItem $guard -Directory -ErrorAction SilentlyContinue
    if ($left) {
        Titolo "Copie di sicurezza rimaste (violazioni o lanci interrotti)"
        $left | Sort-Object Name | ForEach-Object { "  $($_.FullName)" }
    }
}

# ---------------------------------------------------------------- git
Titolo "git"
if (Test-Path $git) {
    "  branch: " + (& $git -C $repoRoot branch --show-current)
    & $git -C $repoRoot status --short | ForEach-Object { "  $_" }
} else { Write-Host "  git non trovato: $git" }
