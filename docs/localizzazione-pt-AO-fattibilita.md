# Analisi di fattibilità — localizzazione di Open Dental per l'Angola (pt-AO)

**Data:** 12 novembre 2026 · **Base:** fork Open Dental 24.3 (`cleanup/warnings`)
**Domanda:** è fattibile usare Open Dental in uno studio dentistico in Angola, in portoghese,
e quanto costa?

---

## 1. Sintesi

**Sì, è fattibile, e la parte linguistica è la più facile.** Open Dental ha già un sistema di
traduzione completo che vive **nel database**, non nel codice: tradurre l'interfaccia non tocca
nessun file sorgente e quindi non crea conflitti con upstream. Windows e .NET supportano già
`pt-AO` (Kwanza, formato data e numeri verificati).

Il lavoro vero non è la lingua, ma **il paese**:

| Livello | Difficoltà | Stima | Note |
|---|---|---|---|
| A. Traduzione dell'interfaccia | media (volume) | 6–10 settimane | 20–40 mila stringhe; zero modifiche al codice |
| B. Contenuti nel database (moduli, definizioni, codici procedura) | media | 2–4 settimane | i codici CDT americani vanno sostituiti |
| C. Formati (valuta, date, numeri) | bassa | 1–2 settimane | `pt-AO` funziona; restano formati data e `$` scritti a mano nel codice |
| D. Adattamento al paese (documento d'identità, indirizzi, assicurazioni) | media | 2–4 settimane | riuso dei campi esistenti, poco codice |
| E. Conformità fiscale e legale angolana | **alta / incognita** | da 0 a 6 mesi | dipende da come si emettono le fatture |

**Totale per un primo studio pilota** (A–D, fatture emesse con un software esterno già
certificato): **circa 3–4 mesi-persona**, di cui metà traduzione.

**Raccomandazione:** procedere, ma **non far emettere le fatture fiscali a Open Dental**.
Usarlo per la parte clinica e gestionale e passare la fatturazione a un software già
certificato in Angola. La certificazione fiscale di Open Dental è il costo più grande, il più
incerto e quello che crea più conflitti con upstream.

---

## 2. pt-AO e pt-PT: davvero equivalenti?

Per un gestionale, **quasi**. Grammatica, terminologia clinica e registro formale sono quelli
del portoghese europeo; il portoghese brasiliano (`pt-BR`) invece è diverso (es. *ecrã* vs
*tela*, *ficheiro* vs *arquivo*, *utilizador* vs *usuário*).

Una differenza da decidere subito: **l'ortografia**. Il Portogallo applica l'Accordo
Ortografico del 1990 (*ação*, *direção*, *ótimo*); per quanto ne so l'Angola **non lo ha
ratificato** e in uso resta l'ortografia precedente (*acção*, *direcção*, *óptimo*). *Da far
confermare a un madrelingua angolano.* Non blocca nulla, ma va scelto prima di tradurre, perché
cambia migliaia di stringhe.

**Proposta:** un'unica traduzione portoghese europea, registrata con cultura `pt-AO`, con
l'ortografia scelta dal cliente. Se in futuro servisse anche il Portogallo, la differenza si
gestisce come seconda cultura (`pt-PT`) partendo dalla stessa base.

---

## 3. Come funziona oggi la localizzazione in Open Dental (verificato nel codice)

### Lingua dell'interfaccia

- Ogni testo visibile passa da `Lan.g(...)` / `Lans.g(...)`
  (`OpenDentBusiness\Data Interface\Lans.cs`). Interi form vengono tradotti in automatico con
  `Lan.F(this)` all'apertura.
- Se la cultura di Windows è `en-US`, la traduzione è saltata del tutto. Con qualsiasi altra
  cultura:
  1. la stringa inglese viene registrata nella tabella **`language`** (chiave
     `ClassType + English`) la prima volta che appare a schermo;
  2. la traduzione viene cercata nella tabella **`languageforeign`**; se manca, si mostra
     l'inglese.
- Le traduzioni sono caricate con `WHERE Culture LIKE 'pt%'`
  (`LanguageForeigns.cs:23`): una traduzione salvata come `pt-AO` **o** `pt-PT` vale per
  entrambe. Se esistessero insieme `pt-BR` e `pt-PT`, quale prevale dipende dall'ordine di
  caricamento: **meglio tenerne una sola**.
- Esiste già un editor delle traduzioni nell'app (`FormTranslation*`) con esportazione in
  SQL della cultura corrente (`FormTranslationCat.cs:85`): le traduzioni si possono quindi
  versionare come file `.sql` e importare in ogni installazione.
- La lingua segue la **cultura di Windows**; la preferenza di database `LanguageAndRegion`
  serve solo ad avvisare se un computer ha una cultura diversa da quella dello studio
  (`FormOpenDental.cs:871`).

**Conseguenza importante per l'upstream:** la traduzione è dati, non codice. Si può fare,
aggiornare e distribuire senza toccare un solo `.cs`.

### Quanto c'è da tradurre (misurato)

| Indicatore | Numero |
|---|---:|
| chiamate `Lan.g` / `Lans.g` / `Lang.g` | **10.827** in 1.037 file |
| form tradotti in blocco (`Lan.F`/`Lang.F`) | **~1.000** |
| messaggi `MsgBox.Show(...)` (tradotti in automatico) | **3.732** |
| `MessageBox.Show("...")` con testo fisso, **non** tradotti | **326** in 132 file |

Stima: **20–40 mila stringhe distinte**, quindi circa **120–250 mila parole**. La chiave
include il nome del form, quindi "OK" o "Paziente" compaiono centinaia di volte: con una
memoria di traduzione il lavoro reale è molto minore del conteggio.

**Problema pratico:** la tabella `language` si riempie **solo man mano che le schermate vengono
aperte**. Non esiste un catalogo completo delle stringhe da dare a un traduttore. Va costruito:

- **estrazione statica** dai sorgenti (chiamate `Lan.g` + testi dei controlli nei
  `*.Designer.cs` e XAML), con uno strumento dedicato: 3–5 giorni; oppure
- **raccolta a runtime**, aprendo tutte le schermate con cultura `pt-AO`: più semplice ma
  incompleta.

Da verificare: Open Dental distribuisce pacchetti di traduzioni preparati dalla comunità per
alcune lingue; se ne esiste uno portoghese (anche `pt-BR`), sarebbe un ottimo punto di
partenza per la terminologia.

### Dipendenza dal paese nel codice (misurato)

| Indicatore | Numero | Significato |
|---|---:|---|
| `CultureInfo.CurrentCulture.Name` | 435 in 130 file | rami di logica per paese |
| controlli `EndsWith("CA")` | ~253 | **Canada**: la localizzazione più profonda esistente |
| controlli per AU, GB, NZ, US | 47 | casi particolari |
| riferimenti a `"pt-…"` | **0** | nessun trattamento specifico per il portoghese |
| `SSN` | 444 in 109 file | numero di previdenza USA |
| `Zip` / `.State` | ~1.040 / ~1.100 | CAP e stato USA |
| formati data `"MM/dd/yyyy"` scritti a mano | 68 in 29 file | ignorano la cultura |
| simbolo `"$"` / formattazione valuta esplicita | ~420 in 109 file | da controllare uno per uno |

Lettura: con una cultura che non è nessuno di quei paesi, Open Dental segue il **percorso
"generico"**, cioè di fatto quello statunitense senza le parti specifiche USA. È già usato così
fuori dal mondo anglofono (ci sono rami per `nl-`). Angola non ha bisogno di rami propri, salvo
casi puntuali.

---

## 4. Il lavoro, livello per livello

### A. Traduzione dell'interfaccia — 6–10 settimane

1. Scegliere l'ortografia (§2) e creare un **glossario** di 300–500 termini (clinici,
   amministrativi, elementi dell'interfaccia), validato da un dentista angolano.
2. Costruire il **catalogo completo** delle stringhe (estrazione statica, vedi sopra).
3. Tradurre: traduzione automatica + **revisione di un madrelingua** con competenze cliniche.
   Prima le schermate di uso quotidiano (agenda, scheda paziente, odontogramma, piano di
   trattamento, conto), poi il resto.
4. Correggere nel codice i **326 `MessageBox.Show` con testo fisso** che vanno visti
   dall'utente (sono modifiche a file upstream: tenerle in un commit separato).
5. Esportare la traduzione in `pt-AO.sql` e versionarla nel repository.

Rischi: testi più lunghi dell'inglese (in media +20–30%) che non entrano nei controlli a
dimensione fissa; stringhe composte concatenando pezzi (es. `"Paziente "+nome+" eliminato"`),
che in portoghese possono risultare innaturali.

### B. Contenuti nel database — 2–4 settimane

Non passano da `Lan.g`, sono dati:

- **Codici di procedura**: Open Dental usa i codici americani **CDT** (dall'ADA, coperti da
  licenza, nel componente proprietario `xCDT`). In Angola non servono e non vanno distribuiti:
  creare un **elenco di procedure proprio**, in portoghese, con i prezzi in Kwanza.
- **Definizioni** (categorie, stati, tipi di appuntamento, motivi), **moduli** (anamnesi,
  consenso informato, prescrizione, ricevuta), **modelli di lettere e promemoria SMS/email**.
- **Manuale**: l'aiuto in linea (`OpenDentalHelp`, proprietario) è solo in inglese. Serve almeno
  una guida rapida in portoghese per lo studio.

### C. Formati — 1–2 settimane

- Verificato su questa macchina: `pt-AO` esiste, valuta **Kz**, `1 234 567,89 Kz`, data
  `12/11/2026` (giorno/mese/anno).
- Da correggere: i **68 formati data scritti a mano** in stile americano (dove compaiono su
  stampa o a schermo) e i **simboli `$`** stampati direttamente invece della valuta della
  cultura.
- Impostare la **numerazione dentale FDI** (già supportata: `ToothNumberingNomenclature.FDI`),
  che è quella usata in Angola e in Europa.

### D. Adattamento al paese — 2–4 settimane

Quasi tutto si ottiene **traducendo le etichette** dei campi esistenti, senza cambiare lo schema:

| Campo USA | Uso in Angola |
|---|---|
| SSN | N.º do Bilhete de Identidade (BI) o NIF |
| State | Província |
| City | Município |
| Zip | non usato (in Angola non ci sono CAP): nasconderlo o lasciarlo vuoto |
| telefono | formato +244, 9 cifre: controllare la validazione dei numeri |

Da disattivare o nascondere: richieste di rimborso elettroniche USA (X12), moduli assicurativi
ADA, ERA, i servizi online di Open Dental legati agli USA (pagamenti, eServices dove non
disponibili).

**Assicurazioni**: in Angola le coperture sono private e aziendali, senza standard elettronico
nazionale (*da verificare*). Il modulo assicurativo di Open Dental è molto americano;
probabilmente basta usarlo in forma semplice (piano, copertura, quota a carico del paziente) e
stampare un preventivo/rendiconto per l'assicuratore.

### E. Conformità fiscale e legale — il punto critico

*Tutto questo paragrafo va confermato con un consulente fiscale e legale angolano: sono
indicazioni da verificare, non conclusioni.*

- **Fatturazione certificata**: per quanto mi risulta, in Angola i documenti fiscali (fatture,
  ricevute) devono essere emessi con un **software certificato dall'AGT** (Administração Geral
  Tributária): numerazione progressiva, firma digitale dei documenti, esportazione **SAF-T (AO)**,
  e la fatturazione elettronica è in fase di estensione. Open Dental non fa nulla di tutto
  questo. Certificarlo vorrebbe dire:
  - sviluppare firma, numerazione e SAF-T: **2–4 mesi**, più l'iter di certificazione;
  - modificare il cuore della parte contabile (conflitti alti con upstream);
  - restare responsabili della conformità a ogni nuova versione.

  **Alternativa raccomandata:** Open Dental gestisce piani di trattamento, prestazioni e
  incassi; la **fattura fiscale** la emette un software angolano già certificato. Si parte con
  un'esportazione giornaliera (CSV) e, se serve, si passa a un'integrazione automatica. Costo:
  **1–3 settimane** invece di mesi.
