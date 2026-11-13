# Date e importi come testo: dove la cultura cambia il valore

**Data:** 13 novembre 2026 · **Esecutore:** opencode · **Compito:** `C21-culture-percorsi`

Sola lettura del sorgente (nessuna build, nessuna esecuzione, database non avviato). Serve a
decidere C18 dopo i test di C16 (`UnitTests\UnitTests\SInCultureTests.cs`), che hanno misurato il
difetto: `SIn.Date`/`SIn.Decimal` restituiscono il valore sbagliato quando il testo è scritto in
una cultura e letto in un'altra (`MinValue`, 15 invece di 1.5, 0 in pt-AO).

**Metodo dei conteggi.** Una passata su tutti i `*.cs` esclusi `bin`, `obj`, `packages`,
`.build-tmp`, `.opencode`, `.git` (**5.957 file**, contati il 2026-11-13 e comprensivi dei file
non ancora committati del fork) con l'espressione
`\b(PIn|SIn)\.(Decimal|Double|Date|DateT)\s*\(`; classificazione del primo token dell'argomento;
seconda passata ristretta alle cartelle di protocollo (`X12`, `Eclaims`, `Bridges`,
`OpenDentalHL7`, `WebServices`, `WebBridges`: 115 file). I numeri sono misurati; le etichette
"supposto" sono indicate a parte.

## 0. In sintesi

- **Il giro normale è sicuro.** `PIn.Xxx(row["col"].ToString())` funziona perché la colonna del
  `DataTable` è tipizzata: la conversione a testo e la rilettura avvengono **nello stesso
  processo e nella stessa cultura** (C16 lo dimostra: 3 test verdi). Lo stesso vale per
  `PIn.Xxx(Db.GetScalar(...))` con `SUM()`: MySQL restituisce un numero, non una stringa.
- **Il rischio vero è il testo prodotto fuori da Open Dental**: EDI X12 (38 importi), file di
  import dei fee schedule, program properties scritte come testo dall'utente (2 casi),
  API/XML esterne. Lì il formato è fisso (punto o ISO) e la cultura della macchina è irrilevante
  solo finché la macchina è en-US.
- **Il processo non forza en-US**: `DateTimeOD.NormalizeApplicationShortDateFormat` mantiene la
  cultura della macchina e normalizza solo l'anno a 4 cifre (`CodeBase\Utilities\DateTimeOD.cs:23-57`).
  La coerenza tra postazioni è **solo un avviso** (`FormOpenDental.cs:871-881`).
- **Per il pilota Angola** l'esposizione realistica è stretta: import/export dei fee schedule e
  (se si usa il Central Manager) le date delle preferenze scritte da un'altra macchina. ERA,
  AvaTax e NewCrop sono funzioni USA: non si usano in Angola.

## 1. Importi

### Conteggi

| Metodo | Chiamate | File |
|---|---:|---:|
| `PIn.Decimal` + `SIn.Decimal` | 319 | 42 |
| `PIn.Double` + `SIn.Double` | 1.156 | 247 |
| **Totale importi** | **1.475** | — |
| di cui argomento = riga di `DataTable` | 403 | — |
| di cui argomento = `.Text` (input utente) | 403 | — |
| di cui `Db.GetScalar(...)` | 16 | — |
| di cui testo di preferenza (`PrefC.*`) | 3 | — |
| di cui letterale SQL/stringa | 16 | — |
| di cui "altro" (campionato: quasi tutte righe di `DataTable` con altri nomi, es. `dataRow`, `dsTotal`, `TablePay`; oppure celle di griglia) | 634 | — |

Comando: passata unica descritta sopra + classificazione del prefisso dell'argomento. Il
"campionato" significa che ho letto i primi 30 nomi distinti del gruppo "altro": 23 sono righe di
`DataTable`, 4 sono testo formattato e riletto nello stesso processo (due griglie, `colTotals`,
`RawMoneyStrToDisplayMoney`), 2 sono esterni (`segMIA` EDI, `fields` del file dei fee) e 1 è un
DTO del dashboard `JobManager`. Gli esterni sono elencati nella tabella che segue.

