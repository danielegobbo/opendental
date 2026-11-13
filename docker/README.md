# Open Dental — database in Docker

MariaDB con lo schema Open Dental, per far girare il build locale di `OpenDental.exe`
senza installare MySQL/MariaDB sul PC.

Il database non è generato a mano: è il **datadir MariaDB 10.5 ufficiale** estratto dal
programma di installazione della Trial `TrialDownload-24-1-66.exe`
(`Release\Databases\blank` e `...\demo`, 402 tabelle MyISAM ciascuno).

Il server che lo apre è però `mariadb:10.11` (`docker/Dockerfile:1`): il datadir di prova è
10.5, il server 10.11.

## Requisiti

- Docker Desktop con Compose v2+
- ~300 MB di spazio

## Avvio rapido

```powershell
cd docker
copy .env.example .env      # poi cambia MARIADB_ROOT_PASSWORD
docker compose up -d
```

Verifica:

```powershell
docker compose ps
docker logs opendental-db | Select-String "tabelle caricate"
```

Il servizio espone `localhost:3306` (modificabile con `OD_DB_PORT`).

## Dataset

| `OD_DATASET` | Contenuto |
|---|---|
| `blank` (default) | database vuoto, fino a 30 pazienti |
| `demo` | pazienti e appuntamenti fittizi |

Si sceglie **alla prima inizializzazione**: cambiarlo richiede `docker compose down -v`
(che cancella il volume).

## Collegare OpenDental

Il modo più semplice è lo script alla radice del repo:

```powershell
.\install-local.ps1 -Target D:\Progetti\OpenDental -Launch
```

Copia il build, fa il backup della versione precedente e scrive `FreeDentalConfig.xml`
con i parametri del container (`-DbHost`, `-DbPort`, `-DbName`, `-DbUser`, `-DbPassword`).
Se il database non risponde, `-StartDb` avvia il container da solo.

In alternativa, `OpenDental\bin\Release\FreeDentalConfig.xml` a mano:

```xml
<?xml version="1.0" encoding="utf-8"?>
<ConnectionSettings>
  <DatabaseConnection>
    <ComputerName>localhost</ComputerName>
    <Database>opendental</Database>
    <User>root</User>
    <Password>opendental</Password>
    <NoShowOnStartup>True</NoShowOnStartup>
  </DatabaseConnection>
</ConnectionSettings>
```

In alternativa, da riga di comando:

```
OpenDental.exe ServerName=127.0.0.1 DatabaseName=opendental MySqlUser=root MySqlPassword=opendental
```

`UserName` e `OdPassword` (utente Open Dental, non MySQL) sono obbligatori solo per saltare
la finestra *Choose Database*: se entrambi valorizzati, OpenDental tenta la connessione diretta.

## Primo avvio: aggiornamento dello schema

Il dataset è alla versione **24.1.60** (`Preference.DataBaseVersion`), il build locale è
**24.3.63**. Alla prima connessione OpenDental esegue `PrefL.ConvertDB` e porta lo schema
a 24.3 — è il normale percorso di aggiornamento, non un workaround.

Verificato in questa sessione:

```
24.1.60.0 -> 24.3.63.0    tabelle: 402 -> 408    exit code 0
```

## Comandi utili

```powershell
docker compose logs -f db          # log del server
docker compose exec db mariadb -uroot -popendental   # shell SQL
docker compose --profile tools up -d                 # Adminer su :8080
docker compose down            # stop, il volume resta
docker compose down -v         # stop + cancella il database
```

## Note tecniche

Parametri del server, ognuno necessario:

| Parametro | Perché |
|---|---|
| `--sql-mode=` | OpenDental esegue `SET GLOBAL sql_mode=''` e considera errore qualunque altro valore (`MiscData.SetSqlMode`) |
| `--default-storage-engine=MyISAM` | Le 402 tabelle sono MyISAM. Con InnoDB come default `ClassConvertDatabase` esce con **exit 103** ("Default database .ini setting is different than all tables") |
| `--lower-case-table-names=1` | Imita Windows: lookup dei nomi tabella case-insensitive |
| `--character-set-server=utf8mb4` | Gli `.frm` originali sono utf8; il server accetta entrambi |

Si applicano **solo alla creazione del volume**: per cambiarli serve `down -v`.

`sql_mode` vuoto e `default-storage-engine=MyISAM` richiedono privilegi: l'app si collega
come `root` (va bene in sviluppo, non in produzione).

## Alternative

Se preferisci un database più recente del 24.1, sostituisci `docker/data/*.tar.gz` con il
datadir estratto da un installer Trial più recente e ricostruisci l'immagine
(`docker compose build`). Il client rifiuta un database **più nuovo** di sé
(`PrefL.CheckProgramVersion`), quindi non usare la Trial 25.x con il build 24.3.
