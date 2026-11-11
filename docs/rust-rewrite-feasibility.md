# Analisi di fattibilità — riscrittura di Open Dental in Rust

**Data:** 11 novembre 2026
**Base analizzata:** branch `24_3`, commit `d804c19` (*version 24.3.63.0*), misurazioni eseguite sul codice locale.
**Domanda:** è realistico riscrivere tutta l'applicazione in Rust?

---

## 1. Sintesi esecutiva

**Tecnicamente possibile, economicamente non giustificabile come riscrittura totale.**

| Indicatore | Valore |
|---|---|
| Codice applicativo | **1.412.723 righe** (esclusi i designer) |
| Codice totale C# | 1.726.034 righe su 5.955 file |
| Schermate | **1.032 form** + 148 user control |
| Query SQL inline | **17.388** in 1.341 file |
| Entità di dominio | 659 classi + 475 classi CRUD |
| DLL di terze parti | **154** |
| Stima riscrittura fedele | **90–130 anni-persona** |
| Con team di 10 sviluppatori | **9–13 anni** |
| Costo indicativo | **7–16 milioni di €** |

La difficoltà **non è Rust**. È il dominio: 20 anni di regole fiscali, assicurative e
cliniche, 154 dipendenze di terze parti, 13 moduli proprietari che non sono nemmeno nel
sorgente pubblico, e un ecosistema GUI che in Rust non ha un equivalente produttivo.

Nella pratica: una riscrittura totale ha un rapporto rischio/beneficio sfavorevole. Una
sostituzione incrementale (strangler fig) con Rust nei punti giusti sì.

---

## 2. Cosa c'è dentro

Misure reali, non stime.

| Componente | Righe | Note |
|---|---:|---|
| `OpenDental` | 751.466 | UI: form, controller, logica di presentazione |
| `OpenDentBusiness` | 651.992 | dominio, 659 entità, 475 CRUD, accesso dati |
| `UnitTests` + `UnitTestsCore` | 100.657 | 338 file |
| `WpfControlsOD` | 68.072 | controlli WPF riusabili |
| `RdlEngine` + `RdlViewer` + `ReportDesigner` | 95.813 | motore di reportistica (fork di fyiReporting) |
| Altri 30 progetti | ~150.000 | servizi, bridge, tool, HL7, cloud |

### UI

- **1.032 classi `Form`**, 148 `UserControl`
- 1.241 file `*.Designer.cs` (313.311 righe) = layout generato dal designer WinForms
- 204 file XAML (6.396 righe)
- **1.293 file `.resx`** — localizzazione e risorse per form

### Accesso ai dati

- 17.388 statement SQL scritti a mano in stringhe C#
- Nessun ORM: `Db.GetTable`, `Db.ExecuteNonQuery` con SQL letterale
- 659 classi di entità, 475 classi CRUD generate
- Schema: **402–410 tabelle** MySQL, tutte MyISAM

### Dipendenze native e proprietarie

154 DLL in `Required dlls`:

| Categoria | Esempi | Portabilità Rust |
|---|---|---|
| DirectX / 3D | `SharpDX`, `Tao.OpenGl`, `Direct2dWrapper` | FFI possibile, ma il codice va riscritto |
| Imaging / TWAIN | `Eztwain4`, `Dicom.Core`, `VideoCamLib` | FFI possibile (C ABI) |
| Dispositivi | `SigPlusNET` (firme), `SuniUSB`, `RS232` | SDK spesso solo .NET/COM |
| COM / Office | `Interop.Word`, `Interop.Acrobat`, `Interop.QBFC10` (QuickBooks), `Interop.AFORMAUTLib` | **Nessun equivalente Rust**: restano COM |
| Browser embedded | `WebView2` — 311 riferimenti | Esiste `webview2-com`, maturità minore |
| Proprietarie | `CDT.dll`, `ODApi.dll`, `OpenDentalHelp.dll`, `VirtualWeb.dll`, `Bridges.dll` | **Closed source, non riscrivibili** |

### Vincoli di piattaforma

- 211 `DllImport` in 37 file, 64 usi di registry/Win32
- 270 riferimenti alla stampa Windows
- 6.238 riferimenti al middle tier (WCF/remoting)
- Solo 71 usi di `async`/`Task`: il codice è quasi interamente **sincrono**

---

## 3. Le cinque difficoltà reali

