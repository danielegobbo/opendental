# Pilota Agenda

Riferimento pubblico: Open Dental 24.3.63.0, commit `d804c19546233593d8a66af0591ed118a9e2c794`. La demo implementa un flusso web in JavaScript. Le prove usano prenotazioni sintetiche e SQLite integrato in Node.js.

## Demo web locale

**Piani da prenotare (B03).** Il pulsante nella barra dell’Agenda elenca dal più vecchio i piani accettati con almeno una voce residua e senza una visita aperta collegata. Esclude i pazienti archiviati o deceduti. Il residuo somma quantità per prezzo delle voci ancora da eseguire, gli importi sono in centesimi e l’anzianità usa le date locali dello studio. L’operatore viene dalla voce collegata in Cartella ancora da eseguire assegnata più di recente, oppure dalla visita collegata più recente con operatore. **Prenota** apre la nuova visita con il piano inserito. **Contatta** seleziona il paziente e apre la registrazione in Richiami quando consentita.

API `GET /api/agenda/planned?minDays=…&providerId=…`, con `agenda:read` e `treatment:read`. I filtri sono facoltativi. La risposta contiene `plans` con `id`, `patientId`, `patientName`, `title`, `acceptedAt`, `acceptedDate`, `remainingCents`, `daysSinceAcceptance`, `providerId` e `lastContactAt`. Lo storico considera i contatti effettivi registrati in Richiami.

**Richiamo del nucleo (B10).** Da **Prenota** in Richiami, **Prenota per il nucleo** compare quando almeno un altro membro attivo ha un richiamo pendente scaduto o in scadenza entro 30 giorni. Per ciascun altro membro vale il primo richiamo utile per scadenza. La durata è quella registrata nel richiamo (30 minuti per impostazione predefinita). Si scelgono giorno, ora minima e poltrone attive. L’Agenda propone visite consecutive nello stesso giorno e salva in blocco dopo conferma. La prenotazione singola e quella del nucleo collegano ciascuna visita al rispettivo richiamo e una visita aperta impedisce di prenotare di nuovo lo stesso richiamo.

API `GET /api/agenda/household-recall?patientId=…&recallId=…` per leggere i candidati (`agenda:read` e `recalls:read`). Con `date` nel fuso dello studio, `patientId` e `operatoryId` ripetuti e `notBefore` facoltativo in minuti UTC, la stessa rotta propone `slots`. `POST /api/agenda/household-recall` richiede `agenda:write`, `agenda:create` e `recalls:read`, accetta `patientIds` in ordine di visita, `date`, `operatoryIds`, `notBefore` facoltativo, `recallId` facoltativo per scegliere il richiamo del primo paziente e `expectedSlots` facoltativo con la proposta da confermare. Restituisce 201 con `appointments` o 409 se la sequenza richiesta non è più disponibile. Ogni prenotazione è atomica. Il salvataggio singolo usa `POST /api/agenda` con `recallId` e `recallVersion`.

La demo collega l’Anagrafica all’Agenda. Registra o cerca un paziente per nome, cognome o telefono, poi seleziona la scheda. Crea un appuntamento cliccando una fascia della griglia, usando il pulsante della poltrona o scegliendo orario e poltrona da Nuovo appuntamento. La visita compare sia nell’agenda giornaliera sia nella scheda paziente. Nella scheda paziente gli **avvisi** (informazione, attenzione, medico) restano in evidenza finché non vengono archiviati, fino a 10 attivi per paziente. La ricerca accetta anche la data di nascita (`GG/MM/AAAA` o `AAAA-MM-GG`); la scheda registra la **fonte di invio** e, con il permesso di lettura della contabilità, mostra il **saldo** che apre Contabilità. Si registrano anche la **data del decesso** (filtro **Deceduti**; i deceduti escono dai pazienti attivi e dalla campagna dei richiami) e i **consensi** a SMS, e-mail e comunicazioni promozionali (dato, negato o non indicato). Puoi poi spostarla, disdirla o eliminarla dall’Agenda. Giorni e orari dell’agenda seguono il fuso dello studio (predefinito `Europe/Rome`); il database conserva gli istanti in UTC. Usare soltanto dati fittizi.

L’archivio aggiunge automaticamente il collegamento al paziente al primo avvio. Gli appuntamenti delle versioni precedenti conservano il nome inserito e rimangono modificabili nella loro agenda. Il collegamento alla scheda richiede un identificativo paziente e gli omonimi restano separati.

Dalla radice del repository, con Node.js 24:

```sh
node web/modules/agenda/server.mjs
```

