esecutore: codex
compito: C15-dataconnection
stato: completato
aggiornato: 2026-11-13 13:31
fatto: Applicati i cinque interventi richiesti in DataConnection; aggiunti nove test e una sola riga Compile; riletti codice, diff e ISTRUZIONI.md; controlli statici superati, nessuna build o esecuzione.
in corso: nessuno
prossimo: Build Debug ed esecuzione DataConnectionRobustnessTests del coordinatore sul container di test porta 3308; prova manuale di retry e monitor descritta sotto.

## Diff riassunto per intervento

1. Stack: i cinque catch MySqlException di GetTable/GetList/NonQ/GetCount/GetScalar rilanciano con throw; invece di throw ex;. Conservata la gestione speciale preesistente dell'errore 1153 in NonQ e gli altri percorsi speciali di RunDbAction/RetryQuery.
2. Reader: in GetList il finally usa _dr?.Close(); e chiude la connessione. Eliminata la chiusura duplicata dal ramo retry: continue esegue sempre il finally prima del tentativo seguente. Non esiste piu un finally di una chiamata ricorsiva che chiuda il reader di una chiamata interna.
3. Retry: aggiunta la costante privata _maxQueryAttempts=3 (DataConnectionBase/DataConnection.cs:17) e cinque cicli locali while(true). Il contatore viene incrementato prima dell'esecuzione; IsErrorHandled e chiamato soltanto se il retry e abilitato e attempt<3. Il terzo fallimento esce direttamente con throw; e lo stack del relativo errore originale, senza attesa aggiuntiva o wrapping. Ogni tentativo ricrea tabella/lista/valore e reimposta i parametri come faceva la vecchia invocazione ricorsiva, evitando di accumulare risultati parziali fra tentativi. Firme e overload pubblici invariati.
4. Flag: _isConnectionRestored=false all'ingresso di StartConnectionErrorRetry (:1116); _isCrashedTableOK=false all'ingresso di StartCrashedTableMonitor (:1175), prima di sottoscrizioni ed eventi di inizio attesa. Un evento di ripristino precedente non sblocca automaticamente la successiva attesa della stessa istanza.
5. CHECK TABLE: firma pubblica bool IsTableCrashed(string,bool) conservata (:687). Nuovo helper privato bool? IsTableCrashedHelper (:692): false soltanto per il risultato finale di tipo status con testo OK; true per status Corrupt; null per risultato vuoto, stato non riconosciuto, diagnostica senza status conclusivo o eccezione. Usa l'ultima riga del CHECK, cosi le eventuali diagnostiche precedenti non sostituiscono lo stato conclusivo. Il monitor (:1200) chiude l'attesa soltanto se helper==false. Il wrapper restituisce helper!=false: quindi anche null restituisce true, per non presentare un controllo fallito come tabella sana ai chiamanti booleani.

Nessun refactoring o nuova dipendenza, nessun punto di iniezione per test. Il diff DataConnection.cs e 157 aggiunte/115 rimozioni, in gran parte l'indentazione dei cinque corpi all'interno del ciclo; i cambiamenti funzionali sono limitati ai punti sopra. Nuovo file UnitTests/UnitTests/DataConnectionRobustnessTests.cs; nel csproj una sola riga Compile accanto a DataConnectionTests.cs. Nessun test esistente modificato.

## Limite scelto e significato

Tre tentativi complessivi della query (iniziale + due retry) offrono un secondo recupero in caso di rete instabile senza ricominciare indefinitamente la stessa operazione. Due opportunita di attesa permettono anche di esercitare il reset dei flag nella stessa chiamata. Non e una nuova politica temporale: intervalli da 500 ms, ConnectionRetryTimeoutSeconds, CrashedTableTimeoutSeconds e DoThrowOnAutoRetryTimeout restano invariati. Gli errori non gestiti o il retry disabilitato escono al primo fallimento.

Il limite riguarda i cinque percorsi prima ricorsivi, non le query di verifica del monitor ne l'eventuale singolo retry interno gia presente in RunDbAction/RetryQuery. Con DoThrowOnAutoRetryTimeout=false una singola attesa puo ancora durare fino al recupero/riprova manuale; il contatore limita quante volte la query viene ripetuta dopo le attese, non la durata di ciascuna attesa. Non ho modificato il comportamento delle scritture ritentabili gia esistente, ne introdotto nuove categorie di errori da ritentare.

## Chiamanti IsTableCrashed

Ricerca completa dei .cs con percorso esplicito, inclusi file ignorati ma esclusi bin/obj/pacchetti/temporanei:

```powershell
rg -n --no-ignore 'IsTableCrashed\(' . -g '*.cs' -g '!**/obj/**' -g '!**/bin/**' -g '!packages/**' -g '!.build-tmp/**' -g '!.git/**'
```

- Unico chiamante applicativo esterno: OpenDental/Main Modules/FormOpenDentalThreads.cs:296, nel callback funcShouldWindowClose, righe 295-304. Se il wrapper restituisce true lascia aperta la finestra; se false emette CrashedTableEvent(false,...) e la chiude. Dopo la modifica, un CHECK fallito lascia la finestra aperta, mentre OK continua a chiuderla; una corruzione confermata continua a lasciarla aperta. Nessuna modifica al chiamante.
- Il precedente chiamante interno nel monitor ora usa direttamente IsTableCrashedHelper a DataConnectionBase/DataConnection.cs:1200. Null e true continuano ad attendere, false comunica il recupero e termina il worker. Il polling non aggiunge retry di connessione annidati (parametro helper doRetryConn=false).
- Tre chiamate nuove nei test: tabella mancante, controllo fallito e tabella sana. Nessun altro chiamante trovato.

