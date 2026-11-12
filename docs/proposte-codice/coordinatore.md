# Proposta codice e interfaccia — Claude (coordinatore)

**Data:** 12 novembre 2026 · scritta **prima** di leggere le proposte di opencode e Codex.
**Perimetro:** miglioramenti incrementali del codice, della robustezza e dell'interfaccia. Build,
CI, dipendenze e upstream sono in `docs/proposta-miglioramenti.md`; la riscrittura nelle due
analisi in `docs/`.

## Sintesi

| # | Proposta | Beneficio | Costo | Rischio | Impatto upstream |
|---|---|---|---|---|---|
| R1 | Correggere i difetti SQL concreti trovati e cercare quelli simili | bug e iniezioni reali chiusi | 1–2 g | basso | basso (poche righe) |
| R2 | Analizzatori statici solo sul codice nuovo o modificato | impedisce nuovi difetti senza toccare il resto | 1 g | basso | nessuno |
| R3 | Errori silenziati: classificare i `catch` vuoti e loggare quelli critici | guasti diagnosticabili | 2–4 g | basso | medio |
| R4 | Test di caratterizzazione prima di toccare i calcoli economici | rete di sicurezza per R1/R3 | 3–5 g (dopo P3) | basso | nessuno |
| R5 | Separazione interfaccia/logica **solo nel codice nuovo** | testabilità futura | continuo | basso | nessuno |
| U1 | Nuove funzioni con interfaccia web dentro WebView2 | interfaccia moderna dove serve, senza migrare | 2–3 sett. per la prima | medio | nessuno |
| U2 | Seguire la migrazione WPF di upstream invece di farne una propria | si eredita gratis | 0 | — | **positivo** |
| U3 | Ritocco visivo centralizzato (palette, icone, font) | aspetto più attuale a basso costo | 1–2 sett. | medio | medio |

**Le 3 cose da fare per prime**

1. **R1** — i due difetti di `FormRpLaserLabels.cs` sono verificati e si correggono in un'ora;
   la ricerca dei casi simili è il vero valore.
2. **R2** — mettere il cancello sul codice nuovo prima di scriverne altro.
3. **U1** — se si vuole un'interfaccia moderna, farla nascere nelle **funzioni nuove**, non
   migrando le 831 finestre esistenti.

**Da non fare:** spezzare i file enormi (`ControlChart.cs`, 11.693 righe; `FormOpenDental.cs`,
8.629), introdurre una modalità scura, rifare il Middle Tier. Costano molto e creano conflitti
con ogni aggiornamento upstream (motivi sotto).

---

## Misure

| Indicatore | Valore | Note |
|---|---:|---|
| file non-designer con più di 3.000 righe | 55 | 6 oltre 10.000 |
| query costruite come stringa (`string command=` / `command+=`) in OpenDental + OpenDentBusiness | ~20.700 | il pattern di upstream, con escape `POut.*` |
| uso di parametri SQL (`OdSqlParameter`/`MySqlParameter`/`DbParameter`) | ~1.310 in 201 file | soprattutto CRUD generato |
| `catch` vuoti (anche con solo un commento) | ~425 in 140 file | regex, approssimato per eccesso |
| `Application.DoEvents()` | 95 in 44 file | rientranza dell'interfaccia |
| accesso a colonne per nome stringa (`.Rows[i]["Col"]`) | ≥3.900 | errori di battitura scoperti solo a runtime |
| file di OpenDentBusiness con `using System.Windows.Forms` | 80 | logica legata alla UI |
| chiamate a `Lans.g`/`MsgBox` in OpenDentBusiness | ~2.800 in 215 file | idem |
| finestre WinForms in `OpenDental\Forms` | 831 | |
| finestre WPF in `WpfControlsOD\Frms` | 150 (162 file su `FrmODBase`) | **migrazione già avviata da upstream** |
| colori scritti a mano (`Color.FromArgb`, `SystemColors.*`, …) in `OpenDental` | ~1.980 in 498 file | blocca i temi |
| DPI | `PerMonitorV2` in `app.config` + `LayoutManagerForms` proprio | già gestito |
| WebView2 | presente (`CodeBase\Controls\ODWebView2.cs`, 22 file) | infrastruttura già pronta |
| test `[TestMethod]` | 2.035 | non compilano (vedi P3) |

