# Proposta codice e interfaccia — esecutore `opencode`

Data: 2026-11-12. Perimetro: solo il codice così com'è (robustezza, qualità/manutenibilità,
interfaccia). Fuori perimetro: build, CI, dipendenze, documentazione, strategia upstream (in
`docs/proposta-miglioramenti.md`) e la riscrittura completa (in `docs/rust-rewrite-feasibility.md`
e `docs/rewrite-architecture-proposal.md`).

Metodo: sola lettura, nessuna build, nessun database. Le cifre vengono da conteggi automatici sul
repository (regex sui file `.cs`, esclusi `bin`, `obj`, `packages`) e da lettura diretta dei punti
citati. Ogni affermazione è marcata:

- **[V]** verificato in questa sessione (conteggio o `file:riga` letto);
- **[S]** supposto o dedotto, da confermare.

Dimensione del codice [V]: **5.955 file `.cs`, 1.810.051 righe, 74,9 MB**, di cui 2.400 file in
`OpenDental` (client) e 424 classi `TableTypes` + 459 file `Crud` generati.

---

## 0. Sintesi

Priorità: **1** = subito (giorni, rischio basso, poco conflitto), **2** = seconda ondata,
**3** = strutturale, **4** = a domanda.

| P | # | Area | Proposta in una riga | Beneficio | Costo | Conflitto upstream |
|---|---|---|---|---|---|---|
| **1** | R1 | Robustezza | Chiudere i buchi di `DataConnection`: `throw ex` → `throw;`, null-safety di `_dr`, retry limitato, dispose dell'adapter | Errori diagnosticabili invece che mascherati; niente ricorsione illimitata | 1–2 gg | basso (1 file) |
| **1** | R3 | Robustezza | Parsing date e decimali con cultura invariante, senza fallback silenzioso | Niente date sbagliate in silenzio | 1–2 gg | basso |
| **1** | R7 | Robustezza | Non decidere sul testo dell'errore (`"fatal error"`): usare i codici del driver | Comportamento stabile tra versioni del server | ore | basso |
| **1** | R5 | Robustezza | Analizzatore + baseline: niente `DoEvents`/`Thread.Sleep`/`GC.Collect`/`catch` vuoti nel codice nuovo | Blocca il peggioramento a costo quasi zero | 1 gg | **zero** (config locale) |
| **1** | U1 | Interfaccia | Regole di layout/DPI: `AutoScaleMode` coerente, `TableLayoutPanel` nei form nuovi, niente pixel assoluti | Nuove schermate utilizzabili a 125–200% | 1 gg di regole + per-form | medio |
| **2** | R2 | Robustezza | Parametrizzare davvero le query (`OdSqlParameter`) invece di concatenare con `POut` | Elimina una classe di bug di injection/corruzione | 4 gg pilota / 3 sett. completo | alto sui `Crud` |
| **2** | R4 | Robustezza | Eccezione non gestita: isolare la finestra invece di chiudere l'app; invio a HQ opt-in e senza identificativi | Meno sessioni perse; meno dati personali trasmessi | 3–5 gg | medio |
| **2** | Q2 | Manutenibilità | Eliminare le duplicazioni: `GridOD` doppio (4.628 vs 3.859 righe), boilerplate OK/Cancel, due API di messaggio | Meno codice da correggere due volte | 3–5 gg | medio |
| **2** | R6 | Robustezza | Distinguere `NULL` da stringa vuota (`POut.String`) | Fedeltà dei dati | 0,5 gg | basso |
| **3** | Q3 | Manutenibilità | Togliere la UI dalla logica di business (`MessageBox` in `Patients.Merge`, 92 chiamate vive in `OpenDentBusiness`) | Logica testabile e riusabile headless | 1–3 gg per punto caldo | alto |
| **3** | Q1 | Manutenibilità | Estrarre logica dai file giganteschi (`ControlChart.cs` 11.693 righe, `FormOpenDental.cs` 8.629) | Modifiche localizzate e testabili | settimane | alto |
| **3** | Q4 | Testabilità | Seam iniettabili solo dove serve (orologio, utente, preferenze, gateway DB) | Test unitari senza MySQL | 2–4 sett. | basso (additivo) |
| **3** | U3 | Interfaccia | Accessibilità: nomi/ruoli sui controlli interattivi | Utilizzabile con screen reader | 3–5 gg su 20 schermate | medio |
| **4** | U2 | Interfaccia | Servizio di tema centrale (token semantici) per abilitare la modalità scura | Modalità scura possibile, colori coerenti | 2–4 sett. pilota | alto |
| **4** | U4 | Interfaccia | Non migrare in blocco: WinForms resta lo shell, WPF/WebView2 per le schermate nuove | Costo controllato, risultati visibili | decisione + pilota | basso |

