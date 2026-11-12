esecutore: opencode
compito: C7-percorsi-installazione
stato: completato
aggiornato: 2026-11-12 12:52
fatto: percorsi aggiornati da C:\OpenDental a D:\Progetti\OpenDental nei tre file autorizzati; nessun'altra riga toccata (git diff: 6 righe cambiate in totale); sintassi di install-local.ps1 verificata col parser PowerShell (0 errori), script non eseguito
- install-local.ps1: riga 13 (descrizione .PARAMETER Target), riga 31 (.EXAMPLE), riga 38 (default di $Target), riga 77 (messaggio d'errore per i privilegi di amministratore); riga 72 e il controllo su "Program Files" invariati
- BUILD-NOTES.md: riga 89, esempio `.\install-local.ps1 -Target D:\Progetti\OpenDental -Launch`
- docker/README.md: riga 47, stesso esempio
- nota: i tre file sono LF (non CRLF) e UTF-8 senza BOM, sia prima sia dopo; le terminazioni di riga sono rimaste quelle originali, il diff git mostra solo le 6 righe cambiate
in corso: niente
prossimo: nessuno