- **IVA**: aliquota generale del 14%; i servizi sanitari potrebbero essere esenti. Va chiarito
  prima di configurare le voci di prezzo.
- **Protezione dei dati**: la legge angolana sulla protezione dei dati personali (Lei n.º 22/11)
  tratta i dati sanitari come **dati sensibili**, con obblighi verso l'autorità di controllo
  (APD). Riguarda soprattutto installazione e organizzazione (dove sta il server, chi accede,
  backup cifrati), più che il codice.
- **Cartella clinica**: verificare con l'Ordem dos Médicos / Ordem dos Médicos Dentistas di
  Angola eventuali requisiti su conservazione e firma della cartella.

---

## 5. Stima complessiva

| Scenario | Comprende | Stima |
|---|---|---|
| **Pilota** | A + B + C + D, fatture con software esterno, esportazione manuale | **3–4 mesi-persona** (di cui ~2 di traduzione e revisione) |
| **Produzione** | pilota + integrazione automatica con il software di fatturazione + manuale utente | **4–6 mesi-persona** |
| **Open Dental certificato AGT** | produzione + firma, SAF-T, certificazione | **+3–6 mesi**, esito incerto |

Ordini di grandezza, non preventivi: la traduzione dipende molto dalla qualità della traduzione
automatica di partenza e dalla disponibilità di un revisore clinico.

