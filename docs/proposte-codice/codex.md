# Proposta incrementale su codice e interfaccia — codex

| Priorità | Intervento | Evidenza principale | Beneficio | Stima e rischio | Impatto sui file upstream |
|---|---|---|---|---|---|
| 1 | Correggere il ciclo delle ricerche asincrone | `WpfControlsOD/Misc/FilterControlsAndAction.cs:197`, `WpfControlsOD/Misc/FilterControlsAndAction.cs:205` | Errori osservabili, niente risultati superati applicati alla vista | 3–5 giorni; medio | Un helper condiviso e una schermata pilota |
| 2 | Rendere sicuro il livello DB in caso di errore | `DataConnectionBase/DataConnection.cs:650`, `DataConnectionBase/DataConnection.cs:750` | Preservare causa e stack, cleanup affidabile | 2–4 giorni; medio | Pochi metodi centrali; ampia regressione da verificare |
| 3 | Unificare la sincronizzazione delle query annullabili | `OpenDentBusiness/Db/DataConnectionCancelable.cs:89`, `OpenDentBusiness/Db/DataConnectionCancelable.cs:105` | Ridurre corse tra ricerca, completamento e annullamento | 2–3 giorni; medio | Una classe, firme pubbliche conservate |
| 4 | Separare valori e SQL nelle nuove query | `OpenDentBusiness/Data Interface/Patients.cs:6065`, `OpenDentBusiness/Data Interface/Patients.cs:6107` | Contratti meno fragili, query verificabili | 5–8 giorni per infrastruttura e un caso; medio-alto | Overload aggiuntivi e singolo percorso applicativo |
| 5 | Rendere atomico il contratto delle cache | `OpenDentBusiness/Cache/CacheDictAbs.cs:120`, `OpenDentBusiness/Cache/CacheDictAbs.cs:155` | Evitare letture dopo invalidazione e proteggere le copie | 3–5 giorni; medio-alto | Classe base condivisa: diff corto ma raggio ampio |
| 6 | Estrarre un caso d'uso dai grandi event handler | `OpenDental/Forms/FormPatientEdit.cs:2534`, `OpenDental/Forms/FormPatientEdit.cs:2933` | Testabilità e minore dipendenza dai controlli | 5–10 giorni per caso; medio | Nuove classi e delega locale, hook conservati |
| 7 | Ricerca pazienti coerente, responsiva e prevedibile | `WpfControlsOD/Frms/FrmPatientSelect.xaml.cs:445`, `WpfControlsOD/Frms/FrmPatientSelect.xaml.cs:505` | Stesso comportamento tra pulsante e digitazione | 4–7 giorni dopo n. 1; medio | Una finestra WPF esistente |
| 8 | Correggere accessibilità dei controlli condivisi | `WpfControlsOD/UI/Controls/Button.xaml.cs:55`, `WpfControlsOD/UI/Controls/Button.xaml.cs:77` | Uso da tastiera e semantica per tecnologie assistive | 5–10 giorni per pulsante e griglia pilota; medio-alto | Controlli centrali; verificare tutte le schermate coinvolte |
| 9 | Consolidare DPI e layout misto WinForms/WPF | `OpenDental/app.config:67`, `WpfControlsOD/Frame/FormFrame.cs:49` | Leggibilità su monitor diversi | 3–5 giorni per campione e prime correzioni; medio | Interventi puntuali sulle basi esistenti |
| 10 | Introdurre risorse visuali semantiche e un tema pilota | `OpenDental/UI/Button.cs:18`, `WpfControlsOD/UI/Controls/Button.xaml:28` | Coerenza grafica e base concreta per tema scuro | 5–8 giorni per pilota; medio | Risorse nuove e adattamento mirato dei controlli |
| 11 | Distinguere controllo DB riuscito e controllo fallito | `DataConnectionBase/DataConnection.cs:691` | Evitare falsi esiti rassicuranti nella diagnostica | 1–2 giorni; medio | Un metodo e chiamanti selezionati |

