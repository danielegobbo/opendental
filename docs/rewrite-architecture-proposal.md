# Riscrittura con DB / Backend / Frontend web — proposta di architettura

**Data:** 11 novembre 2026
**Contesto:** analisi in `docs/rust-rewrite-feasibility.md`. Qui si assume che la riscrittura
si faccia davvero, e si descrive *come*.

---

## 0. La decisione che viene prima di tutte

**Dove gira il database?**

| Opzione | Verdetto |
|---|---|
| Cloud multi-tenant | Scartata per ora: gli studi hanno connettività instabile, i dati sono sanitari, e il multi-tenancy è la fonte di rischio n.1 (isolamento, backup per studio, conformità) |
| **On-premise per studio, con opzione "private cloud" dedicata** | **Scelta** |

Conseguenza: ogni studio ha la sua istanza (container o VM), il suo database, il suo backup.
Il software si distribuisce come installer, non come SaaS. Più tardi, lo stesso stack può
diventare multi-tenant senza cambiare architettura, aggiungendo `tenant_id` — ma non è un
requisito del giorno uno.

Questo elimina dal primo giorno: sharding, noisy neighbor, migrazioni coordinate tra clienti,
e la maggior parte dei problemi di conformità.

---

## 1. Architettura

```
┌──────────────────────────────────────────────────────────────┐
│  Frontend web (SPA)                                          │
│  React + TypeScript + Vite · shadcn/ui · TanStack            │
└───────────────┬──────────────────────────────┬───────────────┘
                │ HTTPS /api                   │ WebSocket (push)
┌───────────────▼──────────────────────────────▼───────────────┐
│  Backend Rust — modular monolith                             │
│  axum · sqlx · tower · tracing                              │
│  ┌──────────┬──────────┬──────────┬──────────┬────────────┐  │
│  │ patients │ schedule │ clinical │ billing  │ reporting  │  │
│  └──────────┴──────────┴──────────┴──────────┴────────────┘  │
└───────────────┬──────────────────────────────────────────────┘
                │ SQL
┌───────────────▼──────────────────────────────────────────────┐
│  MariaDB 10.11 (InnoDB, FK, migrazioni sqlx)                 │
└──────────────────────────────────────────────────────────────┘

┌──────────────────────────────────────────────────────────────┐
│  Device Agent (Rust, tray app sul PC della poltrona)         │
│  TWAIN/WIA · firme · seriale · stampanti etichette · carte   │
│  HTTP + WS su 127.0.0.1, token di pairing                    │
└──────────────────────────────────────────────────────────────┘
```

**Perché il Device Agent è la chiave.** Il browser non può parlare con uno scanner TWAIN,
una penna per firme o un lettore di tessere. Senza un agente locale, il 30% delle
integrazioni hardware di Open Dental diventa impossibile. L'agente è piccolo (~15k righe),
isolato, e consente al resto dell'app di essere web puro.

---

## 2. Stack, e perché

| Livello | Scelta | Motivo |
|---|---|---|
| Database | **MariaDB 10.11**, schema esistente | 408 tabelle e 20 anni di dati sono l'asset. Cambiare anche il DB significa introdurre due variabili insieme |
| Backend | **Rust** — `axum` + `sqlx` + `tokio` | Query verificate a compile time (17k SQL attuali), binario unico da distribuire negli studi, nessun runtime da installare |
| Frontend | **React 19 + TS + Vite** | Ecosistema di componenti e tabelle dati impareggiabile; SPA perché il backend è locale |
| UI kit | **shadcn/ui** (Radix + Tailwind) | Accessibile, personalizzabile, nessun lock-in |
| Stato/dati | **TanStack Query + Table + Form** | Cache, tabelle virtualizzate, form tipizzati |
| Report/stampa | **Typst** (Rust) → PDF | Sostituisce 54k righe di `RdlEngine` con template testuali |
| Grafica 3D | **WebGPU/WebGL** nel browser | Elimina SharpDX/DirectX nativo: la tooth chart diventa portabile |
| Auth | **OIDC** (Authentik/Keycloak) o token firmati | Standard, delegabile, auditabile |
| Deploy | **Container + compose** per studio, Windows o Linux | Già collaudato in questa sessione |

Alternativa ragionevole al backend Rust: **.NET 8**. Costa meno in competenze, riusa i moduli
closed source .NET (`ODApi`, `CDT`), ma perde il vantaggio delle query verificate e riporta
il runtime nella distribuzione.

---

## 3. Le cinque scommesse tecniche

### 3.1 Form engine generato, non 300 schermate a mano

Le 1.032 form WinForms non sono 1.032 schermate: molte sono dialoghi di 3 campi, e molte
sono varianti della stessa entità. Con un motore di form guidato da metadati (JSON schema →
form React) si coprono i form CRUD in modo uniforme, e si scrive a mano solo la logica
clinica vera.

Stima: da 1.032 schermate a **~300 schermate reali + motore**. È il singolo risparmio più
grande del progetto.

### 3.2 Lo schema resta identico (all'inizio)

Non toccare il database durante la riscrittura. Stessa struttura, stessi nomi, stessi tipi:
- i dati degli studi si migrano per **copia**, non per trasformazione;
- il vecchio client continua a funzionare sullo stesso schema durante la transizione;
- i bug di interpretazione si scoprono confrontando i due sistemi, non leggendo documentazione.

Il passaggio a InnoDB + chiavi esterne + indici studiati si fa **dopo**, per studio, quando
il nuovo backend è l'unico a scrivere.

### 3.3 Report e stampa fuori dal codice applicativo

`RdlEngine` (54k righe) sparisce: i report diventano template Typst versionati, renderizzati
lato server in PDF. La stampa diretta (etichette, moduli) passa dal Device Agent.