Nota sulla documentazione letta: il punto 4 di verifica-aperte.md descrive in modo invertito il callback esterno per il valore false; la lettura del codice attuale conferma che false fa chiudere la finestra. La modifica e basata sul codice, non su quell'inversione testuale.

## Test nuovi ed esito atteso

Tutti ereditano da TestBase tramite DataConnectionRobustnessTests. Esito atteso: passano con questa correzione e database di test disponibile; nessuno e stato eseguito qui.

| Metodo (prefisso comune DataConnectionRobustnessTests_) | Atteso e motivo |
|---|---|
| IsTableCrashed_MissingTableIsNotHealthy | Passa: nome univoco inesistente, il wrapper non deve mai restituire false/sana. CHECK puo riportare righe diagnostiche invece di lanciare: il risultato finale non OK resta non verificato o corrotto, sempre true nel wrapper. |
| IsTableCrashed_FailedCheckIsNotHealthy | Passa: un backtick interno rende CHECK TABLE sintatticamente errato; l'eccezione diventa null nell'helper e true nel wrapper. Prima il catch restituiva false. Non contiene altre istruzioni SQL. |
| IsTableCrashed_HealthyTable | Passa: preference esiste nel DB preparato da TestBase e CHECK deve produrre status OK, quindi wrapper false. |
| GetTable_PreservesSqlExceptionStack | Passa: SELECT FROM genera MySqlException 1064; nello stack resta il frame interno DataConnectionBase.DataConnection.RunDbAction, perso dal precedente throw ex nel metodo pubblico. |
| NonQ_PreservesSqlExceptionStack | Passa: INSERT INTO incompleto genera MySqlException 1064 con lo stesso frame interno, senza scrivere dati. |
| GetList_NullReaderPreservesSqlException | Passa: query errata fallisce prima di assegnare il reader; esce MySqlException 1064 con stack originale anziche NullReferenceException. Una successiva SELECT 7 sulla stessa istanza restituisce la lista con 7, verificando anche il riuso dopo cleanup. |
| GetCount_PreservesSqlExceptionStack | Passa: query errata, MySqlException 1064 e frame interno conservato. |
| GetScalar_PreservesSqlExceptionStack | Passa: query errata, MySqlException 1064 e frame interno conservato. |
| Queries_SuccessfulResults | Passa: GetTable, GetCount e GetScalar restituiscono 7; NonQ(DO 1) restituisce 0 righe modificate. Controlla anche il percorso ordinario dei metodi modificati. |

Il caso tabella inesistente da solo potrebbe gia restituire true nella versione vecchia se il driver consegna righe di errore di CHECK invece di sollevare: non lo dichiaro un test sicuramente rosso prima della patch. Il test con errore SQL del CHECK copre esplicitamente il vecchio catch=false. La distinzione privata null/true e la gestione del risultato vuoto non hanno una simulazione automatica: nessun punto di iniezione aggiunto.

## Prova manuale proposta per retry e flag (non eseguita)

Sul solo ambiente di test, senza dati reali:

1. Usare debugger e una query innocua (SELECT 1, o DO 1 per NonQ), con retry abilitato, timeout di attesa breve e DoThrowOnAutoRetryTimeout=true; salvare e ripristinare le impostazioni alla fine della prova. Applicare il guasto alla connessione del container/proxy dedicato, mai al DB di sviluppo.
2. Rendere il server temporaneamente irraggiungibile, poi ripristinarlo durante la prima attesa. Al punto precedente l'apertura del secondo tentativo provocare un secondo guasto tramite l'ambiente e ripristinarlo durante la seconda attesa. Verificare con i breakpoint che il flag torni false prima di ogni evento/worker e che il secondo guasto attenda davvero. Il numero di frame del metodo query non deve aumentare.
3. Far fallire anche il terzo tentativo: contatore 3, nessuna nuova chiamata IsErrorHandled, MySqlException dell'ultimo tentativo con stack originario e ritorno al chiamante. Ripetere sui cinque metodi, controllando i risultati parziali di GetTable/GetList e il riuso dei parametri in NonQ. Con retry disabilitato controllare che non si entri mai nell'attesa.
4. Per il monitor tabelle, in una sessione diagnostica dedicata che raggiunga StartCrashedTableMonitor, rendere il CHECK temporaneamente non eseguibile (connessione o permesso di controllo): nessun CrashedTableEvent(false) e nessuna chiusura della finestra durante null. Dopo un CHECK con OK deve arrivare l'evento di recupero. Ripetere un secondo ciclo nella stessa istanza per verificare il reset del flag. Se non e disponibile un caso reale di tabella crashata, questo scenario resta da validare manualmente, senza corrompere apposta file di dati o introdurre hook nel codice.

## Verifiche statiche svolte e limiti

Letti CLAUDE.md, BUILD-NOTES.md prima della singola riga csproj, confronto.md e verifica-aperte.md. Riletti metodi, percorsi eccezione RunDbAction, chiamante WinForms e tutti i test nuovi. Controllate cinque guardie attempt<_maxQueryAttempts, assenza dei cinque retry ricorsivi e dei throw ex, Compile unico, parsing XML del csproj e CRLF/BOM preservati. git -c core.whitespace=cr-at-eol diff --check superato. ISTRUZIONI.md riletto integralmente prima della chiusura, compito invariato.

Non eseguiti compilazione, restore, test, avvio dell'app o accessi al database. Build, nove test, formato effettivo CHECK TABLE MariaDB e recuperi concorrenti restano da verificare al coordinatore sul container porta 3308. Nessuna attestazione di test passati in questa esecuzione.