## Le tre cose da fare per prime

1. Mettere in sicurezza `FilterControlsAndAction`: fotografare i filtri sul thread UI, osservare gli errori, identificare ogni richiesta e applicare solo il risultato ancora valido. Coprire anche chiusura della finestra e ritorno sotto la soglia minima.
2. Correggere in modo circoscritto rilancio delle eccezioni, reader null e lettura delle preferenze nel livello DB. Prima definire i casi di errore attesi, poi cambiare il codice.
3. Proteggere in modo uniforme il registro delle query annullabili e verificare l'interleaving completamento/annullamento. Questo prepara una ricerca realmente annullabile senza riscrivere il sistema di thread.

Non inizierei dal tema scuro globale: i primi tre interventi sostengono direttamente il successivo miglioramento della ricerca pazienti, mentre il tema richiede prima contratti comuni sui colori e sulla semantica dei controlli.

## Metodo, misure e limiti

Analisi statica indipendente del checkout del 12 novembre 2026. Letti `ISTRUZIONI.md`, `CLAUDE.md` e `BUILD-NOTES.md`; non letti gli elaborati degli altri esecutori né `docs/proposte-codice/claude.md`. Nessuna compilazione, esecuzione dell'app o operazione sul database. Le righe sono riferite a questo checkout, contando da 1.

**Verificato** significa letto nel sorgente o contato; **rischio dedotto** indica una conseguenza plausibile del flusso, non un incidente riprodotto. Tempi, vantaggi prestazionali e scelta del pilota sono stime progettuali. I tempi sono giornate/persona comprensive delle verifiche del singolo intervento, non una promessa per l'intera applicazione; non si sommano automaticamente perché alcuni interventi si sovrappongono.

Misure riproducibili: `rg --files` per gli insiemi e `File.ReadAllLines(...).Length` per le righe, inclusi commenti e righe vuote. Nessuna misura di complessità ciclomatica o latenza è stata eseguita.

| Campione | Righe fisiche |
|---|---:|
| `OpenDental/Main Modules/FormOpenDental.cs:1` | 8.629 |
| `OpenDental/Main Modules/ControlChart.cs:1` | 11.693 |
| `OpenDental/Main Modules/ControlAccount.cs:1` | 4.922 |
| `OpenDental/Main Modules/ControlAppt.cs:1` | 5.169 |
| `OpenDental/Forms/FormPatientEdit.cs:1` | 2.973 |
| `OpenDentBusiness/Data Interface/DatabaseMaintenances.cs:1` | 12.567 |
| `WpfControlsOD/Frms/FrmPatientAddAll.xaml.cs:1` | 3.309 |

In `OpenDental/Forms` risultano **832 file C# esclusi i nomi `*.Designer.cs` e `*.designer.cs`**; non significa 832 finestre effettivamente raggiungibili. In `WpfControlsOD` risultano **195 file XAML**, comprendenti finestre, controlli e risorse: non sono 195 finestre migrate. La dimensione del code-behind WPF sopra mostra che cambiare tecnologia grafica non basta a separare le responsabilità.

## 1. Ricerche asincrone: identità, errori e durata della finestra

**Problema verificato.** `WpfControlsOD/Misc/FilterControlsAndAction.cs:195` annulla il token precedente e lo sostituisce; a riga 197 il token passato a `DoWork` viene letto dal campo nella lambda, mentre quello passato a `Task.Run` viene valutato subito. Un nuovo lancio può quindi far leggere alla lambda il token di una richiesta diversa. Non è stato riprodotto l'interleaving.