### 3.1 La GUI (la voce più grande)

1.032 schermate con layout prodotto dal designer WinForms. Un binding diretto non esiste:
in Rust serve riscrivere **ogni** schermata a mano, più il framework sotto.

| Opzione Rust | Verdetto |
|---|---|
| **egui** | Immediate mode: paradigma diverso, inadatto a form con centinaia di campi |
| **Iced / Slint** | Promettenti ma senza designer maturo né ecosistema di griglie/form |
| **Dioxus / Tauri** | La UI diventa web (HTML/JS): è una *seconda* riscrittura, non un port |

Nessuna offre la produttività di un designer visuale per 1.000+ schermate. Stima realistica:
**0,5–3 giorni per schermata** solo per il layout, senza la logica → 4–12 anni-persona.

### 3.2 Lo stato globale

Il codice ruota attorno a stato statico e mutabile (`PrefC`, `Security`, `Db`, cache globali).
Rust lo vieta per costruzione. Una traduzione meccanica non compila; serve riprogettare in
termini di messaggi/ownership — cioè rifare l'architettura, non tradurre.

### 3.3 Il dominio è il costo, non il linguaggio

Assicurazioni, codici CDT, eClaims, HL7, fatturazione, richiami, immagini diagnostiche,
ponti verso software di terzi. Queste regole sono il valore dell'applicazione: riscriverle
significa ri-validarle tutte, contro dati reali, con un dominio che nessun modello conosce.

### 3.4 Report e stampa

`RdlEngine` (54.020 righe) è un motore RDL completo, fork di un progetto open source .NET.
In Rust non esiste equivalente: o si usa un motore esterno (cambio di formato per centinaia
di report esistenti), o si riscrive.

### 3.5 Conformità

HIPAA, audit log, certificazione ONC/EHR: una riscrittura azzera le certificazioni e impone
un nuovo percorso di validazione. È un costo di business, non tecnico.

---

## 4. Un ostacolo specifico di questo repository

Il repo pubblico **non contiene tutto**: 13 progetti su 34 sono proprietari e assenti
(`xEHR`, `xODCrypt`, `Bridges`, `ODApi`, `VirtualWeb`, `OpenDentalHelp`, `OpenDentalSocket`,
`OpenDentalWebCore`, `ImagingDeviceManager`, `xCDT`, …). Sono forniti solo come DLL.

Conseguenza: **chi non è Open Dental non può riscrivere "tutta l'applicazione" in nessun
linguaggio**, perché una parte non è disponibile in sorgente e non è sostituibile
(le API pubbliche, il modulo EHR, i bridge verso altri gestionali).

---

## 5. Stima di effort

Modello: riscrittura ≈ 50–60% delle righe originali grazie a un'architettura migliore
(≈ 750.000 righe Rust), produttività 8–12k righe/anno-persona su dominio complesso.

| Voce | Anni-persona |
|---|---:|
| Dominio + accesso dati (650k righe → ~350k) | 30–45 |
| UI (1.032 schermate + framework) | 25–40 |
| Integrazioni native, COM, dispositivi | 15–25 |
| Reportistica | 8–12 |
| Migrazione dati e validazione | 8–12 |
| Test, QA, conformità | 10–15 |
| **Totale** | **96–149** |

Sensibilità:

| Team | Durata | Nota |
|---|---|---|
| 6 dev | 16–25 anni | non sostenibile |
| 10 dev | 10–15 anni | il codice attuale continua a evolvere nel frattempo |
| 25 dev | 4–6 anni | costi di coordinamento; storicamente i rewrite grandi falliscono qui |

Il paradosso: durante la riscrittura l'applicazione esistente **deve continuare a funzionare
e ad aggiornarsi** (normative, codici CDT, nuove release). Si mantengono due prodotti.

---

## 6. Rischi principali

| Rischio | Impatto | Mitigazione |
|---|---|---|
| Second-system effect: si riscrive "meglio" e più grande | Critico | Congelare lo scope: parità funzionale, zero feature nuove |
| Parità funzionale non verificabile (migliaia di comportamenti impliciti) | Critico | Test di caratterizzazione sul comportamento attuale |
| Moduli closed source non portabili | Bloccante | Restano .NET; serve interop o rinuncia |
| GUI Rust immatura | Alto | Solo con UI web (Tauri), che è un'altra riscrittura |
| Migrazione dati con 20 anni di storia | Alto | Schema invariato, migrazione per modulo |
| Doppia manutenzione per anni | Alto | Solo strangler fig con rilascio incrementale |
| Competenze Rust + dominio dentale nella stessa persona | Medio | Raro e costoso |

