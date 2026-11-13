esecutore: opencode
compito: C22-catalogo-stringhe
stato: completato
aggiornato: 2026-11-13 14:21
fatto: creato `tools\estrai-stringhe.ps1` (537 righe, PowerShell 7, commenti in italiano) ed **eseguito** con successo; produce tre CSV UTF-8 in `.build-tmp\`.
- comando: `pwsh -NoProfile -File .\tools\estrai-stringhe.ps1` (parametri `-Root` e `-Output` come da specifica, default radice del repo e `.build-tmp\catalogo-stringhe.csv`)
- numeri misurati (2026-11-13, durata 88 s su 5.958 file `.cs`):
  - **chiavi distinte 20.683**, **occorrenze 24.779** (una riga per chiave, con primo punto e conteggio)
  - per origine (chiavi distinte): `Lan.F(this) controllo` 7.787; `Lan.g(this)` 4.326; `MsgBox.Show` 3.667; `Lans.g("Classe")` 1.921; `Lan.g("Classe")` 1.158; `Lan.F(this) titolo` 806; `Lan.F(this) griglia` 403; `Lans.g(this)` 382; `Lang.g(this)` 96; `Lang.g("Classe")` 61; `Lan.F(this) griglia (TranslationName vuoto)` 34; `MsgBox.Show (titolo)` 25; `Lan.F(this) controllo All` 16; `Lang.g(null)` 1
  - per progetto: OpenDental 18.216; OpenDentBusiness 1.773; WpfControlsOD 566; CentralManager 90; PluginExample 16; UnitTests 10; OpenDentalWpf 7; OpenDentalGraph 3; JobManagerDashboard 1; UnitTestsCore 1
  - **non estraibili 2.066 chiamate in 607 file** (motivi: non letterale 881; sender non letterale 599; concatenazione 486; interpolazione 91; sender concatenazione 9)
  - **MessageBox/MsgBox con testo fisso 700** (MessageBox.Show 399; MsgBox.Show("…") non tradotto 301)
  - stringhe vuote/di soli spazi saltate: 21; form WinForms con `Lan.F(this)`: 848; designer processati: 848 su 1.088
- CSV prodotti: `.build-tmp\catalogo-stringhe.csv` (ClassType;English;Origine;File;Riga;Occorrenze), `.build-tmp\catalogo-non-estraibili.csv` (Origine;File;Riga;Motivo;Espressione), `.build-tmp\messagebox-non-tradotti.csv` (Tipo;File;Riga;Testo). Tutti UTF-8 con BOM, separatore `;`, campi quotati (le stringhe con a capo restano su più righe fisiche dentro le virgolette).

### Regole della chiave ricavate (con percorso:riga)

1. **Chiave = `ClassType` + `English`** (nessun separatore): `OpenDentBusiness\Data Interface\Lans.cs:36` (`GetDictKey`) e `:126` (`AddValueForKey(classType+text,…)`). La tabella si riempie **solo** con cultura diversa da en-US (`Lans.cs:60,68,114`): il catalogo è per le culture non-US.
2. **`Lan.g(this,…)`, `Lang.g(this,…)`, `MsgBox.Show(this,…)`** → `ClassType` = nome della classe chiamante (`sender.GetType().Name`): `OpenDental\Logic\Lan.cs:23-30`, `WpfControlsOD\Misc\Lang.cs:27-37`, `WpfControlsOD\UI\Dialogs\MsgBox.cs:14-15`, `Lans.cs:97-101`. Sender `null` → `"All"` (`Lan.cs:24-27`, `Lang.cs:28`).
3. **`Lan.g("Classe",…)`, `Lans.g("Classe",…)`** → `ClassType` = letterale (`Lans.cs:90-94`, `Lan.cs:17-20`).
4. **`Frm…` → `Form…`**: un ClassType che inizia con `Frm` viene salvato come `Form` (`Lans.cs:111-113`; `Lang.cs:19-21,32-34,47-49`). Nessuna chiave del catalogo inizia con `Frm` (verificato).
5. **`Lan.F(this)`** (`OpenDental\Logic\Lan.cs`): titolo della finestra con il nome della classe del form (`:209`); controlli con il nome della classe del form (`:274,300`) **tranne** i testi comuni che vanno in `All` (`:279-298`: OK, &OK, Cancel, &Cancel, Close, &Close, Add, &Add, Delete, &Delete, Up, &Up, Down, &Down, Print, &Print); griglie con `grid.TranslationName` (`:149-153`). `Lang.F` (WPF) è identico, con in più `Save`/`_Save` in `All` (`Lang.cs:106-127`) e `TabPage.Header` (`:95-98`).
6. **Testi vuoti o di soli spazi non vengono salvati** (`Lans.cs:117-119`): lo script li salta (21).
7. **`MsgBox.Show("letterale",MsgBoxButtons…,…)`: il ClassType scritto è `"String"`**, non il letterale. Il primo parametro è `object sender` (`MsgBox.cs:19`) e `Lan`/`MsgBox` usano `sender.GetType().Name` (`MsgBox.cs:15`, `Lans.cs:99`): per una stringa il nome del tipo è `String`. Sono 555 chiamate (i letterali sono nomi di classe: `FormSetupWizard`, `ContrAccount`, `Prefs`, `X835`, …) che collassano in **125 chiavi con ClassType `String`**. *Dedotto dal codice (overload `Show(object,MsgBoxButtons,string,string)`), non eseguito* — se il coordinatore preferisce attribuirle al letterale, è una riga da cambiare nello script.
8. **Titoli di griglia senza `TranslationName`** → `ClassType` vuoto, perché `GridOD.TranslationName` vale `""` per default (`OpenDentBusiness\UI\GridOD.cs:600`) e `ConvertString("",titolo)` salva la chiave con classe vuota: 34 titoli (più 8 chiavi con classe vuota da `Lans.g("",…)` e `TranslationName=""` espliciti, es. `FormCDSIntervention.designer.cs:49`).
9. **`ColumnHeader` e `ToolStripItem` non sono `Control`**: `Lan.F` non li traduce (`Lan.cs:226-275`), quindi lo script li esclude (prefissi `columnHeader`, `toolStrip`, `menuItem`, `contextMenu`).

### Limiti noti dell'estrazione (cosa sfugge e perché)

- **Stringhe composte**: 2.066 chiamate non estraibili (non letterale 881, sender non letterale 599, concatenazione 486, interpolazione 91, sender concatenazione 9). Non sono chiavi note: il testo dipende da runtime, vanno riviste a mano dal CSV.
- **WPF non coperto**: i testi degli `.xaml` tradotti da `Lang.F` (122 chiamate) non sono estratti: **195 file `.xaml` con 1.610 attributi `Text`/`Title`/`Header`** valorizzati. È la lacuna più grande; servirebbe un secondo estrattore XAML.
- **Designer non processati**: 1.088 `.designer.cs` in OpenDental, 848 con `Lan.F(this)` nel code-behind. Gli altri 240 appartengono a form che non chiamano `Lan.F` (o lo chiamano in una classe base): i loro testi non sono tradotti dall'app e quindi non servono.
- **Colonne delle griglie impostate nel codice** (`grid.Columns.Add(new GridColumn(...))` con `Heading`): non estratte, perché non sono nel designer. Sono tradotte dall'app con `grid.TranslationName`.
- **Esclusioni `Lan.F(this,new Control[]{…})`**: non valutate (testi estratti in più).
- **Testi assegnati a runtime** (`label.Text=...` nel codice): non estratti; se passano da `Lan.g` sono già coperti.
- **`this` in una classe base**: 1 chiamata in `OpenDental\UI\BordersDpi\FormODBase.cs` viene attribuita a `FormODBase`, mentre a runtime il ClassType è il form derivato.
- **Chiavi sensibili a maiuscole/accenti**: confrontando in modo ordinale le 20.683 chiavi sono tutte distinte; con un confronto che ignora maiuscole e accenti se ne fondono 35 coppie. Chi traduce non deve unirle (l'app usa confronti esatti, `Lans.cs:126,130`).
- **A capo nelle stringhe**: 130 chiavi contengono `\r\n` e 139 almeno un `\n`; il CSV le conserva tra virgolette, ma Excel/Sheets possono normalizzare i fine riga: per quelle righe la corrispondenza va verificata (è il motivo per cui il catalogo va importato con uno strumento che non riscriva le stringhe).

### Ambiente / divieti

- Un comando shell è stato **negato** e non è stato ritentato: una ricerca su file `.md/.sql/.txt` che conteneva sia `docker` sia `data` (regola `*docker*data*`, falso positivo). La stessa ricerca è stata fatta con lo strumento di ricerca dedicato, senza esito (nessuna traccia di ClassType "String" nella documentazione).
- Nessuna compilazione (lo script è interpretato), database non avviato, nessun comando git di scrittura. Modificati solo `tools\estrai-stringhe.ps1`, i tre CSV sotto `.build-tmp\`, questo file e il `.done`.
in corso: niente
prossimo: nessuno