### Le 3 cose da fare per prime

1. **R1 + R3 + R7 insieme** (~3 giorni): sono poche righe in `DataConnectionBase`, toccano ogni
   query e ogni data del programma, e oggi possono mascherare errori e corrompere valori in
   silenzio. Rischio contenuto, verifica con la suite esistente (2.035 test) [V].
2. **Regole automatiche (R5 + regole di U1)** (~1 giorno): un pacchetto di analizzatori e un
   `.editorconfig` con le API vietate nel codice nuovo (`Application.DoEvents`, `GC.Collect`,
   `Thread.Sleep` in UI, `catch` vuoto, `throw new Exception`, `MessageBox` in
   `OpenDentBusiness`, `AutoScaleMode.None` nei nuovi designer). Nessun conflitto con upstream,
   impedisce che il debito cresca mentre si fanno le altre cose.
3. **Fondamenta di tema e scala (struttura di U1)** (~1 settimana): un solo punto in cui si
   decidono colori, font e scala, usato da `FormODBase`/`FormFrame`. Senza questo, ogni
   correzione DPI o di modalità scura va rifatta form per form su 2.081 classi `Form` [V].

---

## 1. Robustezza

### R1. `DataConnection`: errori mascherati e retry senza limite

**Problema** [V]. In `DataConnectionBase\DataConnection.cs`:

- `throw ex;` alle righe **717, 747, 788**: azzera lo stack trace originale, quindi il bug report
  che arriva a supporto non dice *dove* è nato l'errore.
- `GetList` (723-754): nel `catch` si esegue `_dr.Close()` (riga 744) **prima** del `finally`
  (749-752) che lo richiude. Se `ExecuteReader()` fallisce, `_dr` è ancora `null` (dichiarato a
  riga 21, assegnato solo a riga 735): il `catch` lancia `NullReferenceException` e **nasconde**
  l'errore MySQL.
- Retry per ricorsione senza contatore: `return GetTable(command,doAutoRetry)` (715),
  `return GetList(...)` (745), `return NonQ(...)` (786). Se `IsErrorHandled` resta vero, la
  ricorsione non si ferma e consuma stack.
- `NonQ` in retry passa `"",""` come PK e tabella (riga 786) perdendo i parametri di
  `columnNamePK`/`tableName` usati nella prima chiamata.
- `_da = new MySqlDataAdapter(_cmd)` (709, 638) è un campo mai `Dispose`; `_con.Close()` è
  chiamato a mano invece di `using`.

**Proposta**: sostituire i `throw ex` con `throw;`; rendere `_dr.Close()` null-safe e rimuovere il
doppio `Close`; convertire il retry in un ciclo con numero massimo di tentativi e attesa crescente;
usare `using`/`Dispose` su adapter e connessione; passare `columnNamePK`/`tableName` anche al
retry.

**Beneficio**: gli errori arrivano con lo stack corretto; niente crash per `NullReference`
dentro il gestore d'errore; niente crash da ricorsione su DB lento.

**Costo**: 1–2 giorni, rischio basso [S]. Si prova con la suite esistente.

**Impatto upstream**: un solo file, diff piccolo e riproponibile.

### R2. Query concatenate: la parametrizzazione esiste ma è quasi inutilizzata

**Problema** [V]. Conteggi: **37.237** usi di `POut.` contro **2.619** di `OdSqlParameter`;
**18.365** chiamate `Db.NonQ`. Nel CRUD generato, solo due colonne di testo usano parametri:
`PatientCrud.cs:426-435` crea `paramAddrNote` e `paramFamFinUrgNote`, tutto il resto è
`"'"+POut.String(patient.LName)+"',"` (righe 379-380 e seguenti).
L'escape (`DataConnectionBase\SOut.cs:206-234`) è fatto a mano con backslash e dipende da
`DataConnection.DBtype` valutato a runtime.

**Rischio concreto** [S]: l'escape `\'` è valido solo se il server non ha
`NO_BACKSLASH_ESCAPES` in `sql_mode`. Il `docker-compose` locale forza `sql-mode=''`, ma un
server di studio configurato diversamente trasformerebbe una stringa con apice in una query
diversa. Oggi non c'è nulla che verifichi questa ipotesi all'avvio.

**Proposta**: (a) migrazione pilota alle `OdSqlParameter` delle 10-20 tabelle più usate
(`patient`, `appointment`, `procedurelog`, `claim`, `payment`, `insplan`, `plan`, `patplan`,
`statement`, `commlog`), con un test che confronta i risultati vecchi e nuovi; (b) modifica al
generatore `xCrudGenerator` per emettere parametri in `Insert`/`Update`; (c) controllo all'avvio
del `sql_mode` del server con avviso esplicito se contiene `NO_BACKSLASH_ESCAPES`.

