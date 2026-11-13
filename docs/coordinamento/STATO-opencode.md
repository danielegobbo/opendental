esecutore: opencode
compito: C21-culture-percorsi
stato: completato
aggiornato: 2026-11-13 13:49
fatto: scritto `docs/proposte-codice/culture-percorsi.md` (270 righe, sola lettura sul codice, nessuna modifica ai sorgenti).

### Metodo e conteggi (comandi usati)
Una passata su tutti i `*.cs` esclusi `bin`, `obj`, `packages`, `.build-tmp`, `.opencode`, `.git` (**5.957 file**) con `\b(PIn|SIn)\.(Decimal|Double|Date|DateT)\s*\(` e classificazione del primo token dell'argomento; seconda passata sulle cartelle di protocollo (`X12`, `Eclaims`, `Bridges`, `OpenDentalHL7`, `WebServices`, `WebBridges`: 115 file); terza passata su `(PrefC|Prefs)\.(GetDate|GetDateT|UpdateDate|UpdateDateT)\(\s*PrefName\.(\w+)` più `Prefs\.(UpdateString|UpdateStringNoCache|UpdateDate|UpdateDateT)\(`.

| famiglia | chiamate | file |
|---|---:|---:|
| importi (`Decimal` 319 + `Double` 1.156) | 1.475 | 42 + 247 |
| date (`Date` 1.132 + `DateT` 685) | 1.817 | 323 + 299 |

Ripartizione misurata (importi / date): righe di `DataTable` 403/719; `.Text` utente 403/509; `Db.GetScalar` 16/24; testo di preferenza 3/5; letterali 16/16; "altro" 634/544 (campione dei primi 30 nomi: 23/30 righe di `DataTable`, il resto griglie o testo in-process; per gli importi 2 esterni: EDI e file).

### Risposte in breve
1. **Importi**: il giro normale è sicuro (colonna tipizzata + `ToString()` nello stesso processo; `Db.GetScalar` restituisce numeri per i 15/16 `SUM`). Arrivano come **testo già formattato**: EDI X12 (38 chiamate: `X835.cs:778-780` CLP03/04/05, altre 26, `EB271.cs` 9), file dei fee (`FeeScheds.cs:244` scrive `ToString("n")` → `FeeL.cs:68` rilegge con `PIn.Double`), `AvaTax.cs:180` (percentuale da programproperty), `Canadian.cs:739,742` (solo debug), e **una preferenza scritta localizzata**: `SalesTaxPercentage` (`UserControlAccountAdjustments.cs:105` → `Prefs.cs:320` → `SOut.cs:140-141`).
2. **Date**: 2 casi di testo persistito localizzato — `CentralManager\Db\CentralSyncHelper.cs:54` (`ToShortDateString()`) usato a `:226` e `:364`, mentre il client scrive la stessa pref in ISO (`FormSecurityLock.cs:92`); e `FormAvaTax.cs:179` (testo digitato) letto da `AvaTax.cs:381`. Le altre scritture delle 40 preferenze data sono invarianti: 32 `UpdateDateT` (`POut.DateT`), 18 `POut.Date*`, 10 azzeramenti, 1 `POut.Time`, 2 `prefValSync` da verificare, 2 localizzate. Nessun giro file→parse di date; XML e Middle Tier usano tipi forti (`XmlConverterSerializer.cs:36`).
3. **Cultura del processo**: non viene forzata. `ODInitialize.cs:23` → `DateTimeOD.cs:23-57` normalizza **solo** il pattern della data breve (anno a 4 cifre) e lascia lingua e separatori della macchina; il Central Manager ritocca solo en-US (`FormCentralManager.cs:272-276`). La coerenza tra postazioni è solo un **avviso** (`FormOpenDental.cs:871-881`, disattivabile con `NoShowLanguage`). Quindi: giri stessa cultura sicuri; rischio quando una postazione ha cultura diversa dal pref `LanguageAndRegion` e per tutto il testo esterno.
4. **Raccomandazione C18**: tre classi. **A)** correggere chi scrive per il testo OD→OD, invariante: 4 file, ~6 righe (`CentralSyncHelper.cs:54`, `FormAvaTax.cs:179`, `FeeScheds.cs:244`, `UserControlAccountAdjustments.cs:105`) — priorità per l'Angola. **B)** correggere chi legge solo ai confini esterni: 6 file, ~20-40 righe, aggiungendo `PIn.Decimal(string,bool doUseEnUSFormat)` (simmetrico di `SIn.Double`) e `ParseExact` per le date EDI; alta priorità `X835` CLP e `FeeL`. **C)** non toccare `SIn` su input utente e colonne tipizzate (i test C16 5-7 e 14 devono restare verdi), né le 1.795 `ToShortDateString()` di uscita.

### Letto / supposto
Letto e contato: tutti i conteggi, le 40 preferenze e 65 scritture, `POut.Double/Decimal` invarianti, `UpdateDouble(...,doRounding:false)` come unica scrittura localizzata indiretta, `Db.GetScalar` → `ToString()` in `DataConnection.cs:854`, la cultura non forzata.
Supposto: formato di `prescriptiondate` di NewCrop (`NewCrop.cs:298`, nessun esempio nel codice); origine di `prefValSync.PrefVal` (`FormPreferences.cs:887,903`); frequenza reale (import listino probabile, ERA/AvaTax/NewCrop da escludere in Angola); che i `ToShortDateString()` siano tutti di uscita (campionati).
Non verificato: `Claims.cs:1594` (uno dei 24 `Db.GetScalar` data).

### Ambiente
Nessuna modifica al codice, nessuna build, database non avviato, nessun comando git di scrittura. Modificati solo `docs/proposte-codice/culture-percorsi.md` (nuovo), questo file e il `.done`.
in corso: niente
prossimo: nessuno
