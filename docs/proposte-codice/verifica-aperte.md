# Verifica delle quattro affermazioni rimaste aperte

**Data:** 13 novembre 2026 · **Esecutore:** opencode · **Compito:** `C13-verifica-affermazioni`

Sola lettura del sorgente di questo checkout (nessuna build, nessuna esecuzione, database non
avviato). Le righe contano da 1. Per ogni punto: esito, evidenza `percorso:riga`, percorso del
codice, impatto, correzione minima e distinzione tra **letto** e **supposto**.

| # | Affermazione | Fonte | Esito |
|---|---|---|---|
| 1 | Retry ricorsivo senza limite in `DataConnection` | `opencode.md` R1 | **confermata** (con aggravante) |
| 2 | `NULL` salvato come stringa vuota | `opencode.md` R6 | **confermata** nel meccanismo, portata limitata |
| 3 | Registro query annullabili letto senza lock | `codex.md` §3 | **confermata** |
| 4 | Controllo tabelle che dice "ok" quando fallisce | `codex.md` §11 | **confermata** |

---

## 1. Retry ricorsivo senza limite

**Esito: confermata.** Non esiste alcun contatore di tentativi: il retry è una chiamata ricorsiva
allo stesso metodo, in cinque punti.

**Evidenza** — `DataConnectionBase/DataConnection.cs`: `GetTable` 715, `GetList` 745, `NonQ` 786,
`GetCount` 823, `GetScalar` 849; tutti nella forma `catch(MySqlException){ if(IsErrorHandled(ex))
{ _con.Close(); return StessoMetodo(...); } }`.

**Percorso del codice.** Il retry non scatta per ogni errore MySQL: `IsErrorHandled`
(1053-1068) risponde `true` solo per tre famiglie — connessione persa (`stream`+`failed`, 1042,
1045), troppe connessioni (1040), tabella crashata (1194). Prima del login
`ConnectionRetryTimeoutSeconds` vale 0 e `StartConnectionErrorRetry` esce subito con `false`
(1076), quindi nessun retry. `FormOpenDentalShown` lo porta a **4 ore** (568) e mette
`DoThrowOnAutoRetryTimeout=false` (570); il middle tier ha `CanReconnect=false`
(`RemotingClient.cs:132-133`), quindi il retry riguarda solo le postazioni client. Quando
`IsErrorHandled` è vero, il metodo ricorre; alla scadenza del timeout, con il flag a `false`,
`doRetry` resta `true` (1097-1104) e la ricorsione riparte con una nuova finestra "connessione
persa": il ciclo non ha fine se non quando la connessione torna o l'utente chiude il programma.

**Aggravante (non segnalata nella proposta).** I due flag che dovrebbero segnalare "ripristinato"
sono **sticky**: `_isConnectionRestored` (60) e `_isCrashedTableOK` (84) vengono messi a `true`
(1038, 1045, 1110, 1159) e **non vengono mai riportati a `false`**. Se lo stesso `DataConnection`
subisce un secondo errore della stessa famiglia nella stessa chiamata, il monitor esce
immediatamente e restituisce `true`: il ritardo da 500 ms di `ODThread(500,…)` (1092, 1145) non
viene applicato al primo passaggio del worker, che gira subito e aspetta solo dopo
(`CodeBase/Utilities/ODThread.cs:192-205`). La ricorsione avanza quindi al ritmo del fallimento
del tentativo — frazioni di secondo per 1040/1045/1194, fino al timeout di connessione per la
rete assente — e non più di un frame ogni 4 ore (o ogni minuto per `CrashedTableTimeoutSeconds`,
571) come nel caso nominale. Se poi è il controllo tabelle a sbagliare (punto 4), il flag
`_isCrashedTableOK` viene messo a `true` già al primo passaggio: basta **un** errore 1194.
`DataCore` crea un'istanza nuova per ogni query (`DataCore.cs:16,29,41,63`), quindi serve che il
guasto si ripeta **dentro la stessa chiamata** — tipico di una rete instabile o di un server
saturato, non di un singolo stacco.

**Impatto.** Con lo scenario lento l'utente vede la finestra "connessione persa" ripetersi; con
lo scenario rapido la ricorsione esaurisce lo stack e `StackOverflowException` **non è
catturabile**: il processo muore senza bug report, cioè esattamente ciò che il retry dovrebbe
evitare. Ordine di grandezza: stack da 1 MB e frame di poche centinaia di byte, quindi migliaia
di frame, cioè da qualche decina di minuti (errore che fallisce subito) a qualche ora (timeout di
connessione) nello scenario rapido, contro giorni in quello nominale. Non riprodotto.

**Correzione minima.** Sostituire la ricorsione con un ciclo `for(int attempt=0;attempt<2;attempt++)`
dentro il metodo, azzerare i due flag all'inizio di ogni tentativo, e restare su `throw;` per
conservare lo stack. Restano validi il `Close()` null-safe di `_dr` e il `finally` doppio (già
verificati dal coordinatore), che la ricorsione attuale aggira chiudendo i campi della chiamata
interna.