---

## 7. Alternative

### Il vincolo che decide tutto

I 13 moduli assenti dal repo pubblico sono **DLL .NET**: `ODApi` (eServices), `xEHR`,
`Bridges`, `OpenDentalHelp`, `CDT.dll` (codici ADA), `VirtualWeb`, `ImagingDeviceManager`,
`xODCrypt`, `OpenDentalSocket`, `OpenDentalWebCore`, `xBridges`, `OpenDentBusiness.ODXam`,
`OpenDentBusiness.WebApis`.

Uscire da .NET quindi **non è una scelta di linguaggio: è una scelta di funzionalità.**
Qualunque percorso non-.NET deve reimplementare o abbandonare quei moduli. Questo
ridimensiona drasticamente le alternative sensate.

### Matrice

| # | Alternativa | Risolve | Costo | Rischio | Primo valore |
|---|---|---|---|---|---|
| 1 | **Fork mirato** — restare su C#, correggere i dolori reali | UX, bug, prestazioni puntuali | 0,1–0,5 aa/uomo | Molto basso | giorni |
| 2 | **.NET moderno + Avalonia** — port della UI su framework cross-platform, dominio invariato | Windows-only, UI datata | 8–15 aa/uomo | Medio | 3–6 mesi |
| 3 | **UI web sopra il dominio esistente** — si espone il dominio via API, client web per modulo | accesso browser/tablet, estetica | 10–18 aa/uomo | Medio | 4–8 mesi |
| 4 | **Strangler fig** — servizi di dominio (Rust o altro) dietro API, client attuale invariato | scalabilità, manutenzione graduale | 6–10 aa/uomo per modulo critico | Basso | 2–3 mesi |
| 5 | **Rust come libreria nativa** — ABI C per hotspot (3D, DICOM, report) | prestazioni | 0,5–2 aa/uomo | Molto basso | settimane |
| 6 | **Remote app / virtualizzazione** — RDP, AVD, Wine, container Windows | accesso da qualsiasi dispositivo | 0,2–1 aa/uomo | Basso | giorni |
| 7 | **Cambiare prodotto** — migrare a un gestionale diverso | tutto il resto | 1–3 aa/uomo (dati + formazione) | Alto (dati clinici) | 6–12 mesi |
| 8 | **Riscrittura totale** | — | 96–149 aa/uomo | Critico | 4–15 anni |

### Dettaglio delle opzioni realistiche

**1. Fork mirato.** Il 90% del valore percepito sta in poche cose: tempi di avvio, alcune
schermate scomode, un paio di flussi lenti. Si interviene su quelle. È l'unica opzione che
produce risultati entro il mese, e non esclude le altre.

**2. .NET 8 + Avalonia.** Se il problema è "deve girare su Linux/macOS o avere una UI
moderna", questa è la risposta tecnicamente solida: stesso linguaggio, stesso dominio,
stessi `DllImport`, ecosistema maturo. La UI va comunque riscritta (1.032 form), ma con un
framework che ha designer, data grid, binding e temi — cosa che Rust non offre.
Costo dominante: le schermate. Con 4 sviluppatori: 2–4 anni.

**3. UI web.** Si espone il dominio via HTTP/gRPC e si costruiscono client web modulo per
modulo, lasciando WinForms come fallback. Ottimo per multiclinica e accesso remoto.
Non richiede di toccare `OpenDentBusiness`.

**4. Strangler fig.** Il dominio resta in C#; i servizi nuovi (richiami, report, integrazioni,
job notturni) si scrivono in Rust e si affiancano. È il modo corretto di introdurre Rust:
nessun big bang, ogni modulo è reversibile.

**5. Rust come libreria nativa.** Il caso d'uso più solido: la tooth chart 3D (SharpDX/Tao),
l'elaborazione DICOM, la generazione di report pesanti. `extern "C"` + `DllImport`, nessun
impatto sul resto. Misurabile in settimane.

