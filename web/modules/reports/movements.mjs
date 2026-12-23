// Regola comune dei report economici: un movimento conta nella propria data e il suo storno, con segno opposto, nella data
// dello storno, come nella chiusura di cassa. Lo storno mantiene metodo, tipo, codice e operatore del movimento originale.
// Uso: `FROM ${movements} m JOIN account_entries e ON e.id = m.originalId`, con inizio e fine del periodo in ?1 e ?2.
export const movements = `(
  SELECT id, id AS originalId, 1 AS sign, date, created_at AS createdAt, rowid AS position, label, note
    FROM account_entries WHERE reverses_id IS NULL AND date BETWEEN ?1 AND ?2
  UNION ALL
  SELECT id, reverses_id, -1, date, created_at, rowid, label, note
    FROM account_entries WHERE reverses_id IS NOT NULL AND date BETWEEN ?1 AND ?2)`;