**Letto:** siti di ricorsione, condizioni di `IsErrorHandled`, valori impostati in `FormOpenDental`,
flag mai azzerati, istanze per-chiamata in `DataCore`. **Supposto:** la frequenza reale del
secondo guasto nella stessa chiamata e la profondità di stack raggiungibile.

---

## 2. `NULL` salvato come stringa vuota

**Esito: confermata** come meccanismo, **limitata** nella portata. Riguarda i **tipi testo**: in
C# un `string` nullo scritto dal CRUD diventa `''`, mai `NULL`.

**Evidenza** — `DataConnectionBase/SOut.cs`: `String` 206-209 (`if(myString==null) return "";`),
`StringNote` 241-244, `StringParam` 258-261. `POut` non aggiunge nulla
(`OpenDentBusiness/Db/POut.cs:6`: `public class POut:SOut`). Scrittura:
`Crud/CarrierCrud.cs:168-175` (insert) e 261-268 (update) concatenano `"'"+POut.String(campo)+"'"`,
quindi un valore nullo produce `''` e non `NULL`.

**Percorso del codice (il caso certo è il giro completo).** In lettura il CRUD fa
`PIn.String(row["Address"].ToString())` (`CarrierCrud.cs:51-57`): `DBNull.ToString()` restituisce
`""`, quindi un `NULL` nel database diventa già `""` nell'oggetto; `PIn.String` è identità
(`SIn.cs:241-243`). Al primo salvataggio qualunque, lo stesso campo viene riscritto come `''`.
Il `NULL` sparisce cioè **alla prima modifica** della riga, senza che nessuno lo abbia svuotato.
Nel repository non esiste un solo uso di `IsDBNull` (ricerca su tutti i `*.cs`): `NULL` non è
rappresentabile nel modello. Anche le colonne di testo parametrizzate passano da
`POut.StringNote`/`StringParam` (`Crud/AdjustmentCrud.cs:150`, `Crud/AppointmentCrud.cs:229-237`)
e quindi subiscono lo stesso `null → ""`.

**Portata.** Lo schema è quasi tutto `NOT NULL DEFAULT ''` (es.
`Misc/ConvertDatabases2.cs:1994`: `ADD COLUMN DirectXFormat VARCHAR(255) DEFAULT ''`), quindi i
`NULL` reali sono rari e nascono più da importazioni o da colonne aggiunte fuori dall'applicazione.
Non l'ho misurato: servirebbe il database. Per le date il problema è lo stesso genere ma con un
altro valore sentinella: `DateTime.MinValue` → `'0001-01-01'` (`SOut.cs:62-74`).

**Impatto.** Non è corruzione dei valori scritti dall'app (che sono già `''`), è perdita di
informazione: "mai compilato" e "svuotato" diventano indistinguibili, e una colonna `NULL`
diventata `''` rompe i controlli `IS NULL` di query e report.

**Correzione minima.** Aggiungere `POut.StringOrNull` che emetta il letterale `NULL` e usarlo nel
generatore CRUD per le colonne nullable. Va deciso **prima** di qualsiasi rigenerazione massiva,
perché tocca `Crud/*.cs` (impatto upstream medio): in alternativa, documentare che `NULL` non è
rappresentabile e non prometterne la conservazione.

**Letto:** i tre metodi `SOut`, l'uso nel CRUD, la lettura `row[].ToString()`, l'assenza di
`IsDBNull`. **Supposto:** la presenza effettiva di `NULL` nei database degli studi.

---

## 3. Registro delle query annullabili letto senza lock

**Esito: confermata.**

**Evidenza** — `OpenDentBusiness/Db/DataConnectionCancelable.cs`: il dizionario statico è a riga
19 e `_lockObj` a 21. Sotto lock ci sono **solo le scritture**: inserimento 61-63, rimozione
105-107, rimozione 163-165. Senza lock ci sono **tutte le letture**: `_dictCons.ContainsKey` 57,
`TryGetValue` 89, `ContainsKey` 139. Il commento a 140-142 riconosce la corsa fra completamento e
annullamento.

**Percorso del codice.** `FormUserQuery.ExecuteQuery` registra la connessione
(`FormUserQuery.cs:1091-1094`) e la query gira su un thread dedicato (`FormUserQuery.cs:938-940`,
gruppo `UserQueryGroup`); l'annullamento arriva dal thread dell'interfaccia — pulsante Stop a 220 e
chiusura finestra a 235. Lo stesso schema in
`OpenDental/Forms Reports/FormQuery.cs:1112-1113` con `CancelQuery` a 357 e 371. Una corsa
realistica: il thread della query finisce e rimuove la voce (105-107) mentre l'UI legge (139) o
mentre cerca la connessione (89). `Dictionary<TKey,TValue>` non è thread-safe: una lettura
concorrente a una scrittura può restituire un risultato sbagliato o sollevare
`InvalidOperationException`/`NullReferenceException` a seconda dell'interleaving.