**Beneficio**: elimina una classe di bug di injection e di corruzione dei dati; rende inutile una
parte dell'escape manuale e del branching `DatabaseType`.

**Costo**: pilota 3–4 giorni; migrazione completa dei 459 file `Crud` 2–3 settimane, rischio medio
[V per il numero di file, S per la durata].

**Impatto upstream**: **alto**. I `Crud` sono rigenerati da upstream a ogni release: una modifica
diretta dei file viene sovrascritta. Va tenuta come *script di post-generazione* locale oppure
limitata alle `Data Interface` scritte a mano.

### R3. Date e numeri: cultura del sistema e fallback silenzioso

**Problema** [V]. `DataConnectionBase\SIn.cs`:

- `Date(string)` usa `DateTime.Parse(myString)` con la cultura corrente (riga 80) e la variante
  con `InvariantCulture` è commentata (riga 81). Su una macchina con impostazioni italiane o
  tedesche, un valore ambiguo del database (`04/05/2026`) viene interpretato in modo diverso.
- In caso di errore restituisce `DateTime.MinValue` **senza segnalare nulla** (83-87); `DateT`
  ha perfino `catch{}` (riga 97). Lo stesso schema vale per `Decimal` (101-115).

**Proposta**: introdurre un percorso "strict" usato da `TableToList` dei `Crud` (dati che
*vengono dal database*, quindi formato noto) che usi `InvariantCulture` +
`DateTimeStyles.AllowWhiteSpaces` e registri il fallimento; mantenere il fallback tollerante solo
per l'input utente.

**Beneficio**: niente date o importi sbagliati in silenzio; i dati anomali diventano visibili
invece di diventare `0001-01-01`.

**Costo**: 1–2 giorni + test di regressione sui formati; rischio medio (cambia comportamento su
dati già malformati).

**Impatto upstream**: diff piccolo in `SIn.cs` più le righe di chiamata nei `Crud`.

### R4. Eccezione non gestita = chiusura dell'applicazione

**Problema** [V]. `OpenDental\Main Modules\ProgramEntry.cs`: il gestore
`actionUnhandled` (115-130) mostra la finestra di errore e poi chiama
`formOpenDental.ProcessKillCommand()` (riga 129): **qualunque** eccezione non gestita chiude tutto
il programma, anche se riguarda una singola finestra secondaria. Inoltre il gestore invia il
bug report a HQ (`BugSubmissions.cs:399-420`) includendo il paziente corrente
(`FormOpenDental.PatNumCur`) e il nome del modulo, e la preferenza
`SendUnhandledExceptionsToHQ` è **attiva di default** (`ConvertDatabases5.cs:5580`).

**Proposta**: distinguere gli errori fatali (fallimento inizializzazione DB/schema) da quelli di
una finestra: per i secondi chiudere la finestra colpevole e lasciare vivo il programma; scrivere
sempre un file di log locale; rendere l'invio a HQ opt-in esplicito e senza identificativi del
paziente (solo hash o nessun `PatNum`).

**Beneficio**: meno interruzioni del lavoro in studio (una finestra rotta non chiude più tutto);
meno dati personali in transito; il log locale basta per la diagnosi.