**`CONCAT`/`FORMAT` in SQL**: ho contato 352 righe con `CONCAT(` e 401 con `FORMAT(`; incrociando
con le chiamate `PIn.*` entro 12 righe restano 2 candidati — `ControlChart.cs:7307-7312` (testo di
date composto e riletto nello stesso processo) e `EhrPatListElements.cs:72-77` (la `PIn.Double`
riguarda `elementList[i].LabValue`, digitato dall'utente, non la stringa del `CONCAT`). Nessuna
colonna calcolata in SQL come stringa viene quindi riletta con `PIn`: il caso "CONCAT" non si
verifica in pratica.

### Dove l'importo arriva come **testo già formattato**

| Sito | Che testo è | Effetto della cultura | Impatto |
|---|---|---|---|
| `OpenDentBusiness\X12\X835.cs:778-780` | EDI 835, campi CLP03/04/05 (`segCLP.Get(...)`), punto decimale | it-IT: ×100; pt-AO: 0 | **alto per ERA**: `claimMatch.ClaimFee=(double)claim.ClaimFee` (`X835.cs:297`) e `paidOnERA=(double)Math.Round(ListProcs.Sum(x=>x.InsPaid),2)` (`X835.cs:3633`) alimentano l'abbinamento dei pagamenti |
| `OpenDentBusiness\X12\X835.cs` altre 26 chiamate (`669,726,1027-1177,1318,1330-1331`) e `EB271.cs:110-161,378-388` (9) | importi e percentuali EDI | come sopra | medio/basso: quasi tutte informazioni di dettaglio mostrate in `FormEtrans835*`; `EB271` confronta grandezze |
| `OpenDentBusiness\WebBridges\AvaTax.cs:180` | percentuale di override scritta dall'utente in `programproperty` (`"8.5%"`), v. `FormAvaTax.cs:178`, lettura `AvaTax.cs:114-115` | it-IT: 8.5% → 85%; pt-AO: 0% | medio, solo AvaTax (USA) |
| `OpenDentBusiness\Eclaims\Canadian.cs:739,742` | debug/certificazione (`ODBuild.IsDebug()`), stringa `PreAuthString` | idem | basso (solo test) |
| `OpenDental\Logic\FeeL.cs:68` | **file** di fee schedule: codice+importo separati da tab | vedi sotto | **alto per il pilota** |
| `OpenDental\User Controls\Preferences\UserControlAccountAdjustments.cs:105` | preferenza `SalesTaxPercentage` scritta con `UpdateDouble(...,doRounding:false)` → `SOut.Double` fa `myDouble.ToString()`, **localizzato** (`Prefs.cs:320`, `SOut.cs:140-141`) | scrittore it-IT "8,5" / lettore pt-AO: 0%; scrittore en-US "8.5" / lettore it-IT: 85% | medio: aliquota IVA sbagliata (o 0) su tutte le postazioni; lettura in `PrefC.GetDouble` (`PrefC.cs:210-211`) |

Controprova importante, il **percorso sicuro** già presente:
- `Canadian.RawMoneyStrToDisplayMoney` (`Eclaims\Canadian.cs:1455-1464`) inserisce **il separatore
  decimale della cultura corrente** prima di passare a `PIn.Double`: giro stessa-cultura, 19
  chiamate, sicuro per costruzione (la stessa funzione esiste anche in privato in
  `FormCCDPrint.cs:3165`).
- `Db.GetScalar` restituisce `scalar.ToString()` in `DataConnectionBase\DataConnection.cs:854`:
  il tipo tornato da MySQL è numerico, quindi la conversione usa la cultura del processo e la
  rilettura pure → sicuro. Delle 16 chiamate, 15 sono aggregati (`SUM(...)`, es.
  `Adjustments.cs:90,165`, `PayPlans.cs:691`, `SupplyOrders.cs:82`, `Ledgers.cs:27-37`) e 1 legge
  `ValueString` di una preferenza intera (`ConvertDatabases4.cs:3556-3557`,
  `ApptReminderHourInterval`: testo senza decimali).
- Celle di griglia e totali (`PIn.Double(gridMain...Cells[].Text)`, `FormQuery.cs:837`
  `colTotals[k].ToString("n")`): testo creato e riletto nello stesso processo → sicuro.

### Fee schedule: l'unico giro file su cui il pilota conta davvero

- **Scrittura**: `OpenDentBusiness\Data Interface\FeeScheds.cs:244`
  `streamWriter.Write(fee.Amount.ToString("n"))` → formato **della cultura locale**
  (en-US `1,234.50`; it-IT `1.234,50`; pt-AO `1 234,50`).
- **Lettura**: `OpenDental\Logic\FeeL.cs:68` `fee.Amount=PIn.Double(fields[1])` → cultura
  **della macchina che importa**.
- Conseguenza: file esportato e reimportato sulla **stessa** macchina → corretto (già coperto dal
  test `FeeSchedToolsTests`); file esportato da un'altra installazione (ufficio USA, file
  distribuito da HQ, Setup Wizard — `UserControlSetupWizFeeSched.cs:114`) su una macchina
  pt-AO → ogni importo diventa **0**; su una macchina it-IT "1,234.50" → 1234 (o 0 a seconda
  delle cifre). In Angola il caso realistico è l'importazione iniziale del listino.