**6. Remote app.** Se l'obiettivo è "usarlo da Mac, tablet o da casa", pubblicare l'app
esistente via RDP/AVD o container Windows costa giorni, non anni. Non modernizza nulla, ma
risolve il problema contingente senza toccare il codice.

**7. Cambiare prodotto.** Ha senso solo se il dolore è il prodotto, non il codice. In quel
caso il costo vero è la **migrazione dei dati clinici** (20 anni di storia, immagini,
fatturazione) e la riqualificazione del personale — non lo sviluppo.

### Quale scegliere in base all'obiettivo

| Obiettivo dichiarato | Alternativa | Perché non la 8 |
|---|---|---|
| "Deve girare su Linux/Mac" | **2** (Avalonia) o **6** (remote) | La 8 costa 10× e perde i moduli .NET |
| "Deve essere più veloce" | **5** (libreria Rust) | Il collo di bottiglia è locale, non globale |
| "Voglio una UI moderna" | **3** (web per modulo) o **2** | 1.000 schermate si rifanno una volta, non due |
| "Devo accedere da tablet/browser" | **3** o **6** | La 8 non è necessaria per questo |
| "Costi di manutenzione troppo alti" | **1** + **4** | Ridurre il codice morto costa meno che riscriverlo |
| "Voglio introdurre Rust" | **4** e **5** | Rust nel suo terreno, senza rischio sistemico |
| "Voglio liberarmi di OpenDental" | **7** | La 8 ricrea lo stesso problema da zero |

### D. Riscrittura totale

Solo se esistono contemporaneamente: sorgenti completi, 10+ anni di finanziamento,
parità funzionale congelata, e un motivo di business che il software attuale non può
soddisfare (non "Rust è più bello").

---

## 8. Raccomandazione

1. **No** alla riscrittura totale. Il costo (7–16 M€, 10+ anni) supera qualunque beneficio
   ipotizzabile, e 13 moduli non sono nemmeno disponibili in sorgente.
2. **Sì** a Rust in modo chirurgico: servizi di dominio e librerie native, dietro confini
   espliciti, con il client attuale che resta il riferimento funzionale.
3. Prima di qualunque decisione: **PoC di 6–8 settimane** su un modulo isolato end-to-end
   (es. richiami o reportistica), per misurare produttività reale e costo di integrazione.
   Se il PoC non produce un numero di righe/giorno credibile, la stima del punto 5 va
   rivista verso l'alto, non verso il basso.

### Se il driver è il sistema operativo

L'unica strada cross-platform che **non** abbandona i moduli .NET è il port della UI su
Avalonia (.NET 8), per moduli o in blocco. Rust non regala il cross-platform: lo fa pagare
100 anni-persona e la rinuncia a `ODApi`, `xEHR`, `Bridges`, `CDT`.

Se invece serve solo *accedere* da altri dispositivi, la pubblicazione remota (RDP/AVD/
container Windows) costa giorni e non tocca il codice.

### Cosa serve per decidere davvero

- [ ] Qual è il **driver**: costo di licenza Windows? prestazioni? cross-platform? cloud?
- [ ] Il software deve restare conforme HIPAA/ONC dopo la riscrittura?
- [ ] I moduli closed source sono ottenibili o vanno abbandonati?
- [ ] Quanti sviluppatori, per quanti anni, con quale budget?
- [ ] È accettabile una doppia manutenzione per 3–5 anni?

Senza risposte a queste cinque domande, qualunque stima — inclusa questa — ha un margine
di errore del 100%.

---

## Appendice — metodo

Misure su `C:\Users\a068515\Projects\opendental` (branch `24_3`), escluse `bin/`, `obj/`,
`packages/`:

| Metrica | Comando |
|---|---|
| Righe C# | conteggio righe di `*.cs`, separando `*.Designer.cs` |
| Form / UserControl | match di `: Form`, `: FormODBase`, `: UserControl` |
| SQL inline | match di `"SELECT `, `"INSERT INTO `, `"UPDATE … SET`, `"DELETE FROM ` |
| Dipendenze | parsing dei `<Reference>` nei 38 `.csproj` + inventario di `Required dlls` |
| Tabelle DB | `information_schema.tables` sul container Docker |

Produttività assunta: 8–12k righe/anno-persona per codice di produzione su dominio
complesso (include test, review, documentazione). È l'ordine di grandezza usato nei
modelli COCOMO per sistemi informativi complessi; va ricalibrata dopo il PoC.
