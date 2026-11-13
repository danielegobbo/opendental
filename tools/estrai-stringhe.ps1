<#
.SYNOPSIS
    Estrae staticamente il catalogo delle stringhe dell'interfaccia di Open Dental da tradurre.

.DESCRIPTION
    Legge i sorgenti C# e i file XAML e produce tre file CSV UTF-8 (separatore ';'):

      1. catalogo-stringhe.csv        chiavi da tradurre, una riga per chiave distinta
                                      (ClassType;English;Origine;File;Riga;Occorrenze)
      2. catalogo-non-estraibili.csv  chiamate con testo o sender non letterale e attributi XAML
                                      non estraibili, da rivedere a mano
                                      (Origine;File;Riga;Motivo;Espressione)
      3. messagebox-non-tradotti.csv  MessageBox.Show e MsgBox.Show("...") con testo fisso: l'app
                                      non li traduce (Tipo;File;Riga;Testo)

    Regole della chiave (ricavate dal codice, vedi STATO-opencode.md):
      - la tabella 'language' usa ClassType+English come chiave (Lans.cs:36,126);
      - Lan.g(this,...), Lang.g(this,...), MsgBox.Show(this,...) usano il nome della classe
        chiamante (sender.GetType().Name), 'All' se il sender e' null;
      - Lan.g("Classe",...), Lans.g("Classe",...) usano la stringa passata;
      - un ClassType che inizia con 'Frm' viene salvato come 'Form' (Lans.cs:111-113);
      - Lan.F(this) usa il nome della classe del form per il titolo e per i controlli, tranne i
        testi comuni (OK, Cancel, Close, Add, Delete, Up, Down, Print) che vanno in 'All';
        per le griglie usa grid.TranslationName (Lan.cs:149-158, 209, 279-300);
      - Lang.F(this) (WPF) fa lo stesso sui testi dei XAML: titolo del form (FrmODBase.Text),
        Button/CheckBox/GroupBox/Label/LinkLabel/RadioButton (.Text, con Save in 'All'),
        TabPage (.Header), Grid (.Title con TranslationName); gli altri controlli (TextBox,
        ComboBox, ListBox, TabControl, controlli standard WPF) non sono tradotti
        (WpfControlsOD\Misc\Lang.cs:41-127);
      - il testo vuoto o di soli spazi non viene salvato (Lans.cs:117-119).

    Limiti noti (riportati anche nel file di stato):
      - le stringhe composte (variabili, concatenazioni, interpolazioni) non si estraggono;
      - i XAML dei form che non chiamano Lang.F(this) non sono tradotti dall'app e non si estraggono;
      - i valori XAML con binding ({Binding...}/{StaticResource...}) o vuoti non si estraggono:
        finiscono in catalogo-non-estraibili.csv con il motivo;
      - le intestazioni di colonna delle griglie impostate nel codice non sono coperte;
      - le esclusioni di Lan.F(this,new Control[]{...}) e Lang.F(this,new FrameworkElement[]{...})
        non sono valutate;
      - i testi impostati a runtime (proprieta' .Text assegnate nel codice) non sono coperti.

.PARAMETER Root
    Radice del repository da analizzare. Default: cartella superiore a 'tools'.

.PARAMETER Output
    Percorso del catalogo principale. Default: <Root>\.build-tmp\catalogo-stringhe.csv.
    Gli altri due CSV vengono scritti nella stessa cartella.

.EXAMPLE
    .\tools\estrai-stringhe.ps1

.EXAMPLE
    .\tools\estrai-stringhe.ps1 -Root D:\Progetti\opendental-src -Output D:\Temp\catalogo.csv
#>
#Requires -Version 7.0
[CmdletBinding()]
param(
    [string]$Root = '',
    [string]$Output = ''
)

$ErrorActionPreference = 'Stop'
$timer = [Diagnostics.Stopwatch]::StartNew()

if ([string]::IsNullOrWhiteSpace($Root)) {
    $Root = Split-Path -Parent $PSScriptRoot
}
if ([string]::IsNullOrWhiteSpace($Output)) {
    $Output = Join-Path $Root '.build-tmp\catalogo-stringhe.csv'
}

function Write-Step($msg) { Write-Host ">> $msg" -ForegroundColor Cyan }
function Write-Ok($msg) { Write-Host "   OK  $msg" -ForegroundColor Green }

# Testi che l'app traduce sempre nella categoria "All" (Lan.cs:279-298 per WinForms,
# Lang.cs:106-127 per WPF). L'elenco unisce i due casi: se un testo e' in questo insieme,
# la chiave che l'app scrive ha ClassType "All".
$script:testiAll = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
foreach ($t in @(
    'OK'; '&OK'; '_OK'; 'Cancel'; '&Cancel'; '_Cancel'; 'Close'; '&Close'; '_Close'
    'Add'; '&Add'; '_Add'; 'Delete'; '&Delete'; '_Delete'
    'Up'; '&Up'; '_Up'; 'Down'; '&Down'; '_Down'
    'Print'; '&Print'; '_Print'; 'Save'; '_Save'
)) {
    [void]$script:testiAll.Add($t)
}

# Cartelle da non visitare (sorgenti non dell'applicazione, artefatti di build, archivi).
$script:cartelleEscluse = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
foreach ($nome in @('bin', 'obj', 'packages', '.build-tmp', '.git', '.opencode', '.claude', 'node_modules')) {
    [void]$script:cartelleEscluse.Add($nome)
}

# ---------------------------------------------------------------------------------------------
# Funzioni di analisi lessicale
# ---------------------------------------------------------------------------------------------

# Restituisce una copia del testo con il contenuto di commenti e stringhe sostituito da spazi
# (lunghezza e fine riga identici). Serve a cercare le chiamate solo nel codice vero.
$script:rxMotivo = [regex]::new(
    '(?<str>@"(?:[^"]|"")*"|"(?:\\.|[^"\\])*"|''(?:\\.|[^''\\])*'')' + '|(?<lc>//[^\r\n]*)' + '|(?<bc>/\*[\s\S]*?\*/)',
    [Text.RegularExpressions.RegexOptions]::Multiline)
$script:valutatoreMotivo = [System.Text.RegularExpressions.MatchEvaluator] {
    param($m)
    $valore = $m.Value
    $sb = [Text.StringBuilder]::new($valore.Length)
    for ($i = 0; $i -lt $valore.Length; $i++) {
        $ch = $valore[$i]
        if ($ch -eq "`r" -or $ch -eq "`n") { [void]$sb.Append($ch) } else { [void]$sb.Append(' ') }
    }
    return $sb.ToString()
}

function Get-CodiceSenzaTesti([string]$testo) {
    return $script:rxMotivo.Replace($testo, $script:valutatoreMotivo)
}

# Indice della parentesi chiusa che corrisponde a quella aperta in $aperta, sul testo originale.
# Salta stringhe, caratteri e commenti.
function Get-ParentesiChiusa([string]$testo, [int]$aperta) {
    $profondita = 0
    $i = $aperta
    $stato = 'codice'
    while ($i -lt $testo.Length) {
        $ch = $testo[$i]
        $succ = if ($i + 1 -lt $testo.Length) { $testo[$i + 1] } else { [char]0 }
        switch ($stato) {
            'codice' {
                if ($ch -eq '/' -and $succ -eq '/') { $stato = 'riga'; $i++; break }
                if ($ch -eq '/' -and $succ -eq '*') { $stato = 'blocco'; $i++; break }
                if ($ch -eq '"') { $stato = 'stringa'; break }
                if ($ch -eq "'") { $stato = 'carattere'; break }
                if ($ch -eq '(') { $profondita++ }
                elseif ($ch -eq ')') {
                    $profondita--
                    if ($profondita -eq 0) { return $i }
                }
            }
            'riga' { if ($ch -eq "`n") { $stato = 'codice' } }
            'blocco' { if ($ch -eq '*' -and $succ -eq '/') { $stato = 'codice'; $i++ } }
            'stringa' {
                if ($ch -eq '\') { $i++ }
                elseif ($ch -eq '"') { $stato = 'codice' }
            }
            'carattere' {
                if ($ch -eq '\') { $i++ }
                elseif ($ch -eq "'") { $stato = 'codice' }
            }
        }
        $i++
    }
    return -1
}

# Divide gli argomenti di una chiamata sulle virgole di primo livello.
function Get-Argomenti([string]$testo, [int]$aperta, [int]$chiusa) {
    $elenco = [System.Collections.Generic.List[string]]::new()
    $inizio = $aperta + 1
    if ($inizio -gt $chiusa) { return , $elenco }
    $profondita = 0
    $stato = 'codice'
    for ($i = $inizio; $i -lt $chiusa; $i++) {
        $ch = $testo[$i]
        $succ = if ($i + 1 -lt $chiusa) { $testo[$i + 1] } else { [char]0 }
        switch ($stato) {
            'codice' {
                if ($ch -eq '/' -and $succ -eq '/') { $stato = 'riga'; continue }
                if ($ch -eq '/' -and $succ -eq '*') { $stato = 'blocco'; continue }
                if ($ch -eq '"') { $stato = 'stringa'; continue }
                if ($ch -eq "'") { $stato = 'carattere'; continue }
                if ($ch -eq '(' -or $ch -eq '[' -or $ch -eq '{') { $profondita++ }
                elseif ($ch -eq ')' -or $ch -eq ']' -or $ch -eq '}') { $profondita-- }
                elseif ($ch -eq ',' -and $profondita -eq 0) {
                    $elenco.Add($testo.Substring($inizio, $i - $inizio).Trim())
                    $inizio = $i + 1
                }
            }
            'riga' { if ($ch -eq "`n") { $stato = 'codice' } }
            'blocco' { if ($ch -eq '*' -and $succ -eq '/') { $stato = 'codice' } }
            'stringa' { if ($ch -eq '\') { $i++ } elseif ($ch -eq '"') { $stato = 'codice' } }
            'carattere' { if ($ch -eq '\') { $i++ } elseif ($ch -eq "'") { $stato = 'codice' } }
        }
    }
    $elenco.Add($testo.Substring($inizio, $chiusa - $inizio).Trim())
    return , $elenco
}

function Converti-Escape([string]$corpo) {
    if ($corpo.IndexOf('\') -lt 0) { return $corpo }
    $sb = [Text.StringBuilder]::new($corpo.Length)
    for ($i = 0; $i -lt $corpo.Length; $i++) {
        $ch = $corpo[$i]
        if ($ch -ne '\' -or $i + 1 -ge $corpo.Length) { [void]$sb.Append($ch); continue }
        $i++
        switch ($corpo[$i]) {
            'n' { [void]$sb.Append("`n") }
            'r' { [void]$sb.Append("`r") }
            't' { [void]$sb.Append("`t") }
            '0' { [void]$sb.Append([char]0) }
            '"' { [void]$sb.Append('"') }
            '\' { [void]$sb.Append('\') }
            "'" { [void]$sb.Append("'") }
            default { [void]$sb.Append('\'); [void]$sb.Append($corpo[$i]) }
        }
    }
    return $sb.ToString()
}

# Converte un'espressione in stringa solo se e' un unico letterale C# ("..." o @"...").
function Converti-Letterale([string]$espressione, [ref]$motivo) {
    $motivo.Value = ''
    $e = $espressione.Trim()
    if ($e -match '^\$@?"' -or $e -match '^@\$"') {
        $motivo.Value = 'interpolazione'
        return $null
    }
    if ($e -match '^@?"(?:\\.|[^"\\])*"$') {
        if ($e.StartsWith('@')) {
            return ($e.Substring(2, $e.Length - 3) -replace '""', '"')
        }
        return Converti-Escape $e.Substring(1, $e.Length - 2)
    }
    if ($e -match '^"') { $motivo.Value = 'concatenazione'; return $null }
    $motivo.Value = 'non letterale'
    return $null
}

# Un ClassType che inizia con 'Frm' viene salvato dall'app come 'Form' (Lans.cs:111-113).
function Converti-ClassType([string]$classType) {
    if ($classType.StartsWith('Frm')) { return 'Form' + $classType.Substring(3) }
    return $classType
}

function Format-CampoCsv($valore) {
    $t = if ($null -eq $valore) { '' } else { [string]$valore }
    return '"' + $t.Replace('"', '""') + '"'
}

# Riga (1-based) di una posizione, con ricerca binaria sui fine riga gia' calcolati.
function Get-Riga([int[]]$iniziRiga, [int]$posizione) {
    $lo = 0; $hi = $iniziRiga.Length - 1; $risultato = 0
    while ($lo -le $hi) {
        $mid = [int](($lo + $hi) / 2)
        if ($iniziRiga[$mid] -le $posizione) { $risultato = $mid; $lo = $mid + 1 } else { $hi = $mid - 1 }
    }
    return $risultato + 1
}

function Get-IniziRiga([string]$testo) {
    $elenco = [System.Collections.Generic.List[int]]::new()
    $elenco.Add(0)
    $pos = $testo.IndexOf("`n")
    while ($pos -ge 0) { $elenco.Add($pos + 1); $pos = $testo.IndexOf("`n", $pos + 1) }
    return , $elenco.ToArray()
}


# Decodifica le entita' XML di un valore di attributo: il runtime vede il testo decodificato.
# &amp; va sostituito per ultimo, altrimenti "&amp;lt;" diventerebbe "<".
function Converti-EntitaXml([string]$valore) {
    if ($valore.IndexOf('&') -lt 0) { return $valore }
    $s = $valore.Replace('&lt;', '<').Replace('&gt;', '>').Replace('&quot;', '"').Replace('&apos;', "'")
    $s = [regex]::Replace($s, '&#x([0-9A-Fa-f]+);', { param($m) [string][char][Convert]::ToInt32($m.Groups[1].Value, 16) })
    $s = [regex]::Replace($s, '&#([0-9]+);', { param($m) [string][char][Convert]::ToInt32($m.Groups[1].Value, 10) })
    return $s.Replace('&amp;', '&')
}

# Normalizzazione XML degli attributi: ogni a capo o tabulazione diventa uno spazio.
function NormalizzaAttributoXml([string]$valore) {
    return $valore.Replace("`r`n", ' ').Replace("`r", ' ').Replace("`n", ' ').Replace("`t", ' ')
}


function Get-ClasseContenitrice([object[]]$classi, [int]$posizione) {
    $nome = ''
    foreach ($classe in $classi) {
        if ($classe.Pos -ge $posizione) { break }
        $nome = $classe.Nome
    }
    return $nome
}

# ---------------------------------------------------------------------------------------------
# Raccolta dei file (visita le cartelle escludendo quelle non utili)
# ---------------------------------------------------------------------------------------------
Write-Step "Radice: $Root"
if (-not (Test-Path -LiteralPath $Root -PathType Container)) { throw "La radice non esiste: $Root" }

$fileSorgente = [System.Collections.Generic.List[System.IO.FileInfo]]::new()
$fileXaml = [System.Collections.Generic.List[System.IO.FileInfo]]::new()
$daVisitare = [System.Collections.Generic.Stack[System.IO.DirectoryInfo]]::new()
$daVisitare.Push((Get-Item -LiteralPath $Root))
while ($daVisitare.Count -gt 0) {
    $cartella = $daVisitare.Pop()
    foreach ($figlia in $cartella.EnumerateDirectories()) {
        if ($script:cartelleEscluse.Contains($figlia.Name)) { continue }
        $daVisitare.Push($figlia)
    }
    foreach ($file in $cartella.EnumerateFiles('*.cs')) { $fileSorgente.Add($file) }
    foreach ($file in $cartella.EnumerateFiles('*.xaml')) { $fileXaml.Add($file) }
}
Write-Ok "file C# da analizzare: $($fileSorgente.Count)"
Write-Ok "file XAML da analizzare: $($fileXaml.Count)"

# Form WinForms che chiamano Lan.F(this): il loro Designer.cs contiene i testi dei controlli.
$designerDiFormConLanF = [System.Collections.Generic.List[System.IO.FileInfo]]::new()
foreach ($file in $fileSorgente) {
    if ($file.Name -notmatch '\.designer\.cs$') { continue }
    $codeBehind = [regex]::Replace($file.FullName, '\.designer\.cs$', '.cs', 'IgnoreCase')
    if (-not (Test-Path -LiteralPath $codeBehind -PathType Leaf)) { continue }
    $codiceSibling = Get-CodiceSenzaTesti ([IO.File]::ReadAllText($codeBehind))
    if ($codiceSibling -match '\bLan\.F\s*\(') { $designerDiFormConLanF.Add($file) }
}
Write-Ok "form WinForms con Lan.F(this): $($designerDiFormConLanF.Count)"

# ---------------------------------------------------------------------------------------------
# Estrazione delle chiavi
# ---------------------------------------------------------------------------------------------
$catalogo = [System.Collections.Generic.Dictionary[string, object]]::new([StringComparer]::Ordinal)
$nonEstraibili = [System.Collections.Generic.List[string]]::new()
$nonTradotti = [System.Collections.Generic.List[string]]::new()
$saltateVuote = 0

$rxChiamate = [regex]::new('\b(Lan|Lans|Lang)\.g\s*\(|\bMsgBox\.Show\s*\(|\bMessageBox\.Show\s*\(', 'Compiled')
$rxClassi = [regex]::new('(?<![\w.])class\s+([A-Za-z_]\w*)', 'Compiled')

function Aggiungi-Chiave([string]$classType, [string]$english, [string]$origine, [string]$file, [int]$riga) {
    if ([string]::IsNullOrWhiteSpace($english)) { $script:saltateVuote++; return }
    $classType = Converti-ClassType $classType
    $chiave = $classType + [char]1 + $english
    if ($catalogo.ContainsKey($chiave)) { $catalogo[$chiave].Occorrenze++; return }
    $catalogo[$chiave] = [pscustomobject]@{
        ClassType = $classType; English = $english; Origine = $origine
        File = $file; Riga = $riga; Occorrenze = 1
    }
}

function Aggiungi-NonEstraibile([string]$origine, [string]$file, [int]$riga, [string]$motivo, [string]$espressione) {
    $nonEstraibili.Add((Format-CampoCsv $origine) + ';' + (Format-CampoCsv $file) + ';' + $riga + ';' +
        (Format-CampoCsv $motivo) + ';' + (Format-CampoCsv $espressione))
}

function Aggiungi-NonTradotto([string]$tipo, [string]$file, [int]$riga, [string]$testo) {
    $nonTradotti.Add((Format-CampoCsv $tipo) + ';' + (Format-CampoCsv $file) + ';' + $riga + ';' + (Format-CampoCsv $testo))
}

foreach ($file in $fileSorgente) {
    $rel = $file.FullName.Substring($Root.Length + 1)
    $testo = [IO.File]::ReadAllText($file.FullName)
    $codice = Get-CodiceSenzaTesti $testo
    $iniziRiga = Get-IniziRiga $testo


    $classi = [System.Collections.Generic.List[object]]::new()
    foreach ($m in $rxClassi.Matches($codice)) {
        $classi.Add([pscustomobject]@{ Pos = $m.Index; Nome = $m.Groups[1].Value })
    }

    foreach ($m in $rxChiamate.Matches($codice)) {
        $aperta = $m.Index + $m.Length - 1
        $chiusa = Get-ParentesiChiusa $testo $aperta
        if ($chiusa -lt 0) { continue }
        $riga = Get-Riga $iniziRiga $m.Index
        $argomenti = Get-Argomenti $testo $aperta $chiusa
        $metodo = if ($m.Groups[1].Success) { "$($m.Groups[1].Value).g" } else { $m.Value.Trim().TrimEnd('(').Trim() }

        if ($metodo -eq 'MessageBox.Show') {
            # OpenDental.MessageBox estende ODMessageBox: nessuna traduzione automatica.
            if ($argomenti.Count -gt 0) {
                $motivo = ''
                $testo2 = Converti-Letterale $argomenti[0] ([ref]$motivo)
                if ($null -ne $testo2 -and $testo2.Trim() -ne '') { Aggiungi-NonTradotto 'MessageBox.Show' $rel $riga $testo2 }
            }
            continue
        }

        if ($metodo -eq 'MsgBox.Show') {
            if ($argomenti.Count -eq 0) { continue }
            if ($argomenti.Count -eq 1) {
                # Variante NON tradotta (WpfControlsOD\UI\Dialogs\MsgBox.cs:33).
                $motivo = ''
                $testo2 = Converti-Letterale $argomenti[0] ([ref]$motivo)
                if ($null -ne $testo2 -and $testo2.Trim() -ne '') { Aggiungi-NonTradotto 'MsgBox.Show (non tradotto)' $rel $riga $testo2 }
                elseif ($argomenti[0].Trim() -ne '') { Aggiungi-NonEstraibile 'MsgBox.Show' $rel $riga $motivo $argomenti[0] }
                continue
            }
            $sender = $argomenti[0].Trim()
            $indiceTesto = 1
            if ($argomenti.Count -ge 3 -and $argomenti[1].Trim().StartsWith('MsgBoxButtons.')) { $indiceTesto = 2 }
            if ($indiceTesto -ge $argomenti.Count) { continue }
            $classType = ''
            if ($sender -eq 'this') {
                $classType = Get-ClasseContenitrice $classi $m.Index
                if ([string]::IsNullOrWhiteSpace($classType)) { Aggiungi-NonEstraibile 'MsgBox.Show' $rel $riga 'classe non determinata' $argomenti[$indiceTesto]; continue }
            }
            else {
                # MsgBox.Show usa sender.GetType().Name (WpfControlsOD\UI\Dialogs\MsgBox.cs:15): se il primo
                # argomento e' una stringa, il ClassType che l'app scrive e' "String", non il testo passato.
                $motivo = ''
                $valoreSender = Converti-Letterale $sender ([ref]$motivo)
                if ($null -eq $valoreSender) { Aggiungi-NonEstraibile 'MsgBox.Show' $rel $riga "sender $motivo" $argomenti[$indiceTesto]; continue }
                $classType = 'String'
            }
            $motivo = ''
            $english = Converti-Letterale $argomenti[$indiceTesto] ([ref]$motivo)
            if ($null -ne $english) { Aggiungi-Chiave $classType $english 'MsgBox.Show' $rel $riga }
            else { Aggiungi-NonEstraibile 'MsgBox.Show' $rel $riga $motivo $argomenti[$indiceTesto] }
            # L'eventuale titolo della finestra e' tradotto con lo stesso ClassType.
            $indiceTitolo = $indiceTesto + 1
            if ($indiceTitolo -lt $argomenti.Count) {
                $motivoTitolo = ''
                $titolo = Converti-Letterale $argomenti[$indiceTitolo] ([ref]$motivoTitolo)
                if ($null -ne $titolo) { Aggiungi-Chiave $classType $titolo 'MsgBox.Show (titolo)' $rel $riga }
            }
            continue
        }

        # Lan.g / Lans.g / Lang.g
        if ($argomenti.Count -lt 2) {
            $primo = if ($argomenti.Count -gt 0) { $argomenti[0] } else { '' }
            Aggiungi-NonEstraibile $metodo $rel $riga 'argomenti insufficienti' $primo
            continue
        }
        $sender = $argomenti[0].Trim()
        $classType = ''
        $origine = ''
        if ($sender -eq 'this') {
            $classType = Get-ClasseContenitrice $classi $m.Index
            if ([string]::IsNullOrWhiteSpace($classType)) { Aggiungi-NonEstraibile $metodo $rel $riga 'classe non determinata' $argomenti[1]; continue }
            $origine = "$metodo(this)"
        }
        elseif ($sender -eq 'null') {
            $classType = 'All'
            $origine = "$metodo(null)"
        }
        else {
            $motivo = ''
            $classType = Converti-Letterale $sender ([ref]$motivo)
            if ($null -eq $classType) { Aggiungi-NonEstraibile $metodo $rel $riga "sender $motivo" $argomenti[1]; continue }
            $origine = "$metodo(`"Classe`")"
        }
        $motivo = ''
        $english = Converti-Letterale $argomenti[1] ([ref]$motivo)
        if ($null -ne $english) { Aggiungi-Chiave $classType $english $origine $rel $riga }
        else { Aggiungi-NonEstraibile $metodo $rel $riga $motivo $argomenti[1] }
    }
}

# ---------------------------------------------------------------------------------------------
# Testi dei controlli nei Designer.cs dei form che chiamano Lan.F(this)
# ---------------------------------------------------------------------------------------------
$rxTitoloForm = [regex]::new('(?m)^[ \t]*this\.(Text|Title)[ \t]*=[ \t]*(.+?);[ \t]*(?://[^\r\n]*)?\r?$', 'Compiled')
$rxControllo = [regex]::new('(?m)^[ \t]*this\.(\w+)\.(Text|Title)[ \t]*=[ \t]*(.+?);[ \t]*(?://[^\r\n]*)?\r?$', 'Compiled')
$rxTranslationName = [regex]::new('(?m)^[ \t]*this\.(\w+)\.TranslationName[ \t]*=[ \t]*"([^"]*)"', 'Compiled')
$rxClasseDesigner = [regex]::new('(?<![\w.])class\s+([A-Za-z_]\w*)', 'Compiled')

foreach ($designer in $designerDiFormConLanF) {
    $rel = $designer.FullName.Substring($Root.Length + 1)
    $testo = [IO.File]::ReadAllText($designer.FullName)
    $iniziRiga = Get-IniziRiga $testo

    $nomeClasse = ''
    foreach ($m in $rxClasseDesigner.Matches((Get-CodiceSenzaTesti $testo))) { $nomeClasse = $m.Groups[1].Value }
    if ([string]::IsNullOrWhiteSpace($nomeClasse)) { continue }
    $classTypeForm = Converti-ClassType $nomeClasse

    $translationName = @{}
    foreach ($m in $rxTranslationName.Matches($testo)) { $translationName[$m.Groups[1].Value] = $m.Groups[2].Value }

    # Titolo della finestra: "this.Text = ..." (una sola assegnazione, ma la regex e' tollerante).
    foreach ($m in $rxTitoloForm.Matches($testo)) {
        $proprieta = $m.Groups[1].Value
        if ($proprieta -eq 'Text') {
            $riga = Get-Riga $iniziRiga $m.Index
            $motivo = ''
            $english = Converti-Letterale $m.Groups[2].Value ([ref]$motivo)
            if ($null -ne $english) { Aggiungi-Chiave $classTypeForm $english 'Lan.F(this) titolo' $rel $riga }
            elseif ($m.Groups[2].Value.Trim() -ne '') { Aggiungi-NonEstraibile 'Lan.F(this) titolo' $rel $riga $motivo $m.Groups[2].Value.Trim() }
        }
    }

    foreach ($m in $rxControllo.Matches($testo)) {
        $controllo = $m.Groups[1].Value
        $proprieta = $m.Groups[2].Value
        $riga = Get-Riga $iniziRiga $m.Index
        $espressione = $m.Groups[3].Value.Trim()
        $motivo = ''
        $english = Converti-Letterale $espressione ([ref]$motivo)
        if ($null -eq $english) {
            Aggiungi-NonEstraibile "Lan.F(this) $proprieta" $rel $riga $motivo $espressione
            continue
        }
        if ([string]::IsNullOrWhiteSpace($english)) { continue }
        if ($proprieta -eq 'Title') {
            # GridOD.TranslationName vale "" per default (OpenDentBusiness\UI\GridOD.cs:600): se il
            # designer non lo imposta, l'app salva il titolo con ClassType vuoto.
            if (-not $translationName.ContainsKey($controllo)) {
                Aggiungi-Chiave '' $english 'Lan.F(this) griglia (TranslationName vuoto)' $rel $riga
                continue
            }
            Aggiungi-Chiave $translationName[$controllo] $english 'Lan.F(this) griglia' $rel $riga
            continue
        }
        # ColumnHeader e ToolStripItem non sono Control: Lan.F non li traduce.
        if ($controllo -match '^(columnHeader|toolStrip|menuItem|contextMenu)') { continue }
        if ($script:testiAll.Contains($english)) { Aggiungi-Chiave 'All' $english 'Lan.F(this) controllo All' $rel $riga; continue }
        Aggiungi-Chiave $classTypeForm $english 'Lan.F(this) controllo' $rel $riga
    }
}

# ---------------------------------------------------------------------------------------------
# Testi XAML dei form WPF con Lang.F(this)
# ---------------------------------------------------------------------------------------------
# Lang.F (WpfControlsOD\Misc\Lang.cs:41-103) traduce, in base al tipo runtime degli elementi:
#   - titolo del form: frmODBase.Text (riga 52), ClassType = nome della classe del form (46-49);
#   - Button (WpfControls.UI.Button) -> .Text (62), con i testi comuni in "All" (106-127);
#   - CheckBox (66), GroupBox (75), Label (79), LinkLabel (83), RadioButton (91) -> .Text;
#   - TabPage -> .Header (96);
#   - Grid (WpfControls.UI.Grid) -> .Title con grid.TranslationName (71) e default "" (Grid.xaml.cs:438).
# Non traduce TextBox/ComboBox/ListBox/Panel/TabControl ne' i controlli standard WPF (il tipo non
# corrisponde): quegli attributi finiscono in catalogo-non-estraibili.csv.
$rxElementoXaml = [regex]::new('(?s)<([A-Za-z_][\w.:]*)((?:[^>"'']|"[^"]*"|''[^'']*'')*)>', 'Compiled')
$rxAttributoXaml = [regex]::new('([A-Za-z_][\w.:]*)\s*=\s*"([^"]*)"', 'Compiled')
$rxCommentoXaml = [regex]::new('(?s)<!--.*?-->', 'Compiled')
$rxClasseXaml = [regex]::new('x:Class\s*=\s*"([^"]+)"', 'Compiled')
$script:elementiTitoloXaml = @('FrmODBase')
$script:elementiTestoXaml = @('Button', 'CheckBox', 'GroupBox', 'Label', 'LinkLabel', 'RadioButton')
$script:elementiHeaderXaml = @('TabPage')

$chiaviPrimaXaml = $catalogo.Count
$script:xamlFile = 0
$script:xamlAttributi = 0
$script:xamlNuove = 0
$script:xamlUnite = 0

# Come Aggiungi-Chiave, ma tiene il conto delle chiavi portate dai XAML per il confronto col
# catalogo non-XAML.
function Aggiungi-ChiaveXaml([string]$classType, [string]$english, [string]$origine, [string]$file, [int]$riga) {
    if ([string]::IsNullOrWhiteSpace($english)) { return }
    $script:xamlAttributi++
    $chiave = (Converti-ClassType $classType) + [char]1 + $english
    if ($catalogo.ContainsKey($chiave)) { $script:xamlUnite++ } else { $script:xamlNuove++ }
    Aggiungi-Chiave $classType $english $origine $file $riga
}

# Sostituisce un commento XAML con spazi (mantiene lunghezza e fine riga, cosi' le righe restano giuste).
$script:valutatoreCommentoXaml = [System.Text.RegularExpressions.MatchEvaluator] {
    param($m)
    $valore = $m.Value
    $sb = [Text.StringBuilder]::new($valore.Length)
    for ($i = 0; $i -lt $valore.Length; $i++) {
        $ch = $valore[$i]
        if ($ch -eq "`r" -or $ch -eq "`n") { [void]$sb.Append($ch) } else { [void]$sb.Append(' ') }
    }
    return $sb.ToString()
}

foreach ($file in $fileXaml) {
    $codeBehind = "$($file.FullName).cs"
    if (-not (Test-Path -LiteralPath $codeBehind -PathType Leaf)) { continue }
    if ((Get-CodiceSenzaTesti ([IO.File]::ReadAllText($codeBehind))) -notmatch '\bLang\.F\s*\(') { continue }
    $script:xamlFile++
    $rel = $file.FullName.Substring($Root.Length + 1)
    $testo = $rxCommentoXaml.Replace([IO.File]::ReadAllText($file.FullName), $script:valutatoreCommentoXaml)
    $iniziRiga = Get-IniziRiga $testo

    # Classe del form: x:Class nel XAML, altrimenti l'ultima dichiarazione nel code-behind.
    $nomeClasse = ''
    $mClasse = $rxClasseXaml.Match($testo)
    if ($mClasse.Success) { $nomeClasse = ($mClasse.Groups[1].Value -split '\.')[-1] }
    if ([string]::IsNullOrWhiteSpace($nomeClasse)) {
        foreach ($m in $rxClasseDesigner.Matches((Get-CodiceSenzaTesti ([IO.File]::ReadAllText($codeBehind))))) { $nomeClasse = $m.Groups[1].Value }
    }
    if ([string]::IsNullOrWhiteSpace($nomeClasse)) { continue }

    foreach ($m in $rxElementoXaml.Matches($testo)) {
        $elemento = ($m.Groups[1].Value -split ':')[-1]
        $attributi = @{}
        foreach ($a in $rxAttributoXaml.Matches($m.Groups[2].Value)) {
            $nomeAttributo = ($a.Groups[1].Value -split ':')[-1]
            if (-not $attributi.ContainsKey($nomeAttributo)) { $attributi[$nomeAttributo] = $a.Groups[2].Value }
        }
        if ($attributi.Count -eq 0) { continue }
        $riga = Get-Riga $iniziRiga $m.Index

        # Restituisce il valore decodificato, oppure $null se non e' estraibile (vuoto o binding).
        $valoreDi = {
            param([string]$grezzo)
            $v = Converti-EntitaXml (NormalizzaAttributoXml $grezzo)
            if ($v.Trim() -eq '') { return $null }
            if ($v -match '^\s*\{') { return $null }
            return $v
        }

        $tipo = ''
        if ($script:elementiTitoloXaml -contains $elemento) { $tipo = 'titolo' }
        elseif ($script:elementiTestoXaml -contains $elemento) { $tipo = 'testo' }
        elseif ($script:elementiHeaderXaml -contains $elemento) { $tipo = 'header' }
        elseif ($elemento -eq 'Grid') { $tipo = 'griglia' }
        else { $tipo = 'altro' }

        # Attributo tradotto per ciascun tipo di elemento.
        $attributo = switch ($tipo) {
            'titolo' { 'Text' }
            'testo' { 'Text' }
            'header' { 'Header' }
            'griglia' { 'Title' }
            default { $null }
        }
        if ($null -eq $attributo -or -not $attributi.ContainsKey($attributo)) {
            # Elemento che Lang.F non traduce ma con un attributo di testo: resta da rivedere a mano.
            if ($tipo -eq 'altro') {
                foreach ($attr in @('Text', 'Header', 'Title')) {
                    if (-not $attributi.ContainsKey($attr)) { continue }
                    $decodificato = Converti-EntitaXml (NormalizzaAttributoXml $attributi[$attr])
                    if ($decodificato.Trim() -eq '') {
                        Aggiungi-NonEstraibile 'Lang.F(this) xaml' $rel $riga 'elemento non tradotto da Lang.F; vuoto' "$elemento.$attr=$($attributi[$attr])"
                    }
                    elseif ($decodificato -match '^\s*\{') {
                        Aggiungi-NonEstraibile 'Lang.F(this) xaml' $rel $riga 'elemento non tradotto da Lang.F; binding o risorsa' "$elemento.$attr=$($attributi[$attr])"
                    }
                    else {
                        Aggiungi-NonEstraibile 'Lang.F(this) xaml' $rel $riga 'elemento non tradotto da Lang.F' "$elemento.$attr=$decodificato"
                    }
                }
            }
            continue
        }

        $grezzo = $attributi[$attributo]
        $english = & $valoreDi $grezzo
        if ($null -eq $english) {
            $decodificato = Converti-EntitaXml (NormalizzaAttributoXml $grezzo)
            $motivoAttr = if ($decodificato.Trim() -eq '') { 'vuoto' } else { 'binding o risorsa' }
            Aggiungi-NonEstraibile 'Lang.F(this) xaml' $rel $riga $motivoAttr "$elemento.$attributo=$grezzo"
            continue
        }

        switch ($tipo) {
            'titolo' {
                # Lang.F: frmODBase.Text tradotto con il nome della classe del form (Lang.cs:52).
                Aggiungi-ChiaveXaml $nomeClasse $english 'Lang.F(this) xaml titolo' $rel $riga
            }
            'testo' {
                # I testi comuni vanno in "All" (Lang.cs:106-127; i pulsanti usano "_" come prefisso).
                if ($script:testiAll.Contains($english)) {
                    Aggiungi-ChiaveXaml 'All' $english 'Lang.F(this) xaml All' $rel $riga
                }
                else {
                    Aggiungi-ChiaveXaml $nomeClasse $english 'Lang.F(this) xaml' $rel $riga
                }
            }
            'header' {
                Aggiungi-ChiaveXaml $nomeClasse $english 'Lang.F(this) xaml TabPage' $rel $riga
            }
            'griglia' {
                # Grid.TranslationName vale "" per default (WpfControlsOD\UI\Controls\Grid.xaml.cs:438).
                if ($attributi.ContainsKey('TranslationName')) {
                    $translation = & $valoreDi $attributi['TranslationName']
                    if ($null -eq $translation) { $translation = '' }
                    Aggiungi-ChiaveXaml $translation $english 'Lang.F(this) xaml griglia' $rel $riga
                }
                else {
                    Aggiungi-ChiaveXaml '' $english 'Lang.F(this) xaml griglia (TranslationName vuoto)' $rel $riga
                }
            }
        }
    }
}
Write-Ok "form WPF con Lang.F(this): $($script:xamlFile); chiavi XAML nuove: $($script:xamlNuove), unite a chiavi esistenti: $($script:xamlUnite)"
Write-Ok "chiavi non-XAML (prima dei XAML): $chiaviPrimaXaml"

# ---------------------------------------------------------------------------------------------
# Scrittura dei CSV
# ---------------------------------------------------------------------------------------------
$cartella = Split-Path -Parent $Output
if (-not (Test-Path -LiteralPath $cartella -PathType Container)) { New-Item -ItemType Directory -Path $cartella -Force | Out-Null }
if ($Output -notmatch 'catalogo-stringhe') {
    $fileNonEstraibili = Join-Path $cartella 'catalogo-non-estraibili.csv'
    $fileNonTradotti = Join-Path $cartella 'messagebox-non-tradotti.csv'
}
else {
    $fileNonEstraibili = Join-Path $cartella ($Output.Substring($cartella.Length + 1) -replace 'catalogo-stringhe', 'catalogo-non-estraibili')
    $fileNonTradotti = Join-Path $cartella ($Output.Substring($cartella.Length + 1) -replace 'catalogo-stringhe', 'messagebox-non-tradotti')
}
$utf8 = [Text.UTF8Encoding]::new($true)

$righe = [System.Collections.Generic.List[string]]::new()
$righe.Add('ClassType;English;Origine;File;Riga;Occorrenze')
foreach ($voce in ($catalogo.Values | Sort-Object ClassType, English)) {
    $righe.Add((Format-CampoCsv $voce.ClassType) + ';' + (Format-CampoCsv $voce.English) + ';' +
        (Format-CampoCsv $voce.Origine) + ';' + (Format-CampoCsv $voce.File) + ';' + $voce.Riga + ';' + $voce.Occorrenze)
}
[IO.File]::WriteAllText($Output, ($righe -join "`r`n") + "`r`n", $utf8)

$righe = [System.Collections.Generic.List[string]]::new()
$righe.Add('Origine;File;Riga;Motivo;Espressione')
$righe.AddRange($nonEstraibili)
[IO.File]::WriteAllText($fileNonEstraibili, ($righe -join "`r`n") + "`r`n", $utf8)

$righe = [System.Collections.Generic.List[string]]::new()
$righe.Add('Tipo;File;Riga;Testo')
$righe.AddRange($nonTradotti)
[IO.File]::WriteAllText($fileNonTradotti, ($righe -join "`r`n") + "`r`n", $utf8)

# ---------------------------------------------------------------------------------------------
# Riepilogo
# ---------------------------------------------------------------------------------------------
$totOccorrenze = ($catalogo.Values | Measure-Object Occorrenze -Sum).Sum
$perOrigine = $catalogo.Values | Group-Object Origine | Sort-Object Count -Descending
$perFileNonEst = $nonEstraibili | ForEach-Object { ([regex]::Match($_, '^"[^"]*";"([^"]*)"')).Groups[1].Value } | Group-Object | Sort-Object Count -Descending
$timer.Stop()
Write-Step 'Riepilogo'
Write-Host "   chiavi distinte:        $($catalogo.Count)"
Write-Host "   occorrenze totali:      $totOccorrenze"
foreach ($g in $perOrigine) { Write-Host "     $($g.Name): $($g.Count)" }
Write-Host "   chiavi non-XAML:        $chiaviPrimaXaml (prima dell'estrazione dai XAML)"
Write-Host "   form WPF (Lang.F):      $($script:xamlFile); attributi XAML letti: $($script:xamlAttributi); chiavi nuove: $($script:xamlNuove), unite a chiavi esistenti: $($script:xamlUnite)"
Write-Host "   stringhe vuote saltate: $saltateVuote"
Write-Host "   non estraibili:         $($nonEstraibili.Count) chiamate in $($perFileNonEst.Count) file"
foreach ($g in ($perFileNonEst | Select-Object -First 8)) { Write-Host "     $($g.Name): $($g.Count)" }
Write-Host "   MessageBox non tradotti: $($nonTradotti.Count)"
Write-Host "   catalogo:    $Output"
Write-Host "   non estr.:   $fileNonEstraibili"
Write-Host "   non trad.:   $fileNonTradotti"
Write-Host "   durata:      $([Math]::Round($timer.Elapsed.TotalSeconds, 1)) s"
