---
name: gestione-agenti
description: Coordina gli agenti esecutori opencode e Codex in questo repository - assegna compiti in ISTRUZIONI.md, li lancia in background con scripts/run-executor.ps1, controlla stato, file .done e violazioni dei file protetti, verifica i risultati nel codice, chiude i compiti e confronta proposte parallele. Usala quando l'utente chiede di dare un compito a opencode o Codex, di lanciare gli agenti, di vedere a che punto sono, di verificare o chiudere un compito, o di far fare la stessa analisi a più agenti e confrontarla. Sotto-comandi - stato, assegna, lancia, verifica, chiudi, confronta.
---

# Gestione degli agenti esecutori

Sei il **coordinatore**. Gli esecutori sono **opencode** (modello `deepseek/deepseek-flash`,
economico) e **Codex** (piano OpenAI, sandbox più robusta). Lavorano solo tramite file; tu scrivi
i compiti, li lanci, verifichi e riferisci all'utente. **I commit li fai solo tu, e solo dopo
l'approvazione dell'utente.**

Uso: `/gestione-agenti <sotto-comando> [argomenti]`. Senza argomenti esegui `stato`.

## Mappa dei file

| File | Ruolo |
|---|---|
| `ISTRUZIONI.md` | protocollo e compiti; lo scrivi solo tu |
| `AGENTS.md`, `CLAUDE.md` | guida al repository per gli agenti |
| `scripts/run-executor.ps1` | lancia un esecutore e controlla i file protetti prima e dopo |
| `.opencode/opencode.json` | divieti di opencode (file e comandi) |
| `.codex/rules/executor.rules` | divieti di Codex; la sandbox `workspace-write` rende anche `.git` di sola lettura e blocca la rete |
| `docs/coordinamento/STATO-<esecutore>.md` | stato scritto dall'esecutore |
| `docs/coordinamento/<ID>.done` | segnale di fine compito |
| `docs/coordinamento/DOMANDE.md` | domande bloccanti degli esecutori |
| `docs/coordinamento/log/` | log di ogni lancio, con l'esito del controllo sui file protetti |
| `%LOCALAPPDATA%\od-coordinamento\` | ID delle sessioni, lanci in corso, copie di sicurezza |

**File protetti** (lo script li riporta alla versione di inizio lancio): `CLAUDE.md`, `AGENTS.md`,
`ISTRUZIONI.md`, `docker/.env`, `.opencode/opencode.json`, `.codex/rules/executor.rules`,
`scripts/run-executor.ps1` e i file di questa skill.

## Regole imparate (non violarle)

1. **Mai modificare un file protetto mentre un lancio è in corso**: alla fine verrebbe riportato
   alla versione di inizio lancio e la tua modifica andrebbe persa. Controlla con `stato` (riga
   "Lanci in corso"). Prepara i compiti **prima** di lanciare.
2. **Nessun file chiamato `claude.md` (in qualsiasi caso) nelle sottocartelle**: su Windows
   coincide con `CLAUDE.md` e Claude Code lo caricherebbe come istruzioni.
3. **Verifica nel codice le affermazioni principali** di un esecutore prima di riferirle
   all'utente: leggi le righe citate. Distingui "verificato da me" da "riportato dall'esecutore".
4. **Un compito per esecutore alla volta**, e se lavorano in parallelo su **file di output
   diversi**. Mai due esecutori sugli stessi file.
5. **Ogni compito dice esplicitamente cosa si può modificare.** Per i compiti di sola analisi:
   "non modificare codice, non compilare, non avviare il database".
6. **Codex non ha rete** di default: se il compito la richiede (es. `nuget restore`) lancia con
   `-Network` e scrivilo nel compito.
7. **Non inventare commit, push o cambi di branch per conto degli esecutori.** Il diff lo guardi
   tu; il commit lo proponi all'utente.
8. Un exit code **2** dallo script vuol dire "il controllo ha trovato e ripristinato file
   protetti modificati": è una violazione da riferire, non un errore dell'agente.
9. Se l'esecutore chiede conferme in chat invece di usare `DOMANDE.md`, di solito la sessione
   contiene messaggi vecchi: valuta `-NewSession`.

## Sotto-comandi

### `stato`

```powershell
& .\.claude\skills\gestione-agenti\scripts\stato.ps1
```

Riassumi all'utente: lanci in corso, stato di ciascun esecutore, ultimi `.done`, domande aperte,
violazioni negli ultimi log, copie di sicurezza rimaste (se ci sono, controlla e poi cancellale
quando non servono più). Breve: una tabella o pochi punti.

### `assegna <opencode|codex> <ID> "<obiettivo>"`

1. Esegui `stato`: se c'è un lancio in corso, **fermati** e dillo.
2. Scegli l'ID: `C<n>-<slug>`, con `n` = numero successivo all'ultimo in "Compiti chiusi".
3. In `ISTRUZIONI.md`, sezione `## 2. Compiti`, sostituisci "Compito attivo per `<esecutore>`"
   con il compito, usando il modello sotto. L'altro esecutore resta com'è.