A riga 203 `FuncDb()` non riceve token; l'annullamento attuale impedisce il completamento quando rilevato, ma non interrompe quella query. Alle righe 205–207 `ActionComplete` viene chiamata nel `finally` anche se `FuncDb` ha sollevato un'eccezione, con risultato iniziale null. Il Task restituito a riga 197 non viene conservato o atteso. A riga 226 il ritorno sotto `_minChars` non ferma un timer già attivo: digitare abbastanza caratteri e cancellarli prima del tick lascia comunque programmato il lavoro. Inoltre `Control_ChangedImmediate` a riga 240 non controlla `ShouldRefresh`, diversamente dal gestore a riga 215.

**Proposta.** Catturare token e numero progressivo in variabili locali; acquisire sul dispatcher un oggetto con tutti i filtri prima di avviare il lavoro. Osservare il Task e distinguere successo, annullamento ed errore. Applicare il successo soltanto se la richiesta è ancora corrente, ricontrollandolo nel callback sul thread UI. Fermare timer e richieste quando la soglia non è rispettata e alla chiusura; rilasciare token source e sottoscrizioni quando il lavoro che li usa è terminato. Aggiungere un percorso compatibile per passare la richiesta a `FuncDb`, senza cambiare tutti i chiamanti insieme. Non trasformare semplicemente ogni eccezione in tabella vuota.

**Beneficio.** Un risultato vecchio o fallito non può sembrare una ricerca appena completata. **Costo/rischio.** 3–5 giorni, medio: l'helper è condiviso e la semantica di refresh va mantenuta. **Impatto upstream.** Modifica concentrata nell'helper con migrazione iniziale di una sola finestra; mantenere temporaneamente il contratto precedente.

**Accettazione proposta.** Due richieste A/B completate in ordine inverso mostrano B; errore DB lascia un errore visibile senza richiamare il completamento di successo; cancellazione sotto soglia non avvia la query; chiusura durante ricerca non aggiorna una vista chiusa. Verificare anche checkbox durante `ShouldRefresh=false`. Questi test non sono stati eseguiti qui.

## 2. Errori DB, valori null e risorse

**Problema verificato.** In `DataConnectionBase/DataConnection.cs` esistono **cinque `throw ex;`** alle righe 717, 747, 788, 825 e 851. Il rilancio dovrebbe preservare lo stack originario. In `GetList`, `DataConnectionBase/DataConnection.cs:735` assegna il reader dopo l'apertura, ma il `finally` a riga 750 esegue `_dr.Close()` senza verifica null: se l'apertura fallisce su un'istanza nuova, il cleanup può mascherare l'errore iniziale.

Tre metodi statici contigui ripetono creazione di connessione/comando, apertura, `ExecuteScalar().ToString()` e chiusura: `DataConnectionBase/DataConnection.cs:645`, `DataConnectionBase/DataConnection.cs:660`, `DataConnectionBase/DataConnection.cs:672`. Non usano `using` locale e presumono un valore non null. La chiusura sul solo percorso ordinario non costituisce un contratto di rilascio completo.

Non generalizzo questo problema a tutte le query: `OpenDentBusiness/Db/DataCore.cs:16` dispone già `DataConnection` con `using`, e `DataConnectionBase/DataConnection.cs:1338` implementa il cleanup dell'istanza.

**Proposta.** Usare `throw;` nei catch interessati, reader locale e cleanup sicuro, distinguere assenza della preferenza, valore SQL NULL e valore valido. Estrarre un piccolo helper privato per le tre preferenze con risorse disposte e risultato esplicito; una preferenza obbligatoria assente deve produrre un errore diagnostico, non un falso valore normale. Non alterare in questo intervento la politica globale di retry.

**Beneficio.** Diagnosi utile e comportamento deterministico con database non raggiungibile o incompleto. **Costo/rischio.** 2–4 giorni, medio per la centralità delle funzioni. **Impatto upstream.** Correzioni locali e helper privato, nessuna modifica al CRUD generato.

