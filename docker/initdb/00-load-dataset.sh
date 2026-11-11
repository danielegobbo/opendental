#!/bin/bash
# Carica nel datadir MariaDB il dataset Open Dental scelto (blank | demo).
# Gira una sola volta, alla prima inizializzazione del volume.
set -e

DATASET="${OD_DATASET:-blank}"
SRC="/opt/opendental-data/${DATASET}"
DEST="/var/lib/mysql/${OD_DB_NAME:-opendental}"

if [ ! -d "$SRC" ]; then
	echo "ERRORE: dataset '${DATASET}' non trovato in ${SRC}" >&2
	exit 1
fi

echo ">> carico dataset '${DATASET}' in ${DEST}"
mkdir -p "$DEST"
cp -f "$SRC"/* "$DEST"/
chown -R mysql:mysql "$DEST" 2>/dev/null || true

# Fa rileggere i .frm alla sessione temporanea; se fallisce non e' bloccante,
# il server definitivo riparte comunque e ritrova le tabelle dal datadir.
mariadb -uroot -p"${MARIADB_ROOT_PASSWORD}" -e "FLUSH TABLES;" 2>/dev/null || true

echo ">> $(ls -1 "$DEST"/*.frm | wc -l) tabelle caricate"
