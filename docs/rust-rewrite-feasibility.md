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

### A. Strangler fig (raccomandato)

Si mantiene il client attuale e si sostituiscono pezzi **dietro** un confine stabile:

1. **Schema MySQL invariato** — è l'asset più prezioso: nessuna migrazione dati.
2. Nuovo **servizio di dominio in Rust** (HTTP/gRPC) che espone operazioni, non tabelle.
3. Il client C# chiama il servizio per i moduli migrati, il resto continua come oggi.
4. Si migra un dominio alla volta (es. richiami, pagamenti, reportistica).

Rust qui è nel suo terreno ideale: servizi, concorrenza, parsing, throughput.
Rischio basso, valore misurabile a ogni modulo, nessun big bang.

### B. Rust come libreria nativa (FFI)

Per i colli di bottiglia reali — rendering della tooth chart 3D, elaborazione immagini
DICOM, generazione report, query pesanti — si scrive una libreria Rust con ABI C e la si
chiama da C# con `DllImport`. Costo contenuto, guadagno misurabile, zero impatto sul resto.

### C. Sostituzione della sola UI

Le schermate sono il costo maggiore. Si può esporre il dominio tramite API e costruire una
UI web moderna, mantenendo C#/WinForms come fallback. Non è "Rust", ma è il 60% del valore
con il 30% del rischio.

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