**Accettazione proposta.** Apertura fallita conserva l'eccezione primaria; mapper che fallisce chiude il reader; preferenza assente produce l'esito previsto; chiamate successive non ereditano risorse aperte. Integrare i casi DB nella suite esistente, che ha già `UnitTests/UnitTests/DataConnectionTests.cs:30` sui parametri.

## 3. Registro query e annullamento concorrente

**Problema verificato.** `OpenDentBusiness/Db/DataConnectionCancelable.cs:19` usa un `Dictionary<int,MySqlConnection>` statico. Inserimento e rimozione sono sotto lock alle righe 61 e 105; letture `ContainsKey`/`TryGetValue` alle righe 57, 89 e 139 non lo sono. Questo è un accesso concorrente non uniforme a una collezione mutabile. Il commento a riga 140 riconosce già la corsa tra completamento e annullamento. Alle righe 154 e 159 ricompaiono rilanci nominativi dell'eccezione.

**Proposta.** Acquisire lo stesso lock per ogni accesso al registro e catturare una voce stabile prima di uscire dalla sezione critica. Tenere le operazioni DB fuori dal lock; definire chi possiede e chi rimuove la voce fino alla fine della query. Un `ConcurrentDictionary` può aiutare sulle operazioni singole, ma non risolve da solo sequenze controllo/uso o la durata della connessione. Integrare il percorso di annullamento solo nei casi in cui è semanticamente sicuro.

**Beneficio.** Migliore affidabilità quando si interrompe un report o si chiude una ricerca lenta. **Costo/rischio.** 2–3 giorni, medio. **Impatto upstream.** Una classe, API e guardie Middle Tier conservate.

**Accettazione proposta.** Interleaving controllati fra inserimento, lettura, completamento e annullamento; annullamento ripetuto e query già finita devono essere innocui; il registro deve tornare vuoto anche dopo errore. Non dichiarare il caso risolto solo perché non compare un crash in una prova manuale.

## 4. SQL: spostare la sicurezza al confine di esecuzione

**Problema verificato.** La ricerca pazienti interpola valori come `ptSearchArgs.LName` in `OpenDentBusiness/Data Interface/Patients.cs:1869`. Il costruttore del DTO li passa già a `SOut.String` a riga 6107: **non è una prova di SQL injection**. Il problema di manutenzione è il contratto implicito: gli stessi valori sono campi pubblici mutabili a riga 6065 e c'è un costruttore vuoto a riga 6098, quindi il tipo non garantisce che tutti i valori arrivino dal costruttore che li prepara.

La base offre parametri per le scritture (`OpenDentBusiness/Db/Db.cs:323`, `DataConnectionBase/DataConnection.cs:760`), mentre le letture campionate espongono la sola stringa (`OpenDentBusiness/Db/DataCore.cs:15`, `OpenDentBusiness/Db/DataCore.cs:28`). Anche gli identificatori richiedono un trattamento separato: `DataConnectionBase/DataConnection.cs:687` inserisce `tableName` tra backtick senza validazione locale; non ho verificato se un chiamante possa passarvi input esterno.

**Proposta.** Aggiungere overload parametrizzati lungo il percorso di lettura e provarli inizialmente su una query manuale circoscritta. Per i nuovi contratti trasportare valori applicativi non pre-escapati e parametrizzare al confine DB. Non cambiare il significato di `PtTableSearchParams` a metà migrazione: il doppio escaping sarebbe una regressione. Per gli identificatori usare un insieme ammesso ricavato dallo schema o validazione dedicata; i parametri dei valori non sostituiscono i nomi delle tabelle. Conservare esplicitamente il significato dei wildcard di ricerca e i filtri autorizzativi.

**Beneficio.** Query più semplici da leggere e meno dipendenti dalla disciplina di ogni chiamante. **Costo/rischio.** 5–8 giorni per overload e un caso, medio-alto per escaping, remoting e compatibilità. **Impatto upstream.** Aggiunte compatibili e un solo chiamante iniziale; escludere `Crud/*.cs` dalle modifiche manuali.