**Impatto.** Sul percorso utente: un'eccezione sull'UI thread arriva a
`OpenDental/Main Modules/ProgramEntry.cs:134-135` → `actionUnhandled` → 129
`formOpenDental.ProcessKillCommand()`, cioè il programma si chiude (comportamento già verificato
dal coordinatore). Sul percorso "solo" cattivo, il `ContainsKey` a 139 può vedere `false` quando
la voce c'è e non inviare il `KILL QUERY`: la query lunga non si ferma. Non riprodotto; la finestra
è stretta (un lettore e un rimuovitore) e la probabilità è bassa, ma il costo della correzione è
minimo.

**Correzione minima.** Prendere `_lockObj` anche in 57, 89 e 139 e copiare la connessione in una
variabile locale dentro la sezione critica, lasciando le operazioni DB fuori dal lock; aggiungere
`throw;` in 154 e 159. `ConcurrentDictionary` da solo non basta per la sequenza controllo/uso di
139-166, ma con il lock unico il problema sparisce.

**Letto:** posizione di lock e non-lock, chiamanti WinForms. **Supposto:** l'esito concreto
dell'interleaving (non eseguito, e la sandbox non permette di avviare l'applicazione).

---

## 4. Controllo tabelle che restituisce "ok" quando fallisce

**Esito: confermata.**

**Evidenza** — `DataConnectionBase/DataConnection.cs:684-695`:

- `IsTableCrashed` restituisce **`false`** se qualunque eccezione viene lanciata nel corpo
  (691-694, `ex.DoNothing(); return false;`). Il valore `false` significa "la tabella non è
  crashata", cioè **sana**.
- Anche un controllo che non produce righe finisce nello stesso ramo: `table.Rows[0]` a 688 è
  dentro il `try`.

**Percorso del codice.** Due chiamanti, con esiti opposti:

- `DataConnection.cs:1158`, nel monitor delle tabelle crashate:
  `if(!IsTableCrashed(_crashedTableName)) { _isCrashedTableOK=true; … }` (1158-1161). Se il
  controllo fallisce — database irraggiungibile in quel momento, permessi, risultato vuoto — la
  tabella viene **dichiarata sana**: `CrashedTableEvent(false,…)` chiude la finestra di attesa
  (`FormConnectionLost`) e la query viene ritentata contro una tabella ancora crashata. Insieme al
  flag sticky del punto 1 questo produce il ciclo rapido di tentativi.
- `OpenDental/Main Modules/FormOpenDentalThreads.cs:295-304`, `funcShouldWindowClose` (invocato
  dal pulsante Riprova, `FormConnectionLost.cs:144-151`): qui il `false` viene letto come "ancora
  crashata" e il pulsante non fa nulla. È il rovescio della medaglia: l'utente non riesce a
  sbloccare la finestra quando il controllo non è eseguibile.

**Impatto.** Diagnostica falsamente rassicurante: una tabella che resta crashata e un controllo
che non riesce a girare vengono trattati come "riparato", e il percorso che dovrebbe attendere la
riparazione diventa un ciclo di retry (fino allo `StackOverflowException` del punto 1). Non ho
eseguito il controllo su una tabella realmente crashata.

**Correzione minima.** Restituire un esito a tre stati (`bool?` o enum
`Sana/Corrotta/NonVerificata`) mantenendo il wrapper booleano per compatibilità: `false` solo se
il `Msg_text` è stato letto e non è `OK`; su eccezione o risultato vuoto, "non verificata". Il
monitor (1158) in caso di "non verificata" continua ad attendere invece di dichiarare `OK`, e la
finestra di Riprova mostra che il controllo non è stato eseguito.

**Letto:** il metodo, i due chiamanti, il meccanismo del pulsante Riprova. **Supposto:** quali
cause rendano il controllo non eseguibile in uno studio reale.

---

## Cosa ne segue per i compiti successivi

- **C15 (`DataConnection`)** è da fare, e i punti 1 e 4 sono lo stesso intervento: retry a ciclo
  limitato con flag azzerati + esito a tre stati del controllo tabelle. Le correzioni
  circoscritte (ricorsione→ciclo, flag azzerati, `IsTableCrashed` a tre stati, più `throw;` e
  `_dr` null-safe già verificati) stanno tutte in un file e non toccano il CRUD generato.
- **Fase 4 (concorrenza)** resta giustificata: il registro delle query annullabili è davvero
  non sincronizzato (punto 3) e la corsa della cache era già verificata. La correzione del
  registro sono poche righe (lock unico); la cache va toccata con più attenzione perché è una
  base condivisa. Non ho trovato motivi per allargare l'intervento oltre queste due classi.
- **Il punto 2 non è un difetto da correggere subito**: è una scelta di modello dati. Va deciso
  prima di una eventuale rigenerazione dei `Crud`, altrimenti si crea il doppio trattamento
  (`NULL` in alcune tabelle, `''` in altre).
- Non verificato in questo compito: build, esecuzione, database, interleaving reali.
