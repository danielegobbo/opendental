# Connessioni verso Open Dental USA (HQ): inventario e punti di blocco

**Data:** 13 novembre 2026 · **Esecutore:** opencode · **Compito:** `C25-mappa-connessioni-hq`

Analisi di sola lettura del sorgente (nessuna build, nessuna esecuzione, nessun accesso alla rete).
Obiettivo: sapere **cosa contatta Open Dental USA**, **quando**, **cosa smetterebbe di funzionare**
se venisse bloccato e **dove** si può bloccare con il minor numero di righe. I bug report sono in
lavorazione a parte (C17): qui sono solo elencati.

## 1. Sintesi

- Il client parla con HQ attraverso **un solo servizio SOAP** (`WebServiceMainHQ`, 91 metodi in
  `IWebServiceMainHQ`), raggiunto da **un'unica factory** che legge la **preferenza
  `WebServiceHQServerURL`**: oggi `https://www.patientviewer.com:49997/OpenDentalWebServiceHQ/WebServiceMainHQ.asmx`.
  La stessa preferenza è usata anche dal servizio eConnector (dedotto: stesso assembly), quindi un
  blocco a livello di URL copre **quasi tutto**. (Esiste una seconda copia di
  `WebServiceMainHQProxy` in `OpenDentBusiness\Misc\`: **non è nel `.csproj`**, è codice morto.)
- Restano fuori da quel canale: **aggiornamenti** (`UpdateServerAddress` → `opendentalsoft.com`),
  **moduli web/eForms** (`WebHostSynchServerURL`), **collegamenti aperti nel browser** (manuale,
  portale pazienti, redirect commerciali), la **guida** (`OpenDentalHelp.dll`), la connessione
  **MySQL diretta** al database HQ usata dai tecnici (`CustomersHQServer`), e i servizi di terze
  parti (dentalxchange, DoseSpot, NewCrop, PayConnect, Pearl…), che non sono Open Dental.
- **La licenza non si verifica online**: la chiave è validata localmente da `CDT.dll` all'avvio
  (`FormRegistrationKey.ValidateKey` → `CDT.Class1.ValidateKey`). L'unico invio legato alla licenza
  è la **firma dell'accordo**, che parte in background e, se fallisce, viene ritentata senza
  disturbare l'utente.
- Le funzioni eServices (portale pazienti, SMS, conferme, WebSched, pagamenti online, email
  ospitate, FHIR, mobile, cloud) **richiedono HQ per configurarsi e per funzionare**: bloccando HQ
  si spengono, ma l'applicazione clinica (agenda, cartella, contabilità, stampe) continua.
- Blocco minimo consigliato: **URL del servizio HQ** (preferenza, zero codice) + **firewall/DNS**
  per il resto (manuale, aggiornamenti, portale); in alternativa, una modifica di 2 righe nella
  factory per far fallire subito ogni chiamata HQ invece di attendere il timeout.

## 2. Inventario degli endpoint

Conteggi misurati (comando: passata unica su tutti i `*.cs`, esclusi `bin`, `obj`, `packages`,
`.build-tmp`, `.git`, `.opencode` e le cartelle di test `UnitTests`, `UnitTestsCore`, `TestCanada`
— 5.571 file):

| Pattern | Righe | File |
|---|---:|---:|
| `WebServiceMainHQ` | **259** | **77** |
| `opendental.com` | **297** | **66** |
| `patientviewer.com` | **24** | **12** |
| `RegistrationKey\|RegKey` | 1.713 | 122 |
| `eService\|signup` (case-insensitive) | 4.157 | 329 |
| `UpdateServer\|UpdateFiles\|UpdateHistories\|UpdatesAvailable\|CheckForUpdates` | 173 | 41 |
| `IsODHQ` | 187 | 77 |

Nota: i primi quattro combaciano con i conteggi del coordinatore; `eService|signup` è più ampio del
suo `eServices/Signup` (429/69) perché prende anche `EServiceSetup`, `eServiceCode`, `SignupOut`, ecc.

Due preferenze citate nel compito: **`UpdateServerName` non esiste** nel codice — l'endpoint degli
aggiornamenti si chiama `UpdateServerAddress` (riga #2); **`WebServiceServerName`** è invece il
**server di aggiornamento dello studio** (una postazione della rete locale, `PrefL.cs:415,445,1136-1163`),
non un endpoint di Open Dental: non va bloccato.

| # | Endpoint / servizio | Valore predefinito | Dove si legge | Protocollo |
|---|---|---|---|---|
| 1 | **WebServiceMainHQ** (il canale principale) | `https://www.patientviewer.com:49997/OpenDentalWebServiceHQ/WebServiceMainHQ.asmx` | pref `WebServiceHQServerURL` letta in `OpenDentBusiness\WebServices\WebServiceMainHQProxy.cs:42` (unica factory compilata; la copia `Misc\WebServiceMainHQProxy.cs` non è nel `.csproj`); default aggiornato da `Misc\ConvertDatabases5.cs:9568` e `ConvertDatabases6.cs:937`; vecchio default `patientviewer:49999` in `ConvertDatabases3.cs:9177` | SOAP (HTTP) |
| 2 | **Aggiornamenti** (customerUpdates) | `https://opendentalsoft.com:1943/WebServiceCustomerUpdates/Service1.asmx` | pref `UpdateServerAddress` in `OpenDentBusiness\WebServices\CustomerUpdatesProxy.cs:21`; default in `ConvertDatabases6.cs:944-945`; modificabile dall'utente in `OpenDental\Forms\FormUpdateSetup.cs:35,154` | SOAP |
| 3 | **eForms / moduli web** (SheetsSynch) | pref `WebHostSynchServerURL` (nessun default nel repo: aggiornata da `ConvertDatabases5.cs:9153`) | `OpenDentBusiness\WebServices\SheetsSynchProxy.cs:55` | SOAP |
| 4 | **Portale pazienti** | `https://www.patientviewer.com` | pref `PatientPortalURL` (`ConvertDatabases7.cs:3185`; impostata dal signup `WebServiceMainHQProxy.cs:349-356`) | browser/WebView |
| 5 | **WebSched** (prenotazione online) | `http://www.patientviewer.com/WebSchedSignUp.html` | `OpenDentBusiness\Data Interface\Recalls.cs:106`; URL per studio costruiti da HQ (`BuildWebSched*Url`) | browser |
| 6 | **Pagamenti online** (portale di pagamento) | `payportal.patientviewer.com` | documentato in `OpenDentBusiness\TableTypes\Pref.cs:1699,2539,2542`; ritorno EdgeExpress `https://www.patientviewer.com/PortalPayDone.aspx` in `WebBridges\EdgeExpress.cs:331` | browser |
| 7 | **Manuale / guida** | `https://www.opendental.com/manual/...` | apertura con `Process.Start` (9 casi, es. `UserControlManageGeneral.cs:43`, `UserControlFamilyInsurance.cs:93`); guida interna: `OpenDental\UI\BordersDpi\FormODBase.cs:1355`, `WpfControlsOD\Frame\FormFrame.cs:1186`, `FrmHelpBrowser.xaml.cs:35,134,136`, `Faqs.cs:180`, `FormSupportStatus.cs:47` | browser + HTTP (DLL) |
| 8 | **Redirect commerciali** | `https://www.opendental.com/resources/redirects/...` | 20 occorrenze, es. `FormPayment.cs:2429`, `ControlAppt.cs:3871`, `WpfControlsOD\Bridges\Oryx.cs:18` | browser |
| 9 | **Ricerca AI (solo HQ)** | `https://search.opendental.com/` (+ `https://api.openai.com/...`) | `OpenDentBusiness\InternalTools\OpenAi\OpenAiChatSession.cs:26`, `OpenAiClient.cs:19` | HTTP/JSON |
| 10 | **DB HQ dei tecnici** (solo HQ) | pref `CustomersHQServer`, `CustomersHQDatabase`, `CustomersHQMySqlUser`, `CustomersHQMySqlPassHash` | `OpenDental\Main Modules\FormOpenDental.cs:795-806` | **MySQL diretto** |
| 11 | **Bug report** | stesso servizio #1 (`SubmitUnhandledException`) | `OpenDentBusiness\Data Interface\BugSubmissions.cs:429,432` | SOAP — in lavorazione (C17) |
| 12 | **Servizi di terze parti** (non sono Open Dental) | dentalxchange, DoseSpot, NewCrop, PayConnect, Pearl, AvaTax, CallFire, Google, Dropbox, OpenAI | es. `Eclaims\ClaimConnect.cs:274,1211`, `WebBridges\PayConnect2.cs:32`, `WebBridges\Erx\DoseSpotV2.cs:1756` | vari |

## 3. Funzioni che usano HQ

Legenda "quando": **avvio** = durante l'apertura del programma; **thread** = thread in background;
**utente** = solo quando l'utente apre una finestra o preme un pulsante; **servizio** = dal servizio
eConnector. "Solo HQ" = codice che uno studio non esegue (gated da `PrefC.IsODHQ`, che è
`PrefName.DockPhonePanelShow`, `OpenDentBusiness\Cache\PrefC.cs:61-65`, o sta in `InternalTools`).

| Funzione | Endpoint | Quando | Se la chiamata fallisce o è bloccata | Evidenza | Solo HQ |
|---|---|---|---|---|---|
| Setup e stato eServices (SMS, conferme, WebSched, portale, email, FHIR, mobile, cloud) | #1 `EServiceSetup` | utente (finestre eServices) e `ControlAccount` | errore nella finestra di avanzamento, la configurazione non si carica; il resto dell'app continua | `WebServices\WebServiceMainHQProxy.cs:166,697`; `OpenDental\Forms\FormEServicesSetup.cs:80-89`; `ControlAccount.cs:1880` | no |
| Pagamenti con carta PayConnect | #1 `BuildOAuthUrl` | utente, alla prima carta/addebito | eccezione `ODException` con messaggio tradotto: **il pagamento non parte** | `WebBridges\PayConnect2.cs:29-38,45-54` | no |
| eRx DoseSpot / NewCrop | #1 (chiavi) | utente, alla prima prescrizione | chiavi non disponibili → eRx non funziona | `WebBridges\Erx\DoseSpotV2.cs:1756,1798,1800,1844` | no |
| Google (Calendario/Drive) e Dropbox | #1 `BuildOAuthUrl`, `GetGoogle*/GetDropbox*` | utente, al collegamento account | autorizzazione non completabile | `WebBridges\Google\Google.cs:117,323`; `Forms\FormDropboxAuthorize.cs:20,34` | no |
| SMS (invio), conferme appuntamenti, WebSched ASAP/Recall | #1 `SmsSend`, `ConfirmationRequestSend`, `WebSchedAsapSend`, `WebSchedRecallNotificationsSend`, `BuildConfirmationRequestUrl` | servizio eConnector + thread | i messaggi non partono (restano in coda locale; il ritentativo non l'ho verificato) | `WebServices\IWebServiceMainHQ.cs:16,24,33,34,46-48`; `Data Interface\ConfirmationRequests.cs:167`; `Data Interface\SmsToMobiles.cs:264` | no |
| Portale pazienti (inviti, statement, risposte XWeb) | #1 `BuildPatientPortalStatementUrl`, `UploadRedactedDataPatientPortalInvites`, `UploadPatientPortalXWebResponses` | utente/servizio | inviti e link non generati; il portale resta raggiungibile solo con URL già noti | `IWebServiceMainHQ.cs:52,54,90`; `WebServiceMainHQProxy.cs:349-356` | no |
| Short code / opt-in SMS | #1 (invio opt-in) | utente (opt-in ai messaggi) | opt-in non registrato; i messaggi non partono | `WpfControlsOD\Frms\FrmShortCodeOptIn.xaml.cs:121,130` | no |
| Notifiche push all'app mobile | #1 `SendPushNotification` | servizio eConnector, su nuovo SMS | nessuna notifica push | `WebTypes\PushNotifications\PushNotificationUtils.cs:123` | no |
| Email ospitate (massiva e sicura) | #1 `CreateHostedEmailCredentials`, `EmailHostingSignup`, `EmailHostingChangeClinicStatus` | utente (setup) | credenziali non create: email ospitata non disponibile | `WebServices\WebServiceMainHQProxy.cs:453-489` | no |
| Cloud OD (sessioni, spazio, licenze Thinfinity) | #1 `GetCloudMaxSessions`, `GetThinfinityLicenseUsers`, `GetMaxAtoZSizeGB`, `UpsertCloudMaxSessions`, `RecordCloud*` | utente (finestre cloud) / servizio | limiti non leggibili: finestre cloud non configurate | `Forms\FormCloudManagement.cs:40`; `Forms\FormCloudSessionLimit.cs:24,68` | no |
| FHIR / API key | #1 `GetFHIRAPIKeysForOffice`, `Generate/Assign/Update…` | utente (API) | nessuna chiave emessa | `Data Interface\APIKeys.cs:75`; `Forms\FormFHIRAPIKeyEdit.cs:69` | no |
| Backup supplementare | #1 `SupplementalBackupHandshake`, `SetSupplementalBackupStatus` | utente (backup) | stato non aggiornato, backup locale invariato | `Forms\FormBackup.cs:797` | no |
| Program link aggiuntivi / feature flag | #1 `EnableAdditionalFeatures` | **servizio eConnector** (intervallo dettato da HQ) | i program link sono quelli già presenti in cache; nessun blocco | `WebBridges\HqProgram.cs:57-71` (commento: "returns… how frequently HQ wants this method called") | no |
| Licenza: firma dell'accordo | #1 `LicenseAgreementAccepted` | **avvio** (thread) e alla prima accettazione | **silenzioso**: la preferenza `LicenseAgreementAccepted` resta falsa e viene ritentata al prossimo avvio; nessun errore all'utente | `Main Modules\FormOpenDental.cs:959-969`; `FormOpenDentalThreads.cs` (`BeginLicenseAgreementSignatureThread`); `Data Interface\UpdateHistories.cs:132-145` | no |
| eConnector: attivazione | #1 `SetEConnectorType` | **dopo un aggiornamento di versione** | il servizio può restare spento; errore gestito | `OpenDental\Logic\PrefL.cs:1187`; `WebServices\WebServiceMainHQProxy.cs:65-70` | no |
| eConnector: statistiche e failover | #1 `SetEConnectorStatsAsync`, `ProcessEConnectorFailoverAsync` | servizio eConnector | statistiche non inviate, failover non registrato | `WebTypes\eConnector\EConnectorStatistics.cs:124` | no |
| Aggiornamenti di versione | #2 customerUpdates | utente ("Aggiorna") + al cambio versione | nessun aggiornamento automatico; finestra con errore | `OpenDental\Logic\PrefL.cs:404-546`; `FormUpdateSetup.cs:35,154`; `CustomerUpdatesProxy.cs:21` | no |
| Chiavi sviluppatore / OID / code system | #2 | utente (finestre strumenti) | funzione dell'apposita finestra non disponibile | `PrefL.cs:1651` (`RequestIsDevKey`); `OIDInternals.cs:41`; `FormCodeSystemsImport.cs:300`; `FormOIDRegistryInternal.cs:107` | no |
| eForms / moduli web | #3 SheetsSynch | utente (caricamento moduli) | moduli web non scaricati; i moduli già in cache restano | `WebTypes\WebForms\WebUtils.cs:22,36,53`; `WebForms_Preferences.cs:28,45` | no |
| Guida in linea e manuale | #7, `OpenDentalHelp.dll` | utente (F1 / Aiuto) | si apre una pagina vuota o errore nel browser; l'app continua | `FormODBase.cs:1355`; `FormFrame.cs:1186`; `FrmHelpBrowser.xaml.cs:35,134` | no |
| Canada: aggiornamento carrier | #1 `CanadaCarrierUpdate` | utente | aggiornamento non eseguito | `WebBridges\ItransNCpl.cs:64` | no (solo Canada) |
| Triage / DB clienti | #10 | **solo tecnici HQ** | n/a per uno studio | `FormOpenDental.cs:795-806` | **sì** |
| Job Manager / Phones / WebChat / FAQ / OpenAi | #9 + DB HQ | **solo HQ** | n/a per uno studio | `InternalTools\*`, `FormTasks.cs:120` (web chat), `FormOpenDentalThreads.cs:480-493` (`HqMetricsThread`, gated `!PrefC.IsODHQ`) | **sì** |

Metodi esposti ma **senza chiamanti** nel client (bloccarli non cambia nulla):
`ValidateVersion`, `GetFeaturesForCustomer`, `IsBetaAvailableForThisCustomer`,
`ProcessOCRIIDRequest`, `ProcessUSPSAddressValidationRequest` — verificato con ricerca sui `*.cs`
fuori dal proxy: 0 chiamanti. Anche `WebServiceMainHQProxy.CanReachWebService`
(`WebServices\WebServiceMainHQProxy.cs:108`) non ha chiamanti.

## 4. Licenza: serve una verifica online?

**No, non all'avvio.** La chiave di registrazione è validata **localmente**:

- `OpenDental\Forms\FormRegistrationKey.cs:80-81`: `ValidateKey(keystr)` → `CDT.Class1.ValidateKey(keystr)`,
  cioè la DLL proprietaria `CDT.dll` (componente `xCDT`); il commento a riga 79 dice che con il CDT
  "estero" la validazione restituisce sempre vero.
- `OpenDental\Main Modules\FormOpenDental.cs:1549-1560`: è l'**avvio** a controllare la chiave; se
  non è valida si apre `FormRegistrationKey` e, se l'utente annulla, il programma **esce**
  (`Environment.Exit`, exit code 311 in modalità aggiornamento silenzioso). È un blocco locale, non
  una chiamata di rete.
- L'unica cosa che parte verso HQ è la **firma dell'accordo di licenza**
  (`UpdateHistories.SendSignatureToHQ`, `UpdateHistories.cs:132-145`), chiamata all'avvio se
  `LicenseAgreementAccepted` è falsa (`FormOpenDental.cs:961-968`): se fallisce non blocca nulla.

**Supposto:** che `CDT.dll` non contatti a sua volta un server: nel sorgente non c'è nulla che lo
faccia e la funzione è sincrona e immediata; non ho decompilato la DLL (vietato dal compito).

Gli **eServices** non sono licenza: senza HQ non si configurano, ma l'app funziona.

## 5. DLL proprietarie in `Required dlls\`

| DLL | Contiene chiamate verso HQ? | Evidenza / deduzione |
|---|---|---|
| **`OpenDentalHelp.dll`** (`ODHelp`) | **sì, quasi certamente**: è la guida che carica le pagine del manuale | metodi usati dal client: `GetManualPage` (`FormODBase.cs:1355`, `FormFrame.cs:1186`), `GetStableVersion`/`GetStableManualVersion` (`FrmHelpBrowser.xaml.cs:35,136`), `UpdateHelpKey` (`FormSupportStatus.cs:47`), `IsEncryptedKeyValid` (varie). Il codice è chiuso: **non modificabile** |
| `CDT.dll` | no (validazione chiave locale) | `FormRegistrationKey.cs:81`; nessuna chiamata di rete nel sorgente |
| `ODApi.dll` (xODApi) | no (API locale del client) | usata da `ApiMain`/`FormOpenDental.cs:4691` (HTTP su 127.0.0.1) |
| `ODCrypt.dll` (xODCrypt) | no (cifratura) | `CDT.Class1.Decrypt`/`TryEncrypt` |
| `VirtualWeb.dll`, `Bridges.dll`, `VBbridges.dll` | non verso HQ: bridge e integrazioni di terzi | nomi e chiamanti (`Bridges\*`) |
| `OpenDentalWebCore.dll` | è il **lato server** web (SignupPortal, REST); non è il client | è uno dei 12 progetti proprietari assenti dal sorgente (vedi `BUILD-NOTES.md`) |

Il **servizio eConnector non è in questo checkout**: le sue chiamate HQ sono dedotte dal fatto che
usa `OpenDentBusiness` (le classi payload stanno in `OpenDentBusiness\WebTypes\eConnector\*`) e
quindi la stessa preferenza. Da verificare sul binario installato, se serve certezza.

## 6. Punti di blocco centrali

| # | Punto | Righe | Copre | Non copre |
|---|---|---|---|---|
| 1 | **Preferenza `WebServiceHQServerURL`** impostata a un host non raggiungibile (o a un finto endpoint) | 0 (solo dati) | tutti i 91 metodi HQ dal client **e**, dedotto, dall'eConnector; nessun conflitto con upstream | aggiornamenti (#2), eForms (#3), manuale (#7), link nel browser (#4-6, #8), `OpenDentalHelp.dll`, DB HQ (#10), terze parti (#12) |
| 2 | **Firewall/DNS** (host non risolvibili: `patientviewer.com`, `opendental.com`, `opendentalsoft.com`) | 0 (infrastruttura) | tutto il traffico, anche quello delle DLL e del browser | niente: è il blocco più ampio, da dosare (rompe anche manuale e portale) |
| 3 | **La factory** `WebServiceMainHQProxy.GetWebServiceMainHQInstance` (`WebServices\WebServiceMainHQProxy.cs:24-60`, unico punto in cui si imposta `service.Url`) | ~2 righe (far lanciare subito un'eccezione o usare `MockWebServiceMainHQ`) | tutte le chiamate HQ, con fallimento **immediato** invece di attendere il timeout (default SOAP 100 s; 60 min in debug, `WebServices\WebServiceMainHQProxy.cs:36-38`) | chi usa URL propri (`BugSubmissions.cs:429`), aggiornamenti, eForms, manuale |
| 4 | `CustomerUpdatesProxy.GetWebServiceInstance` (`WebServices\CustomerUpdatesProxy.cs:14-22`) | ~2 righe | aggiornamenti (#2) | tutto il resto |
| 5 | `SheetsSynchProxy.GetWebServiceInstance` (`WebServices\SheetsSynchProxy.cs:40-55`) | ~2 righe | eForms (#3) | tutto il resto |

Nota sui timeout: se la rete **rifiuta** la connessione (DNS o firewall con reject) la chiamata
fallisce subito; se la **scarta in silenzio** (tipico dei firewall che droppano), ogni chiamata
resta appesa fino a 100 s e la finestra che l'ha avviata sembra bloccata (le chiamate delle
finestre eServices girano in `ProgressWin`, quindi l'attesa è visibile come barra di avanzamento
ferma). Dedotto dal codice; non misurato.

## 7. Verificato e supposto

**Verificato (letto o contato):** i conteggi della tabella §2; la factory e la preferenza
`WebServiceHQServerURL` (`WebServices\WebServiceMainHQProxy.cs:24-60`), con la conferma che
`Misc\WebServiceMainHQProxy.cs` **non è nel `.csproj`** (copia morta); i default nelle
`ConvertDatabases*`; `UpdateServerAddress` con il suo default e la finestra che lo modifica;
`WebHostSynchServerURL`; i 91 metodi dell'interfaccia; i punti di ingresso e le finestre elencate
nella tabella §3; la validazione locale della chiave (`FormRegistrationKey.cs:80-81`) e l'uscita
all'avvio (`FormOpenDental.cs:1549-1560`); il fallimento silenzioso della firma dell'accordo
(`UpdateHistories.cs:132-145`, `FormOpenDentalThreads.cs`); i metodi senza chiamanti; l'uso di
`OpenDentalHelp.dll` elencato in §5.

**Supposto:**
- che l'**eConnector** usi la stessa preferenza (il servizio non è nel checkout; usa
  `OpenDentBusiness`);
- che `CDT.dll` non faccia traffico di rete proprio;
- che i metodi di `OpenDentalHelp.dll` chiamino HQ (i nomi e i chiamanti lo suggeriscono, il codice
  è chiuso);
- che le chiamate di `PushNotificationUtils`/eConnector siano ritentate: non ho seguito la coda;
- i tempi di attesa percepiti con un firewall che droppa (100 s di timeout SOAP, non misurati).

**Non analizzati (fuori perimetro o già in lavorazione):** bug report (C17), servizi di terze parti,
`CentralManager`/middle tier (parlano con il server dello studio, non con HQ).