### Nota sulla scrittura

`POut.Double(double)` e `POut.Decimal(decimal)` usano `CultureInfo.InvariantCulture`
(`DataConnectionBase\SOut.cs:128-147` e `174-183`): i valori scritti da OD nei database e nelle
preferenze hanno il punto. Non esistono chiamate dirette a `POut.Double(...,false)`
(`grep` su tutta la soluzione: 0). L'eccezione è indiretta: `Prefs.UpdateDouble` accetta
`doRounding:false` (`Data Interface\Prefs.cs:313-320`) e in quel caso `SOut.Double` usa
`myDouble.ToString()` localizzato (`SOut.cs:140-141`). C'è **una** chiamata così
(`SalesTaxPercentage`, tabella sopra). Quindi il lato scrittura è quasi tutto corretto; il lato
debole resta la lettura di testo **esterno**.

## 2. Date

### Conteggi

| Metodo | Chiamate | File |
|---|---:|---:|
| `PIn.Date` + `SIn.Date` | 1.132 | 323 |
| `PIn.DateT` + `SIn.DateT` | 685 | 299 |
| **Totale date** | **1.817** | — |
| di cui riga di `DataTable` | 719 | — |
| di cui `.Text` (input utente) | 509 | — |
| di cui `Db.GetScalar(...)` (24: `MAX(...)`, `MIN(...)` → datetime, non testo) | 24 | — |
| di cui testo di preferenza (`PrefC.*`) | 5 | — |
| di cui letterale SQL | 16 | — |
| di cui "altro" (campionato: righe di `DataTable` con altri nomi) | 544 | — |

### Date salvate come testo localizzato: 2 casi

- **Difetto 1 — preferenza scritta con `ToShortDateString()`**:
  `CentralManager\Db\CentralSyncHelper.cs:54` `_securityLockDate=PrefC.GetDate(PrefName.SecurityLockDate).ToShortDateString();`
  → `:226` e `:364` `Prefs.UpdateStringNoCache(PrefName.SecurityLockDate,_securityLockDate)`.
  La stessa preferenza viene scritta **in formato ISO** dal client
  (`FormSecurityLock.cs:92`, `FormCentralSecurity.cs:98` usano `POut.Date(date,false)`): due
  formati per la stessa chiave, a seconda di chi scrive. Lettura unica in
  `OpenDentBusiness\Cache\PrefC.cs:301` (`PIn.Date(ValueString)`).
