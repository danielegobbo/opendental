# OpenDental Web su Docker Desktop

Il pilota gira in un container Linux Node.js 24. SQLite risiede in un volume Docker dedicato. Il progetto MariaDB del client desktop è indipendente.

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

- Configura un dominio che punti all’host Docker e rendi raggiungibili le porte TCP 80 e 443 dall’esterno. Se l’host è dietro NAT, configura l’inoltro sul router o usa un host pubblico. Caddy gestisce l’emissione e il rinnovo del certificato. Il servizio Node.js è raggiungibile soltanto dalla rete Docker.
- Configura un provider OIDC con MFA, ruoli e callback `https://<dominio>/auth/callback` seguendo [Accesso con Keycloak](modules/agenda/README.md#accesso-con-keycloak). Conserva il segreto del client in un file esterno al clone. Compose lo monta come secret.
- Usa un volume dedicato per la pubblicazione. Pianifica le copie SQLite fuori dall’host Docker e verifica il ripristino. Il pilota usa una singola istanza dell’app e sessioni in memoria.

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

Dalla radice del clone, per l’istanza locale:

```powershell
$backup = 'agenda-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.sqlite'
docker compose -f web/compose.yaml exec -T web node modules/maintenance/backup.mjs /data/agenda.sqlite "/tmp/$backup"
if ($LASTEXITCODE -eq 0) { docker compose -f web/compose.yaml cp "web:/tmp/$backup" "." }
```

Per il volume pubblico usa `web/compose.public.yaml`. La pubblicazione del pilota è destinata al collaudo con dati fittizi.
