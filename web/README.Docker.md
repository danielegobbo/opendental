# OpenDental Web su Docker Desktop

Il pilota gira in un container Linux Node.js 24 e salva i dati in un file SQLite, in un volume Docker dedicato. Non usa il database MariaDB del client desktop.

## Istanza locale

In PowerShell, dalla radice del clone, indica il file JSON degli account con password già sottoposte a hash. Per prepararlo, segui [Accesso con account locali](modules/agenda/README.md#accesso-con-account-locali).

```powershell
$env:OPENDENTAL_ACCOUNTS_FILE = 'D:\Progetti\opendental\.local\opendental-accounts.json'
docker compose -f web/compose.yaml up -d --build --wait
docker compose -f web/compose.yaml ps
```

Apri **http://127.0.0.1:3085/**. Imposta `OPENDENTAL_WEB_PORT` prima dell’avvio per cambiare la porta. Il database è montato in `/data/agenda.sqlite` e rimane nel volume `opendental-web-app_web-data` dopo un riavvio del container. Gli account locali sono per il collaudo con dati fittizi.

Il fuso si imposta in **Gestione → Impostazioni dello studio**. Le date predefinite, i raggruppamenti dei report e gli intervalli delle esportazioni Agenda seguono quel fuso. `OPENDENTAL_TIMEZONE` imposta il valore iniziale quando si crea l’archivio.

`OPENDENTAL_CURRENCY` vale `EUR` (predefinito) o `AOA` (kwanza angolano) e imposta la valuta di un archivio nuovo; un valore diverso ferma il server. Un archivio esistente conserva la propria: si cambia in **Gestione → Impostazioni dello studio** solo finché non contiene importi.

## Demo o produzione

`OPENDENTAL_EDITION` vale `demo` (predefinito) oppure `production`, in entrambi i file Compose. In produzione spariscono le scritte dimostrative da schermate, stampe e lettere. Il servizio non parte se il valore è diverso o se manca l’accesso con account locali o OIDC. I dati dell’archivio non cambiano: dopo la modifica ricrea il container con `docker compose up -d --wait`.

Restano di proposito «Documento senza valore fiscale» e «Documento non valido come ricetta», e «Invio simulato» quando manca il gateway SMS o e-mail. La modalità non attesta l’idoneità all’uso con pazienti reali.

## Pubblicazione con HTTPS

- Configura un dominio che punti all’host Docker e rendi raggiungibili le porte TCP 80 e 443 dall’esterno; se l’host è dietro NAT, configura l’inoltro sul router o usa un host pubblico. Caddy emette e rinnova il certificato, mentre il servizio Node.js resta raggiungibile soltanto dalla rete Docker.
- Configura un provider OIDC con ruoli, MFA (consigliata) e callback `https://<dominio>/auth/callback` seguendo [Accesso con Keycloak](modules/agenda/README.md#accesso-con-keycloak). Conserva il segreto del client in un file esterno al clone, che Compose monta come secret.
- Usa un volume dedicato per la pubblicazione, pianifica le copie SQLite fuori dall’host Docker e verifica il ripristino. Il pilota usa una singola istanza dell’app. Le sessioni sono salvate nello stesso database SQLite, quindi restano valide dopo un riavvio del container.
- La pubblicazione del pilota è destinata al collaudo con dati fittizi.

```powershell
$env:OPENDENTAL_DOMAIN = 'agenda.example.org'
$env:OPENDENTAL_OIDC_ISSUER = 'https://identita.example.org/realms/studio'
$env:OPENDENTAL_OIDC_CLIENT_ID = 'opendental-web'
$env:OPENDENTAL_OIDC_ACR = '2' # vuoto: secondo fattore non richiesto
$env:OPENDENTAL_OIDC_SECRET_FILE = 'D:\segreti\opendental-oidc.txt'
docker compose -f web/compose.public.yaml config --quiet
docker compose -f web/compose.public.yaml up -d --build --wait
```

Dopo l’avvio verifica HTTPS, login (con MFA, se richiesta), accessi per ruolo e uscita con utenti di prova. Per configurazione e stato controlla `docker compose -f web/compose.public.yaml ps` e `docker compose -f web/compose.public.yaml logs --tail 100`.

## Integrazioni facoltative

Entrambi i file Compose passano al server le variabili dei gateway SMS ed e-mail, del webhook dei messaggi, dei collegamenti a programmi, di HL7 in uscita, delle pratiche elettroniche e del canale SdI. Le integrazioni restano spente con i valori predefiniti. Imposta i percorsi host dei file delle chiavi tramite le variabili `*_KEY_FILE` e `AGENDA_WEBHOOK_SECRET_FILE`: Compose li monta come secret e passa al server solo i percorsi interni.

Per abilitare un dispositivo aggiungi al file Compose di base la configurazione corrispondente:

| File | Configurazione |
|---|---|
| `web/compose.dicom.yaml` | `OPENDENTAL_DICOM_CALLING_AES`, titoli AE ammessi separati da virgola. Porta predefinita 11112. |
| `web/compose.hl7-inbound.yaml` | Riceve messaggi HL7 via MLLP sulla porta 2575 per impostazione predefinita. |
| `web/compose.scanner.yaml` | `OPENDENTAL_SCANNER_FOLDER`, cartella host scrivibile dall’utente del container. Dopo l’importazione, i file vengono spostati in `importati/` per impostazione predefinita. |

Le porte opzionali sono esposte sul loopback dell’host. Il traffico DICOM e HL7 MLLP di questi listener non è cifrato. Se il dispositivo si trova su un altro host, usa una rete privata. Verifica prima la configurazione con `docker compose -f web/compose.yaml -f web/compose.dicom.yaml config --quiet`, sostituendo il file del dispositivo secondo necessità.

## Copia di sicurezza

Dalla pagina: **Gestione → Copie di sicurezza**. Le copie restano nel volume, in `/data/backups`: scaricane una anche fuori dal server. Dopo **Ripristina** riavvia il servizio con `docker compose -f web/compose.yaml restart web`.

Da riga di comando, dalla radice del clone, per l’istanza locale:

```powershell
$backup = 'agenda-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.sqlite'
docker compose -f web/compose.yaml exec -T web node modules/maintenance/backup.mjs /data/agenda.sqlite "/data/$backup"
if ($LASTEXITCODE -eq 0) {
  docker compose -f web/compose.yaml cp "web:/data/$backup" "."
  docker compose -f web/compose.yaml exec -T web rm "/data/$backup"
}
```

La copia passa dal volume `/data`: `/tmp` del container è un tmpfs e `docker compose cp` non lo legge.

## Ripristino

Il ripristino sostituisce il database a servizio fermo. Lo script verifica la copia (integrità SQLite, chiavi esterne, tabelle di OpenDental Web) e ne apre una di prova nel volume con la versione installata, compresi gli aggiornamenti dello schema. Solo se la prova riesce conserva il database attuale come `agenda.sqlite.before-restore-<data>` e sostituisce il file. Se un passaggio fallisce il database attuale resta al suo posto. Durante la prova serve nel volume lo spazio per altre due copie. Dalla radice del clone, con la copia `agenda-AAAAMMGG-hhmmss.sqlite` nella cartella corrente:

```powershell
$copy = 'agenda-20261209-142506.sqlite'
docker compose -f web/compose.yaml stop web
docker compose -f web/compose.yaml run --rm --no-deps -v "${PWD}:/copie:ro" web node modules/maintenance/restore.mjs "/copie/$copy" /data/agenda.sqlite
docker compose -f web/compose.yaml up -d --wait
```

Il comando monta la cartella, non il singolo file: Docker Desktop può ricordare i percorsi montati e non avviarsi se uno è stato eliminato.

Fuori da Docker: `node web/modules/maintenance/restore.mjs <copia.sqlite> <database.sqlite>` con il server fermo.

Per il volume pubblico usa `web/compose.public.yaml`.
