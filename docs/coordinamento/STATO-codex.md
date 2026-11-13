esecutore: codex
compito: C18-culture-scrittura
stato: completato
aggiornato: 2026-11-13 14:08
fatto: Implementati i tre interventi e test multicultura; completata la revisione statica. ISTRUZIONI.md riletto integralmente prima della chiusura.
in corso: nessuno
prossimo: Il coordinatore compila ed esegue CultureWriteTests contro il container dei test; nessuna build o esecuzione effettuata dall'esecutore.

Diff per intervento:
- CentralManager/Db/CentralSyncHelper.cs:54: ToShortDateString sostituito con POut.Date(PrefC.GetDate(SecurityLockDate),false), stesso contratto ISO del client FormSecurityLock. Nessuna modifica alla sincronizzazione restante.
- OpenDental/User Controls/Preferences/UserControlAccountAdjustments.cs:105: UpdateDouble usa doRounding:false e doUseEnUSFormat:true. Mantiene tutte le cifre richieste per Hawaii e scrive il punto nel database.
- OpenDentBusiness/Cache/PrefC.cs:210 e overload successivo: lettura speciale SOLO per SalesTaxPercentage tramite FeeScheds.ParseAmount(...,hasGroupSeparators:false); l'overload con bool delega alla stessa lettura. Necessario per i valori storici con virgola, per il nuovo punto e per il confronto interno a Prefs.UpdateDouble. Tutte le altre preferenze conservano il lettore precedente.
- OpenDentBusiness/Data Interface/FeeScheds.cs:232: unico metodo pubblico statico ParseAmount; export a fine metodo ExportFeeSchedule cambia da ToString("n") a ToString("F2",InvariantCulture), senza migliaia, con due decimali come richiesto.
- OpenDental/Logic/FeeL.cs:68,77: sia inserimento sia aggiornamento leggono fields[1] con FeeScheds.ParseAmount.
- UnitTests/UnitTests/CultureWriteTests.cs: nuovo file; UnitTests/UnitTests.csproj:440 aggiunge esattamente una voce Compile.

Scelta e comportamento del parser:
- Collocato in FeeScheds (OpenDentBusiness): disponibile a FeeL, PrefC e test senza dipendenza inversa verso OpenDental. E' una funzione senza DB; Meth.NoCheckMiddleTierRole segnala il calcolo locale.
- Priorita: numero semplice con punto -> invariant; poi cultura corrente, en-US, it-IT, pt-AO. Gli ultimi due tentativi servono a leggere TUTTI i vecchi formati nelle tre culture, requisito non soddisfatto dai soli tentativi corrente/en-US.
- Verifica i raggruppamenti a tre cifre prima di TryParse: TryParse da solo accetta gruppi malformati (8,5 diventerebbe 85 in en-US). Normalizza spazio U+0020, NBSP U+00A0 e narrow NBSP U+202F. Nella shell PowerShell 7.6.9 locale, pt-AO usa U+00A0; i test ricavano anche il carattere effettivo del runtime .NET Framework che li eseguira, senza presumere che coincida.
- Accetta esponenti per le vecchie percentuali non arrotondate (es. 1E-07). Per SalesTaxPercentage disabilita i gruppi: la vecchia scrittura usava ToString senza raggruppamento; pertanto 4,712 significa 4.712 anche letto in en-US, non 4712.
- Input nullo/non valido restituisce 0, mantenendo il precedente comportamento di fallback; non introduce eccezioni nell'import.

Compatibilita all'indietro e limiti:
- Vecchi file listino en-US, it-IT e pt-AO sono letti dai fallback; nuovi file hanno sempre punto e nessun raggruppamento. Stringhe ambigue seguono la priorita richiesta: 1.234 e' sempre 1.234; 1,234 e' 1234 in en-US e 1.234 in it-IT/pt-AO. Non si puo inferire una cultura assente dal file; nessuna migrazione automatica.
- Vecchie SalesTaxPercentage con virgola o punto sono leggibili anche cambiando cultura, senza arrotondamento. Prefs.UpdateDouble:313 confronta il valore prima di scrivere: se uguale puo lasciare il testo locale nel DB; il lettore lo accetta e non forza migrazioni.
- Prefs.UpdateDouble:320 serializza SQL con i flag, ma :331 mantiene newValue.ToString() nella cache locale. Prefs.cs e' fuori perimetro e resta intatto: il lettore tollerante copre anche questa cache finche viene ricaricata. I test controllano separatamente stringa DB, cache immediata e cache dopo RefreshCache.
- Per SecurityLockDate la correzione rende portabili le nuove sincronizzazioni. Non riscrive vecchie date locali e non tenta di risolvere retroattivamente date ambigue; la lettura preesistente nella cultura originaria resta invariata.
- L'export F2 mantiene due decimali; non esporta precisione aggiuntiva oltre quella prevista dal formato richiesto.

Test aggiunti (non eseguiti):
- 7 metodi MSTest, 4 parametrizzati con 12 DataRow complessive piu 3 test semplici: 15 casi attesi. La classe eredita TestBase e richiede il DB dei test.
- Import reale FeeL.ImportFees nelle tre culture: punto, en-US, it-IT, spazio normale, NBSP, narrow NBSP e separatore pt-AO del runtime; copre inserimento e aggiornamento oltre al parse diretto.
- Export reale FeeScheds.ExportFeeSchedule con verifica letterale 1234.50 e successivo import reale in ciascuna delle tre culture (9 coppie scrittore/lettore).
- Data ISO: scrittura con il contratto di CentralSyncHelper, lettura con PrefC.GetDate e PIn.Date per 9 coppie di culture. Non invoca Central Manager o la sua UI: per verificare l'intero flusso, sincronizzare le impostazioni di sicurezza con data 5 aprile 2026 da Central Manager pt-AO verso client en-US, verificando 2026-04-05 e il 5 aprile sul client.
- Percentuale nuova 4.7125: UpdateDouble con flag reali, stringa DB invariante e letture multicultura prima/dopo RefreshCache. Percentuali storiche 8.5, 4.712 e 1E-07: testo locale scritto nelle tre culture e letto con entrambi gli overload; confronto UpdateDouble senza falsa modifica.
- Casi ambigui, negativo, nullo e formato malformato; tutti i cambi di cultura sono in try/finally. Preferenze originali e file temporanei ripristinati/eliminati nei finally dei test. I dati di listino rimangono solo nel DB di test, secondo gli helper della suite.

Verifiche effettuate:
- Riletti diff dei sei file tracciati e nuovo test; controllate firme degli helper e percorsi reali di import/export/Prefs.
- git diff --check con core.whitespace=cr-at-eol: superato sui file tracciati autorizzati, anche dopo l'ultimo ritocco di stile.
- XML csproj valido e voce Compile unica; verificati i due callsite dell'import; conteggi statici 7 metodi e 12 DataRow.
- Terminatori CRLF conservati nei sorgenti che li usavano e nel nuovo test; UserControlAccountAdjustments conserva i propri LF preesistenti.
- Nessuna compilazione, restore, esecuzione dei test, connessione DB o avvio applicazione. Esiti dei test da confermare dal coordinatore, non dichiarati superati.
- SIn/PIn, AvaTax, ERA/X835, Prefs.cs, file protetti e lavoro dell'altro esecutore non modificati. Nessun commit, push o cambio branch.