- **Difetto 2 — program property scritta con il testo digitato**:
  `OpenDental\Forms\FormAvaTax.cs:179`
  `ProgramProperties.SetProperty(programNum,"Tax Lock Date",POut.String(validTaxLockDate.Text))`
  (etichetta "e.g. 3/31/19", `FormAvaTax.designer.cs:218`), letta da
  `OpenDentBusiness\WebBridges\AvaTax.cs:381` `PIn.Date(...)`. Solo AvaTax/USA.

Nelle altre scritture delle 40 preferenze di tipo data il testo è **già invariante**:

| Forma di scrittura | Numero | Nota |
|---|---:|---|
| `Prefs.UpdateDateT(...)` | 32 | usa `POut.DateT(newValue,false)` = `yyyy-MM-dd HH:mm:ss` (`Data Interface\Prefs.cs:442,453`) |
| `UpdateString`/`UpdateStringNoCache` con `POut.Date`/`POut.DateT` | 18 | invariante |
| `UpdateString` con `""` (azzeramento) | 10 | innocuo |
| `UpdateString` con `POut.Time` (`FormTransworldSetup.cs:383`) | 1 | `HH:mm:ss`, senza separatori locali |
| `UpdateString` con testo localizzato | 2 | `CentralSyncHelper` (difetto 1) |
| `UpdateString` con `prefValSync.PrefVal` | 2 | `FormPreferences.cs:887,903` (`AgingServiceTimeDue`, `ClaimSnapshotRunTime`): valore sincronizzato da ODCloud; se l'origine ha scritto invariante è sicuro — **supposto**, non ho tracciato l'origine |

Misura: 40 preferenze usate con `GetDate/GetDateT/UpdateDate/UpdateDateT`, 65 scritture totali.
Comandi: regex `(PrefC|Prefs)\.(GetDate|GetDateT|UpdateDate|UpdateDateT)\(\s*PrefName\.(\w+)` e
`Prefs\.(UpdateString|UpdateStringNoCache|UpdateDate|UpdateDateT)\(\s*PrefName\.(\w+)\s*,`
sugli stessi 5.957 file, più classificazione manuale delle 33 `UpdateString`.

### Formattazione per schermo e stampa (non è un problema)

`ToShortDateString()` 1.795, `ToShortTimeString()` 248, `ToString("d")` 87,
`ToString("MM/dd/yyyy")` 35: sono formattazioni **di uscita** (etichette, griglie, stampe), non
vengono rilette. Non vanno toccate: il separatore giusto è quello della postazione.

### File e XML

Dei 24 `Db.GetScalar`, 21 leggono valori già tipizzati da MySQL (`SELECT NOW()`, `MAX(datetime)`,
colonne datetime: `Appointments.cs:181`, `Etranss.cs:805`, `Procedures.cs:666`,
`TrojanQueries.cs:20,30`) e 2 leggono un `ValueString` di preferenza con una query diretta,
**aggirando** `PrefC.GetDate`: `ConvertDatabases5.cs:8800` (`ArchiveDate`) e
`ConvertDatabases7.cs:3761` (`AgingServiceTimeDue`); entrambe sono scritte in ISO
(`PrefName.Update` → `Prefs.UpdateDateT`, `TableTypes\Pref.cs:2803-2805`), quindi oggi sono
sicure, ma sono un secondo punto di lettura da ricordare se la correzione si centralizza in
`PrefC.GetDate`. Uno non l'ho verificato (`Claims.cs:1594`).

Non ho trovato un giro file→parse di date scritte con `ToString()`: i file usano formati fissi
(`Canadian.cs:731` `"yyyyMMdd"`) o XML tipizzato (`XmlSerializer` in
`Remoting\XmlConverterSerializer.cs:36`, `SheetFramework\SheetsInternal.cs:108`,
`DataConnectionBase\ConnectionStoreBase.cs:209`), dove `DateTime` viaggia come `xsd:dateTime`.
Il Middle Tier, per lo stesso motivo, **non** è un percorso testuale.

