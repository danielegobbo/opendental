esecutore: codex
compito: C17-bugreport-locale
stato: completato
aggiornato: 2026-11-13 15:07
fatto: Eliminato l'invio HQ dal punto comune SubmitException; implementati log locale depurato, avvisi Generic e recupero dei segnali persistenti dopo autenticazione. Nascosta la casella legacy. Aggiunti sei test e verifiche statiche completate. ISTRUZIONI.md riletto integralmente prima della chiusura.
in corso: nessuno
prossimo: Il coordinatore compila ed esegue CrashReportLocalTests contro il container; configura la categoria/iscrizione del direttore e verifica il flusso UI su PC. Nessuna compilazione o esecuzione effettuata da codex.

Percorsi di invio trovati e trattamento:
- OpenDentBusiness/Data Interface/BugSubmissions.cs:398,404: entrambi gli overload conservano la firma pubblica; il secondo delega esclusivamente a CrashReportLocal.Report. Rimossi creazione BugSubmission, raccolta PatNum/dati studio, preferenza di consenso, URL speciale patientviewer, payload e chiamata SubmitUnhandledException. Il vecchio argomento patNumCur e' ignorato anche dal primo overload e non entra nel nuovo report. Nessun inoltro al mock legacy. Il risultato e' None: non esiste piu un esito di matching HQ; displayMsg descrive il salvataggio locale o il suo fallimento.
- OpenDental/Main Modules/ProgramEntry.cs: gestore WinForms/ODThread modificato per chiamare il punto comune senza paziente e mostrare solo l'esito locale. Rimossa la limitazione a una sola eccezione per processo, cosi ogni evento raggiunto viene registrato. Aggiunti logging nel catch di inizializzazione e handler AppDomain per errori anteriori alla connessione/background; il gestore AppDomain scrive senza aprire UI. ProcessKillCommand resta nel gestore esistente.
- OpenDental/Main Modules/FormOpenDental.cs:3928: prima eccezione SignalsTick; :8231: errore alla chiusura. Rimosso il passaggio di PatNum e aggiornati commenti. :7982 (chiusura forzata di un form) e :8131 (utente nullo al logoff): chiamate conservate, gia intercettate dal nuovo punto comune. Nessuna modifica a blocchi IsODHQ o a InternalTools.
- OpenDentBusiness/Eclaims/Canadian.cs:1137: errore SetCanadianEtransFields; OpenDentBusiness/Misc/ItransNCpl.cs:258: rete iTrans sconosciuta; OpenDental/Forms/FormPerio.cs:1410: errore apertura browser BolaAI. File non modificati: chiamano tutti SubmitException e ora producono soltanto log/avviso locali. I commenti HQ in questi file sono storici, non chiamate residue.
- WpfControlsOD/Frms/FrmFriendlyException.xaml.cs: letta la classe corrente (il vecchio FormFriendlyException non esiste nel checkout). Nessun invio manuale, pulsante di invio o client HQ: mostra dettagli, copia e stampa. Nessuna modifica necessaria; il testo principale passato da ProgramEntry non dice piu che il report e' stato inviato. I dettagli UI esistenti restano visibili su richiesta; non vengono copiati nel nuovo log.
- Ricerca globale anche sui file ignorati: rg -uuu -l 'SubmitUnhandledException|ODXamSubmitUnhandledException|BugSubmissions.SubmitException|eServiceCode.BugSubmission' . --glob '*.cs' --glob '!Reference.cs' --glob '!**/bin/**' --glob '!**/obj/**' --glob '!packages/**' --glob '!**/.git/**'. Unico punto effettivo di trasmissione trovato era in SubmitException; nessun secondo invio manuale nel sorgente disponibile. Dopo il cambio, restano il commento del parser legacy e dichiarazioni/metadata SOAP generati, non invocazioni da questi percorsi.

Codice HQ e diagnostica che restano:
- In BugSubmissions restano Get*, Insert/TryInsertBugSubmission, Update*, Delete, elaborazione hash/matching, GetSubmissionDescription, filtri, parser XML dei risultati, enum, proprieta MockBugSubmissions e interfaccia. Servono ai contratti e agli strumenti HQ gia presenti, che il compito vieta di modificare; il nuovo flusso di errore non li usa.
- Non modificati: OpenDental/InternalTools/Job Manager/FormBugEdit.cs e UserControlJobEdit.cs, OpenDental/Logic/BugSubmissionL.cs, OpenDental/User Controls/BugSubmissionControl.cs, OpenDental/UI/ODInternalCustomerGrids.cs, OpenDental/Forms/FormBugSubmissions.cs e FormBugSubmissionHashVitals.cs; modelli e CRUD di BugSubmission, inclusi quelli in InternalTools. Sono visualizzazione/gestione dei report HQ, non il percorso di invio degli errori dello studio.
- FormAbout.cs -> GetDiagnostics conserva la diagnostica esplicita mostrata localmente dall'app; non e' un invio di crash e non e' usata dal nuovo logger. CodeBase/Utilities/ODException.cs cita BugSubmissions soltanto per l'enum BugSubmissionMessage. Il nuovo logger non interpreta quel messaggio libero.
- WebServices/IWebServiceMainHQ.cs e Web References/WebServiceMainHQ/Reference.cs conservano il contratto SOAP generato; WebServiceMainHQMockDemo.cs ha un riferimento commentato. Nessuna modifica ai servizi estranei ai bug report o alle DLL proprietarie; nessuna decompilazione.

