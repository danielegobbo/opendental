# Pilota Agenda

Riferimento pubblico: Open Dental 24.3.63.0, commit `d804c19546233593d8a66af0591ed118a9e2c794`. La demo implementa un flusso web in JavaScript. Le prove usano prenotazioni sintetiche e SQLite integrato in Node.js.

## Demo web locale

La demo collega l’Anagrafica all’Agenda. Registra o cerca un paziente per nome, cognome o telefono, poi seleziona la scheda. Crea un appuntamento cliccando una fascia della griglia, usando il pulsante della poltrona o scegliendo orario e poltrona da Nuovo appuntamento. La visita compare sia nell’agenda giornaliera sia nella scheda paziente. Puoi poi spostarla, disdirla o eliminarla dall’Agenda. Tutti gli orari a schermo sono UTC. Usare soltanto dati fittizi.

L’archivio aggiunge automaticamente il collegamento al paziente al primo avvio. Gli appuntamenti delle versioni precedenti conservano il nome inserito e rimangono modificabili nella loro agenda. Il collegamento alla scheda richiede un identificativo paziente e gli omonimi restano separati.

Dalla radice del repository, con Node.js 24:

```sh
node web/modules/agenda/server.mjs
```

Aprire [127.0.0.1:3080](http://127.0.0.1:3080). Il server ascolta sulla sola interfaccia locale. Per impostazione predefinita salva il database SQLite in `~/.opendental-web-demo/agenda.sqlite`. Le variabili `AGENDA_DB` e `AGENDA_PORT` impostano rispettivamente percorso e porta. Il valore `:memory:` crea una demo che riparte vuota.

Il progetto ha moduli distinti per regole di collocamento, mappa dei permessi, archivio, API e interfaccia. Per il pilota l’interfaccia usa i componenti nativi del browser e JavaScript senza dipendenze esterne. La modalità OIDC usa openid-client sul server. In SQLite il controllo di sovrapposizione e la scrittura avvengono nella stessa transazione. Una versione per appuntamento permette di rifiutare aggiornamenti basati su dati obsoleti.

La demo usa tre poltrone fittizie, appuntamenti di durata da 5 a 540 minuti e disdetta semplificata. Il database storico MariaDB, i ruoli effettivi, i blocchi di agenda configurabili, la ricerca per operatore, lo storico e le notifiche richiedono altre tappe prima dell’uso clinico.

## Cartella clinica

Seleziona un paziente e apri **Cartella clinica**. Puoi salvare l’anamnesi e le allergie, aggiungere note, registrare lo stato di un dente e inserire una prestazione eseguita a scopo dimostrativo. L’odontogramma distingue dentizione permanente e decidua con numerazione FDI. Il catalogo è composto da codici `DEMO-*` e non ha tariffe.

La cartella è legata all’identificativo paziente. SQLite salva anamnesi, note, stati dentali e prestazioni in tabelle dedicate. Il salvataggio di anamnesi e allergie rifiuta una versione superata. Le note e le prestazioni registrate restano in cronologia. La demo salva dati fittizi sul server locale. La modalità OIDC permette accessi per ruolo. Audit clinico completo, firma e integrazione con i dati Open Dental richiedono altre tappe.

Riferimento funzionale: [Chart Module 24.3](https://www.opendental.com/manual243/chart.html).

## Piani di cura e contabilità

Seleziona un paziente e apri **Piani di cura**. Un piano proposto contiene prestazioni dimostrative, priorità, quantità, prezzo unitario in EUR e dente facoltativo. Il totale è calcolato in centesimi. L’accettazione registra la decisione sul piano; una seconda accettazione con la versione precedente viene respinta.

In **Contabilità** puoi registrare addebiti e incassi fittizi e vedere il saldo del paziente. Gli incassi simulati non trasferiscono denaro. L’accettazione del piano non genera movimenti: nel pilota gli addebiti sono registrati manualmente. Avanzamento del piano, collegamento con le prestazioni eseguite, documenti fiscali, ricevute, incassi reali e pratiche assicurative richiedono altre tappe.

## Documenti e immagini

Seleziona un paziente e apri **Documenti e immagini**. Carica PDF, PNG o JPEG dimostrativi fino a 5 MiB. L’elenco mostra nome, tipo, dimensione e data. Puoi visualizzare in anteprima PNG e JPEG e scaricare tutti i formati supportati. I PDF si aprono con un lettore dopo il download.

SQLite conserva i file insieme ai metadati associati all’identificativo paziente. La demo limita l’archivio a 50 file e 25 MiB per paziente e verifica estensione e firma iniziale dei formati. Il modulo gira sul server locale e serve per file fittizi. Acquisizione da dispositivi, DICOM e regole cliniche di conservazione richiedono altre tappe.

## Richiami e comunicazioni

Apri **Richiami e comunicazioni** per vedere la lista dei richiami aperti fino alla data selezionata, compresi quelli scaduti. Dalla lista puoi aprire la scheda paziente. Nel pannello paziente puoi registrare una scadenza, completare o annullare un richiamo e registrare manualmente un contatto con canale, esito e nota facoltativa. Il contatto può essere collegato a un richiamo dello stesso paziente.

Completamento e annullamento tolgono il richiamo dalla lista operativa e mantengono lo storico. La demo conserva tutto in SQLite, usa dati fittizi e non invia email, SMS o telefonate. Ricorrenze automatiche e connettori per invio e conferme sono sviluppi successivi.

## Assicurazioni

Seleziona un paziente e apri **Assicurazioni**. Registra una copertura fittizia con assicuratore, polizza facoltativa, percentuale, periodo di validità e limite facoltativo per singola stima. Scegli la copertura, un piano di cura dello stesso paziente e la data per calcolare quota assicurativa e quota paziente.

La demo applica la percentuale al totale del piano, arrotonda al centesimo e applica il limite della stima, se presente. La data deve rientrare nel periodo della copertura, estremi inclusi. Il calcolo è consultivo, privo di franchigie o coordinamento tra polizze, e non registra addebiti, rimborsi o pratiche. Le regole contrattuali e le integrazioni con assicuratori vanno definite per il mercato di destinazione.

## Report operativi

In **Report operativi**, scegli un intervallo inclusivo in UTC fino a 366 giorni. Il report mostra totali e dettaglio per giorno di appuntamenti attivi, disdette, prestazioni registrate, incassi e addebiti fittizi. Gli appuntamenti sono contati nel giorno di inizio anche se attraversano la mezzanotte. Nei report gli importi sono aggregati in centesimi. Il CSV separato da virgole usa date ISO e importi interi in centesimi. Il report non contiene nominativi.

## Scambio dati e backup

**Scambio dati** scarica un JSON versione 1 con identificativo del paziente, appuntamenti e riferimenti alle prestazioni. Il campo `schema` vale `opendental-web.patient-exchange`. Ogni appuntamento contiene `id`, `beginsAt` in UTC, `durationMinutes`, `operatoryId` e `status`. Ogni prestazione contiene `id`, `code`, `tooth` e `date`. Il file esclude nominativi, recapiti, note, documenti e movimenti. Gli identificativi appartengono alla demo e il formato serve a collaudare un futuro connettore.

Per salvare una copia del database SQLite dimostrativo usa un percorso di destinazione nuovo in una cartella esistente:

```sh
node web/modules/maintenance/backup.mjs ./agenda.sqlite ./backup-agenda.sqlite
```

Per collaudare la copia, avvia una seconda istanza della demo impostando `AGENDA_DB` sul percorso della copia e una porta libera in `AGENDA_PORT`.

## Accesso con Keycloak

Il server parte in modalità demo locale quando manca una configurazione OIDC. Per provare l’accesso autenticato, installa le dipendenze in `web` con `npm ci` e configura un realm Keycloak di prova con dati fittizi.

1. Crea un client OpenID Connect con autenticazione client e Standard Flow attivi. Disattiva Implicit Flow e Direct Access Grants. Imposta come URI di reindirizzamento l’origine pubblica HTTPS seguita da `/auth/callback`.
2. Crea questi **ruoli del client** e assegnali agli utenti. Configura un mapper **User Client Role** per inserire i ruoli di quel client nell’ID token come array `resource_access.<CLIENT_ID>.roles`.
3. Configura il flusso browser Keycloak per richiedere un secondo fattore e associare il completamento MFA all’ACR richiesto, ad esempio `2` con il corrispondente LoA. Verifica che il realm emetta tale valore nell’ID token dopo il secondo fattore. OpenDental Web richiede l’uguaglianza dell’ACR e rifiuta il callback se il valore manca o è diverso.
4. Metti il server Node.js dietro un reverse proxy HTTPS sullo stesso host. Il processo Node ascolta soltanto su `127.0.0.1`. Il proxy deve conservare l’header `Host` dell’origine configurata e non registrare i parametri del callback OIDC.

| Ruolo client | Accesso |
|---|---|
| `reception` | Ricerca e registrazione pazienti, gestione Agenda e Richiami. |
| `clinico` | Ricerca pazienti, sola lettura Agenda, Cartella clinica, Piani di cura e Documenti. |
| `contabilita` | Ricerca pazienti, Contabilità, Assicurazioni e Report operativi. |
| `amministratore` | Consultazione audit tecnico. L’amministrazione identità avviene in Keycloak. |
| `esportazione` | Ricerca pazienti e download JSON. Permesso assegnabile separatamente. |

Una persona può avere più ruoli. Ogni API verifica il permesso lato server. Le richieste di modifica richiedono l’origine HTTPS configurata. L’app usa lo scambio Authorization Code con PKCE e nonce, poi crea un cookie di sessione opaco, sicuro e HttpOnly. La durata è limitata alla scadenza dei token e comunque a otto ore. Le sessioni restano in memoria nel processo Node. L’uscita chiude la sessione dell’app. L’SSO del provider può restare attivo. La modifica di un ruolo in Keycloak entra in vigore dopo il successivo accesso o alla scadenza della sessione corrente.

Configura questi valori nell’ambiente del servizio. Fornisci il segreto del client tramite il gestore dei segreti del servizio.

| Variabile | Esempio |
|---|---|
| `OPENDENTAL_AUTH` | `oidc` |
| `OPENDENTAL_PUBLIC_ORIGIN` | `https://odontoiatria.example.org` |
| `OPENDENTAL_OIDC_ISSUER` | `https://identita.example.org/realms/studio` |
| `OPENDENTAL_OIDC_CLIENT_ID` | `opendental-web` |
| `OPENDENTAL_OIDC_CLIENT_SECRET` | Segreto del client Keycloak |
| `OPENDENTAL_OIDC_ACR` | `2` |

Dalla radice del repository avvia `node web/modules/agenda/server.mjs` e apri l’origine HTTPS configurata. In modalità OIDC, **Audit accessi** mostra gli ultimi 100 eventi. L’audit SQLite registra soggetto OIDC, operazione, riferimento quando presente ed esito HTTP. Evita corpi delle richieste, contenuti clinici, codici di accesso e token. È un audit dimostrativo a livello richiesta; conservazione, monitoraggio e protezione da manomissioni richiedono una configurazione separata prima dell’uso in studio.

Fonti per la configurazione: [Keycloak Server Administration Guide](https://www.keycloak.org/docs/latest/server_admin/) e [OpenID Client](https://github.com/panva/openid-client).

## Ordine di sviluppo

| Priorità | Modulo | Stato |
|---|---|---|
| P0 | Utenti, ruoli, sedi, audit e backup | Accesso OIDC, permessi, audit dimostrativo e backup. Collaudo sul realm dello studio, sedi e audit di produzione da completare. |
| P1 | Anagrafica e Agenda | Primo flusso integrato. Familiari, garante, conferme e riprogrammazione avanzata da sviluppare. |
| P1 | Cartella clinica | Primo flusso dimostrativo. Parodontologia, superfici dentali, audit clinico e firma da sviluppare. |
| P1 | Piani di cura | Proposte con voci, priorità, preventivo e accettazione. Avanzamento e collegamento alle prestazioni da sviluppare. |
| P1 | Contabilità | Addebiti, incassi simulati e saldo. Ricevute e collegamento alle prestazioni da sviluppare. |
| P2 | Documenti e imaging | Allegati PDF, PNG e JPEG, elenco, anteprima e download. DICOM e dispositivi da sviluppare. |
| P2 | Richiami e comunicazioni | Scadenze, lista operativa, chiusura e storico manuale per paziente. Invii e ricorrenze automatiche da sviluppare. |
| P2 | Assicurazioni | Coperture associate al paziente e stima delle quote sui piani. Pratiche e integrazioni da sviluppare. |
| P2 | Report operativi | Appuntamenti, prestazioni, incassi e addebiti per giorno, con esportazione CSV. Filtri per operatore e sede richiedono le anagrafiche corrispondenti. |
| P3 | Integrazioni con dispositivi e sistemi esterni | Esportazione JSON versionata per scambio dati. Connettori per laboratori, imaging, dispositivi e gestionali da definire per ciascun sistema. |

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

Le funzioni di dominio ricevono intervalli e prenotazioni già normalizzati. La demo conserva gli orari UTC e include nel controllo solo gli appuntamenti attivi. Per la parità con il desktop restano da gestire gli orari locali, i permessi effettivi, la ricerca di una poltrona alternativa e le eccezioni dei singoli flussi.

## Prova degli agenti gratuiti del 3 dicembre 2026

| Agente | Incarico | Esito |
|---|---|---|
| OpenCode con DeepSeek V4.1 Flash Free | Mappa di stati e regole. | Nessun report prodotto. La richiesta minima di verifica ha restituito «Free usage limit reached». |
| GitHub Copilot CLI Free | Matrice di collaudo. | Nessun report prodotto. La CLI richiedeva autenticazione GitHub. |

Codex ha verificato il sorgente pubblico e scritto la mappa, la matrice e il codice. Il pilota non ha prodotto misure di risparmio o di qualità dei due agenti.