Aprire [127.0.0.1:3080](http://127.0.0.1:3080). Il server ascolta sulla sola interfaccia locale. Per impostazione predefinita salva il database SQLite in `~/.opendental-web-demo/agenda.sqlite`. Le variabili `AGENDA_DB` e `AGENDA_PORT` impostano rispettivamente percorso e porta. Il valore `:memory:` crea una demo che riparte vuota.

Il selettore **Lingua** è disponibile nell’Agenda e nella pagina di accesso. Scegli **Português (Angola)** o **Português (Portugal)**, oppure apri l’indirizzo della demo con `?lang=pt_AO` o `?lang=pt_PT`. La scelta viene salvata nel browser. In assenza di una scelta viene usata una lingua supportata fra le preferenze del browser, con l’italiano come ripiego. Giorni e orari di agenda, report e date «oggi» seguono il fuso dello studio, l’audit resta in UTC e gli importi sono in EUR.

Il progetto ha moduli distinti per regole di collocamento, mappa dei permessi, archivio, API e interfaccia. Per il pilota l’interfaccia usa i componenti nativi del browser e JavaScript senza dipendenze esterne. La modalità OIDC usa openid-client sul server. In SQLite il controllo di sovrapposizione e la scrittura avvengono nella stessa transazione. Una versione per appuntamento permette di rifiutare aggiornamenti basati su dati obsoleti.

Per il container locale e il profilo HTTPS, consulta [OpenDental Web su Docker Desktop](../../README.Docker.md).

La demo parte con tre poltrone fittizie (configurabili in **Tabelle → Poltrone**), appuntamenti di durata da 5 a 540 minuti e disdette con elenco da riprogrammare. Il database storico MariaDB, i ruoli effettivi, la ricerca per operatore e le notifiche automatiche richiedono altre tappe prima dell’uso clinico.

In **Agenda → Lista conferme**, filtra gli appuntamenti in programma per intervallo, poltrona e stato. La reception può registrare gli stati configurati in **Tabelle → Definizioni** (all’inizio **Da confermare**, **Confermato** e **Nessuna risposta**). Lo storico mostra chi ha registrato ogni cambio e a che ora. Se cambia la data o l’orario, lo stato torna **Da confermare**.

In **Agenda → Conflitti**, scegli il periodo e consulta le visite aperte raggruppate per giorno. **Apri** passa alla griglia del giorno, azzera i filtri e mette a fuoco la visita. L’elenco segnala sovrapposizioni sulla stessa poltrona, poltrone disattivate o mancanti, visite fuori apertura, blocchi non prenotabili o riservati ad altri tipi e slot di lavoro fuori dal turno dell’operatore o dell’igienista quando sono definiti turni per quella persona nel giorno. I blocchi delle persone e la copertura dei turni considerano gli slot `X` del pattern. I normali controlli sui salvataggi restano attivi.

**Regole di prenotazione (F02).** In **Tabelle → Regole di prenotazione** si impostano il nome, il codice iniziale, il codice finale facoltativo e **Blocca la doppia prenotazione**. Gli estremi sono inclusi e i codici sono confrontati alfabeticamente in maiuscolo. Lascia vuoto il codice finale per applicare la regola al solo codice iniziale. Una regola attiva con blocco rifiuta prenotazione, spostamento o collegamento del piano con HTTP 409 e il nome della regola se due visite aperte condividono un operatore o un igienista, si sovrappongono e hanno entrambe almeno una voce da eseguire nell’intervallo della stessa regola. Il controllo usa l’intero intervallo delle visite e si applica anche su poltrone diverse. `GET /api/tables/appointment-rules` restituisce `appointmentRules` con `tables:read`. `PUT` richiede `tables:write` e accetta `name`, `startCode`, `endCode` facoltativo, `blockDoubleBooking` e `active` (predefinito `true`). Per aggiornare o disattivare una regola invia anche `id` e `version`. Le modifiche sono registrate nell’audit.

**Avvisi assicurativi (F03).** Il dialogo **Prestazioni appuntamento** mostra gli avvisi delle coperture valide il giorno della visita. Per ogni codice da eseguire segnala l’età fuori dai limiti e il superamento della quantità annua prevista dal piano assicurativo. La quantità somma le prestazioni eseguite e non annullate in Cartella e le voci ancora da eseguire dei piani collegati alle visite aperte, inclusa quella corrente, nell’anno solare del fuso dello studio. Con `insurance:read`, `GET` e `POST /api/agenda/{id}/treatment` e la prenotazione `POST /api/agenda` con `planId` restituiscono `insuranceWarnings` con `code`, `reason` e `insurer`. Il collegamento e la prenotazione possono riuscire anche in presenza di avvisi.

`GET /api/agenda/conflicts?from=AAAA-MM-GG&to=AAAA-MM-GG` richiede `agenda:read`. Le date sono inclusive nel fuso dello studio, con un massimo di 92 giorni. Il periodo predefinito va da oggi a oggi più 30 giorni. La risposta contiene `from`, `to`, `timeZone` e `appointments` con identificativo, nome del paziente, poltrona, operatore se assegnato, inizio in minuti UTC, durata in minuti e codici `reasons` (`overlap`, `inactive-chair`, `outside-shift`, `blocked`, `closed`). I salvataggi riusciti di turni, blocchi, tipi di blocco, poltrone e impostazioni dello studio restituiscono anche `conflicts`, il numero di visite in conflitto da oggi ai successivi 29 giorni. Se il conteggio è maggiore di zero compare nella conferma. Chi può leggere l’Agenda può aprire l’elenco direttamente dall’avviso.

**Storico** nelle azioni di ogni appuntamento, e nel dialogo di modifica, elenca creazione, modifiche e conferme con autore, data e valori prima e dopo di orario, poltrona, operatore, durata, stato, nota, tipo e conferma. Lo vede chi può leggere l’agenda. La riga dello storico è scritta nella stessa transazione della modifica; per gli appuntamenti esistenti parte dall’aggiornamento a questa versione.

Ogni appuntamento accetta una **nota** fino a 500 caratteri, visibile nella scheda della griglia e modificabile spostando la visita. La **scheda dell’appuntamento** indica anche **Igienista** e **Assistente**, **Visita di igiene**, **Nuovo paziente**, un **Colore proprio** che prevale su quello del tipo, l’**Arrivo richiesto** (fino a 12 ore prima dell’inizio, segue gli spostamenti fatti senza indicarlo) e **Orario bloccato**: finché non si toglie, la visita non cambia orario né durata, mentre poltrona e note restano modificabili. L’igienista è impegnato negli slot dell’operatore: blocchi e sovrapposizioni valgono anche per lui, il turno no. In griglia la scheda prende il colore proprio, o quello del tipo, o in mancanza quello dell’operatore (**Tabelle › Operatori**), su tutto il blocco; una barra sul bordo sinistro indica sempre il colore dell’operatore, come nel desktop, anche in settimana e nella stampa. La scheda mostra le sigle NP, IG e 🔒; i dettagli sono nel fumetto, che si apre accanto alla scheda, e nello storico. Con la scrittura sull’Agenda una visita prenotata si **trascina** su un’altra ora o poltrona e si **ridimensiona** dal bordo inferiore, a passi di 5 minuti con l’anteprima della nuova posizione; i tempi dell’assistente all’inizio e alla fine restano invariati. Da tastiera, con la scheda selezionata, le frecce spostano di 5 minuti o di una poltrona, Maiusc+frecce su e giù cambiano la durata, Invio conferma ed Esc annulla. Il salvataggio è quello del dialogo, con la versione letta: se la visita si sovrappone a un’altra, ha l’orario bloccato o esce dal turno, il server la rifiuta e la scheda torna dov’era con il messaggio. La vista settimanale resta in sola lettura. La vista **Mese**, anch’essa in sola lettura, mostra una casella per giorno con, per ogni poltrona, le visite non annullate, completate comprese, e il tempo libero nell’orario di apertura: lo occupano queste visite e i blocchi non prenotabili della poltrona. Le poltrone senza visite mostrano solo il tempo libero, quelle piene sono in rosso, i giorni chiusi sono in grigio con le eventuali visite già prenotate. Vale il filtro della poltrona; operatore, stato, viste salvate e stampa si usano nelle viste del giorno. Le frecce passano al mese precedente o successivo, il numero del giorno apre la griglia di quel giorno. API: `GET /api/agenda/month?date=…`. Il **pinboard** raccoglie gli appuntamenti da posare, come nel desktop: **Copia nel pinboard**, dal menu della scheda, prepara una nuova visita con la stessa struttura (paziente, tipo se ancora attivo, durata e tempi dell’assistente, nota, operatore, igienista, assistente, igiene, nuovo paziente, colore e anticipo dell’arrivo richiesto; l’orario bloccato no). In **Da riprogrammare**, **Nel pinboard** porta lì la visita disdetta. Ogni voce si posa trascinandola su poltrona e ora della griglia oppure con **Posa…** (poltrona, data, ora); la copia segue le regole di una nuova prenotazione, la disdetta viene riprogrammata. Il piano di cura passa alla copia solo se non è già collegato a un’altra visita aperta, altrimenti resta all’originale e il messaggio lo indica. Il pinboard è temporaneo e personale: resta nella scheda del browser, separato per utente, fino a 20 voci, e si svuota chiudendola. L’API accetta `POST /api/agenda` con `copyOf`, `operatoryId` e `startMinute` e risponde con `planLinked` e `planSkipped`. Il filtro dell’operatore comprende le visite in cui la persona è igienista o assistente; il filtro **Stato** offre anche **Visite di igiene** e **Nuovi pazienti**, salvabili nelle viste. In sala d’attesa, dopo **In poltrona**, **Registra uscita** porta lo stato a **Uscito** (filtro dell’agenda incluso); **Riporta in poltrona** annulla l’uscita.

La griglia del giorno segna anche i **posti liberi** di ogni poltrona visibile: fasce di almeno 30 minuti dentro l’orario di apertura dello studio, con fondo leggero ed etichetta «Libero · N min». Sono libere le fasce senza visite non annullate (anche completate) e senza blocchi non prenotabili della poltrona, con le stesse regole della vista Mese. L’interruttore **Mostra posti liberi** nella barra dei filtri le nasconde e ricorda la scelta nel browser per utente (`localStorage`); di serie sono visibili. Un clic su una fascia libera apre la prenotazione all’inizio della fascia con la stessa callback degli slot vuoti (`onSlot`), solo se l’utente può creare appuntamenti. Le fasce restano sotto schede e blocchi e non intercettano il trascinamento delle visite. La logica condivisa è in `public/agenda-free.mjs`, usata dalla vista Mese sul server e dalla griglia nel browser: `chairDaySummary({ date, timeZone, operatoryId, appointments, windows, openingHours, minimumFreeMinutes })` restituisce `open`, `appointments`, `freeMinutes` e `freeRanges` (intervalli `[inizio, fine)` in minuti UTC); `freeIntervals` e `coveredMinutes` calcolano le fasce libere e i minuti occupati sugli stessi intervalli.

**Contatta e chiamata rapida.** Dal menu di una visita prenotata con paziente, **Contatta** apre il dialogo di contatto come nel desktop: il numero dell’anagrafica si compone con un collegamento `tel:` (softphone o telefono collegato) e, con la scrittura sull’Agenda, **Registra chiamata** salva esito (raggiunto, nessuna risposta, messaggio lasciato, altro) e nota nello storico dei contatti del paziente, lo stesso di Richiami. Con il permesso di inviare messaggi e un gateway SMS, **Invia SMS** mette in coda un testo libero (proposto con data e ora della visita) e **Invia SMS di conferma** un messaggio che chiede di rispondere «C»: la risposta conferma la visita come per i promemoria. Valgono consenso agli SMS, decesso, archiviazione e numero internazionale, e il dialogo spiega perché l’SMS non è disponibile. Gli ultimi 10 contatti (chiamate e messaggi) sono nel dialogo. Con un paziente selezionato che ha un telefono, accanto a **Nuovo appuntamento** compare **Chiama …** (chiamata rapida). Nel dialogo di una visita prenotata, il pannello **Comunicazioni del paziente** elenca gli ultimi contatti (chiamate registrate, contatti dei Richiami e messaggi) e apre **Contatta**. Nella scheda paziente ogni appuntamento ha il menu **Azioni** con le stesse azioni della griglia (conferma, contatto, prestazioni, modifica, annullamento, promemoria, lista d’attesa, pinboard, stampe, storico, eliminazione) secondo i permessi; le azioni di arrivo restano alla sala d’attesa. API: `GET` e `POST /api/agenda/{id}/contact` con `action` `call` (`outcome`, `note`), `sms` (`text`) o `confirmation`.

**Elenco attività.** Con il permesso **Attività** (dato a Reception e Clinico), il pulsante **Attività** della barra mostra quante attività sono da fare (bordo evidenziato se ce ne sono di scadute o in scadenza oggi) e apre l’elenco: titolo, paziente, visita collegata, scadenza, autore, filtro Da fare, Fatte o Tutte, **Segna come fatta** e **Riapri** con controllo di versione, **Apri il giorno** della visita. Dal menu di una visita con paziente, **Invia all’elenco attività** crea un’attività collegata alla visita e al paziente (titolo proposto, descrizione, scadenza oggi) e **Attività collegate** elenca quelle della visita, anche dopo il completamento. Eliminando la visita l’attività resta, senza collegamento. API: `GET /api/tasks?status=open|done|all&appointmentId=&patientId=`, `POST /api/tasks`, `PATCH /api/tasks/{id}` (`version`, `status`, `title`, `description`, `dueDate`).

**Produzione del giorno.** Con la lettura dei Report, nelle viste del giorno (griglia ed elenco) il riquadro **Produzione del giorno** riporta, come nel modulo Appuntamenti del desktop, la produzione **programmata** (voci da eseguire dei piani collegati alle visite aperte del giorno), quella **eseguita** (prestazioni eseguite in Cartella con la data del giorno, al prezzo registrato; quelle annullate no) e l’**obiettivo**, cioè l’obiettivo orario dell’operatore moltiplicato per le ore di turno del giorno (turni sovrapposti contati una volta), con la percentuale raggiunta e una barra di avanzamento. Visite e prestazioni senza operatore sono in una riga a parte; il filtro dell’operatore limita righe e totali. La settimana e il mese non lo mostrano. API: `GET /api/agenda/production?date=…` (permesso `reports:read`).

**Casi di laboratorio.** Se l’utente può consultare la Cartella clinica (`clinical:read`), la scheda dell’appuntamento in griglia, la vista settimanale e la stampa del giorno mostrano la sigla **LAB** quando c’è un caso di laboratorio collegato alla visita. L’API `GET /api/agenda?date=…&include=lab` (anche con `days=7`) aggiunge a ogni appuntamento il campo `lab: { status, dueDate, lab, work }` del caso collegato più recente non annullato; senza caso o senza il permesso il campo non c’è. La sigla diventa **LAB in ritardo** quando la consegna prevista è successiva al giorno della visita oppure quando la visita è oggi o passata e il caso non è ancora ricevuto (stati diversi da `received` e `completed`). Il fumetto della scheda riporta laboratorio, lavorazione, stato con le etichette di Cartella clinica e data di consegna prevista.

**Stampe.** **Stampa agenda** prepara il foglio del giorno scelto con le poltrone selezionate (all’inizio quelle del filtro), la fascia oraria (all’inizio l’orario di apertura) e, a scelta, la nota dell’appuntamento e il telefono del paziente (solo con la consultazione delle anagrafiche). Il foglio usa le corsie della griglia, segue i filtri di operatore e stato, mostra i blocchi e non riporta le visite annullate; si stampa su A4 orizzontale. Dal menu della scheda di una visita prenotata, **Foglio di percorso** stampa poltrona, tipo, operatori, nota, data di nascita e telefono, avvisi e allergie, prestazioni del piano collegato, saldo e prossimo richiamo: ogni sezione compare solo con il permesso del modulo da cui viene (anagrafiche, cartella clinica, prestazioni della visita, contabilità, richiami). **Etichetta paziente** ed **Etichetta del nucleo** stampano nome e indirizzo del paziente o del garante del nucleo su un’etichetta di 89 × 36 mm; senza indirizzo in anagrafica compare un messaggio. Le stampe si aprono nella pagina stessa con la finestra di stampa del browser. Le cartoline di richiamo statunitensi non sono previste. API: `GET /api/agenda/{id}/route-sheet` e `GET /api/agenda?date=…&include=phones` (con `include=lab` per l’indicatore dei casi di laboratorio).

## Cartella clinica

Seleziona un paziente e apri **Cartella clinica**. Puoi salvare l’anamnesi e le allergie, aggiungere note, registrare lo stato di un dente e inserire una prestazione eseguita a scopo dimostrativo. L’odontogramma distingue dentizione permanente e decidua con numerazione FDI. La prestazione accetta le superfici `M`, `O`, `D`, `B`, `L`, `V` e `P`, senza ripetizioni e solo con un dente indicato. La scelta delle prestazioni legge le voci attive del catalogo di **Tabelle**.

L’odontogramma è grafico: ogni dente mostra cinque facce (mesiale verso la linea mediana, vestibolare verso l’esterno dell’arcata; V vale come B e P come L). Le superfici trattate sono in blu, le prestazioni ancora da eseguire dei piani non rifiutati hanno il bordo rosso, i problemi aperti un punto arancione e i denti assenti una croce. Selezionando un dente compare la **storia del dente**: cambi di stato registrati, prestazioni e problemi collegati, dal più recente.

Ogni prestazione inserita in Cartella ha uno **stato** (eseguita nello studio, esistente, eseguita altrove: le ultime due non si addebitano e non entrano nei report di produzione; da eseguire, riferita ad altro studio, condizione) e un **operatore** facoltativo. Una prestazione **da eseguire** si collega alla voce aperta di un piano di cura con stessa prestazione, dente e superfici; **Segna come eseguita** la completa una sola volta, con una data non anteriore alla pianificazione, e la rende addebitabile. Il filtro **Mostra** limita il registro a uno stato e il riquadro delle voci dei piani elenca quelle da riportare in Cartella; completando una visita le prestazioni prendono l’operatore dell’appuntamento. Ogni salvataggio dell’anamnesi resta nello **storico dell’anamnesi** con versione, autore e data.

**Problemi e diagnosi** elenca i problemi clinici del paziente con dente FDI facoltativo, data di insorgenza e nota; un problema si segna come risolto e si riattiva con controllo di versione.

**Parodontologia** registra profondità di sondaggio, recessione e sanguinamento su 6 siti per i 32 denti permanenti, più mobilità e forcazione. Le celle con almeno 4 mm o 6 mm sono evidenziate. Ogni esame riporta media, siti oltre soglia, percentuale di sanguinamento e il confronto con l’esame precedente. **Farmaci in uso** elenca le terapie del paziente con dosaggio, data di inizio e nota, fino a 50 attive; un farmaco si sospende con data e motivo e si riprende con controllo di versione. **Prescrizioni** propone i farmaci attivi di **Tabelle → Farmaci** e i modelli di prescrizione, con posologia, quantità e note predefinite. Il controllo delle allergie considera anche il principio attivo e le parole chiave del farmaco. Una corrispondenza richiede conferma esplicita. La prescrizione si stampa e si annulla solo con motivazione.

In **Tabelle → Farmaci**, un amministratore configura nome, principio attivo, forma, dosaggio, valori predefiniti e parole chiave. La disattivazione rimuove il farmaco dalle nuove proposte. Il CSV UTF-8 è scaricabile e si importa con anteprima (fino a 250 righe e 120 kB per file). Il nome abbina i farmaci esistenti, le colonne omesse conservano i valori e l’applicazione è atomica con controllo delle versioni. Il CSV esportato protegge le celle che iniziano come formule. Le voci dimostrative iniziali vengono conservate all’aggiornamento e l’amministratore può modificarle o disattivarle.

La cartella è legata all’identificativo paziente. SQLite salva anamnesi, note, stati dentali, prestazioni, esami parodontali, problemi clinici e prescrizioni in tabelle dedicate. I salvataggi rifiutano versioni superate. La demo usa dati fittizi e non produce ricette valide.

Riferimento funzionale: [Chart Module 24.3](https://www.opendental.com/manual243/chart.html).

## Piani di cura e contabilità

Seleziona un paziente e apri **Piani di cura**. Un piano proposto contiene prestazioni dimostrative, priorità, quantità, prezzo unitario in EUR, dente facoltativo e fase da 1 a 5. Il totale è calcolato in centesimi. Un piano proposto si accetta o si rifiuta con motivazione; entrambe le scelte richiedono la versione corrente. Le voci eseguite in Agenda mostrano l’avanzamento del piano. **Stampa preventivo** produce un preventivo per fasi con subtotali e spazio per la firma.

In **Contabilità** puoi registrare addebiti, incassi fittizi con metodo di pagamento e numero di ricevuta progressivo per anno, rettifiche a credito e rimborsi con motivazione. **Storna** crea il movimento opposto collegato all’originale; un movimento si storna una sola volta e lo storno non si storna. **Estratto conto** stampa saldo iniziale, movimenti con saldo progressivo e saldo finale del periodo. **Piani di rateizzazione** suddivide un importo in 2–60 rate mensili; gli incassi del paziente registrati dalla creazione del piano, al netto di rimborsi e storni ed esclusi i pagamenti delle pratiche assicurative, coprono le rate in ordine e le rate scadute sono evidenziate. Un paziente ha un solo piano attivo alla volta. **Fatture** raccoglie gli addebiti non ancora fatturati in una fattura dimostrativa con numero progressivo per anno (`F-AAAA-00001`) e data né futura né anteriore all’ultima fattura dell’anno, intestatario e codice fiscale facoltativo (un intestatario diverso dal paziente usa l’indirizzo indicato nella fattura, mai quello del paziente); un addebito compare in una sola fattura valida e l’annullamento motivato lo rende di nuovo fatturabile e assegna il numero della nota di credito (`NC-AAAA-00001`). **FatturaPA XML** scarica la fattura nel formato FPR12 verso privati (TD01, natura N4 con riferimento all’art. 10 n. 18 DPR 633/72, bollo virtuale oltre 77,47 €); per una fattura annullata si scarica la nota di credito TD04 collegata. Servono codice fiscale, indirizzo, CAP e comune del destinatario. I dati dello studio si impostano con `OPENDENTAL_STUDIO_PIVA`, `OPENDENTAL_STUDIO_CF`, `OPENDENTAL_STUDIO_NAME`, `OPENDENTAL_STUDIO_REGIME`, `OPENDENTAL_STUDIO_ADDRESS`, `OPENDENTAL_STUDIO_CAP`, `OPENDENTAL_STUDIO_CITY` e `OPENDENTAL_STUDIO_PROVINCE`; senza configurazione la demo senza autenticazione usa valori fittizi, mentre con accesso locale o OIDC il download è rifiutato (409). L’invio al Sistema di Interscambio, la firma e la conservazione non sono inclusi. Gli incassi simulati non trasferiscono denaro e i documenti non hanno valore fiscale. Nei report rettifiche e rimborsi non contano come incassi o produzione.

Negli addebiti, **Descrizione** mostra le prestazioni e i prezzi in EUR della tabella SQLite `account_procedure_prices`. Scegliendo una prestazione, il modulo compila l’importo. I prezzi dimostrativi sono Visita (40 €), Igiene (60 €), Restauro (60 €), Visita di urgenza (50 €), Radiografia periapicale (15 €) ed Estrazione semplice (75 €). **Altra descrizione** consente un addebito manuale. I movimenti già registrati conservano l’importo applicato al salvataggio.

Con il ruolo `amministratore`, **Tabelle** permette di aggiungere prestazioni con codice univoco, modificare descrizione e prezzo, eliminare voci dal listino e aggiornare l’elenco. La rimozione disattiva la voce per i nuovi addebiti e conserva i movimenti registrati. **Strumenti del listino** applica una variazione percentuale con arrotondamento dopo un’anteprima; se nel frattempo il listino cambia, l’applicazione viene rifiutata. **Scarica listino CSV** esporta codici, descrizioni, prezzi e stato.

Il catalogo di **Tabelle** alimenta anche Cartella clinica e Piani di cura. Nei nuovi piani il prezzo parte dal listino e il salvataggio conserva descrizione e importo concordati. Da **Agenda → Prestazioni appuntamento**, un clinico collega un piano accettato dello stesso paziente, seleziona le voci eseguite e completa l’appuntamento. Le voci completate entrano nella cartella e compaiono in **Contabilità → Prestazioni da addebitare**. L’addebito usa la quantità e il prezzo del piano, una sola volta per voce. Le voci non eseguite possono essere collegate a un appuntamento successivo.

**Prestazioni appuntamento** completa la visita con le voci del piano collegato oppure, senza piano, con **Altre prestazioni eseguite** scelte dal listino con dente e superfici; le visite con data futura non si completano. Le prestazioni inserite in Cartella restano da addebitare in Contabilità al prezzo di listino e, finché non sono addebitate, si annullano con un motivo. Lo stesso vale per una voce del piano segnata come eseguita al completamento della visita: annullata in Cartella prima dell’addebito, la voce torna da eseguire nel piano e sparisce dagli addebiti in attesa. **Annulla** chiede se la visita è **Mancata** (il paziente non si è presentato) o **Disdetta** (il paziente ha avvisato) e dove va l’appuntamento:
- **Invia a Da riprogrammare**: esce dalla griglia ed entra nell’elenco;
- **Lascia in agenda, segnato**: resta in griglia con l’etichetta, non entra nell’elenco;
- **Togli dall’agenda**: non compare né in griglia né nell’elenco.

In tutti e tre i casi la riga resta nella scheda del paziente, nello storico e nei report. Il report delle poltrone conta i mancati a parte. Le disdette registrate prima di questa distinzione non hanno tipo e restano sia in griglia sia nell’elenco. **Da riprogrammare** elenca le visite disdette: **Riprogramma** crea il nuovo appuntamento e chiude la disdetta in un’unica operazione, **Togli dall’elenco** la chiude senza nuova visita.

Dal piano accettato, **Prenota appuntamento** apre il modulo dell’Agenda con il paziente e il piano già selezionati. La prenotazione e il collegamento al piano vengono salvati insieme. Il comando richiede i permessi di prenotazione e di gestione delle prestazioni. Un piano con una visita ancora aperta torna prenotabile dopo la disdetta, oppure dopo il completamento se restano voci da eseguire.

## Documenti e immagini

Seleziona un paziente e apri **Documenti e immagini**. Carica PDF, PNG o JPEG dimostrativi fino a 5 MiB in una cartella (radiografie, foto, consensi, referti, amministrativi, altro) con descrizione facoltativa. L’elenco si filtra per cartella, tipo e data. I documenti si archiviano e si ripristinano; gli archiviati restano esclusi dall’elenco finché non scegli **Mostra archiviati**. Il visualizzatore di immagini offre rotazione, zoom, luminosità, contrasto e negativo. Selezionando due immagini con **Confronta** si apre il confronto affiancato in ordine di data, con le stesse regolazioni applicate a entrambe. **Lettere da modello** compila con i dati del paziente una lettera di invio a specialista, un certificato di presenza o le istruzioni post-intervento; dopo l’anteprima la lettera si salva come PDF negli allegati.

**Consensi** genera il testo da un modello (trattamento, privacy, radiografie), raccoglie la firma grafica e salva PNG, testo completo e impronta SHA-256 del testo nella cartella consensi. SQLite conserva file e metadati associati all’identificativo paziente. La demo limita l’archivio a 50 file e 25 MiB per paziente e verifica estensione e firma iniziale dei formati. **Montaggi radiografici** raccoglie le immagini del paziente in uno schema (status completo a 18 posizioni, bitewing, endorali di controllo, griglia libera) con controllo di versione; ogni casella accetta solo immagini attive dello stesso paziente.

**Documenti e immagini › Acquisisci allegati › Fotocamera** apre l’anteprima di una webcam o di una fotocamera intraorale riconosciuta dal browser. Su HTTPS o localhost, autorizza il dispositivo, scegli la fotocamera e usa **Scatta foto**. Gli scatti JPEG entrano nello stesso gruppo dei file scelti con cartella, descrizione, data e denti FDI modificabili prima del salvataggio. Cambiare paziente o vista chiude la fotocamera.

**Documenti e immagini › Immagini da abbinare** mostra le acquisizioni ricevute, abbinate e scartate. Seleziona un paziente per abbinare l’originale, oppure registra il motivo dello scarto. Le acquisizioni scartate si possono rimettere in coda. La lettura e l’abbinamento richiedono rispettivamente `documents:read` e `documents:write`. Gli abbinamenti e le importazioni dei dispositivi sono registrati nell’audit.

- **DICOM di rete.** Imposta `OPENDENTAL_DICOM_PORT` e `OPENDENTAL_DICOM_CALLING_AES` (titoli AE ammessi, separati da virgola). `OPENDENTAL_DICOM_HOST` vale `127.0.0.1` per impostazione iniziale e `OPENDENTAL_DICOM_AE_TITLE` vale `OPENDENTALWEB`. L’ascoltatore C-ECHO e C-STORE supporta le immagini monocromatiche a singolo fotogramma, Implicit/Explicit VR Little Endian, fino a 5 MiB. Configura l’accesso dei dispositivi su una rete clinica isolata. Un riferimento scheda e anagrafica coerenti consentono l’abbinamento automatico, altrimenti l’originale resta in coda.
- **Scanner.** Imposta `OPENDENTAL_SCANNER_DIR` su una cartella dedicata con permessi di lettura e scrittura per il server. I PDF, PNG, JPEG e DICOM stabili sono acquisiti in SQLite. La modalità iniziale `OPENDENTAL_SCANNER_AFTER=move` sposta gli originali nella sottocartella `importati` dopo la registrazione. La modalità `delete` li elimina dopo la registrazione. I file non validi restano nella cartella con un motivo visibile nella coda.

## Richiami e comunicazioni

Apri **Richiami e comunicazioni** per vedere la lista dei richiami aperti fino alla data selezionata, con scaduti evidenziati, ultimo contatto con esito e prossimo appuntamento. Seleziona più richiami per registrare lo stesso contatto su tutti in un’unica operazione: se una voce non è valida non viene salvato nulla. Nel pannello paziente puoi registrare una scadenza con ripetizione facoltativa ogni 3, 4, 6, 12 o 24 mesi, completare, rinviare o annullare un richiamo e registrare un contatto con canale, esito e nota.

**Campagna automatica** prepara un messaggio per ogni paziente con richiami fino alla data scelta sul canale preferito (SMS o e-mail), esclude i contatti degli ultimi 14 giorni, chi preferisce telefono o visita e chi non ha il recapito; con il gateway del canale configurato **Invia campagna** mette i messaggi nella coda e lo storico registra il contatto solo quando il gateway accetta il messaggio. Senza gateway gli invii sono simulati e compaiono nell’anteprima e nello storico come **Invio simulato**, tutti o nessuno. Un invio simulato non conta come contatto, ma esclude lo stesso richiamo da un’altra campagna per 14 giorni. Per un richiamo senza prossimo appuntamento, **Prenota** apre il dialogo dell’Agenda sul paziente alle 9:00 della scadenza (o di oggi, se già scaduta). La campagna esclude i pazienti deceduti e i canali con consenso negato e può usare un **modello di messaggio** di **Tabelle** con i segnaposto `{nome}`, `{cognome}`, `{richiamo}`, `{scadenza}`, `{studio}` e `{telefono_studio}`. **Copia messaggio** prepara il testo del richiamo da incollare nel canale scelto. In **Tabelle → Regole di richiamo** un amministratore associa un codice di prestazione a un richiamo con intervallo in mesi: quando la prestazione viene registrata in cartella, il richiamo aperto con lo stesso titolo viene spostato oppure creato.

Completare un richiamo ricorrente crea il successivo a partire dalla data di completamento; se il giorno non esiste nel mese di arrivo si usa l’ultimo giorno del mese. La demo locale parte senza gateway: conserva tutto in SQLite, usa dati fittizi e non invia e-mail né SMS.

**Coda dei messaggi** mostra i messaggi di campagne, risposte e prenotazioni con stato, tentativi e motivo dell’errore. Il server svuota la coda ogni 30 secondi. Un errore del gateway si riprova fino a cinque volte, a intervalli crescenti; poi il messaggio resta tra i non riusciti e si può riprovare o annullare. Prima di ogni invio il server ricontrolla consenso e decesso. La coda resta nel database e sopravvive al riavvio.

**Messaggi ricevuti** elenca le conversazioni da leggere e i messaggi senza paziente, cioè con recapito sconosciuto o condiviso da più schede. Con il paziente selezionato, **Abbina** sposta il messaggio nella sua conversazione.

### Messaggi del paziente

Nella scheda del paziente, **Messaggi** mostra la conversazione SMS ed e-mail con il numero di messaggi non letti. La risposta passa dalla coda e rispetta consenso, decesso e archiviazione. Dallo stesso riquadro si crea il link personale di prenotazione online. La lettura e la scrittura richiedono i permessi `messages:read` e `messages:write`, assegnati alla reception. Il link richiede `agenda:write`.

Le risposte arrivano con `POST /webhooks/messages`. La rotta è attiva se `AGENDA_WEBHOOK_SECRET_FILE` indica un file con un segreto di almeno 32 caratteri. Il corpo JSON contiene `id` univoco, `channel` (`sms` o `email`), `from`, `text` e `subject` facoltativo. L’intestazione `X-Webhook-Timestamp` riporta i secondi Unix e `X-Webhook-Signature` il valore `sha256=` seguito dall’HMAC-SHA256 esadecimale di `timestamp.corpo`. Il server rifiuta firme errate o più vecchie di cinque minuti e ignora un `id` già ricevuto.

Per abbinare un SMS serve il numero internazionale completo in anagrafica. I prefissi `+` e `00` sono equivalenti. Una risposta composta da `C`, `CONFERMO` o `CONFIRMO` conferma il prossimo appuntamento. `STOP` imposta a negato il consenso per quel recapito e canale. Lo studio vede l’effetto nella conversazione.

### Prenotazione online

Un amministratore la attiva in **Tabelle → Prenotazione online**, dove sceglie i tipi di appuntamento e i giorni prenotabili (fino a 90). Il paziente apre `/book` dal link personale, valido 14 giorni, e sceglie un posto libero con almeno un’ora di anticipo. Il link generale chiede nome e recapito e funziona solo con `OPENDENTAL_PUBLIC_ORIGIN`. La pagina mostra solo orari, tipi di visita, nome dello studio e nome di battesimo del titolare del link.

La richiesta compare in **Agenda → Richieste online** e occupa il posto solo per le altre prenotazioni online. **Approva** ricontrolla i conflitti e crea l’appuntamento; per il link generale lo staff sceglie prima la scheda o ne registra una nuova. **Rifiuta** accetta un motivo. Con un gateway e un consenso validi il paziente riceve l’esito. Le rotte pubbliche limitano le richieste per indirizzo di rete e per link.

## Assicurazioni

Seleziona un paziente e apri **Assicurazioni**. Registra coperture fittizie con priorità primaria o secondaria, percentuale, franchigia annua, massimale annuo, periodo di validità e percentuali specifiche per prestazione. La stima coordinata su un piano applica prima la copertura primaria e poi la secondaria sul residuo del paziente, con franchigia e massimale già consumati dalle pratiche dell’anno.

In **Tabelle → Compagnie assicurative** un amministratore gestisce l’anagrafica delle compagnie con contatti, identificativo pagatore e percentuale predefinita; nel modulo della copertura le compagnie attive compaiono come suggerimenti.

### Configurazione dello studio

In **Tabelle** un amministratore configura anche lo studio:

- **Poltrone**: nome e ordine, fino a 30 attive. Le tre poltrone iniziali mantengono gli identificativi `chair-a`, `chair-b` e `chair-c`. Una poltrona disattivata non accetta nuove prenotazioni e compare in agenda, con la dicitura «disattivata», solo nei giorni in cui ha appuntamenti. Non si può disattivare l’ultima poltrona attiva né una poltrona con appuntamenti futuri prenotati.
- **Tipi di appuntamento**: nome, durata da 5 a 540 minuti e colore, fino a 60. Nel dialogo **Nuovo appuntamento** il tipo propone la durata; in griglia e in settimana la scheda mostra nome e colore del tipo. Un tipo disattivato non si propone per le nuove visite ma resta sugli appuntamenti che lo usano.
- **Impostazioni dello studio**: fuso orario IANA e data di blocco contabile. Il fuso vale per giorni e orari di agenda, disponibilità, ricerca di fasce, sala d’attesa, conferme e promemoria SMS, per la data «oggi» (controlli di data non futura e valori predefiniti di contabilità, fatture, rate, cartella, documenti, richiami, assicurazioni e anagrafica), per la data della prestazione al completamento della visita e per i giorni dei report. Turni e blocchi devono stare in un solo giorno dello studio e possono terminare alla mezzanotte locale (24:00). Nei giorni del cambio d’ora un orario inesistente passa all’ora successiva e uno ripetuto indica la seconda occorrenza. `OPENDENTAL_TIMEZONE` imposta solo il fuso iniziale di un archivio nuovo. Cambiare il fuso chiede conferma: gli appuntamenti restano allo stesso istante e cambia la loro ora locale. Con la data di blocco vengono rifiutati addebiti, pagamenti, storni, incassi assicurativi e fatture con data fino a quel giorno compreso, e non si modificano le imputazioni dei pagamenti del periodo chiuso; un pagamento nuovo può coprire addebiti vecchi. La data deve precedere la data odierna.
- **Definizioni**: un pannello per metodi di pagamento, tipi di rettifica, categorie delle prestazioni, cartelle dei documenti, stati di conferma, categorie degli avvisi, tipi di blocco dell’agenda e tipi di nota clinica. Ogni voce ha nome, ordine e, dove serve, un colore (categorie, conferme, avvisi, blocchi, note). Un tipo di blocco indica anche se è **non prenotabile** oppure quali tipi di appuntamento ammette (fino a 30; nessuno significa tutti). Una voce usata si disattiva e resta sulle schede registrate; una voce mai usata si elimina; ogni categoria conserva almeno una voce attiva. Le voci **riservate** (conferma «Da confermare» e «Confermato», cartelle «Consensi» e «Altro», avviso «Informazione», blocchi «Bloccante» e «Informativo») si possono solo rinominare, ordinare e colorare. I menu e i controlli del server usano queste voci. Rinominare una categoria di prestazioni aggiorna anche le Prestazioni e le regole dei piani assicurativi; all’avvio le categorie già presenti nel catalogo diventano definizioni.
- **Listini**: fino a 40 listini con nome e nota, prezzi per prestazione, copia da un altro listino, variazione percentuale con anteprima, importazione ed esportazione CSV (`Codice;Descrizione;Prezzo (EUR)`; un prezzo vuoto torna a quello dello studio). Il listino si assegna al paziente in **Modifica anagrafica** e all’operatore in **Tabelle → Operatori**. Vale prima il listino del paziente, poi quello dell’operatore, poi il **Listino dello studio**, cioè i prezzi di Prestazioni; un prezzo mancante o un listino disattivato usa quello dello studio. Il prezzo risolto vale per gli addebiti, il completamento della visita e le voci dei piani; piani accettati e movimenti registrati conservano l’importo. Contabilità e Piani di cura indicano il listino applicato.
- Metodi di pagamento e tipi di rettifica: Contabilità propone solo le voci attive; il report degli incassi per metodo usa i nomi configurati e mostra anche i metodi disattivati con movimenti nel periodo.
- **Poltrone e tipi di appuntamento**: ogni poltrona può avere un **operatore predefinito** (dentista o igienista attivo) e un **igienista predefinito**, che il dialogo del nuovo appuntamento propone quando si sceglie la poltrona, se il campo è ancora vuoto. Ogni tipo di appuntamento ha, oltre a durata e colore, i **minuti dell’assistente** all’inizio e alla fine (lo schema che il dialogo applica quando si sceglie il tipo) e fino a 10 **prestazioni predefinite**, proposte tra le prestazioni aggiunte quando si completa la visita (solo quelle presenti nel listino).
- **Operatori**: ruolo (dentista, igienista o assistente; un assistente non può essere operatore della visita e chi ha visite in agenda non diventa assistente), sigla, specialità, colore, iscrizione all’albo, codice fiscale e stato attivo, con controllo di versione; un operatore disattivato non è proposto in Cartella. L’**Obiettivo orario** in euro (vuoto = nessun obiettivo) dà l’obiettivo di produzione del giorno in Agenda.
- **Modelli di messaggio**: testi della campagna dei richiami, fino a 30 attivi.
- **Token API per sistemi esterni**: nome, ruoli operativi (non amministratore) e validità fino a 365 giorni. Il sistema esterno chiama le API con `Authorization: Bearer <token>`; l’archivio conserva solo l’impronta SHA-256, il valore si mostra una volta, l’uso aggiorna la data dell’ultimo accesso e ogni chiamata entra nell’audit con attore `api:<id>`. Il token si revoca da Tabelle.
- **Collegamenti a programmi**: collegamenti a programmi terzi (imaging, telecamere intraorali) con i dati del paziente; vedi **Interoperabilità**. Richiede l’accesso autenticato come amministratore.
- **Dati dello studio**: denominazione, indirizzo, recapiti, partita IVA (11 cifre), codice fiscale e regime (`RFnn`). Con la partita IVA compilata sostituiscono le variabili `OPENDENTAL_STUDIO_*` in FatturaPA e compaiono nell’intestazione delle lettere da modello.

Limiti noti: l’audit (filtri, segnalazioni notturne) resta in UTC; le esportazioni usano istanti UTC espliciti (FHIR e iCalendar con `Z`, HL7 con `+0000`). Senza impostazioni dello studio (moduli usati da soli nei test) la data «oggi» è quella UTC. **Copia settimana** mantiene l’ora locale dei turni anche nel cambio d’ora. Nella griglia l’ora ripetuta del ritorno all’ora solare occupa la stessa fascia e le schede si affiancano.

**Pratiche assicurative** raccoglie gli addebiti in una pratica con ciclo bozza, inviata, pagata, respinta o annullata. Il pagamento della pratica registra l’incasso in Contabilità e lo imputa agli addebiti della pratica, nell’ordine, fino al residuo di ciascuno. Una pratica respinta conserva il motivo del rifiuto e si può **ripresentare** una volta come nuova bozza con gli stessi addebiti. **Stampa modulo** produce il riepilogo della pratica con assicurazione, polizza, righe e stime. **Pratiche aperte di tutti i pazienti** elenca bozze e pratiche inviate dalla più vecchia; per una rimessa indica gli importi ricevuti e registra tutti i pagamenti insieme, oppure nessuno in caso di errore. Le regole contrattuali e l’invio elettronico agli assicuratori vanno definiti per il mercato di destinazione.

### Garante del nucleo familiare

In **Pazienti › Nucleo familiare** puoi assegnare un garante dei pagamenti distinto dal referente, indicare la decorrenza, spostare un membro in un altro nucleo e consultare lo storico. Il garante in vigore alla data finale è il destinatario dell’estratto individuale e di quello salvato in un lotto. I riepiloghi contabili del nucleo aggregano i movimenti dei membri attuali.

## Report operativi

In **Report operativi**, scegli il tipo e un intervallo inclusivo di giorni dello studio fino a 366 giorni. Appuntamenti e poltrone si contano per giorno locale; nuove anagrafiche e piani di cura per giorno o mese locale della registrazione; movimenti, prestazioni e scadenze usano la data inserita. Nel CSV la colonna della data si chiama `data` (prima `data_utc`). **Riepilogo giornaliero** mostra appuntamenti attivi, disdette, prestazioni, incassi, addebiti e residuo per giorno, con un grafico a barre di addebitato e incassato e il dettaglio al passaggio del puntatore. Gli altri report sono: produzione per prestazione, poltrone e operatori, anzianità dei crediti alla data (0–30, 31–60, 61–90, oltre 90 giorni), richiami per mese, nuovi pazienti, pratiche assicurative per stato, accettazione dei piani di cura per mese e incassi per metodo di pagamento al netto dei rimborsi. **Produzione e incassi per operatore** attribuisce gli addebiti all’operatore della visita o della prestazione in Cartella e gli incassi tramite le imputazioni dei pagamenti; gli incassi non imputati compaiono a parte. I report analitici mostrano anche barre orizzontali sulla misura principale. Nell’anzianità il credito non imputato copre prima gli addebiti più vecchi e i pazienti compaiono solo con l’inizio dell’identificativo.

**Pratiche assicurative in sospeso** richiede anche i permessi di lettura di Pazienti e Assicurazioni. Si filtra per stato, compagnia e operatore, mostra i solleciti e raggruppa gli importi attesi nelle fasce 0–30, 31–60, 61–90 e oltre 90 giorni dall’invio. Per le bozze il conteggio parte dalla creazione. **Apri pratica** porta alla riga in Assicurazioni. Tabella e CSV includono fino a 2.000 pratiche e i totali coprono l’intero risultato filtrato.

Il **Costruttore di report** in **Report operativi** offre colonne, filtri per tipo, ordinamento, raggruppamento e totali per Pazienti, Appuntamenti, Prestazioni, Movimenti contabili, Pratiche assicurative e Richiami. Sono disponibili gli insiemi di dati dei moduli che il ruolo può leggere. Le definizioni salvate sono condivise con chi ha i relativi permessi di lettura. L’autore e chi può modificare Tabelle possono aggiornare o eliminare una definizione. **Duplica report** crea una copia modificabile. L’esecuzione e il CSV mostrano fino a 5.000 righe, mentre i totali coprono tutte le righe filtrate.

**Scarica CSV** esporta per i fogli di calcolo con separatore punto e virgola, importi in EUR con la virgola decimale e una riga di totale. Per le integrazioni, `/api/reports.csv?type=…` senza `format=spreadsheet` restituisce campi separati da virgola e importi interi in centesimi. Il report delle pratiche in sospeso include i nominativi.

## Scambio dati e backup

Il filtro dell’esportazione Agenda (CSV, iCalendar e HL7 SIU) usa le date dello studio. Gli istanti esportati sono UTC, con `Z` per CSV, FHIR e iCalendar e `+0000` per gli orari HL7 SIU e ADT.

**Scambio dati** scarica un JSON versione 1 con identificativo del paziente, appuntamenti e riferimenti alle prestazioni; facoltativamente anche piani di cura e scadenze dei richiami aperti. Il campo `schema` vale `opendental-web.patient-exchange`. Ogni appuntamento contiene `id`, `beginsAt` in UTC, `durationMinutes`, `operatoryId` e `status`. Ogni prestazione contiene `id`, `code`, `tooth` e `date`. **Scarica FHIR R4** produce un Bundle di tipo collection con Patient, Appointment, Procedure con dente FDI e, se il ruolo consente la cartella, AllergyIntolerance.

L’importazione di un file versione 1 nel paziente selezionato mostra prima un’anteprima con nuovi record, record già presenti e conflitti (poltrone, sovrapposizioni, codici, identificativi). L’importazione scrive tutto o niente e ripeterla non crea duplicati. **Importa anagrafiche** accetta CSV con intestazione, Bundle FHIR R4 o risorse Patient e messaggi HL7 v2 con segmento PID, fino a 500 pazienti; salta i possibili duplicati e non importa nulla se una riga contiene errori. **Esporta l’agenda** scarica un CSV o un file iCalendar senza nominativi per un massimo di 31 giorni. **Scarica HL7 SIU** produce messaggi S12, S14 o S15 secondo lo stato. **Scarica HL7 v2** produce un messaggio ADT^A04 dell’anagrafica. Gli orari HL7 sono in UTC con offset esplicito `+0000`. Le anagrafiche attive si scaricano in CSV con le stesse colonne dell’importazione.

### Interoperabilità

**Collegamenti a programmi** (Tabelle). Ogni collegamento ha nome, tipo, modello, posizione del pulsante (scheda paziente, Cartella clinica, Documenti e immagini), nota e stato attivo. I tipi sono:

- URL `http` o `https` aperto in una nuova scheda. L’host è fisso: non può contenere segnaposto né credenziali.
- Protocollo personalizzato, per esempio `myimaging://open?id={id}`. Lo schema deve comparire in `OPENDENTAL_PROGRAM_LINK_SCHEMES` (elenco separato da virgole). `javascript:`, `data:`, `file:` e simili sono sempre rifiutati.
- File di avvio scaricato: `.bat`, `.cmd`, `.txt`, `.ini` o `.xml`. Nei file di comandi i dati del paziente conservano solo lettere, cifre, spazi e `. , ' @ + / _ : -`; nei file XML sono codificati.

Segnaposto: `{id}`, `{reference}`, `{firstName}`, `{lastName}`, `{fullName}`, `{birthDate}`, `{birthDateCompact}`, `{birthDateIt}`, `{sex}` (F, M, O, U), `{phone}`, `{email}`, `{address}`, `{city}`, `{postalCode}`, `{country}`. Negli URL i valori sono codificati, salvo scelta diversa. I ruoli `reception` e `clinico` avviano i collegamenti attivi (permesso `programs:launch`); ogni avvio entra nell’audit con paziente e nome del collegamento. Il browser non scrive direttamente nelle cartelle del computer: il file va aperto o salvato dall’utente.

**API FHIR R4** su `/fhir/R4`, con `Authorization: Bearer <token>` creato in **Tabelle → Token API per sistemi esterni**. Solo `/fhir/R4/metadata` (CapabilityStatement) è pubblico.

| Risorsa | Ruolo del token | Ricerca |
|---|---|---|
| `Patient` | Qualsiasi ruolo; la creazione richiede `reception` | `name`, `family`, `given` (anche `:exact` e `:contains`), `birthdate`, `identifier`, `gender`, `active`, `_id` |
| `Appointment` | `reception`, `clinico` | `patient`, `date` (giorni nel fuso dello studio), `status`, `_id` |
| `Procedure` | `clinico` | `patient`, `date`, `status`, `_id` |
| `Condition` (problemi clinici) | `clinico` | `patient`, `clinical-status`, `_id` |
| `AllergyIntolerance` (testo delle allergie) | `clinico` | `patient`, `_id` |

Le date accettano i prefissi `eq`, `ne`, `lt`, `le`, `gt`, `ge` e non accettano orari. Le ricerche restituiscono un Bundle `searchset` con `_count` (20, massimo 100), `_offset`, `_summary=count` e collegamenti `next` e `previous`. `POST /fhir/R4/Patient` registra un paziente con i controlli dell’importazione e risponde 409 ai possibili duplicati. Gli errori sono OperationOutcome; i parametri sconosciuti danno 400. Ogni chiamata entra nell’audit, per esempio `fhir:patient:search`.

**Interfaccia HL7** (Scambio dati). Con la destinazione configurata, ogni anagrafica registrata o modificata accoda ADT^A04 o ADT^A08 e ogni appuntamento creato, modificato o completato, disdetto o eliminato accoda SIU^S12, S14, S15 o S17. I messaggi HL7 v2.5 in UTF-8 partono via MLLP ogni 15 secondi, in ordine. Un errore di rete o un ACK `AE` fa ritentare dopo 30 secondi, poi con attese raddoppiate; al quinto tentativo, o con `AR`, il messaggio passa a «Non riuscito» e la coda prosegue. **Invia ora** non attende il prossimo tentativo. **Reinvia** accoda una copia con un nuovo identificativo.

L’ascolto MLLP facoltativo accetta ADT^A04 e ADT^A08 e risponde `AA`, `AE` o `AR`. A04 registra il paziente, oppure lo aggiorna se l’identificativo interno o il numero scheda è noto; A08 aggiorna un paziente esistente. I campi vuoti non cancellano i dati. Un numero scheda che corrisponde a una persona con cognome e data di nascita diversi viene rifiutato. Un messaggio ripetuto con lo stesso mittente e identificativo riceve `AA` senza nuova elaborazione. Il registro `hl7_messages` conserva contenuto ed esito di ogni messaggio, con dati del paziente; l’attore nell’audit è `hl7:mllp`.

| Variabile | Uso |
|---|---|
| `OPENDENTAL_PROGRAM_LINK_SCHEMES` | Schemi personalizzati ammessi nei collegamenti, per esempio `myimaging,dexis` |
| `OPENDENTAL_HL7_OUTBOUND_HOST`, `OPENDENTAL_HL7_OUTBOUND_PORT` | Destinazione MLLP. La porta attiva la coda; l’host predefinito è `127.0.0.1` |
| `OPENDENTAL_HL7_INBOUND_PORT` | Attiva l’ascolto MLLP |
| `OPENDENTAL_HL7_INBOUND_HOST` | Indirizzo di ascolto, predefinito `127.0.0.1` |

MLLP non cifra e non autentica: fuori dal computer locale usa una VPN o un tunnel TLS. L’unione di due schede non produce un messaggio HL7 dedicato (A40).

Per salvare una copia del database SQLite dimostrativo usa un percorso di destinazione nuovo in una cartella esistente:

```sh
node web/modules/maintenance/backup.mjs ./agenda.sqlite ./backup-agenda.sqlite
```

Per ripristinare una copia, con la demo ferma:

```sh
node web/modules/maintenance/restore.mjs ./backup-agenda.sqlite ./agenda.sqlite
```

Il comando verifica integrità, chiavi esterne e tabelle principali della copia, conserva il database corrente come `agenda.sqlite.before-restore-<data>` (con eventuali file `-wal` e `-shm`) e sostituisce l’archivio con una rinomina. Per collaudare la copia, avvia una seconda istanza della demo impostando `AGENDA_DB` sul percorso della copia e una porta libera in `AGENDA_PORT`.

## Accesso con account locali

Per provare il login su `127.0.0.1`, prepara un file JSON con gli account e i ruoli elencati nella sezione Keycloak. Usa un percorso fuori dal clone. Il comando seguente crea il file per un account di prova con ruolo `reception`, se il file non esiste già. La password viene richiesta da PowerShell e il file contiene solo il suo hash con sale.

```powershell
$accountsPath = Join-Path (Split-Path (Get-Location).Path) 'opendental-local-accounts.json'
if (Test-Path -LiteralPath $accountsPath) { throw "File account già esistente: $accountsPath" }
$password = Read-Host 'Password per reception-demo (almeno 15 caratteri)' -AsSecureString
try {
    $account = [System.Net.NetworkCredential]::new('', $password).Password |
        node web/modules/auth/local-account.mjs reception-demo 'Reception demo' reception
    if ($LASTEXITCODE -ne 0) { throw 'Creazione account non riuscita.' }
    Set-Content -LiteralPath $accountsPath -Value $account -Encoding utf8
} finally {
    $password.Dispose()
}
$env:OPENDENTAL_AUTH = 'local'
$env:OPENDENTAL_LOCAL_ACCOUNTS = $accountsPath
$env:AGENDA_DB = ':memory:'
node web/modules/agenda/server.mjs
```

Il file è un array JSON e serve solo come **avvio iniziale**. Alla prima apertura di un archivio senza utenti locali, gli account del file entrano in **Tabelle › Utenti e gruppi** una volta sola (evento di audit `users:import`); da quel momento vale l’archivio. Modifiche successive al file non creano utenti, non riattivano utenti disattivati e non riportano password precedenti: il server segnala all’avvio gli account del file non presenti nell’archivio. Se l’archivio contiene già utenti, il server parte anche con il file mancante o non valido. Le sessioni decadono se l’utente viene disattivato o se cambiano password, segreto TOTP o le sessioni vengono chiuse da Tabelle. Il login locale è limitato alla demo in loopback con dati fittizi.

**Recupero da file.** Se nessun amministratore può più accedere, rigenera la voce dell’account con `local-account.mjs`, inseriscila nel file e, a server fermo, esegui dalla cartella `web`:

```powershell
$env:AGENDA_DB = 'C:\percorso\agenda.sqlite'
$env:OPENDENTAL_LOCAL_ACCOUNTS = $accountsPath
node modules/auth/recover-account.mjs reception-demo
```

Il comando agisce solo sull’utente indicato: lo riattiva con la password e il segreto TOTP del file, aggiunge i gruppi del file, chiude le sue sessioni e richiede il cambio della password al primo accesso. L’operazione è registrata nell’audit come `users:recover` con attore `recover-account`. Il database deve esistere.

**Verifica in due passaggi.** Aggiungi `--totp` al comando di creazione: la voce dell’account riceve `totpSecret` e l’URI `otpauth://` da registrare nell’app di autenticazione (codici TOTP a 6 cifre, passo di 30 secondi) viene scritto sull’errore standard, non nel file. In alternativa ogni utente la attiva dal **Profilo**. Al login, dopo la password corretta compare il campo del codice; si accetta un passo di tolleranza e un codice già usato viene rifiutato, anche dopo un riavvio e su un altro processo, perché l’ultimo passo usato è salvato nel database (`auth_totp_steps`). I tentativi errati di password o codice condividono il limite di 5 ogni 5 minuti per utente e indirizzo, con un limite più largo di 30 per il solo utente: dall’esterno non si blocca l’accesso dell’utente legittimo da un’altra postazione. I contatori (`auth_attempts`) e i passaggi intermedi del login OIDC (`auth_pending_logins`) sono nel database SQLite, con aggiornamenti atomici e pulizia delle righe scadute: due server sullo stesso file applicano gli stessi limiti. Un nome utente sconosciuto, un utente disattivato e una password errata ricevono la stessa risposta con lo stesso costo di calcolo. Con `OPENDENTAL_LOCAL_MFA=required` gli utenti senza verifica la devono attivare dal Profilo al primo accesso.

**Profilo.** Il link **Profilo** in alto (pagina `/profile`) permette a chi usa un account locale di cambiare la propria password (serve quella attuale; almeno 15 caratteri, 5 diversi, senza il nome utente), attivare, spostare o disattivare la verifica in due passaggi (chiave e indirizzo `otpauth://` da inserire nell’app, poi conferma con un codice entro 10 minuti) e chiudere le altre sessioni. Ogni cambio di credenziali chiude le altre sessioni e rinnova il cookie corrente. Con una password provvisoria, o con la verifica obbligatoria non ancora attiva, l’utente vede solo il Profilo: le API rispondono 403 con `setupRequired`.

## Utenti, gruppi e permessi per funzione

**Tabelle › Utenti e gruppi** compare a chi ha il permesso `users:manage` (gruppo predefinito Amministratore).

- **Utenti (account locali).** Crea un utente con nome utente, nome, gruppi, operatore dell’agenda facoltativo e password provvisoria (**Genera password** la crea nel browser; il server non la restituisce e l’audit registra solo `reimpostata`). Per ogni utente: **Modifica**, **Disattiva/Riattiva**, **Reimposta password** (provvisoria, da cambiare al primo accesso), **Azzera verifica** e **Chiudi sessioni**. Le password sono salvate con l’hash scrypt di `auth/local.mjs`.
- **Utenti (OIDC).** L’elenco mostra le persone già entrate con il provider, con i gruppi ricevuti. Si possono disattivare (il callback e ogni richiesta vengono rifiutati) e collegare a un operatore; password e verifica restano nel provider.
- **Gruppi.** I cinque ruoli precedenti sono diventati gruppi predefiniti con gli stessi effetti; si possono creare gruppi propri (al massimo 40). Ogni gruppo ha caselle per modulo e funzione; per **Registrare e correggere movimenti di giorni passati** si indica un limite in giorni (vuoto = senza limite). I gruppi predefiniti si possono modificare e **Ripristinare**; un gruppo in uso da utenti, token o corrispondenze non si elimina.
- **Gruppi del provider (OIDC).** Un gruppo del provider con lo stesso nome di un gruppo predefinito vale come quel gruppo; qui si abbina ad altri gruppi o a nessuno.

Regole di sicurezza verificate dal server: nessuno può aumentare i propri permessi (neanche allargando un limite di giorni) né cambiare i propri gruppi, la propria password o la propria verifica da Tabelle; non ci si può disattivare; deve restare almeno un utente attivo che gestisce utenti e gruppi; il gruppo Amministratore conserva `users:manage` e `tables:read`. Le modifiche ai gruppi valgono subito anche per le sessioni aperte, perché i permessi si ricalcolano a ogni richiesta; l’audit registra prima e dopo per modulo. I token API conservano i gruppi assegnati, non ricevono mai i permessi di amministrazione (`tables:*`, `audit:read`, `users:manage`) e si creano solo con permessi che chi li crea possiede.

| Funzione | Permesso | Dove si usa |
|---|---|---|
| Archiviare e riattivare schede, unire duplicati | `patients:archive`, `patients:merge` | Scheda paziente, Verifica duplicati |
| Creare, spostare, disdire, eliminare appuntamenti, prenotazioni online | `agenda:create`, `agenda:edit`, `agenda:break`, `agenda:delete`, `agenda:online` | Agenda, Richieste online, Tabelle |
| Validare note, annullare una prestazione eseguita, prescrizioni | `clinical:sign`, `clinical:void-procedure`, `clinical:prescribe` | Cartella clinica |
| Accettare e rifiutare piani, completare la visita | `treatment:accept`, `workflow:complete` | Piani di cura, Agenda |
| Archiviare allegati, consensi firmati | `documents:archive`, `documents:sign` | Documenti |
| Rettifiche, annullare pagamenti, stornare movimenti, giorni passati, fatture, rateizzazioni, chiusura giornata | `account:adjust`, `account:void-payment`, `account:void-entry`, `account:past`, `account:invoice`, `account:void-invoice`, `account:payment-plan`, `account:close-day` | Contabilità |
| Pagamenti delle compagnie, piani e tariffe | `insurance:collect`, `insurance:plans` | Assicurazioni |
| Campagne di richiamo, invio messaggi | `recalls:campaign`, `messages:send` | Richiami, Messaggi |
| Esportare dati in file | `data:export` | Report, Scambio dati, export FHIR e CSV |
| Listino e tariffe, token API, utenti e gruppi | `tables:fees`, `tables:tokens`, `users:manage` | Tabelle |

Ogni rotta verifica il permesso del modulo e, nello stesso punto, quello della funzione, anche quando dipende dal corpo della richiesta (per esempio la data del movimento o il tipo di storno). L’interfaccia nasconde o disattiva i comandi non consentiti; se un comando viene rifiutato perché il gruppo è cambiato, la pagina invita a ricaricarla. I permessi negati sono registrati nell’audit.

**Scadenza della sessione.** Le sessioni locali e OIDC durano al massimo 8 ore e scadono dopo `OPENDENTAL_SESSION_IDLE_MINUTES` minuti senza richieste (da 5 a 240, predefinito 15). Ogni richiesta rinnova la scadenza; nell’applicazione tasti, clic e tocchi la rinnovano al massimo una volta al minuto. Negli ultimi 2 minuti compare un avviso con **Resta connesso**; alla scadenza si torna alla pagina di accesso con il motivo. `/api/session` riporta `session.idleTimeoutSeconds`, `idleExpiresAt` ed `expiresAt`.

## Accesso con Keycloak

Il server parte in modalità demo locale quando manca una configurazione OIDC. Per provare l’accesso autenticato, installa le dipendenze in `web` con `npm ci` e configura un realm Keycloak di prova con dati fittizi.

1. Crea un client OpenID Connect con autenticazione client e Standard Flow attivi. Disattiva Implicit Flow e Direct Access Grants. Imposta come URI di reindirizzamento l’origine pubblica HTTPS seguita da `/auth/callback`.
2. Crea questi **ruoli del client** e assegnali agli utenti. Configura un mapper **User Client Role** per inserire i ruoli di quel client nell’ID token come array `resource_access.<CLIENT_ID>.roles`.
3. Configura il flusso browser Keycloak per richiedere un secondo fattore e associare il completamento MFA all’ACR richiesto, ad esempio `2` con il corrispondente LoA. Verifica che il realm emetta tale valore nell’ID token dopo il secondo fattore. OpenDental Web richiede l’uguaglianza dell’ACR e rifiuta il callback se il valore manca o è diverso.
4. Metti il server Node.js dietro un reverse proxy HTTPS sullo stesso host. Il processo Node ascolta soltanto su `127.0.0.1`. Il proxy deve conservare l’header `Host` dell’origine configurata e non registrare i parametri del callback OIDC.

| Ruolo client | Accesso |
|---|---|
| `reception` | Ricerca e registrazione pazienti, gestione Agenda e Richiami, avvio dei programmi collegati. |
| `clinico` | Ricerca pazienti, sola lettura Agenda, Cartella clinica, Piani di cura e Documenti, avvio dei programmi collegati. |
| `contabilita` | Ricerca pazienti, Contabilità, Assicurazioni e Report operativi. |
| `amministratore` | Tabelle (listino, token API, configurazione), **Utenti e gruppi**, unione di schede duplicate, esportazione dati e consultazione dell’audit tecnico. Password e secondo fattore restano in Keycloak. |
| `esportazione` | Ricerca pazienti, esportazioni anagrafiche e FHIR senza appuntamenti né prestazioni. Il JSON completo del paziente richiede anche la lettura di Agenda e Cartella. Permesso assegnabile separatamente. |

Una persona può avere più ruoli. Ogni API verifica il permesso lato server. Le richieste di modifica richiedono l’origine HTTPS configurata. L’app usa lo scambio Authorization Code con PKCE e nonce, poi crea un cookie di sessione opaco, sicuro e HttpOnly. La durata è limitata alla scadenza dei token e comunque a otto ore. Le sessioni sono salvate nel database SQLite dell’app e, con un archivio su file, restano valide dopo un riavvio. L’uscita chiude la sessione dell’app. L’SSO del provider può restare attivo. La modifica di un ruolo in Keycloak entra in vigore dopo il successivo accesso o alla scadenza della sessione corrente; le modifiche fatte nell’app (permessi dei gruppi, corrispondenze dei gruppi del provider, disattivazione della persona) valgono subito. I ruoli sono i gruppi predefiniti di **Utenti e gruppi**: ogni funzione ha un permesso proprio, descritto nella sezione precedente.

Configura questi valori nell’ambiente del servizio. Fornisci il segreto del client tramite il gestore dei segreti del servizio.

| Variabile | Esempio |
|---|---|
| `OPENDENTAL_AUTH` | `oidc` |
| `OPENDENTAL_PUBLIC_ORIGIN` | `https://odontoiatria.example.org` |
| `OPENDENTAL_OIDC_ISSUER` | `https://identita.example.org/realms/studio` |
| `OPENDENTAL_OIDC_CLIENT_ID` | `opendental-web` |
| `OPENDENTAL_OIDC_CLIENT_SECRET` | Segreto del client Keycloak |
| `OPENDENTAL_OIDC_ACR` | `2` |

Dalla radice del repository avvia `node web/modules/agenda/server.mjs` e apri l’origine HTTPS configurata. In modalità OIDC, **Audit accessi** mostra gli ultimi 100 eventi. L’audit SQLite registra soggetto OIDC, operazione, riferimento quando presente ed esito HTTP. Evita corpi delle richieste, codici di accesso e token. Per anagrafica, appuntamenti, scritture cliniche, movimenti contabili, piani di cura, coperture e pratiche assicurative, metadati dei documenti e tabelle dello studio (definizioni, listini, prestazioni, operatori, impostazioni, modelli di messaggio) l’evento conserva i **valori prima e dopo** dei campi cambiati (al massimo 40 campi, testi oltre 300 caratteri accorciati; il nome del paziente è escluso), visibili nella colonna dedicata e nel CSV; il dettaglio entra nella catena di hash. Ogni evento contiene l’impronta SHA-256 del precedente: **Verifica integrità** segnala il primo evento modificato o mancante. Il filtro per identificativo del paziente comprende anche gli eventi sui suoi appuntamenti; creazione ed eliminazione di un appuntamento sono registrate con il paziente. Il registro si filtra anche per esito (riuscite, accessi negati, errori) e categoria, mostra un riepilogo per operazione e per utenti con accessi negati e si esporta in CSV. **Categorie di sicurezza** elenca le descrizioni e i conteggi per categoria per il periodo e il riferimento scelti, comprese le categorie senza eventi. Dal riepilogo si può applicare il filtro corrispondente al registro e all’esportazione. Il CSV riporta identificativo e nome della categoria. La categoria è ricavata dall’operazione, anche per gli eventi già registrati. Le **segnalazioni** evidenziano chi apre almeno 20 schede diverse in un’ora, l’attività tra le 22 e le 6 UTC e almeno 5 accessi negati nel periodo. È un audit dimostrativo a livello richiesta: la catena rileva le modifiche ma non le impedisce, e conservazione e monitoraggio richiedono una configurazione separata prima dell’uso in studio.

Fonti per la configurazione: [Keycloak Server Administration Guide](https://www.keycloak.org/docs/latest/server_admin/) e [OpenID Client](https://github.com/panva/openid-client).

## Ordine di sviluppo

| Priorità | Modulo | Stato |
|---|---|---|
| P0 | Utenti, ruoli, sedi, audit e backup | Accesso OIDC e locale con verifica in due passaggi TOTP, scadenza per inattività, permessi, audit con catena di hash verificabile, filtri per esito, riepilogo, segnalazioni di accessi anomali e CSV, backup. Collaudo sul realm dello studio, sedi e conservazione di produzione da completare. |
| P1 | Anagrafica e Agenda | Flusso integrato con conferme manuali. Familiari, garante e riprogrammazione avanzata da sviluppare. |
| P1 | Cartella clinica | Odontogramma con superfici, problemi e diagnosi, parodontologia a 6 siti, prescrizioni con controllo allergie. Audit clinico e firma qualificata da sviluppare. |
| P1 | Piani di cura | Proposte con fasi, priorità, preventivo stampabile, accettazione o rifiuto motivato e avanzamento. Le voci completate tramite Agenda passano in cartella. |
| P1 | Contabilità | Addebiti, incassi con metodo e ricevuta, rettifiche, rimborsi, storni, imputazioni ed estratto conto. Piani di rateizzazione con scadenzario, fatture numerate con XML FatturaPA e nota di credito. Invio al SdI e conservazione da integrare con un intermediario. |
| P2 | Documenti e imaging | Cartelle, archiviazione, visualizzatore con regolazioni, confronto affiancato e consensi firmati e acquisizione da fotocamera, DICOM e scanner. |
| P2 | Richiami e comunicazioni | Lista operativa con ultimo contatto, ricorrenze, regole automatiche da prestazione, messaggio da copiare e contatti multipli. Invii automatici dei richiami da sviluppare. |
| P2 | Assicurazioni | Coperture primaria e secondaria, franchigie, massimali, pratiche con motivo di rifiuto e ripresentazione, modulo stampabile, elenco di lavoro e rimesse. Invio elettronico da sviluppare. |
| P2 | Report operativi | Riepilogo giornaliero con grafico e sei report analitici con CSV. Filtri per sede richiedono le anagrafiche corrispondenti. |
| P3 | Integrazioni con dispositivi e sistemi esterni | JSON versionato con importazione verificata, FHIR R4, HL7 v2 ADT, iCalendar, CSV di anagrafiche e agenda. API FHIR R4 con token, interfaccia HL7 v2 continua via MLLP e collegamenti configurabili a programmi terzi. Acquisizione diretta da dispositivi (TWAIN) da sviluppare. |

Il flusso integrato si prova con il server Node.js locale. GitHub Pages può servire l’HTML e gli asset, mentre anagrafica e agenda interattive usano le API locali e SQLite.

## Regole verificate nel sorgente

| Aspetto | Comportamento osservato | Riferimento |
|---|---|---|
| Stati | `Scheduled`, `Complete`, `UnschedList`, `Broken`, `Planned`, `PtNote`, `PtNoteCompleted`. `None` è un valore sentinella e `ASAP` è obsoleto. La conferma è un campo distinto. | [ApptStatus](https://github.com/OpenDental/opendental/blob/d804c19546233593d8a66af0591ed118a9e2c794/OpenDentBusiness/Db/Enumerations.cs#L460-L478) · [Appointment](https://github.com/OpenDental/opendental/blob/d804c19546233593d8a66af0591ed118a9e2c794/OpenDentBusiness/TableTypes/Appointment.cs#L13-L50) |
| Durata e collisioni | `Pattern` rappresenta blocchi di cinque minuti. L'autoconflitto viene escluso. Il controllo può considerare il solo inizio o l'intero intervallo, a seconda del flusso. Il pilota usa l'intero intervallo nella poltrona scelta. | [TryAdjustAppointment](https://github.com/OpenDental/opendental/blob/d804c19546233593d8a66af0591ed118a9e2c794/OpenDentBusiness/Data%20Interface/Appointments.cs#L4054-L4149) · [HasValidStartTime](https://github.com/OpenDental/opendental/blob/d804c19546233593d8a66af0591ed118a9e2c794/OpenDental/Main%20Modules/ControlAppt.cs#L4153-L4176) |
| Blocchi | Consentire la sovrapposizione fra appuntamenti non annulla i blocchi di agenda. Un blocco `NoSchedule` impedisce la prenotazione. Un tipo di appuntamento con una lista esplicita accetta soltanto i tipi di blocco presenti nella lista. | [Blocchi](https://github.com/OpenDental/opendental/blob/d804c19546233593d8a66af0591ed118a9e2c794/OpenDentBusiness/Data%20Interface/Appointments.cs#L4345-L4368) · [Spostamento da agenda](https://github.com/OpenDental/opendental/blob/d804c19546233593d8a66af0591ed118a9e2c794/OpenDental/Main%20Modules/ControlAppt.cs#L4402-L4415) |
| Permessi | Creazione, modifica, spostamento ed eliminazione hanno permessi distinti. I flussi degli appuntamenti completati usano permessi dedicati e possono imporre ulteriori restrizioni. | [Editor](https://github.com/OpenDental/opendental/blob/d804c19546233593d8a66af0591ed118a9e2c794/OpenDental/Forms/FormApptEdit.cs#L162-L198) · [Spostamento](https://github.com/OpenDental/opendental/blob/d804c19546233593d8a66af0591ed118a9e2c794/OpenDental/Logic/AppointmentL.cs#L337-L389) · [Eliminazione](https://github.com/OpenDental/opendental/blob/d804c19546233593d8a66af0591ed118a9e2c794/OpenDental/Main%20Modules/ControlAppt.cs#L1108-L1127) |
| Disdetta ed eliminazione | Contrassegnare come saltato o disdetto è distinto dall'eliminazione. L'eliminazione aggiorna riferimenti di procedure e laboratorio e registra lo storico. Le integrazioni e le preferenze possono aggiungere effetti. | [Disdetta](https://github.com/OpenDental/opendental/blob/d804c19546233593d8a66af0591ed118a9e2c794/OpenDental/Logic/AppointmentL.cs#L60-L125) · [Delete](https://github.com/OpenDental/opendental/blob/d804c19546233593d8a66af0591ed118a9e2c794/OpenDentBusiness/Data%20Interface/Appointments.cs#L3730-L3801) |

## Matrice di collaudo

Usare due poltrone fittizie, un appuntamento A nella poltrona 1 dalle 09:00 alle 09:20 e un blocco dalle 09:05 alle 09:25.

| Caso | Esito atteso nel Web | Stato |
|---|---|---|
| Richiesta dalle 09:10 alle 09:20 nella poltrona 1 | Restituisce conflitto. | Test di dominio e HTTP |
| Richiesta dalle 09:20 alle 09:30 o nella poltrona 2 | Nessun conflitto con A. | Test di dominio |
| Spostamento di A con il proprio identificativo | A è escluso dal confronto. | Test di dominio |
| Sovrapposizioni abilitate, poltrona con blocco vietato | Il blocco impedisce comunque la prenotazione. | Test di dominio |
| Tipo di appuntamento con lista esplicita di blocchi ammessi | Un tipo di blocco assente dalla lista produce conflitto. | Test di dominio |
| Creazione, modifica, spostamento, disdetta ed eliminazione | Il dominio restituisce il permesso richiesto per l'azione e lo stato. | Test di dominio |
| Creazione, spostamento, disdetta ed eliminazione dalla UI e dall’API | I dati tornano con la versione aggiornata. La disdetta libera la fascia e conserva la riga. L’eliminazione rimuove la riga. | Test HTTP e prova in Chromium |
| Tentativo di movimento o eliminazione senza permesso | L'API respinge la richiesta e non cambia i dati. Verificare anche il caso completato. | Da testare con API e storage |
| Due richieste concorrenti sullo stesso intervallo | Con sovrapposizione disabilitata una sola prenotazione è confermata. | Test HTTP e SQLite |
| Disdetta ed eliminazione di una prenotazione collegata | Confrontare storico e riferimenti a procedure e laboratorio con il desktop. | Da collaudare su copia di prova |
| Ricerca disponibilità per operatore su più poltrone | Confrontare le fasce riservate al dentista e all'igienista con i test desktop. | Da sviluppare e collaudare |

## Esecuzione

Dalla radice del repository:

```sh
npm --prefix web ci
node --test web/modules/*/*.test.mjs
```

Le funzioni di dominio ricevono intervalli e prenotazioni già normalizzati. La demo conserva gli istanti in UTC e li mostra nel fuso dello studio. I filtri per operatore, poltrona e stato si applicano a griglia, elenco e settimana. Gli utenti con scrittura sull'Agenda possono salvare fino a 12 configurazioni personali.

La ricerca di disponibilità può considerare più poltrone e più operatori, e propone fino a 12 fasce in ordine cronologico. Il **Tipo di appuntamento** della ricerca propone la sua durata ed esclude le fasce con blocchi non prenotabili o che ammettono solo altri tipi, con le stesse regole della prenotazione; spostando una visita o anticipandola dalla lista d’attesa vale il tipo della visita, e lo stesso vale per la prenotazione online (`GET /api/agenda/openings?typeId=…`). L’orario scelto apre la prenotazione con il tipo già indicato. Dalla fascia liberata dopo una disdetta si possono individuare candidati della lista d'attesa e, con il permesso di inviare messaggi e un gateway SMS configurato, **Invia SMS ai pazienti compatibili** mette in coda un SMS con data e ora della fascia per ciascuno: i pazienti senza consenso agli SMS, deceduti o senza numero internazionale vengono saltati e indicati. Il messaggio compare nei **Messaggi** del paziente, la risposta arriva nella stessa conversazione e la prenotazione resta allo staff con **Anticipa visita** (`POST /api/agenda/waitlist-offers` con `operatoryId`, `startMinute`, `duration`, `entryIds`; la fascia viene ricontrollata prima dell’invio). Il nuovo orario viene ricontrollato prima di salvare l'anticipo. La sala d'attesa raccoglie gli arrivi con il tempo trascorso e l'accomodamento alla poltrona.

I turni e le fasce di blocco si possono ripetere in giorni della settimana selezionati. Le singole occorrenze rimangono modificabili e il salvataggio della serie è atomico. Le fasce informative si vedono nel calendario e consentono di prenotare. Le fasce bloccanti proteggono la disponibilità della risorsa.

Ogni blocco ha un **tipo** scelto fra le voci attive di **Tabelle → Definizioni → Tipi di blocco**; la griglia lo mostra con nome e colore del tipo. All’avvio i blocchi esistenti diventano **Bloccante** (non prenotabile) o **Informativo**, due voci che non si possono eliminare. Un tipo non prenotabile impedisce la prenotazione; un tipo con tipi di appuntamento ammessi rifiuta le visite di altri tipi (messaggio «Il blocco in questa fascia ammette solo altri tipi di appuntamento.») e non si può creare sopra visite incompatibili. Cambiare l’opzione «non prenotabile» di un tipo aggiorna i blocchi che lo usano.

In **Disponibilità**, **Copia** o **Taglia** mette un blocco negli appunti della pagina; **Incolla** lo posa su un altro giorno, ora e poltrona (o operatore), anche in serie per N giorni o settimane. La serie è tutto o niente: se un’occorrenza va in conflitto non si salva nulla e il messaggio indica la data. Il taglio elimina l’originale solo dopo l’incolla riuscito. **Svuota i blocchi** toglie, dopo conferma, tutti i blocchi del giorno o di una sola poltrona; turni e visite restano. Incolla e svuota finiscono nel registro delle modifiche. API: `POST /api/tables/agenda/paste` (`sourceId`, `version`, `cut`, `startMinute` della prima occorrenza, `operatoryId` o `providerId`, `count`, `unit` `day`|`week`) e `POST /api/tables/agenda/clear` (`date`, `operatoryId` facoltativo).

## Promemoria e conferma via SMS ed e-mail

La demo locale apre la schermata del promemoria con l’invio disattivato. Ogni gateway è un endpoint HTTPS che riceve JSON, con la chiave Bearer letta da un file:

| Variabile | Uso |
|---|---|
| `AGENDA_SMS_ENDPOINT`, `AGENDA_SMS_KEY_FILE` | Gateway SMS |
| `AGENDA_EMAIL_ENDPOINT`, `AGENDA_EMAIL_KEY_FILE` | Gateway e-mail; il mittente è l’e-mail di **Tabelle → Dati dello studio** |
| `AGENDA_WEBHOOK_SECRET_FILE` | Segreto per la ricezione delle risposte |
| `OPENDENTAL_PUBLIC_ORIGIN` | Origine HTTPS pubblica, con OIDC: aggiunge il link di conferma e il link generale di prenotazione |

Il gateway SMS riceve `to` in formato internazionale e `text`; quello e-mail riceve `from`, `to`, `subject` e `text`. Entrambi devono trattare `Idempotency-Key` come identificatore univoco di invio, così un tentativo ripetuto dopo un timeout non genera un doppione. Una risposta 2xx indica che il gateway ha accettato il messaggio. L’orario nel messaggio usa il fuso salvato in **Tabelle → Impostazioni dello studio** (iniziale da `OPENDENTAL_TIMEZONE`, predefinito `Europe/Rome`).

**Tabelle → Promemoria automatici** contiene la regola dello studio: stato, canale (SMS, e-mail o preferito del paziente), ore di anticipo e secondo promemoria facoltativo. Vale per ogni visita futura dei pazienti che in anagrafica hanno dato il consenso esplicito al canale. Senza origine pubblica il messaggio parte senza link.

In agenda, **Promemoria** permette di cambiare canale e anticipo per una visita o di escluderla dalla regola. Il promemoria non si attiva, e non parte se già in coda, per un paziente con consenso negato o con data del decesso. Lo spostamento o la disdetta revocano il link precedente. Con «Riprogramma il promemoria se cambia l’orario» attivo, lo spostamento crea un nuovo promemoria e un nuovo link, purché il recapito del paziente sia invariato. La lista conferme si filtra anche per esito del promemoria. Il link consente al paziente di confermare con un clic su «Conferma la visita». La conferma compare nello storico dell’appuntamento.

## Prova degli agenti gratuiti del 3 dicembre 2026

| Agente | Incarico | Esito |
|---|---|---|
| OpenCode con DeepSeek V4.1 Flash Free | Mappa di stati e regole. | Nessun report prodotto. La richiesta minima di verifica ha restituito «Free usage limit reached». |
| GitHub Copilot CLI Free | Matrice di collaudo. | Nessun report prodotto. La CLI richiedeva autenticazione GitHub. |

Codex ha verificato il sorgente pubblico e scritto la mappa, la matrice e il codice. Il pilota non ha prodotto misure di risparmio o di qualità dei due agenti.