Diff per file:
- Nuovo OpenDentBusiness/Misc/CrashReportLocal.cs: tutto il flusso del fork, DTO esplicito senza pazienti, costruzione testo/avviso, scrittura e coda persistente, retry e deduplica. Usa le API AlertItems esistenti, quindi conserva le guardie Middle Tier per le operazioni DB; niente schema o SQL nuovi.
- OpenDentBusiness/Data Interface/BugSubmissions.cs: soli due overload SubmitException, sostituzione del flusso HQ con delega locale.
- OpenDental/Main Modules/ProgramEntry.cs: registrazione AppDomain, catch inizializzazione, handler principale e messaggio locale, nessuna raccolta paziente.
- OpenDental/Main Modules/FormOpenDental.cs: una chiamata FlushPending a riga 660 dopo LogOnOpenDentalUser e Userods.SetIsCacheAllowed(true); piccoli cambi nei due percorsi descritti sopra. FlushPending verifica IsUserLoggedIn e assorbe errori di disco/DB senza impedire l'avvio.
- OpenDental/User Controls/Preferences/UserControlMainWindowMisc.cs: casella checkSubmitExceptions nascosta nel caricamento e rimossa la sua scrittura al salvataggio. Preferenza e schema conservati, valore ignorato: non puo riattivare HQ ne disattivare il log/avviso locale. Nessuna modifica al Designer.
- OpenDentBusiness/OpenDentBusiness.csproj e UnitTests/UnitTests.csproj: una riga Compile ciascuno per i due file nuovi.
- Nuovo UnitTests/UnitTests/CrashReportLocalTests.cs: sei test descritti sotto.