## 3. Cultura del processo

| Sito | Cosa fa | Effetto |
|---|---|---|
| `CodeBase\Utilities\ODInitialize.cs:23` → `CodeBase\Utilities\DateTimeOD.cs:23-57` | `NormalizeApplicationShortDateFormat()`: clona la cultura corrente, forza l'anno a 4 cifre (en-US → `MM/dd/yyyy`), poi `Application.CurrentCulture=cInfo` e `CultureInfo.DefaultThreadCurrentCulture/CurrentThreadUICulture` | **non forza en-US**: conserva lingua, separatori e ordine giorno/mese della macchina; cambia solo il pattern della data breve |
| `CentralManager\FormCentralManager.cs:272-276` | solo se la cultura è già `en-US`, forza `MM/dd/yyyy` | nessun effetto sulle culture non-US |
| `OpenDental\Main Modules\FormOpenDental.cs:871-881` | confronta `PrefName.LanguageAndRegion` (database) con `CultureInfo.CurrentCulture.Name` e **avvisa** "having mismatched language settings between the workstation and server may cause the program to behave in unexpected ways"; l'avviso è disattivabile per computer (`NoShowLanguage`) | la coerenza tra postazioni è un'assunzione **non imposta** |
| `OpenDentBusiness\Cache\PrefC.cs:344-353` | `GetLanguageAndRegion()`: cultura dalla preferenza, altrimenti quella corrente | usata per i web form, con cultura esplicita: `WebTypes\WebForms\Data Interface\WebForms_Sheets.cs:175` `DateTime.TryParseExact(...,new CultureInfo(webFormPrefCulture),...)` — è il pattern corretto |

**Risposta alla domanda 3:** Open Dental non imposta una cultura fissa. Cambia la lettura delle
domande 1 e 2 così:
- i giri **stessa cultura** restano sicuri (è la configurazione supportata);
- diventano rischiosi quando la cultura della postazione differisce da quella del database — caso
  che l'applicazione **solo avvisa** (es. pilota Angola su un database creato con
  `LanguageAndRegion=en-US`, o Central Manager su una macchina con cultura diversa);
- il testo **esterno** (EDI, API, file di altre installazioni) non segue l'assunzione: si rompe
  anche su una singola macchina pt-AO.

## 4. Raccomandazione per C18

Tre classi di testo, tre trattamenti diversi. Non toccare `SIn` in modo globale: i test C16 5-7 e
14 (input utente) devono continuare a passare.

### A. Testo scritto da Open Dental e riletto da Open Dental → correggere **chi scrive** (invariante)

Open Dental ha già le funzioni giuste (`POut.Date`, `POut.DateT`, `POut.Decimal`, `POut.Double`
invarianti): le eccezioni sono pochi punti.

| File | Riga | Modifica | Costo |
|---|---|---|---|
| `CentralManager\Db\CentralSyncHelper.cs` | 54 | `POut.Date(...,false)` invece di `ToShortDateString()` | 1 riga |
| `CentralManager\Db\CentralSyncHelper.cs` | (uso a 226, 364) | invariato una volta corretta la 54 | — |
| `OpenDental\Forms\FormAvaTax.cs` | 179 | `POut.Date(validTaxLockDate.Value,false)` (o parse esplicito e poi `POut.Date`) | 1 riga |
| `OpenDentBusiness\Data Interface\FeeScheds.cs` | 244 | `fee.Amount.ToString("n",CultureInfo.InvariantCulture)` (o `POut.Double(fee.Amount)`) | 1 riga |
| `OpenDental\User Controls\Preferences\UserControlAccountAdjustments.cs` | 105 | `Prefs.UpdateDouble(...,doRounding:false,doUseEnUSFormat:true)` | 1 riga |
| `OpenDental\Forms\FormPreferences.cs` | 887, 903 | verificare l'origine di `prefValSync.PrefVal` prima di toccare | 0 righe |