### 3.4 La 3D nel browser

`SparksToothChart` oggi usa SharpDX/Tao/FreeGLUT: 40 MB di dipendenze native e un wrapper
C++. Con WebGPU il rendering gira nella pagina, senza plugin né DLL. È l'unico modo per avere
la chart su Mac, tablet e Linux senza portare avanti un layer nativo.

### 3.5 Un modulo, un confine

Modular monolith, non microservizi: un processo, un deploy, ma confini di crate espliciti.
Ogni contesto (`patients`, `schedule`, `clinical`, `billing`, `claims`, `imaging`, `admin`)
ha i suoi tipi, i suoi comandi, il suo repository. Si estrae in servizio separato solo
`reporting` (job pesanti) e `device agent` (per definizione).

---

## 4. Contesti e ordine di costruzione

| # | Contesto | Perché in questo ordine |
|---|---|---|
| 1 | **Admin / Security** | utenti, ruoli, audit, preferenze: tutto il resto ne dipende |
| 2 | **Patients** | anagrafica, nuclei familiari, assicurazioni |
| 3 | **Scheduling** | agenda, operatori, poltrone, richiami |
| 4 | **Clinical** | cartella, prestazioni, odontogramma (con la 3D WebGPU) |
| 5 | **Billing / Insurance** | preventivi, piani di trattamento, fatturazione |
| 6 | **Claims** | claim elettronici, riconciliazioni |
| 7 | **Payments** | incassi, rate, riconciliazione |
| 8 | **Imaging** | DICOM, TWAIN via agent |
| 9 | **Reporting** | template Typst, stampe |
| 10 | **Integrations** | bridge verso terzi, API esterne |

Ogni contesto si chiude con: API, test, migrazione dati verificata, e una schermata usabile.

---

## 5. Sicurezza e conformità, dal giorno uno

- **Audit append-only** su ogni accesso a dati clinici: chi, cosa, quando, da quale postazione.
- **Cifratura** dei backup e dei campi sensibili; TLS obbligatorio.
- **Ruoli** derivati dalle tabelle `userod`/`security` esistenti, non reinventati.
- **Nessun dato sanitario nei log** applicativi.
- **Retention e cancellazione** esplicite: sono requisiti, non feature.

Queste cose non si aggiungono dopo: retrofit su un'app sanitaria costa quanto rifarla.

---

## 6. Migrazione

1. **Doppio binario per studio.** Lo schema è identico: si copia il database dello studio su
   una istanza nuova e si esegue il nuovo stack in parallelo, in sola lettura, per confrontare
   i numeri (pazienti, appuntamenti, saldi).
2. **Cutover per studio**, non per funzione: uno studio alla volta passa al nuovo sistema.
3. **Ritorno indietro** possibile finché il vecchio client è installato.
4. Lo schema viene "irrobustito" (InnoDB, FK, indici) solo a migrazione completata.

---

## 7. Stima

| Voce | Righe attese | Anni-persona |
|---|---:|---:|
| Backend (10 contesti) | 150–250k Rust | 18–28 |
| Frontend (~300 schermate + form engine) | 80–120k TS/TSX | 10–16 |
| Device Agent | ~15k Rust | 2–3 |
| Report e stampe (Typst) | ~5k | 2–3 |
| Migrazione dati + QA + conformità | — | 8–12 |
| **Totale** | **~300–400k** | **40–62** |

Con 8–10 persone: **4–6 anni**. Meno della metà di una riscrittura fedele (96–149 aa/u),
perché si eliminano tre moltiplicatori: designer WinForms, RDL, CRUD a mano.

Il punto di non ritorno: dal contesto 4 (Clinical) in poi il nuovo sistema è usabile
quotidianamente da uno studio pilota.

---

## 8. Rischi

| Rischio | Mitigazione |
|---|---|
| Il dominio è più complesso del previsto | Studio pilota dal contesto 3, non alla fine |
| Integrazioni hardware sottovalutate | Device Agent come PoC nel primo mese |
| Doppia manutenzione troppo lunga | Cutover per studio, non per feature |
| Competenze Rust | Team misto: Rust per backend, TS per frontend, 2 senior sul dominio |
| Conformità | Audit e cifratura dal giorno uno, non retrofit |
| I 13 moduli closed source | Reimplementare solo ciò che serve davvero: eServices e API sono HTTP, i bridge vanno negoziati uno a uno |

---

## 9. Cosa farei la prima settimana

1. **Giorno 1–2** — `sqlx` puntato al container già esistente; generare i tipi Rust da
   introspezione dello schema (408 tabelle) e verificare che le query di lettura compilino.
2. **Giorno 3–4** — Una sola API verticale completa: *elenco pazienti + dettaglio + ricerca*,
   con audit log. Frontend: una schermata TanStack Table + un form.
3. **Giorno 5** — Device Agent minimo: legge una carta/scanner via TWAIN e restituisce
   l'immagine come PNG su `127.0.0.1`. Se questo funziona, il resto è fattibile.

Se alla fine della settimana questi tre pezzi parlano tra loro, l'architettura è valida.
Se il Device Agent si blocca, meglio saperlo ora che al contesto 8.

---

## 10. Cosa non farei

- **Microservizi.** Un monolite modulare fa lo stesso lavoro con un decimo dei costi operativi.
- **Cambiare database.** Un rischio gigantesco in più, senza beneficio nella fase di parità.
- **Riscrivere la UI in Rust.** Nessun framework regge 300 schermate gestionali.
- **Multi-tenant al giorno uno.** Raddoppia i requisiti di sicurezza prima di avere un cliente.
- **Riscrivere tutto prima di toccare dati veri.** Lo studio pilota va fatto presto e spesso.