**Accettazione proposta.** Apostrofi, backslash, accenti, stringa vuota e wildcard danno risultati equivalenti dove previsto; gli identificatori non ammessi sono respinti; ClientDirect e ClientMT restituiscono gli stessi record. Non sostituire in blocco `POut` con interpolazione.

## 5. Cache: mantenere le protezioni esistenti e chiudere gli intervalli fragili

**Problema verificato.** `OpenDentBusiness/Cache/CacheDictAbs.cs:23` usa già `ReaderWriterLockSlim`; `GetDeepCopy` copia i valori sotto read lock a riga 161, e `Carriers` implementa la copia (`OpenDentBusiness/Data Interface/Carriers.cs:44`). Non serve introdurre un secondo framework di cache.

Resta un intervallo da verificare: `GetContainsKey` chiama `FillDictIfNull` a riga 120 e prende il read lock solo a riga 121; `ClearCache` può azzerare il dizionario sotto write lock a riga 111. Lo stesso schema compare in `GetDeepCopy` a riga 155. Un'invalidazione fra riempimento e lock rende plausibile la successiva dereferenziazione di null. La possibilità che questi percorsi si sovrappongano nell'uso reale non è stata misurata.

**Proposta.** Definire come unica operazione l'ottenimento di uno snapshot valido; verificare sotto lock che sia ancora disponibile e, se necessario, riprovare il riempimento fuori dal lock, senza eseguire query sotto un lock globale. Conservare copie difensive e invalidazioni esistenti. Aggiungere prove deterministiche su riempimento/clear/lettura e sull'indipendenza delle copie prima di introdurre ottimizzazioni.

**Beneficio.** Contratto chiaro anche durante refresh e cambio contesto. **Costo/rischio.** 3–5 giorni, medio-alto perché è una base condivisa. **Impatto upstream.** Diff circoscritto, ma verificare anche implementazioni list e non-PK prima di applicare uno schema comune. Riutilizzare `UnitTests/UnitTests/CacheAbsTests.cs:17`, senza presumere che la suite attuale copra già tutti gli interleaving.

## 6. Manutenibilità: estrarre operazioni, preservare il comportamento

**Problema verificato.** `FormPatientEdit.butSave_Click` va da `OpenDental/Forms/FormPatientEdit.cs:2534` a riga 2948: **415 righe fisiche**. Mescola validazione UI, lettura dei controlli, mutazioni del paziente, chiamate al business, automazioni e plugin. Esiste già una separazione utile: `Patients.ValidatePatientEdit` a riga 2926 e `Patients.SavePatientEdit` a riga 2933. Un'ulteriore fragilità è il rollback nella chiusura: `OpenDental/Forms/FormPatientEdit.cs:2954` cancella il nuovo paziente e annulla altre modifiche se si abbandona la finestra. Non è una prova di perdita di dati; indica però che la finestra gestisce anche un ciclo persistente complesso.

**Proposta.** Estrarre per primo il mapping dei controlli verso un oggetto di input e la validazione pura, poi un caso d'uso che coordini i servizi già presenti e restituisca un risultato tipizzato. Tenere autorizzazioni, audit, hook plugin e loro ordine. Descrivere esplicitamente gli stati bozza/salvataggio/annullamento prima di spostare la logica di chiusura. Non promettere atomicità con una semplice transazione senza verificare i motori delle tabelle coinvolte; per effetti esterni o non transazionali occorrono operazioni idempotenti o compensazioni definite.

**Beneficio.** Testare regole e mapping senza costruire una finestra completa; riutilizzare le stesse regole da WinForms e WPF. **Costo/rischio.** 5–10 giorni per un flusso, medio. **Impatto upstream.** Nuove classi piccole, deleghe localizzate e nessun riordino estetico dell'intero file. I grandi moduli misurati sono candidati successivi, non un invito a dividerli tutti insieme.

