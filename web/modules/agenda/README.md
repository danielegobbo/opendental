# Pilota Agenda

Riferimento pubblico: Open Dental 24.3.63.0, commit `d804c19546233593d8a66af0591ed118a9e2c794`. Il prototipo copre le regole del dominio in JavaScript. Le prove usano prenotazioni sintetiche e non richiedono un database.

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
| Richiesta dalle 09:10 alle 09:20 nella poltrona 1 | Restituisce conflitto. | Test di dominio |
| Richiesta dalle 09:20 alle 09:30 o nella poltrona 2 | Nessun conflitto con A. | Test di dominio |
| Spostamento di A con il proprio identificativo | A è escluso dal confronto. | Test di dominio |
| Sovrapposizioni abilitate, poltrona con blocco vietato | Il blocco impedisce comunque la prenotazione. | Test di dominio |
| Tipo di appuntamento con lista esplicita di blocchi ammessi | Un tipo di blocco assente dalla lista produce conflitto. | Test di dominio |
| Creazione, modifica, spostamento, disdetta ed eliminazione | Il dominio restituisce il permesso richiesto per l'azione e lo stato. | Test di dominio |
| Tentativo di movimento o eliminazione senza permesso | L'API respinge la richiesta e non cambia i dati. Verificare anche il caso completato. | Da testare con API e storage |
| Due richieste concorrenti sullo stesso intervallo | Con sovrapposizione disabilitata una sola prenotazione è confermata. | Da testare con transazione persistente |
| Disdetta ed eliminazione di una prenotazione collegata | Confrontare storico e riferimenti a procedure e laboratorio con il desktop. | Da collaudare su copia di prova |
| Ricerca disponibilità per operatore su più poltrone | Confrontare le fasce riservate al dentista e all'igienista con i test desktop. | Da sviluppare e collaudare |

## Esecuzione

Dalla radice del repository:

```sh
node --test web/modules/agenda/agenda.test.mjs
```

Le funzioni ricevono intervalli e prenotazioni già normalizzati. La persistenza e l'API dovranno fornire le prenotazioni che occupano uno slot, convertire gli orari locali, verificare i permessi effettivi dell'utente e eseguire controllo e scrittura in una sola transazione. La ricerca di una poltrona alternativa e le eccezioni dei singoli flussi desktop restano fuori dal prototipo.

## Prova degli agenti gratuiti del 3 dicembre 2026

| Agente | Incarico | Esito |
|---|---|---|
| OpenCode con DeepSeek V4.1 Flash Free | Mappa di stati e regole. | Nessun report prodotto. La richiesta minima di verifica ha restituito «Free usage limit reached». |
| GitHub Copilot CLI Free | Matrice di collaudo. | Nessun report prodotto. La CLI richiedeva autenticazione GitHub. |

Codex ha verificato il sorgente pubblico e scritto la mappa, la matrice e il codice. Il pilota non ha prodotto misure di risparmio o di qualità dei due agenti.