**Costo**: 3–5 giorni, rischio medio (tocca il ciclo di vita dell'applicazione) [S].

**Impatto upstream**: `ProgramEntry.cs` è piccolo e stabile; `BugSubmissions.cs` è di upstream, il
diff è confinato alla selezione dei campi.

### R5. Concorrenza e reentrancy: tanti dati statici, poche protezioni

**Problema** [V]. In `OpenDentBusiness`: **3.381** campi `static List<...>`, **46** `lock`,
**8** `Monitor.`, **0** `Interlocked`, **0** `volatile`. Nel client: **122**
`Application.DoEvents()` (10 in `FormEcwDiag.cs`, 9 in `FormInnoDb.cs`), **138**
`Thread.Sleep(`, **16** `GC.Collect()` (`PrefL.cs` ne ha 11 di `Thread.Sleep`). I `DoEvents`
aprono la finestra di reentrancy: un evento può rientrare mentre si sta aggiornando una cache o
una tabella.
Una parte dei `static List` è protetta dal framework di cache, che ha un lock condiviso/escrittura
esclusiva (`Cache\CacheAbs.cs:14` [V]) — questa è una parte **buona** da non toccare — ma i campi
statici fuori da quel framework (contatori, elenchi di appoggio, `List` in classi di servizio)
non hanno alcuna protezione.

**Proposta**: (a) vietare `DoEvents`/`Thread.Sleep`/`GC.Collect` nel codice nuovo con analizzatore
e baseline dei casi esistenti; (b) nei punti già toccati, sostituire `DoEvents` con
`await Task.Yield()`/`IProgress` quando si converte un flusso; (c) per i campi statici fuori dal
framework di cache, sostituire il `List` mutabile con una lista immutabile sostituita in blocco
(copy-on-write) e un `lock` di scrittura.

**Beneficio**: meno blocchi dell'interfaccia e meno bug "dipende dall'ordine".

**Costo**: analizzatore 1 giorno; rimozione `DoEvents` 0,5–2 giorni per form; copy-on-write
1–2 giorni per classe. Rischio medio.

**Impatto upstream**: la configurazione degli analizzatori è locale (zero conflitti); le modifiche
ai form confliggono in modo medio.

### R6. `NULL` diventa stringa vuota

**Problema** [V]. `SOut.String` restituisce `""` se il valore è `null` (righe 207-209), e
`StringNote`/`StringParam` fanno lo stesso (242-244, 259-261): dopo un salvataggio non si
distingue più "campo mai compilato" da "campo svuotato".

**Proposta**: aggiungere `POut.StringOrNull` (emette `NULL`) e usarlo nel CRUD per le colonne
nullable, oppure dichiarare `NOT NULL` con default dove la distinzione non serve.

**Beneficio**: fedeltà dei dati; meno `''` ambigui nelle query di ricerca.

**Costo**: 0,5–1 giorno; rischio basso; impatto upstream medio (rigenerazione `Crud`).

### R7. Fragilità: si decide sull'errore guardando il testo

**Problema** [V]. `OpenDentBusiness\Db\DataCore.cs:76`:
`if(ex.Message.ToLower().Contains("fatal error"))` → il comportamento (arricchire l'eccezione con
il comando) dipende dal testo del messaggio del driver MySQL, che cambia con versione e lingua.

**Proposta**: usare `MySqlException.Number`/`SqlState` con una tabella di codici noti.

**Beneficio**: comportamento stabile al cambio di driver/server.

**Costo**: poche ore; rischio basso.

### R8 (minore). `ApplicationException` come tipo universale

**Problema** [V]: **1.545** `new ApplicationException(`, **936** `throw new Exception(`, solo **9**
classi `*Exception` proprie e **867** usi di `ODException`. Chi riceve l'eccezione non può
distinguere "errore di programmazione" da "condizione attesa" senza leggere il testo.

**Proposta**: per il codice nuovo, una sola gerarchia (`ODException` con `ErrorCode`) e
`ApplicationException` solo dove esiste già; un analizzatore che segnala i nuovi
`throw new Exception`.

**Costo**: quasi zero per il codice nuovo; non proporre una conversione di massa.

---

## 2. Qualità e manutenibilità

### Q1. File e classi fuori scala

**Problema** [V]:

| File | Righe / dimensione |
|---|---|
| `OpenDental\Main Modules\ControlChart.cs` | 11.693 righe, 490 KB |
| `OpenDental\Main Modules\FormOpenDental.cs` | 8.629 righe, 388 KB |
| `OpenDentBusiness\Data Interface\DatabaseMaintenances.cs` | 617 KB |
| `OpenDentBusiness\UI\GridOD.cs` | 4.628 righe |
| `OpenDental\Main Modules\ControlAppt.cs` | 240 KB |
| `OpenDental\Main Modules\ControlAccount.cs` | 214 KB |

Su 2.081 classi `Form*`, **965** derivano da `FormODBase` [V]: c'è già una base comune su cui
appoggiarsi.

**Proposta**: non riscrivere. Individuare i 3-5 metodi che il fork modifica davvero e spostarne
la logica in classi di servizio per modulo (`ChartService`, `ApptService`, `AccountService`),
lasciando nel code-behind solo l'evento e il collegamento ai controlli. Il resto si lascia com'è.

**Beneficio**: le modifiche future del fork si concentrano in file piccoli; si riduce il rischio
di conflitto con upstream proprio dove si lavora.

**Costo**: 2–5 giorni per metodo estratto; rischio medio (comportamento UI da verificare a mano).

**Impatto upstream**: **alto** se si spezzano i file di upstream; accettabile se si aggiungono
classi nuove e si lasciano i file originali quasi intatti (poche righe cambiate).

### Q2. Duplicazioni misurate

**Problema** [V]:

- `GridOD` esiste due volte: `OpenDentBusiness\UI\GridOD.cs` (4.628 righe) e
  `SlowQueryLogTool\UI\GridOD.cs` (3.859 righe), stesso controllo con namespace diverso
  (`SlowQueryLogTool.UI`). Ogni correzione va fatta due volte, e la seconda versione è già
  indietro.
- Boilerplate: **196** gestori `butOK_Click`/`ButOK_Click` e **42** `butCancel_Click`, quasi
  sempre con lo stesso corpo (valida, salva, chiudi).
- Due API di messaggio: **4.914** `MsgBox.` (WPF, `WpfControlsOD\UI\Dialogs\MsgBox.cs`) e **2.566**
  `MessageBox.Show` (WinForms). Stessa funzione, due comportamenti grafici e due traduzioni.

**Proposta**: (a) riferimento unico al progetto che contiene `GridOD` e cancellazione della copia
(solo dopo aver verificato che `SlowQueryLogTool` compili: è uno strumento interno); (b) un
metodo `FormODBase.SaveAndClose(Func<bool> validate)` e una base `FormOKCancel` per i form nuovi;
(c) `MsgBox` come unica API, con `MessageBox.Show` vietato da analizzatore nel codice nuovo.

**Beneficio**: meno duplicazione da mantenere, comportamento dei messaggi coerente (anche in
futuro con un tema).

**Costo**: 3–5 giorni; rischio basso.

**Impatto upstream**: medio; `GridOD` è di upstream, la rimozione della copia in
`SlowQueryLogTool` è locale.

### Q3. La logica di business apre finestre

**Problema** [V]. `OpenDentBusiness` referenzia `System.Windows.Forms` (riga 231), `System.Drawing`
(218) e `PresentationFramework` (200) nel `.csproj`: il livello dati *può* mostrare finestre, e lo
fa. Esempio vivo: `OpenDentBusiness\Data Interface\Patients.cs:3858-3869`, dentro `Merge`, un
`MessageBox.Show(... MessageBoxButtons.YesNoCancel)` decide se sovrascrivere un campo e un
`Cancel` annulla l'intera fusione. Altro esempio:
`OpenDentBusiness\Data Interface\GroupPermissions.cs:373` mostra "Not authorized" da dentro il
controllo dei permessi. Conteggio: **92** `MessageBox.Show` non commentati in
`OpenDentBusiness`.

**Proposta**: separare decisione e presentazione: il metodo di business restituisce un risultato
strutturato (es. `MergeResult` con `List<Conflict>`), il chiamante UI mostra la finestra. Per non
toccare tutto, farlo solo nei metodi che il fork usa o modifica, e aggiungere una baseline che
impedisce nuovi `MessageBox` in `OpenDentBusiness`.

**Beneficio**: la logica diventa testabile e riusabile senza interfaccia (server, API, elaborazioni
notturne), e i test non hanno più bisogno di un utente che clicchi.

**Costo**: 1–3 giorni per punto caldo; rischio medio.

**Impatto upstream**: alto sui file di upstream, nullo se si aggiungono solo metodi nuovi accanto.

### Q4. Testabilità: tutto è statico

**Problema** [V]. **20.028** metodi `public static` (17.058 in `OpenDentBusiness`), **3.501**
classi pubbliche, **36** interfacce, **0** campi iniettati da costruttore, **2.990** guardie di
middle tier scritte a mano (`Meth.Get...(MethodBase.GetCurrentMethod())`, con riflessione a ogni
chiamata). I test esistono (**2.035** `[TestMethod]` in 182 file) ma sono di integrazione: richiedono
un MySQL reale, girano solo in Debug e usano `root` senza password su `localhost:3306`
(`UnitTests\Misc\TestBase.cs:54-56`, che contiene il commento "Put this in a config file in the
future").

**Proposta**: introdurre seam solo dove il costo è basso e il beneficio alto: un `IClock`,
un `ICurrentUser`, un `ISettings` e un `IDbGateway`, con implementazioni statiche come default.
Le classi nuove li ricevono per costruttore; quelle vecchie continuano a usare i metodi statici.
In parallelo, estrarre i calcoli puri oggi sepolti nelle `Data Interface` (totali conti, riparto
pagamenti, calcolo estimi) in funzioni testabili senza DB.

**Beneficio**: primi test unitari veri, eseguibili in secondi e senza database; regressioni colte
prima della build.

**Costo**: 2–4 settimane per i seam; ogni estrazione di calcolo 0,5–1 giorno; rischio basso perché
additivo.

**Impatto upstream**: basso (classi nuove), ma le firme dei metodi statici toccati vanno mantenute
come facciata.

### Q5. `catch` generici e silenziosi

**Problema** [V]: **2.164** `catch(Exception`, **316** `catch` con corpo vuoto, **16** `#pragma
warning disable`. Il corpo vuoto è a volte voluto (`ex.DoNothing()`), ma senza un commento non si
distingue dal caso in cui qualcuno ha spento un errore per farlo passare.

**Proposta**: regola di stile applicata da analizzatore: `catch` vuoto solo con commento che
spiega perché, altrimenti log. Nessuna campagna di riscrittura.

**Costo**: 1 giorno (baseline + regola), rischio zero.

### Q6. Supporto Oracle morto (proposta con riserva)

**Problema** [V]: rami `DatabaseType.Oracle` sparsi in tutto il livello dati
(`DbHelper.cs:18-126`, `SOut.cs:68-70`, `Db.cs:333-336`, `DataCore`, `LimitWhere`,
`ClobOrderBy`, ecc.). Il fork gira solo su MySQL/MariaDB: è codice che nessuno esegue e che
nessuno può provare.

**Proposta**: **non** rimuoverlo dai file di upstream (il costo di rebase sarebbe alto per un
beneficio marginale). Se si tocca un metodo per altri motivi, si elimina il ramo Oracle *solo* in
quel metodo. In alternativa, isolarlo dietro una costante di compilazione locale.

**Beneficio**: codice più corto dove si lavora; nessun ramo non testato nei percorsi toccati.

**Costo**: quasi zero se fatto "di passaggio"; 3-5 giorni se fatto in blocco (sconsigliato).

**Impatto upstream**: nullo con l'approccio di passaggio, alto con la rimozione in blocco.

---

## 3. Interfaccia

### 3.1 Stato attuale, in numeri [V]

| Fatto | Valore |
|---|---|
| Classi `Form*` nel client | 2.081 (965 su `FormODBase`) |
| Controlli utente WinForms | 148 |
| File XAML | 204, di cui 195 in `WpfControlsOD` |
| Finestre WPF (`: Window`) | 7 |
| Controlli WPF (`UserControl`) | 3 |
| `ElementHost` (WPF dentro WinForms) | 67, di cui 28 in `OpenDental` |
| Riferimenti a WebView2 | 247 (`CodeBase\Controls\ODWebView2.cs` + `Microsoft.Web.WebView2.*` in `OpenDental.csproj:214-220`) |
| Griglia personalizzata `ODGrid` | 1.500 usi |
| `DataGridView` | 122 usi |
| Barre dei menu / toolbar | 340 `MenuStrip`, 1.446 `ToolStrip`, 90 `SplitContainer` |
| Messaggi | 4.914 `MsgBox` (WPF) + 2.566 `MessageBox.Show` (WinForms) |

Quindi: il programma è WinForms con un guscio personalizzato (`WpfControlsOD\Frame\FormFrame.cs`,
`FrmODBase.cs`, `Dpi.cs`), WPF usato in modo puntuale tramite `ElementHost`, WebView2 già
disponibile ma usato solo per contenuti web.

### U1. Layout assoluto e scala: la causa principale dei problemi visivi

**Problema** [V]:

- **18.402** assegnazioni `.Location = new System.Drawing.Point(` e **18.709**
  `.Size = new System.Drawing.Size(` nei designer: posizioni e dimensioni fisse in pixel.
- Solo **54** `TableLayoutPanel` e **7** `FlowLayoutPanel` in tutto il client: praticamente nessun
  layout manager.
- **368** form con `AutoScaleMode.None` (es. `ControlAppt.Designer.cs:937`,
  `ControlChart.designer.cs:2913`), 12 con `.Font`, 8 con `.Inherit`.
- **655** `new System.Drawing.Font(` nei designer (720 in totale).
- L'applicazione dichiara `DpiAwareness = PerMonitorV2` (`OpenDental\app.config:67`) e quindi
  **non** viene scalata dal sistema: i form con `AutoScaleMode.None` restano alle dimensioni in
  pixel pensate per il 100%.

**Effetto** [S]: a 125%/150%/200% (portatili e monitor 4K) i controlli si sovrappongono o vengono
tagliati; è coerente con la presenza di scorciatoie come `NoDpi.txt` e `Dpi.SetUnaware()`
(`ProgramEntry.cs:80-87`), cioè un interruttore per *spegnere* il supporto DPI quando qualcosa
non torna.

**Proposta**:
1. un unico punto di verità per la scala in `FormODBase` (fattore derivato da
   `DeviceDpi`/`AutoScaleDimensions`) usato al posto delle costanti in pixel;
2. regola per i file nuovi: `AutoScaleMode.Font` + `AutoScaleDimensions` corretti +
   `TableLayoutPanel` per la struttura, niente `Location`/`Size` assoluti;
3. per i form esistenti, correzione a domanda: si tocca un form solo quando si tocca per altro;
4. rimuovere la scrittura nel registro di sistema (`ProgramEntry.cs:95-112`) e i file
   `NoDpi.txt`/`NoCustomBorders.txt`: sono effetti collaterali globali sulla macchina.

**Beneficio**: interfaccia utilizzabile ad alta risoluzione; meno ticket "testo tagliato"; base
necessaria per il tema.

**Costo**: regole e infrastruttura 3–5 giorni; 0,5–2 giorni per form da correggere. Rischio medio
(serve una verifica visiva a 100%, 150%, 200%).

**Impatto upstream**: alto sui designer toccati; nullo sull'infrastruttura aggiunta.

### U2. Modalità scura e tema: oggi non esiste

**Problema** [V]: **0** riferimenti a `DarkMode`, `ThemeName` o simili nel codice; i colori sono
decisi caso per caso: **984** `Color.FromArgb(`, **400** `Color.White`, **313** `Color.Black`,
**694** `SystemColors.`. Su WPF c'è solo `WpfControlsOD\Themes\Generic.xaml` con
`DataGridDict.xaml` e `TabControlDict.xaml`, senza token di colore.

**Proposta**: un servizio `Theme` (in `CodeBase` o `WpfControlsOD`) con ruoli semantici
(`Background`, `Surface`, `Text`, `TextMuted`, `Accent`, `Border`, `Error`, `Warning`, `Success`),
risolti a runtime; `FormODBase`/`FormFrame` applicano i ruoli ai controlli comuni; i colori
"specialistici" (stati appuntamento, grafico, telefoni) restano ma derivati dai ruoli.
Pilota su 3 schermate: finestra principale, appuntamenti, grafico. Se il pilota regge, si estende
a domanda.

**Beneficio**: modalità scura possibile; colori coerenti e centralizzati; in futuro anche
contrasto/accessibilità regolabili da preferenza.

**Costo**: pilota 2–4 settimane [S]; estensione a tutto il client molto alta (mesi) e da fare
solo se richiesta. Rischio: medio (contrasto e leggibilità da verificare).

**Impatto upstream**: alto per le modifiche ai form; nullo per il servizio nuovo. Alternativa a
costo quasi zero: tema scuro **solo** per le schermate nuove e per WPF, lasciando il resto chiaro
(sconsigliato solo se il pilota non convince).

### U3. Accessibilità: praticamente assente

**Problema** [V]: `AccessibleName` compare **1** volta, `AccessibleDescription` **1**,
`AccessibleRole` **2** in tutto il client. Con 2.081 form e 18.402 posizionamenti assoluti, anche
la navigazione da tastiera è irregolare (l'ordine di tabulazione segue l'ordine di creazione dei
controlli).

**Proposta**: (a) in `FormODBase`, un controllo in DEBUG che percorre l'albero dei controlli e
segnala i controlli interattivi senza `AccessibleName`; (b) correzione delle 20 schermate più
usate; (c) ordine di tabulazione esplicito nei form nuovi.

**Beneficio**: utilizzabile con screen reader; utile anche ai test automatici UI (i controlli
diventano individuabili per nome).

**Costo**: 3–5 giorni per le 20 schermate; rischio basso.

**Impatto upstream**: medio (modifiche ai form), nullo per il controllo in DEBUG.

### U4. Percorsi di modernizzazione: cosa consiglio e cosa no

| Percorso | Pro | Contro | Verdetto |
|---|---|---|---|
| **Restare su WinForms + regole U1/U2/U3** | costo minimo, nessuna riscrittura, si può fare a pezzi | non risolve l'aspetto "vecchio"; i limiti di layout restano | **base obbligatoria**, da fare subito |
| **WPF via `ElementHost`, come già fatto** (67 casi) | riuso di `WpfControlsOD` (195 XAML), stile moderno, buon binding | problemi di "airspace" (controlli WPF e WinForms non si sovrappongono), doppio modello di layout e DPI, doppio tema da mantenere | **sì, ma mirato**: solo schermate nuove o riscritte per altri motivi |
| **WebView2 per schermate nuove** (già referenziato, 247 usi) | grafica moderna senza combattere i controlli nativi, una sola implementazione per eventuale versione web, si integra con `ODWebView2` | serve un confine chiaro tra JS e C# (messaggi), debug più complesso, dipendenza dal runtime Evergreen | **sì per contenuti e schermate nuove complesse** (report, dashboard, configurazione) |
| **Migrazione in blocco a WPF/.NET moderno** | risultato uniforme | è una riscrittura: fuori perimetro e ad alto rischio | **no** |
| **Avalonia / WinUI 3** | cross-platform, tema scuro nativo | nessun riuso del codice UI esistente; ecosistema e competenze da costruire | **no** nel breve |

**Proposta concreta**: mantenere WinForms come guscio, usare WPF per controllo complesso e
WebView2 per contenuto e schermate nuove, con una regola scritta su quale tecnologia usare per
quale caso, così la scelta non viene rifatta ogni volta.

**Costo**: decisione e linea guida 1 giorno; ogni schermata nuova 2–5 giorni in più rispetto a
WinForms [S].

**Impatto upstream**: basso se le schermate nuove sono del fork e non toccano file di upstream.

### U5. Guscio personalizzato: consolidare invece di aggiungere

**Problema** [V]. Il bordo/chrome è fatto a mano (`FormFrame.cs` 63 KB, `PanelSubclassBorder.cs`,
`UIManager.cs`) con due modalità (`FormODBase.AreBordersMS`, `NoCustomBorders.txt`) e con
`RenderOptions.ProcessRenderMode = SoftwareOnly` (`ProgramEntry.cs:20`) per evitare problemi di
rendering WPF misto. Il `Dpi` (`WpfControlsOD\Frame\Dpi.cs`) è una classe statica con
`SetUnaware()`.

**Proposta**: un solo punto (`UIManager`/`FormFrame`) che decide bordo, scala e colori, e un test
manuale documentato (schermata a 100/150/200%, monitor singolo e doppio, RDP/Thinfinity). Non
aggiungere altri interruttori globali tipo `NoDpi.txt`.

**Beneficio**: comportamento prevedibile su RDP e multi-monitor, che è il caso reale degli studi.

**Costo**: 2–3 giorni di consolidamento; rischio medio.

---

## 4. Rischi e cose da non fare

- **Non** rigenerare o modificare in massa i 459 file `Crud` (`xCrudGenerator`): vengono
  sovrascritti a ogni release di upstream [V]. Le modifiche vanno messe nel generatore o in uno
  script locale di post-generazione.
- **Non** avviare una campagna di conversione `catch`/`MessageBox`/`DoEvents` su tutto il codice:
  il conflitto con upstream sarebbe enorme per un beneficio marginale rispetto al tempo.
- **Non** toccare il framework di cache (`CacheAbs.cs`, `CacheDictAbs.cs`, `CacheListAbs.cs`):
  è la parte meglio progettata del livello dati [V] e ogni modifica ha effetti globali.
- Le stime di tempo sono **[S]**: non ho compilato né misurato il tempo di build, quindi vanno
  riviste dal coordinatore.

## 5. Ordine proposto

**Ondata 1 (1–2 settimane)**: R1, R3, R7, R5-analizzatore, regole di U1. Sono interventi piccoli,
verificabili con i test esistenti, che riducono il rischio quotidiano e fermano il degrado.

**Ondata 2 (2–4 settimane)**: R2 pilota su 10-20 tabelle, R4, Q2, R6, U1 su 5-10 form molto
usati.

**Ondata 3 (a domanda, 1–3 mesi)**: Q1 estrazioni, Q3 disaccoppiamento, Q4 seam, U3 accessibilità,
U2 pilota tema, U4 schermate nuove con WPF/WebView2.

## 6. Come misurare che stia funzionando

Numeri già disponibili oggi, da riverificare a ogni ondata con lo stesso metodo di conteggio:

| Indicatore | Oggi [V] | Obiettivo ondata 1 | Obiettivo ondata 3 |
|---|---|---|---|
| `throw ex;` in `DataConnectionBase` | 3 | 0 | 0 |
| `catch` vuoti non commentati | 316 | baseline bloccante | −30% |
| `Application.DoEvents()` | 122 | nessuno nuovo | −50% |
| `new OdSqlParameter` / `POut.` | 2.619 / 37.237 | +20% nei punti toccati | ≥ 50% delle tabelle calde |
| Form con `AutoScaleMode.None` | 368 | nessuno nuovo | −50% |
| `AccessibleName` | 1 | 1 + 20 schermate | tutti i controlli interattivi nuovi |
| Test unitari senza DB | 0 | primi 20 | 200 |

## 7. Verificato vs supposto

**Verificati** (conteggi o lettura diretta): tutte le cifre della tabella di sintesi e delle
sezioni 1–3; i riferimenti `file:riga` citati; l'esistenza di WebView2 nel progetto; la struttura
del framework di cache; la presenza di `ElementHost`; l'assenza di infrastruttura di tema;
l'assenza di accessibilità dichiarata.

**Supposti** (da confermare): che `NO_BACKSLASH_ESCAPES` sia realmente presente su qualche
installazione; che i problemi visivi segnalati derivino da `AutoScaleMode.None` e non da altro;
le durate di tutte le stime; che `SlowQueryLogTool` non abbia motivi propri per la copia di
`GridOD`; il fatto che i calcoli puri estraibili siano sufficienti a giustificare i seam di Q4.
