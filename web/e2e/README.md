# Test end-to-end e prova di carico

I test end-to-end pilotano l’interfaccia reale con `playwright-core` e il Chrome installato sul computer. Non scaricano browser. Ogni test avvia una demo in memoria su una porta libera e usa solo dati fittizi. `startDemo(context, options)` accetta anche una funzione dell’archivio che restituisce le opzioni del server, per usare gli utenti dell’archivio.

Dalla cartella `web`, dopo `npm ci`:

```powershell
npm run test:e2e
```

Il comando esegue `node --test --test-isolation=none e2e/*.test.mjs`. Per usare un altro browser Chromium, imposta `OPENDENTAL_E2E_BROWSER` con il percorso dell’eseguibile. Per vedere il browser durante il test, imposta `OPENDENTAL_E2E_HEADED=1`. La suite dei moduli (`npm test`) resta separata e non richiede un browser.

| File | Flusso verificato |
|---|---|
| `edition.test.mjs` | Modalità di produzione in italiano e portoghese: nessuna scritta dimostrativa nei moduli e nella stampa dell’estratto conto |
| `billing.test.mjs` | Piano accettato e appuntamento, completamento della visita dall’agenda, addebito, fattura, download dell’XML FatturaPA e prestazione sull’odontogramma |
| `account-billing.test.mjs` | Estratti conto dei nuclei: sollecito, filtri ed esclusioni, revisione, invio per e-mail e stampa, ristampa, impostazioni; crediti per nominativo con tipo di fatturazione e apertura del conto |
| `insurance-recalls.test.mjs` | Copertura, pratica, invio, pagamento e incasso in Contabilità; richiamo dall’interfaccia, anteprima della campagna, invio simulato ed esclusione al secondo passaggio |
| `insurance-payments.test.mjs` | Pratiche di più pazienti: dati mancanti, invio e annullamento in blocco, stampa ed etichette; pagamento della compagnia con quadratura e documento; distinta di versamento con stampa, PDF, e-mail, modifica ed eliminazione; prestazioni senza pratica |
| `inventory.test.mjs` | Magazzino: segnalazioni, fornitore, articoli con giacenza scritta nell’elenco, quantità proposte, ordine con ricezione parziale e totale, stampe e attrezzature |
| `visits.test.mjs` | Visita completata senza piano con prestazione dal listino, annullamento motivato di una prestazione della Cartella, una sola prestazione da addebitare, riprogrammazione della visita disdetta da **Da riprogrammare** |
| `studio.test.mjs` | Accesso locale con ruoli amministratore e reception, tipo di appuntamento e poltrona da **Gestione**, fuso e orari di apertura dello studio, prenotazione con tipo e tempo dell’assistente alle 10:00 ora di Roma, scheda colorata e ore di chiusura in griglia |
| `definitions.test.mjs` | Nuove voci in **Gestione › Definizioni** usate da avvisi, note, cartelle, conferme e prestazioni; **Storico** dell’appuntamento; listino copiato, modificato, variato e importato da CSV, assegnato a operatore e paziente, con il prezzo risolto in Contabilità e Piani di cura |
| `staff.test.mjs` | Due persone collegate insieme: elenco con sottoelenco, attività assegnata con promemoria settimanale, avviso a comparsa, risposta, allegato, storico, viste e ricerca, copia ed eliminazione; messaggi a persona e postazione, conferma di lettura e nuovo messaggio predefinito dalle Definizioni |
| `timeclock.test.mjs` | Timbrature: entrata, pausa, pranzo e nota propria; aggiunta e correzione da chi gestisce, ferie, straordinario, codice paga, periodi in serie, stampa, CSV, vista del giorno e storico visto dalla persona |
| `communications.test.mjs` | Con un gateway SMS sintetico: campagna nella coda, invio non riuscito e riprovato, risposta del paziente dal webhook, conversazione in **Messaggi**, STOP che blocca l’invio; regola dei promemoria e prenotazione online da **Gestione**, link personale aperto senza sessione, richiesta approvata da **Richieste online** |
| `patients.test.mjs` | Unione di due schede duplicate da **Verifica duplicati** con anteprima dei dati spostati; avvisi della scheda con icona ed etichetta per Medico, Attenzione e Informazione |
| `patient-profile.test.mjs` | Scheda anagrafica estesa con recapiti, e-mail aggiuntive, tipo di fatturazione, operatori, pronome e foto del paziente con caricamento e rimozione |
| `access.test.mjs` | Account locale con TOTP: codice dopo la password, codice errato, accesso, avviso di inattività, **Resta connesso** e ritorno all’accesso alla scadenza (orologio simulato nel browser e nel server). In **Gestione › Utenti e gruppi** l’amministratore crea un gruppo di sola consultazione e un utente con password provvisoria; al primo accesso l’utente vede solo il **Profilo**, cambia la password e torna all’agenda senza i comandi non consentiti |
| `interop.test.mjs` | Collegamenti a programmi configurati in **Gestione**, modello non ammesso rifiutato, avvio dalla scheda in una nuova scheda del browser, file di avvio scaricato da Documenti; coda HL7 in **Scambio dati** consegnata a un ricevitore MLLP locale, dettaglio e reinvio |
| `free-slots.test.mjs` | Posti liberi nella griglia del giorno con etichetta e fondo leggero, interruttore **Mostra posti liberi** conservato nel browser, prenotazione dalla fascia libera, trascinamento delle visite sopra le fasce e utente in sola lettura senza prenotazione |
| `checkin.test.mjs` | **Codice QR di accettazione** dal menu di una visita di oggi, link aperto in una nuova pagina, conferma della data di nascita e visita in sala d’attesa in agenda |

## Prova di carico

```powershell
node web/e2e/load.mjs 5000 730
```

Lo script popola un archivio in memoria con il numero di pazienti e di giorni indicati: 32 appuntamenti per giorno feriale su due poltrone e movimenti contabili. Poi misura cinque volte ogni richiesta principale via HTTP e riporta mediana, massimo e dimensione della risposta. Il popolamento usa le funzioni dell’archivio e richiede alcuni minuti.