## 6. Rischi principali

| Rischio | Impatto | Mitigazione |
|---|---|---|
| Requisiti fiscali angolani sottostimati | alto | parere di un consulente **prima** di iniziare; fatturazione esterna |
| Traduzione incompleta (stringhe raccolte solo a runtime) | medio | catalogo statico dalle sorgenti |
| Ogni upgrade upstream aggiunge stringhe nuove non tradotte | medio | a ogni upgrade, estrarre il catalogo e tradurre solo la differenza |
| Testi troncati nei form | basso/medio | revisione visiva delle 50 schermate principali |
| Nessun supporto ufficiale Open Dental per l'Angola | medio | il fork è autonomo; prevedere supporto locale |
| Licenze: CDT e componenti proprietari nel build | **da verificare** | non usare CDT; controllare i termini di Open Dental per l'uso fuori dagli USA |

## 7. Primi passi consigliati

1. **Parere fiscale e legale** in Angola (fatturazione AGT, IVA sui servizi sanitari, dati
   sanitari). Decide lo scenario.
2. **Scelta dell'ortografia** e glossario con uno studio pilota.
3. **Prototipo in 1–2 settimane**: Windows con cultura `pt-AO`, numerazione FDI, traduzione
   automatica delle 10 schermate principali, 30 procedure di esempio in Kwanza. Serve a far
   vedere il risultato al cliente e a misurare il volume reale delle stringhe.
4. Solo dopo, pianificare la traduzione completa.

---

## Verificato e supposto

**Verificato nel codice e sulla macchina:** meccanismo di traduzione (`Lans`,
`LanguageForeigns`, tabelle `language`/`languageforeign`, `LIKE 'pt%'`), esportazione SQL
delle traduzioni, tutti i conteggi delle tabelle del §3, supporto della numerazione FDI,
formato `pt-AO` in .NET (valuta Kz, data giorno/mese/anno).

**Non verificato:**
- contenuto delle tabelle di traduzione nel database Docker (container spento durante l'analisi);
- esistenza di pacchetti di traduzione portoghesi già pronti;
- ortografia in uso in Angola;
- **tutti i requisiti fiscali e legali angolani del §4.E**;
- licenze di Open Dental fuori dagli USA;
- stime di tempo, che sono ordini di grandezza.
