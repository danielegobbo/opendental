esecutore: codex
compito: C9-build-script
stato: parziale
aggiornato: 2026-11-12 14:40
fatto: Creato e riletto build.ps1; sintassi PowerShell verificata; effettuata una sola prova Release senza Install, Launch, Rebuild o Restore; ISTRUZIONI.md riletto prima della chiusura.
in corso: nessuno
prossimo: Verifica del coordinatore sul fallimento MSBuild e sui processi residui; dettagli in DOMANDE.md. Nessun rilancio automatico.

## Prova eseguita

- Comando: .\build.ps1, il 2026-11-12 alle 14:38.
- Exit code: 1; durata interna: 8,62 secondi (8,94 secondi osservati dal tool).
- MSBuild trovato con vswhere: C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\MSBuild\Current\Bin\MSBuild.exe.
- Restore saltato per packages presente; temporanei e log impostati sotto D:\Progetti\opendental-src\.build-tmp.
- Arresto al primo progetto, OpenDental.csproj Release x86. Messaggio: Comando fallito (codice 1). Nessuna diagnostica MSBuild utile: log completo di 116 byte, log warning/errori di 3 byte ciascuno (solo BOM).
- Warning raccolti: 0. Errori MSBuild raccolti: 0. Questo NON significa build riuscita o assenza di errori: il processo ha restituito 1 prima di produrre diagnostiche.
- Log: .build-tmp/logs/20261112-143817-008-22596/.
- Output gia presente: OpenDental.exe; Hunspellx86.dll (537600 byte); Hunspellx64.dll (592384 byte); Direct2dWrapper.dll (28672 byte). La prova non ha raggiunto la compilazione nativa o la copia, quindi questi file non sono attestati come prodotti/aggiornati dalla prova.
- Osservati successivamente 130 processi MSBuild attivi (~2548 MB complessivi). La lettura della parentela via Get-CimInstance e stata negata con Accesso negato: nessun aggiramento, nessuna terminazione indiscriminata. Segnalato al coordinatore.

## Verifiche statiche e limiti

- Letti CLAUDE.md, BUILD-NOTES.md, install-local.ps1 e proposta-miglioramenti P2; nessuno di questi file modificato.
- Script con i parametri richiesti, restore condizionale, due progetti/piattaforme, sorgenti DLL dell'installer, log separati e riepilogo. Temporanei configurati nell'ambiente Process e ripristinati nel finally; nessuna modifica persistente User/Machine.
- Intermedi C++ indirizzati sotto .build-tmp; evento post-build C++ disattivato dalla riga di comando per evitare copie Debug a cartelle upstream esterne. La copia delle tre DLL e gestita dallo script. Proprieta PostBuildEventUseInBuild verificata nei target VC locali.
- Sintassi e CRLF verificati; script riletto. Non collaudati: successo end-to-end, Debug, Rebuild, restore NuGet/rete, fallback senza vswhere, errori tool mancanti, copia DLL e installazione/avvio. Ripristino delle variabili verificato nel codice, non misurato dopo l'uscita del processo della prova.
- Nessun progetto o altro sorgente esistente modificato, nessun database o applicazione avviato. Causa della build fallita non accertata; domanda registrata, nessuna seconda build.