**Accettazione proposta.** Stessi risultati per inserimento/modifica/annullamento, stesse autorizzazioni e audit; prove di errore tra due effetti; hook con gli stessi argomenti e nello stesso ordine. Preferire questi casi a test che ripetano semplicemente i setter del codice.

## 7. Un primo miglioramento UI percepibile: ricerca pazienti

**Problema verificato.** Il refresh mentre si digita usa già un helper con soglia e pausa (`WpfControlsOD/Frms/FrmPatientSelect.xaml.cs:91`). Il pulsante Cerca invece chiama direttamente `FillGrid(RefreshFromDb())` a riga 445: quel percorso effettua il lavoro DB nel gestore UI. La raccolta dei filtri è frammentata in numerosi `Dispatcher.Invoke`, per esempio a riga 505; non produce una fotografia unica dei filtri. La chiusura a riga 883 non ferma esplicitamente il filtro. La latenza percepita non è stata misurata.

**Proposta.** Dopo il punto 1, instradare digitazione, Cerca e paginazione nello stesso coordinatore. Raccogliere tutti i criteri una volta sul thread UI, eseguire il servizio in background con contesto DB corretto, pubblicare il risultato valido. Mostrare stato di caricamento, numero di risultati e errore con Riprova; mantenere selezione tramite PatNum. Se restano visibili risultati precedenti, marcarli come precedenti e impedire conferme ambigue durante il cambio di criteri. Mantenere mascheramento dei dati, filtri clinica e permessi; non registrare testo di ricerca o dati paziente nei log tecnici.

**Beneficio.** Un'interfaccia più moderna nel comportamento quotidiano, senza sostituire agenda o cartella clinica. **Costo/rischio.** 4–7 giorni oltre all'helper, medio. **Impatto upstream.** Una finestra esistente, servizio aggiunto e comportamento precedente ripristinabile con un'opzione locale del pilota.

**Accettazione proposta.** Misurare prima/dopo tempo fino al feedback e al risultato su dataset e latenza concordati; UI navigabile durante il caricamento, selezione stabile e nessun risultato superato applicato. Non propongo percentuali di accelerazione senza baseline.

## 8. Accessibilità prima della sola cosmetica

**Problema verificato.** Il pulsante WPF è un `UserControl`, non un Button standard (`WpfControlsOD/UI/Controls/Button.xaml.cs:55`), ed è impostato `Focusable=false` a riga 77. Lo stesso file documenta la gestione dei tasti a livello finestra a riga 67. La ricerca testuale di `OnCreateAutomationPeer`, `AutomationProperties`, `ButtonAutomationPeer`, `IInvokeProvider` nei C# e XAML di `WpfControlsOD` non ha restituito corrispondenze. La griglia WinForms è disegnata a mano (`OpenDentBusiness/UI/GridOD.cs:57`, `OpenDentBusiness/UI/GridOD.cs:1359`). Questi fatti indicano controlli da ispezionare: non dimostrano da soli che tutti gli screen reader falliscano.

**Proposta.** Sul pulsante condiviso introdurre semantica di invocazione, nome, stato abilitato, focus visibile e navigazione coerente; scegliere tra un controllo standard con template o un peer esplicito dopo aver verificato le API custom usate. Nella griglia pilota esporre riga, colonna, selezione e azioni tramite gli oggetti di accessibilità adatti, oppure utilizzare una griglia standard per le sole schermate nuove semplici. Errori collegati ai campi e avvisi con testo oltre al colore.

**Beneficio.** Uso da tastiera più affidabile, automazione UI più stabile e accesso assistito. **Costo/rischio.** 5–10 giorni per due controlli pilota, medio-alto: cambiare il focus può alterare Invio/Esc e gli access key. **Impatto upstream.** Correzione nelle basi anziché centinaia di designer; attivazione controllata dove necessaria.

