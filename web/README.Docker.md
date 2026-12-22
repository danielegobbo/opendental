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

Il fuso si imposta in **Tabelle → Impostazioni dello studio**. Le date predefinite, i raggruppamenti dei report e gli intervalli delle esportazioni Agenda seguono quel fuso. `OPENDENTAL_TIMEZONE` imposta il valore iniziale quando si crea l’archivio.

## Pubblicazione con HTTPS

- Configura un dominio che punti all’host Docker e rendi raggiungibili le porte TCP 80 e 443 dall’esterno; se l’host è dietro NAT, configura l’inoltro sul router o usa un host pubblico. Caddy emette e rinnova il certificato, mentre il servizio Node.js resta raggiungibile soltanto dalla rete Docker.
- Configura un provider OIDC con MFA, ruoli e callback `https://<dominio>/auth/callback` seguendo [Accesso con Keycloak](modules/agenda/README.md#accesso-con-keycloak). Conserva il segreto del client in un file esterno al clone, che Compose monta come secret.
- Usa un volume dedicato per la pubblicazione, pianifica le copie SQLite fuori dall’host Docker e verifica il ripristino. Il pilota usa una singola istanza dell’app. Le sessioni sono salvate nello stesso database SQLite, quindi restano valide dopo un riavvio del container.
- La pubblicazione del pilota è destinata al collaudo con dati fittizi.

```powershell
$env:OPENDENTAL_DOMAIN = 'agenda.example.org'
$env:OPENDENTAL_OIDC_ISSUER = 'https://identita.example.org/realms/studio'
$env:OPENDENTAL_OIDC_CLIENT_ID = 'opendental-web'
$env:OPENDENTAL_OIDC_ACR = '2'
$env:OPENDENTAL_OIDC_SECRET_FILE = 'D:\segreti\opendental-oidc.txt'
docker compose -f web/compose.public.yaml config --quiet
docker compose -f web/compose.public.yaml up -d --build --wait
```

Dopo l’avvio verifica HTTPS, login con MFA, accessi per ruolo e uscita con utenti di prova. Per configurazione e stato controlla `docker compose -f web/compose.public.yaml ps` e `docker compose -f web/compose.public.yaml logs --tail 100`.

## Copia di sicurezza

Dalla pagina: **Tabelle → Copie di sicurezza**. Le copie restano nel volume, in `/data/backups`: scaricane una anche fuori dal server. Dopo **Ripristina** riavvia il servizio con `docker compose -f web/compose.yaml restart web`.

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

Il ripristino sostituisce il database a servizio fermo. Lo script verifica la copia (integrità SQLite, chiavi esterne, tabelle di OpenDental Web), conserva il database attuale come `agenda.sqlite.before-restore-<data>` nel volume e poi sostituisce il file. Dalla radice del clone, con la copia `agenda-AAAAMMGG-hhmmss.sqlite` nella cartella corrente:

```powershell
$copy = 'agenda-20261209-142506.sqlite'
docker compose -f web/compose.yaml stop web
docker compose -f web/compose.yaml run --rm --no-deps -v "${PWD}\${copy}:/restore/copia.sqlite:ro" web node modules/maintenance/restore.mjs /restore/copia.sqlite /data/agenda.sqlite
docker compose -f web/compose.yaml up -d --wait
```

Fuori da Docker: `node web/modules/maintenance/restore.mjs <copia.sqlite> <database.sqlite>` con il server fermo.

Per il volume pubblico usa `web/compose.public.yaml`.
