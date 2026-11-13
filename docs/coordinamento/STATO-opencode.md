esecutore: opencode
compito: C25-mappa-connessioni-hq
stato: completato
aggiornato: 2026-11-13 15:12
fatto: scritto `docs/proposte-codice/connessioni-hq.md` (180 righe, sola lettura sul codice, nessun accesso alla rete).

### Conteggi (comando usato)
Passata unica su tutti i `*.cs` esclusi `bin`, `obj`, `packages`, `.build-tmp`, `.git`, `.opencode` e le cartelle di test `UnitTests`, `UnitTestsCore`, `TestCanada` (**5.571 file**):
- `WebServiceMainHQ` **259 righe / 77 file**; `opendental.com` **297 / 66**; `patientviewer.com` **24 / 12**; `RegistrationKey|RegKey` 1.713 / 122; `IsODHQ` 187 / 77 (questi coincidono con il coordinatore)
- `eService|signup` (case-insensitive) 4.157 / 329 — più ampio del suo 429/69 perché prende `EServiceSetup`, `eServiceCode`, `SignupOut` ecc.
- aggiornamenti (`UpdateServer|UpdateFiles|UpdateHistories|UpdatesAvailable|CheckForUpdates`) 173 / 41

### Risultati principali
- **Un solo canale HQ**: servizio SOAP `WebServiceMainHQ` (91 metodi in `IWebServiceMainHQ`), raggiunto da **una sola factory** `WebServiceMainHQProxy.GetWebServiceMainHQInstance` (`OpenDentBusiness\WebServices\WebServiceMainHQProxy.cs:24-42`) che legge la preferenza `WebServiceHQServerURL`; default `https://www.patientviewer.com:49997/OpenDentalWebServiceHQ/WebServiceMainHQ.asmx` (`ConvertDatabases5.cs:9568`, `ConvertDatabases6.cs:937`). La copia `Misc\WebServiceMainHQProxy.cs` **non è nel `.csproj`**: codice morto (verificato nel csproj).
- **Fuori da quel canale**: aggiornamenti (`UpdateServerAddress` → `https://opendentalsoft.com:1943/WebServiceCustomerUpdates/Service1.asmx`, `CustomerUpdatesProxy.cs:21`, modificabile in `FormUpdateSetup.cs:35,154`); eForms (`WebHostSynchServerURL`, `SheetsSynchProxy.cs:55`); manuale/guida (`www.opendental.com/manual`, 9 `Process.Start` + `OpenDentalHelp.dll`); portale pazienti/WebSched/pagamenti (`patientviewer.com`, `Pref.cs:1699,2539,2542`, `Recalls.cs:106`, `EdgeExpress.cs:331`); redirect commerciali (20); DB HQ dei tecnici (`CustomersHQServer`, MySQL diretto, `FormOpenDental.cs:795-806`); ricerca AI HQ (`search.opendental.com`, `OpenAiChatSession.cs:26`).
- **Licenza**: nessuna verifica online all'avvio. `FormOpenDental.cs:1549` usa `FormRegistrationKey.ValidateKey` → `CDT.Class1.ValidateKey` (`FormRegistrationKey.cs:80-81`, DLL proprietaria): se non valida si apre la finestra e, annullando, il programma esce (exit code 311 in silent update). L'unico invio legato alla licenza è la firma dell'accordo (`UpdateHistories.SendSignatureToHQ`, `UpdateHistories.cs:132-145`), in thread, con eccezioni inghiottite e ritentativo all'avvio successivo (`FormOpenDental.cs:959-969`, `FormOpenDentalThreads.cs`).
- **DLL proprietarie**: `OpenDentalHelp.dll` è quella che porta traffico HQ (manuale: `GetManualPage`, `GetStableVersion`, `UpdateHelpKey`, chiamata da `FormODBase.cs:1355`, `FormFrame.cs:1186`, `FrmHelpBrowser.xaml.cs:35,136`, `FormSupportStatus.cs:47`) e **non è modificabile**. `CDT.dll` valida la chiave localmente; `ODApi.dll` è l'API locale; `ODCrypt.dll` cifra; `OpenDentalWebCore.dll` è lato server web. Il servizio eConnector **non è in questo checkout** (dedotto che usi la stessa preferenza perché usa `OpenDentBusiness`).
- **Blocco minimo**: (1) preferenza `WebServiceHQServerURL` verso un host non raggiungibile — zero codice, copre quasi tutto; (2) firewall/DNS per manuale, aggiornamenti, portale; (3) in alternativa 2 righe nella factory per fallire subito (timeout SOAP 100 s, 60 min in debug, `WebServices\WebServiceMainHQProxy.cs:36-38`). Restano fuori: aggiornamenti, eForms, `OpenDentalHelp.dll`, link nel browser, DB HQ dei tecnici, servizi di terze parti.
- **Metodi esposti senza chiamanti** (bloccarli non cambia nulla, verificato con ricerca fuori dal proxy): `ValidateVersion`, `GetFeaturesForCustomer`, `IsBetaAvailableForThisCustomer`, `ProcessOCRIIDRequest`, `ProcessUSPSAddressValidationRequest`; anche `CanReachWebService` (`WebServices\WebServiceMainHQProxy.cs:108`) non è chiamato.
- Distinzione letto/supposto fatta nel documento: sono **supposti** l'uso della stessa preferenza da parte dell'eConnector, l'assenza di traffico proprio di `CDT.dll`, il comportamento di `OpenDentalHelp.dll` e il ritentativo delle chiamate del servizio; **non misurati** i tempi di attesa con un firewall che droppa.

### Ambiente
Nessuna modifica al codice, nessuna build, database non avviato, **nessun accesso alla rete**, nessun comando git di scrittura, nessun comando negato. Modificati solo `docs/proposte-codice/connessioni-hq.md` (nuovo), questo file e il `.done`.
in corso: niente
prossimo: nessuno
