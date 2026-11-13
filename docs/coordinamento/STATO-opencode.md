esecutore: opencode
compito: C16-sin-cultura
stato: completato
aggiornato: 2026-11-13 13:06
fatto: creato `UnitTests\UnitTests\SInCultureTests.cs` (219 righe, 16 `[TestMethod]`, CRLF + BOM, tab) e aggiunta **una sola** riga `<Compile Include="UnitTests\SInCultureTests.cs" />` in `UnitTests\UnitTests.csproj` (dopo `POutTests.cs`, riga 291). Nessuna correzione al codice: solo test.

### Come ho ricavato gli attesi
Ho misurato il comportamento reale di `DateTime.Parse` e `Convert.ToDecimal` su .NET Framework 4.8 (lo stesso runtime dei test) con uno script temporaneo eseguito con `powershell.exe -NoProfile` (5.1), impostando `Thread.CurrentThread.CurrentCulture` e provando i valori usati nei test. Dati misurati:

| cultura | separatore decimale / gruppi | data breve | `Parse("05/04/2026")` | `Parse("11/13/2026 14:30")` | `ToDecimal("1.5")` | `ToDecimal("1,5")` |
|---|---|---|---|---|---|---|
| en-US | `.` / `,` | M/d/yyyy | 2026-05-04 | 2026-11-13 14:30 | 1.5 | 15 |
| it-IT | `,` / `.` | dd/MM/yyyy | 2026-04-05 | eccezione | 15 | 1.5 |
| pt-AO | `,` / spazio | dd/MM/yyyy | 2026-04-05 | eccezione | eccezione | 1.5 |

### Test e esito atteso
| # | test | esito atteso | perché |
|---|---|---|---|
| 1-3 | `..._DbRoundTrip_EnUs` / `_ItIt` / `_PtAo` | **passa** | `DateTime.ToString()` e `SIn.Date` usano la stessa cultura: il giro `row[...].ToString()` -> parse torna al valore di partenza in tutte e tre |
| 4 | `..._MySqlDateFormat_AllCultures` | **passa** | `"2026-11-13 14:30:00"` e `"2026-11-13"` non dipendono dai separatori locali e si leggono in tutte e tre |
| 5-7 | `..._UserInput_AmbiguousDayMonth_EnUs` / `_ItIt` / `_PtAo` | **passa** | `"05/04/2026"`: 4 maggio in en-US, 5 aprile in it-IT e pt-AO, come deve essere per l'input utente |
| 8 | `..._EnUsTextReadInPtAo_BugAttuale` | **fallisce** | oggi `SIn.Date` restituisce `MinValue` (eccezione inghiottita, `SIn.cs:83-86`) invece del 2026-11-13 scritto in en-US |
| 9 | `..._EnUsTextReadInItIt_BugAttuale` | **fallisce** | idem, anche per `SIn.DateT` |
| 10 | `..._ItItTextReadInEnUs_BugAttuale` | **fallisce** | "13/11/2026 14:30:00" letto in en-US: mese 13 -> `MinValue` |
| 11 | `..._Decimal_DbText_EnUs` | **passa** | in en-US il punto è il separatore decimale: `"1.5"` e `"1500.50"` si leggono correttamente |
| 12 | `..._Decimal_DbText_ItIt_BugAttuale` | **fallisce** | in it-IT il punto è separatore di gruppi: `"1.5"` -> 15 e `"1500.50"` -> 150050 |
| 13 | `..._Decimal_DbText_PtAo_BugAttuale` | **fallisce** | in pt-AO il punto non è ammesso: eccezione -> `SIn.Decimal` restituisce **0** |
| 14 | `..._Decimal_UserInputComma_ItItAndPtAo` | **passa** | `"1,5"` digitato dall'utente vale 1,5 in it-IT e pt-AO |
| 15 | `..._Decimal_CommaIsGroupSeparator_EnUs` | **passa** | documenta il conflitto: lo stesso `"1,5"` in en-US vale 15 |
| 16 | `..._EmptyAndInvalid_ReturnDefaults` | **passa** | contratto silenzioso: `""` e `"13/13/2026"` danno `MinValue` / `0` |

Totale atteso: **11 verdi, 5 rossi** (i cinque `_BugAttuale`). Se il coordinatore vede un rosso fuori da quei cinque, è un mio errore di atteso, non un difetto del codice.

### Evidenze richieste dal compito

**Punto 1 — giro dal database (stessa cultura).** `OpenDentBusiness\Crud\AdjustmentCrud.cs:52`: `adjustment.AdjDate=PIn.Date(row["AdjDate"].ToString())` — la colonna `DataTable` è un `DateTime`, `.ToString()` la formatta con la cultura corrente e `SIn.Date` la rilegge con la stessa; `Crud\ActiveInstanceCrud.cs:54-55` fa lo stesso con `PIn.DateT`. `PIn` è `SIn` senza override (`OpenDentBusiness\Db\PIn.cs:6`), quindi i test su `SIn` coprono il CRUD. Test 1-3.

**Punto 2 — cultura diversa tra scrittura e lettura: succede, sì.** Il percorso verificato è la preferenza `SecurityLockDate`:
- `CentralManager\Db\CentralSyncHelper.cs:54`: `_securityLockDate=PrefC.GetDate(PrefName.SecurityLockDate).ToShortDateString();` — formattazione **dipendente dalla cultura**;
- `CentralManager\Db\CentralSyncHelper.cs:226`: `Prefs.UpdateStringNoCache(PrefName.SecurityLockDate,_securityLockDate);` — quel testo finisce nel database del server remoto, scritto da una macchina (Central Manager) diversa da quella che lo legge;
- `OpenDentBusiness\Cache\PrefC.cs:301`: `PrefC.GetDate` = `PIn.Date(Prefs.GetOne(prefName).ValueString)` — letto con la cultura **della postazione**;
- controprova del percorso sicuro: `Prefs.UpdateDateT` scrive `POut.DateT(newValue,false)` (`Data Interface\Prefs.cs:442,453`), cioè `yyyy-MM-dd HH:mm:ss` invariante; `OpenDental\Forms\FormDepositEdit.cs:123,903` usa quel formato per `DateDepositsStarted`.
- Il **Middle Tier non è un percorso testuale**: gli argomenti passano da `XmlSerializer` (`OpenDentBusiness\Remoting\XmlConverterSerializer.cs:36`), dove un `DateTime` viaggia come `xsd:dateTime` invariante. Anche i file (`.xml`) usano `XmlSerializer` con tipi forti (`SheetFramework\SheetsInternal.cs:108`, `DataConnectionBase\ConnectionStoreBase.cs:209`).

### Note
- I test chiamano `SIn` (namespace `DataConnectionBase`): `UnitTests.csproj:602` referenzia già quel progetto.
- Nessuna compilazione e nessuna esecuzione, come richiesto; gli esiti attesi vengono dalle misure sopra, non dall'esecuzione della suite.
- Stile: tab, `if(x) {`, commenti `///<summary>`; cultura sempre ripristinata (helper `RunWithCulture` con `try/finally` più `TearDownTest`).
in corso: niente
prossimo: nessuno