Cartella e formato del log:
- Primaria: %LOCALAPPDATA%\OpenDental\CrashReports\<GUID>.log; normalmente C:\Users\<utente-Windows>\AppData\Local\OpenDental\CrashReports\<GUID>.log.
- Ripiego se non scrivibile: %TEMP%\OpenDental\CrashReports\<GUID>.log. Il messaggio e l'AlertItem contengono sempre il percorso effettivamente usato, non un percorso presunto. Percorso locale sul PC indicato nell'avviso: non viene creata una condivisione di rete.
- Contenuto UTF-8: PC, dominio/utente Windows, utente OD o indicazione non autenticato, ora ISO con offset, versione assembly OpenDentBusiness, modulo (o tipo del metodo che ha sollevato l'errore), thread, tipo/HResult dell'eccezione, stack dei nomi dei metodi, cause interne/aggregate fino a profondita 10.
- Scelta di depurazione necessaria al requisito niente dati paziente: Exception.Message, ToString(), Data, Query, percorsi sorgente e valori dei parametri non sono copiati. Il testo libero puo contenere nomi, PatNum o SQL e non e' possibile identificarli tutti con una regex affidabile. Al suo posto il testo diagnostico indica esplicitamente l'omissione; rimangono tipo, HResult e stack. Questo riduce il dettaglio del messaggio originale ma impedisce di salvarne dati clinici arbitrari. Non vengono raccolti oggetti paziente o informazioni dello studio.

Segnali in sospeso e robustezza:
- Prima del log e di qualsiasi chiamata DB viene salvato <GUID>.pending (JSON del DTO depurato), tramite file temporaneo e rename; se manca il .log al retry viene ricostruito dal segnale.
- Avviso Generic, severita High, ClinicNum=-1, UserNum=0: descrizione PC/ora/tipo errore, ItemValue percorso del log; azioni mostra dettagli, letto, elimina. Inserimento immediato se autenticati; altrimenti resta in sospeso.
- Se il DB fallisce, il .pending resta. Al prossimo avvio riuscito, sullo stesso PC e account Windows, FlushPending riprova entrambe le cartelle. Dopo pubblicazione diventa .reported; nessun invio esterno. File corrotti restano sul disco e non bloccano gli altri.
- Hash SHA-256 di server/database o URI Middle Tier in memoria delimita il DB; non salva credenziali. Errori prima della scelta DB vengono assegnati al primo login riuscito e il binding viene sostituito atomicamente prima di tentare l'inserimento. Un segnale gia associato non viene pubblicato su un DB differente. Con URI differenti che puntano allo stesso DB, il recupero richiede lo stesso URI usato al momento del crash.
- Mutex locale serializza il replay tra processi; controllo di ID del report tramite nome del file nell'ItemValue evita duplicati anche dopo risposta DB persa o copia nel ripiego. Non e' una transazione distribuita: una cancellazione manuale dell'avviso prima dell'ack potrebbe permetterne la ricreazione al retry.
- Guardie di rientranza e catch impediscono che un errore del logger sostituisca il crash. Se entrambe le cartelle sono inaccessibili il messaggio dichiara il fallimento; nessun software puo garantire persistenza senza disco scrivibile. Terminazioni forzate/StackOverflow e processi uccisi prima dell'handler non sono recuperabili da questo meccanismo.
- Log e archivio .reported sono conservati senza scadenza automatica. La coda e' per account Windows; avviare l'app con un altro account non recupera i segnali dell'account precedente.

Configurazione del direttore (non applicata dall'esecutore):
1. Con SecurityAdmin, Setup/Sicurezza -> categorie avvisi: creare una categoria personalizzata, ad esempio Errori applicazione, includendo AlertType.Generic (mostrato come Generic). FormOpenDental.cs:5107 verifica SecurityAdmin; FrmAlertCategoryEdit.xaml.cs carica i tipi e salva AlertCategoryLinks.
2. In modifica utente del direttore -> iscrizioni avvisi, selezionare la categoria. Iscrizione per tutte le cliniche consigliata; gli alert hanno ClinicNum=-1 e il lettore li include tramite le iscrizioni a qualsiasi categoria collegata. Riferimenti: FormUserEdit.cs:104-120,526-566; AlertSubs.GetAllForUser/GetAllAlertTypesForUser; AlertItems.GetAlertsItemsForUser:162 e seguenti.
3. Il direttore deve autenticarsi normalmente; per leggere Generic non e' richiesto uno specifico permesso aggiuntivo in FormAlerts. SecurityAdmin serve a chi configura categorie/utenti. Gli altri utenti gia iscritti a categorie con Generic vedranno anch'essi questi avvisi: non e' stato inventato un account direttore o cambiata la gestione delle iscrizioni.
4. Mantenere AlertCheckFrequencySeconds maggiore di zero per la comparsa periodica (FormOpenDentalThreads.cs:180-237); l'inattivita puo sospendere il polling tramite AlertInactiveMinutes. ShowItemValue apre MsgBoxCopyPaste con descrizione e percorso (FormOpenDental.cs:7285). Il direttore individua il PC indicato e accede al file con le autorizzazioni Windows locali; il path non e' un collegamento remoto.

Test aggiunti, NON eseguiti:
- BuildReport_ExcludesPatientData: metadati e stack, assenza di PatNum/numero, nome fittizio e SQL sia nel testo sia nel DTO.
- BuildAlert_AllClinicsGeneric: tipo, cliniche, destinatario per sottoscrizioni, severita, azioni e percorso.
- Pending_FailureThenRecovery: DB simulato indisponibile, segnale conservato, ack dopo recupero, nessun replay successivo.
- Pending_DatabaseIsolationAndFirstLoginBinding: primo binding anche se fallisce DB, nessuna pubblicazione nel DB diverso, recupero nell'originale.
- Pending_RebuildsMissingLogAndSkipsCorruptSignal: recupero log assente e indipendenza da un segnale corrotto.
- Pending_CreatesDatabaseAlertAndDeduplicatesRetry: API AlertItems reali, controllo riga DB, retry dopo perdita ack e copia nella cartella di ripiego; cancella solo il proprio alert e i file temporanei nei finally quando sara eseguito dal coordinatore.
- Il nuovo writer usa File.WriteAllText, non Logger.WriteLine/WriteException: ODBuild.IsUnitTest non sopprime la scrittura. I test usano directory temporanee isolate; l'esecutore non li ha lanciati.

Verifiche effettuate e limiti di validazione:
- Letti CLAUDE.md e BUILD-NOTES.md prima dei csproj, API di Logger/AlertItems/AlertSubs, categorie e UI, avvio/autenticazione e tutti i chiamanti trovati.
- Riletti diff dei sei file tracciati e i due file nuovi. git diff --check con core.whitespace=cr-at-eol superato. XML dei due csproj valido e Compile unica ciascuno. CRLF conservati; il controllo preferenze mantiene LF preesistenti. Contati sei TestMethod.
- Controllo statico dei corpi SubmitException: nessun payload, nuovo BugSubmission o chiamata SubmitUnhandledException. Il commento del parser legacy e le dichiarazioni SOAP non sono chiamate effettive.
- Nessuna build, restore, esecuzione dei test, connessione DB, rete o avvio applicazione. Verifica del comportamento runtime, DB, GUI e permessi da effettuare dal coordinatore; non dichiaro test superati.
- Modificati soltanto i file autorizzati C17. Nessuna modifica a IsODHQ/InternalTools, schema, file protetti, lavoro dell'altro esecutore, commit, push o branch.