**Accettazione proposta.** Percorso intero senza mouse, ordine Tab e focus visibile, Invio/Esc e access key conservati; ispezione dell'albero UI Automation e prova con lettore di schermo. Il contrasto e i nomi effettivamente annunciati richiedono verifica dal vivo, non sono stati certificati qui.

## 9. DPI e layout: proseguire il lavoro già presente

**Stato verificato.** `OpenDental/app.config:67` imposta `PerMonitorV2`. `OpenDental/Main Modules/ProgramEntry.cs:80` verifica il supporto e a riga 84 gestisce `NoDpi.txt`. `WpfControlsOD/Frame/Dpi.cs:58` prevede un fallback che lascia scalare una bitmap a Windows; a riga 197 descrive anche un'alternativa non finita. Il contenitore WinForms `WpfControlsOD/Frame/FormFrame.cs:23` ospita WPF tramite ElementHost a riga 49. Clipping e sfocature non sono stati verificati a runtime: il programma non è stato avviato.

**Proposta.** Usare un campione di dialogo semplice, ricerca, agenda e chart per verificare 100/125/150/200%, spostamento tra monitor con scale diverse e uso RDP. Correggere nei layout manager e nei controlli comuni i difetti effettivamente rilevati; poi adottare dimensioni minime, contenitori adattabili e spazio per traduzioni nelle nuove schermate. Conservare il fallback finché i controlli interessati non sono verificati; non abilitare una seconda strategia di scaling sovrapposta.

**Beneficio.** Testo leggibile e controlli utilizzabili sulle postazioni moderne. **Costo/rischio.** 3–5 giorni per campione e correzioni iniziali, medio; estensione da stimare dopo. **Impatto upstream.** Patch nelle basi DPI esistenti e nei singoli layout difettosi. **Accettazione proposta.** Nessun comando irraggiungibile o testo essenziale tagliato, hit testing e popup corretti dopo cambio monitor; verificare separatamente stampa e firme.

## 10. Aspetto moderno e tema scuro tramite risorse condivise

**Problema verificato.** Il bottone WinForms contiene numerosi colori statici, per esempio `OpenDental/UI/Button.cs:18` e `OpenDental/UI/Button.cs:29`; quello WPF incorpora colori nel markup (`WpfControlsOD/UI/Controls/Button.xaml:28`, `WpfControlsOD/UI/Controls/Button.xaml:32`). Esiste già `ColorOD`, ma `WpfControlsOD/UI/ColorOD.cs:13` dichiara che l'obiettivo di quel codice non sono i temi; i campi a riga 36 sono colori globali statici. La cartella Themes da sola non dimostra che un tema applicativo sia disponibile.

**Proposta.** Aggiungere un vocabolario limitato di ruoli: superficie, testo, bordo, focus, selezione, errore, avviso, disabilitato. Fornire adattatori WinForms e risorse dinamiche WPF sullo stesso insieme di ruoli. Prima mantenere l'aspetto chiaro equivalente, poi produrre un tema scuro opzionale nella ricerca pilota con spaziatura e tipografia coerenti. Non invertire automaticamente i colori clinici, le immagini, il tooth chart o i documenti stampati: i colori di dominio devono mantenere il proprio significato.

**Beneficio.** Miglioramenti visuali coerenti senza modificare ogni schermata a mano. **Costo/rischio.** 5–8 giorni per pilota, medio; il tema scuro globale resta un progetto distinto, non quantificato da questa analisi. **Impatto upstream.** Risorse aggiuntive e pochi controlli adattati; vietata una sostituzione massiva dei valori RGB. **Accettazione proposta.** Confronto visivo chiaro prima/dopo, stati hover/focus/disabilitato leggibili, alto contrasto da verificare e colori clinici invariati nei casi concordati.

## Percorsi tecnologici: scelta proposta e alternative