4 file (5 punti), ~6 righe, rischio basso, nessun test nuovo necessario oltre a un test di
round-trip sul testo scritto. **Priorità per l'Angola.** La compatibilità con i dati già scritti
in formato locale resta: la lettura continua a usare la cultura della macchina, che per quei dati
è quella che li ha scritti.

### B. Testo formattato fuori da Open Dental → correggere **chi legge**, solo ai confini

Serve un overload esplicito, senza cambiare il comportamento di default:
`PIn.Decimal(string,bool doUseEnUSFormat)` (simmetrico di `SIn.Double(string,bool)` che già
esiste, `DataConnectionBase\SIn.cs:120-139`) e, per le date EDI, `DateTime.ParseExact` con il
formato del protocollo invece di `PIn.Date`.

| Sito | Chiamate | Priorità |
|---|---:|---|
| `OpenDentBusiness\X12\X835.cs:778-780` (CLP) | 3 | **alta** (pagamenti ERA) |
| `OpenDentBusiness\X12\X835.cs` altri importi | 26 | media (dettaglio) |
| `OpenDentBusiness\X12\EB271.cs` | 9 | media |
| `OpenDental\Logic\FeeL.cs:68` (file, anche di altre installazioni) | 1 | **alta** (import listino) |
| `OpenDentBusiness\WebBridges\AvaTax.cs:180` | 1 | bassa (USA) |
| `OpenDentBusiness\WebBridges\Erx\NewCrop\NewCrop.cs:298` (data XML) | 1 | bassa (USA) — formato non verificato |

6 file, ~40 righe (di cui ~10 ad alto impatto), 1 giorno, rischio medio sui confronti di importo
(arrotondamenti, `paidOnERA`). Se C18 vuole restare minimo: i **siti ad alta priorità**
(`X835` CLP e `FeeL`) più il test relativo, e rimandare il resto.

### C. Non toccare

- `SIn.Date`/`SIn.DateT`/`SIn.Decimal` usati su `.Text` o su colonne tipizzate: è il
  comportamento corretto e serve all'inserimento in pt-AO.
- Le 1.795 `ToShortDateString()` e simili: formattazione di uscita.
- Il CRUD generato: i suoi `PIn.Xxx(row[...].ToString())` sono giri stessa-cultura.

### Stima complessiva

| Classe | File | Righe | Tempo | Rischio |
|---|---:|---:|---|---|
| A (scrittura invariante) | 4 | ~6 | 2–3 h | basso |
| B (lettura di testo esterno) | 6 | ~20–40 | 1 g | medio |
| Test (estensione di `SInCultureTests` + un test su `FeeScheds`/`FeeL`) | 1–2 | ~80 | 0,5 g | basso |

## 5. Verificato e supposto

**Verificato (letto o contato):** tutti i conteggi e i `percorso:riga` del documento; le 40
preferenze data e le 65 scritture; `POut.Double`/`POut.Decimal` invarianti, l'assenza di
`POut.Double(...,false)` dirette e l'unica scrittura localizzata indiretta
(`UpdateDouble(...,doRounding:false)`, `SalesTaxPercentage`); `Db.GetScalar` → `ToString()`
in-process (`DataConnectionBase\DataConnection.cs:854`); la cultura non è forzata a en-US
(`DateTimeOD.cs:23-57`, `FormCentralManager.cs:272-276`) e la coerenza tra postazioni è solo un
avviso (`FormOpenDental.cs:871-881`).

**Supposto:**
- il formato di `prescriptiondate` nella risposta XML di NewCrop (`NewCrop.cs:298`): non ho un
  esempio nel codice;
- l'origine di `prefValSync.PrefVal` in `FormPreferences.cs:887,903` (se scritta invariante a
  monte, è sicura);
- la frequenza reale: che il pilota Angola importi un listino da file è probabile, non misurato;
  che usi ERA/AvaTax/NewCrop è da escludere (funzioni USA).
- che i `ToShortDateString()` siano tutti di uscita: campionati, non verificati uno per uno.
