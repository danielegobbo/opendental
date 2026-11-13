esecutore: opencode
compito: C8-modifiche-upstream
stato: completato
aggiornato: 2026-11-12 14:43
fatto: creato docs/modifiche-upstream.md (93 righe) con i 14 file di Open Dental modificati dal fork, presi da `git diff --numstat --diff-filter=M d804c19 local/24_3`: 6 .csproj (commit 2194a54, +58/-52) e 8 .cs (commit ef7a130, +0/-3, e 3b8359b, +7/-9); totale 65 righe aggiunte / 64 rimosse (il commit 2194a54 intero è +184/-52 su 8 file perché crea anche .gitignore e BUILD-NOTES.md, che sono file nuovi del fork), nessun file cancellato o rinominato (--diff-filter=DRT vuoto)
- per ogni file: percorso, commit (hash + titolo), righe +/-, motivo in una frase, rischio con il perché (1 alto: OpenDental.csproj; 3 medi: xDataConnectionBase, OpenDentBusiness, WpfControlsOD; 10 bassi)
- motivi verificati leggendo i diff (`git show`), non dedotti: conversione dei ProjectReference ai progetti proprietari in Reference+HintPath su `Required dlls\` (DLL già presenti in d804c19) e pulizia warning CS0105 (3 using duplicati) e CS0168 (7 catch + 2 locali); numeri di riga presi da `git diff -U0`
- controlli automatici fatti: 14/14 righe con commit che coincide con `git log --oneline d804c19..local/24_3 -- <file>`; 14/14 file presenti nella tabella; 38 file nuovi elencati in coda; nessun "file in più" non richiesto
- in fondo: sezione "Come aggiornare questo file" (procedura di merge + una riga per i tre commit che porterebbero il marcatore `[upstream]`, che nessun commit attuale ha) e sezione "File nuovi del fork" (solo elenco)
- sola lettura su tutto il resto: nessun comando git di scrittura, nessuna build, database non avviato; git status mostra modificati solo STATO-opencode.md e il nuovo docs/modifiche-upstream.md
in corso: niente
prossimo: nessuno