La base per proseguire WPF esiste già: `WpfControlsOD/Frame/UIManager.cs:84` crea ElementHost; `WpfControlsOD/Frms/FrmPatientSelect.xaml.cs:22` è una finestra concreta già migrata. Esiste inoltre il diverso modello Window in `OpenDentalWpf/Dashboard/WinDashboard.xaml:1`. Eviterei di aggiungere un terzo modo di costruire finestre senza un'esigenza misurata.

| Percorso | Vantaggio progettuale | Costo o limite | Uso proposto |
|---|---|---|---|
| Consolidare WinForms custom | Minore superficie modificata, mantiene competenze e controlli clinici | Layout adattabile, temi e accessibilità richiedono interventi espliciti | Agenda e chart inizialmente conservati; migliorare controlli condivisi |
| Continuare WPF nell'host esistente | Riusa integrazione presente e permette risorse/template | Confini di focus e DPI misti; il code-behind può restare enorme | Scelta preferita per pilota ricerca e nuovi dialoghi circoscritti |
| WPF Window separate | Isolamento della singola finestra | Proprietario, modalità, lifecycle e comportamento diversi dall'host già usato | Solo dove il modello è già necessario e verificato, non secondo standard generale |
| WebView2 per un pannello isolato | Possibilità di layout web ricchi su una superficie delimitata | Nuovo confine di sicurezza e messaggistica, contesto paziente e tastiera da progettare | Eventuale prova su pannello informativo in sola lettura; nessuna migrazione generale |

L'ultima riga è un'alternativa architetturale, non una verifica di compatibilità: non sono stati verificati qui SDK, runtime installato o comportamento offline di WebView2. Prima di un eventuale pilota andrebbero verificati con documentazione ufficiale e una prova locale. In ogni caso le operazioni di business devono restare dietro servizi applicativi autorizzati: una pagina non dovrebbe eseguire SQL né ricevere credenziali DB. Ogni percorso di UI deve mantenere guardie Middle Tier e dati serializzabili dove richiesti.

## Come consegnare incrementi verificabili

Primo incremento: punti 1–3 con casi di errore e concorrenza riproducibili. Secondo: ricerca pazienti con stesso servizio, risultati ordinati per richiesta e feedback utente, poi controlli accessibili e risorse visuali del pilota. Terzo: estendere solo le soluzioni che hanno superato le prove e avviare un'estrazione di caso d'uso dal salvataggio paziente.

Per i nuovi lavori brevi sostituire l'interruzione forzata con annullamento cooperativo quando possibile: `CodeBase/Utilities/ODThread.cs:270` abortisce il thread se Join va in timeout, e `CodeBase/Utilities/ODThread.cs:231` gestisce esplicitamente quel caso. È evidenza del meccanismo esistente, non un motivo per rimuoverlo globalmente: migrare un worker per volta con timeout, rilascio delle risorse e contesto DB espliciti, incluso nelle stime dei punti 1 e 7.

## 11. Diagnostica con esito esplicito

La robustezza della diagnostica merita inoltre un controllo mirato: `DataConnectionBase/DataConnection.cs:691` trasforma qualsiasi eccezione del controllo tabella in `false` tramite `DoNothing`. Distinguere in un nuovo esito interno “nessuna corruzione rilevata” da “controllo non eseguito”, conservando il wrapper booleano per compatibilità e decidendo nei chiamanti come presentare l'incertezza. Stima aggiuntiva 1–2 giorni, rischio medio per il significato del risultato, impatto in un metodo e chiamanti selezionati. Il beneficio atteso è evitare esiti falsamente rassicuranti e rendere distinguibile un guasto di connessione. La condizione di accettazione è che un server irraggiungibile non venga presentato come tabella verificata sana; la presentazione attuale non è stata accertata.

Queste sono proposte di implementazione, non modifiche già apportate. I criteri di accettazione descrivono verifiche future; in questo incarico sono stati controllati soltanto sorgenti, numeri e riferimenti. Build, CI, dipendenze e riscrittura completa restano fuori perimetro.