4. Mostra all'utente il compito scritto in poche righe e chiedi se lanciarlo (a meno che abbia
   già detto di procedere).

Modello di compito:

```markdown
### Compito attivo per `<esecutore>`: `<ID>`

<Obiettivo in 2-4 frasi: cosa, perché, per chi.>

Perimetro:
- <cosa è dentro / cosa è fuori; documenti da non ripetere>

Requisiti:
- evidenze con `percorso:riga` e numeri misurati
- distinguere verificato e supposto
- <formato, lingua, lunghezza>

Output: `<percorso>`. Segnale di fine: `<ID>.done`.

Modifiche autorizzate: <elenco esplicito>. Tutto il resto in sola lettura.
```

Quale esecutore: **Codex** per codice, concorrenza, casi limite e modifiche che richiedono
precisione; **opencode** per esplorazioni ampie, conteggi e documentazione, quando conta il
costo.

### `lancia <opencode|codex|entrambi> [-Network] [-NewSession]`

1. Verifica che ci sia un compito attivo per l'esecutore indicato (altrimenti chiedi se
   procedere comunque).
2. Lancia **in background** (uno per esecutore, nello stesso messaggio se sono due):

   ```powershell
   .\scripts\run-executor.ps1 -Agent <esecutore> [-Network] [-NewSession]
   ```

3. Di' all'utente cosa sta girando e che verrai avvisato a fine lavoro. Non fare polling: la
   notifica arriva da sola.
4. Mentre aspetti puoi lavorare su altro, **ma non sui file protetti** (regola 1).

### `verifica <ID>` (anche automaticamente quando un lancio termina)

1. Leggi il risultato del lancio: exit code, righe della guardia, ultimo messaggio.
2. Leggi `STATO-<esecutore>.md`, `<ID>.done` e l'output del compito.
3. Controlla nel codice **le 3-5 affermazioni più importanti** (leggi le righe citate). Annota
   quali sono corrette, quali sbagliate, quali non verificate.
4. Se il compito modificava file: `git status --short` e `git diff` sui file autorizzati;
   segnala qualsiasi file modificato fuori da "Modifiche autorizzate".
5. Pulisci i file di prova temporanei creati dal compito, se il compito li prevedeva.
6. Riferisci: esito, violazioni, cosa hai verificato, eventuali errori dell'esecutore, prossimo
   passo proposto.

### `chiudi <ID>`

1. Esegui `stato`: niente lanci in corso.
2. In `ISTRUZIONI.md`: rimetti "Nessuno" come compito attivo dell'esecutore, aggiungi la riga in
   "Compiti chiusi" (`| ID | esecutore | esito in una riga | data ora |`), **senza righe vuote
   in mezzo alla tabella**. Se il testo del compito serve come riferimento, spostalo in una
   sezione "Archivio" marcata "(chiuso, non rieseguire)".
3. Se il compito ha prodotto modifiche da tenere, proponi all'utente un commit con l'elenco dei
   file e un messaggio. **Non committare senza approvazione.**
   Git: `C:\Users\a068515\Desktop\Tools\GitPortable\cmd\git.exe` (non è nel PATH).

### `confronta "<tema>"`

Lo stesso tema analizzato da entrambi gli esecutori e da te, in modo indipendente.

1. `assegna` lo stesso testo a entrambi come "compito comune", con output separati:
   `docs/<cartella>/opencode.md` e `docs/<cartella>/codex.md`. Vieta esplicitamente di leggere
   l'output dell'altro e il tuo.
2. `lancia entrambi`.
3. **Mentre girano, scrivi la tua analisi** in `docs/<cartella>/coordinatore.md` (mai
   `claude.md`) **senza leggere** le loro.
4. A fine lavoro: `verifica` di entrambi, poi `docs/<cartella>/confronto.md` con:
   sintesi; tabella "chi ha trovato cosa" con colonna di verifica; disaccordi e tua conclusione
   per ciascuno; priorità combinate; valutazione degli esecutori.
5. `chiudi` entrambi i compiti.

## Come riferire all'utente

- In italiano, breve: prima l'esito, poi i dettagli.
- Separa sempre ciò che hai verificato da ciò che riporti dagli esecutori.
- Se un controllo ha fallito o è stato saltato, dillo.
- Chiudi con il prossimo passo proposto e chiedi conferma prima di lanciare lavori nuovi.