---

## R1 — Difetti SQL concreti

**Problema (verificato).** `OpenDental\Forms Reports\FormRpLaserLabels.cs`:

- **riga 147** e **161**: il testo di `textInsCoStart`/`textInsCoEnd` entra nella query senza
  `POut.String`. Un assicuratore con un apostrofo nel nome (*O'Brien*) rompe la query; un
  testo scritto ad arte la modifica.
- **riga 161**: `... + textInsCoEnd.Text + labInsCoEndAddr + "'"` concatena il **controllo**
  invece del suo `.Text`: la stringa diventa `System.Windows.Forms.Label, Text: …` e il filtro
  "fino a" non funziona mai. È un bug funzionale, non solo di sicurezza.

`OpenDental\Forms Reports\FormRpReferrals.cs:204,207` costruisce una clausola `WHERE` dal testo
libero dell'utente. Lì è voluto (è un costruttore di report), ma anche lì un apostrofo rompe la
query: va almeno fatto l'escape del valore.

**Proposta.**
1. Correggere i due punti con `POut.String(...)` e `labInsCoEndAddr.Text`.
2. Cercare la stessa classe di difetto in tutto il codice con una regola mirata: testo di un
   controllo (`.Text`, `.SelectedItem`) concatenato in una stringa SQL senza `POut.`. La prima
   regex ne trova pochi; un analizzatore Roslyn (R2) li trova tutti.

**Costo:** 1 ora per i due bug, 1–2 giorni per la ricerca completa. **Upstream:** modifiche di
poche righe; vale la pena segnalarle a Open Dental anche se non accettano contributi.

## R2 — Analizzatori sul codice nuovo

**Problema.** Nessun controllo automatico sul codice che si aggiunge: i difetti di R1 si
ripresenteranno.

**Proposta.** Abilitare gli analizzatori .NET (`Microsoft.CodeAnalysis.NetAnalyzers`, compatibili
con net48) e un `.editorconfig` con poche regole utili — `CA2100` (SQL da input), `CA2000`
(risorse non rilasciate), `CA1001`, `CA2213` — come **avvisi**, e farli valere **solo sul diff**
in CI: non si toccano i 1.178 warning esistenti. In un secondo tempo, un piccolo analizzatore su
misura per il pattern di R1.

**Costo:** 1 giorno. **Upstream:** nessuno, se la configurazione sta in `Directory.Build.props`
del fork.

## R3 — Errori silenziati

**Problema.** ~425 `catch` vuoti in 140 file (stima per eccesso: alcuni sono legittimi, es. pulizia
di file temporanei). In `OpenDentBusiness\Data Interface` sono 97 in 6 file. Quando un guasto
viene inghiottito, il problema emerge più tardi e lontano, senza traccia.

**Proposta.** Classificare (legittimo / da loggare / da propagare) partendo da `Data Interface` e
dai moduli contabili; dove il silenzio non è voluto, aggiungere almeno una riga di log con il
`Logger` già presente in `CodeBase`. Niente cambi di comportamento nello stesso commit.

**Costo:** 2–4 giorni. **Upstream:** medio (tocca file upstream): commit piccoli e separati.

## R4 — Test di caratterizzazione

**Problema.** Senza test eseguibili ogni correzione è a rischio, soprattutto su saldi, aging,
assicurazioni, dove un errore costa soldi allo studio.

**Proposta.** Dopo P3 (test che compilano): fissare con test di caratterizzazione il
comportamento **attuale** dei calcoli economici più usati, prima di toccarli. Le classi `*T` di
`UnitTestsCore` rendono semplice creare i dati.

**Costo:** 3–5 giorni. **Upstream:** nessuno.

## R5 — Separazione interfaccia/logica nel codice nuovo

**Problema.** 80 file di `OpenDentBusiness` usano `System.Windows.Forms`; ~2.800 chiamate a
`Lans.g`/`MsgBox` nella logica. La logica di business non si può riusare fuori dal client
WinForms né testare senza interfaccia.

**Proposta.** Non rifattorizzare il codice esistente (conflitti continui). Regola per il codice
**nuovo** del fork: logica in classi senza riferimenti a WinForms/WPF, messaggi restituiti come
dati, interfaccia sottile sopra. È anche il prerequisito di U1.

## R* — Da non fare, e perché

- **Spezzare i file enormi**: upstream li modifica a ogni versione; un file riorganizzato rende
  ogni merge un conflitto su migliaia di righe.
- **Rifare il Middle Tier** (`Meth.Get*` via reflection): fragile, ma è il contratto con
  `OpenDentalServer` e con il codice generato.
- **Tipizzare l'accesso ai `DataTable`** (≥3.900 accessi per nome): utile in teoria, ma enorme e
  tutto su file upstream. Solo nel codice nuovo.

---

## U1 — Interfaccia moderna per le funzioni nuove, con WebView2

**Situazione.** L'interfaccia è WinForms con controlli propri (`OpenDental.UI.*`, griglia
`GridOD`) e una migrazione a WPF portata avanti da upstream (150 finestre su ~980). WebView2 è già
integrato (`ODWebView2`).

**Proposta.** Le funzioni **nuove** del fork (cruscotti, agenda vista dallo studio, portale,
moduli per il paziente, la localizzazione angolana stessa) si scrivono come pagine web servite in
locale e mostrate in un pannello WebView2, sopra la logica separata di R5. È la stessa direzione
della proposta di riscrittura web, ma un pezzo alla volta e senza toccare le finestre esistenti.

**Pro:** interfaccia davvero moderna, tecnologie diffuse, riusabile un domani nel browser.
**Contro:** due tecnologie di interfaccia da mantenere; serve un piccolo strato di dialogo tra
pagina e applicazione; WebView2 va distribuito (runtime Edge).

**Costo:** 2–3 settimane per la prima funzione (inclusa l'infrastruttura), poi meno.
**Upstream:** nessuno, è codice nuovo.

## U2 — Migrazione WPF: seguirla, non duplicarla

Upstream sta già convertendo le finestre a WPF (`Frm*`, 162 file su `FrmODBase`). Fare una
migrazione propria significherebbe divergere esattamente nei file che upstream sta riscrivendo.
**Proposta:** nessun lavoro; a ogni aggiornamento upstream si ereditano le nuove finestre.

## U3 — Ritocco visivo centralizzato

**Situazione.** `WpfControlsOD\UI\ColorOD.cs` centralizza parte dei colori, ma il commento dice
esplicitamente *"This is not a move toward themes"*; restano ~1.980 colori scritti a mano in 498
file. Il DPI è già gestito (`PerMonitorV2` + `LayoutManagerForms`).

**Proposta.** Ritoccare solo ciò che è centralizzato: palette di `ColorOD`, set di icone
(`WpfControlsOD\UI\IconLibrary`), font e spaziature dei controlli propri (`GridOD`, pulsanti).
Con poche modifiche cambia l'aspetto di tutte le finestre.
**Modalità scura: no** — richiederebbe di toccare quasi 500 file.

**Costo:** 1–2 settimane. **Rischio:** medio (contrasti, stampe, coerenza con le finestre
non toccate). **Upstream:** medio, ma su pochi file.

---

## Verificato e supposto

**Verificato:** tutti i numeri della tabella *Misure* (ricerche sui sorgenti, alcune
approssimate per eccesso come indicato); i due difetti di `FormRpLaserLabels.cs` letti nel
codice; configurazione DPI; presenza di WebView2; commento di `ColorOD`.

**Supposto:** che i difetti di R1 siano pochi in tutto il codice (la regex è parziale);
la ripartizione tra `catch` vuoti legittimi e no; l'accessibilità (lettori di schermo,
navigazione da tastiera) non è stata valutata; le stime di tempo sono ordini di grandezza.
