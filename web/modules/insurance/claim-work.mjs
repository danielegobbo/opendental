// Assegnazioni di lavorazione, indipendenti dallo stato assicurativo della pratica.
export const openClaimWork = "c.status IN ('draft', 'sent', 'denied') AND (c.status <> 'denied' OR c.resubmitted_as IS NULL)";
// Criteri condivisi con il report delle prestazioni senza pratica.
export const unclaimedCoverage = `SELECT v.id FROM patient_insurance v WHERE v.patient_id = e.patient_id
  AND v.ordinal = 1 AND v.valid_from <= e.date AND (v.valid_to IS NULL OR v.valid_to >= e.date)
  ORDER BY v.valid_from DESC, v.created_at DESC, v.rowid DESC LIMIT 1`;
export const withoutClaim = `NOT EXISTS (SELECT 1 FROM insurance_claim_lines l JOIN insurance_claims c ON c.id = l.claim_id
  WHERE l.entry_id = e.id AND (c.status IN ('draft', 'sent', 'paid') OR c.status = 'denied' AND c.resubmitted_as IS NULL))`;
const identifier = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);

export function claimWorkUsers(db, activeOnly = false) {
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'auth_users'").get();
  return exists ? db.prepare(`SELECT id, name FROM auth_users WHERE active = 1
    ${activeOnly ? '' : 'OR id IN (SELECT assignee_id FROM insurance_claim_work)'}
    ORDER BY name COLLATE NOCASE, id`).all() : [];
}

export function attachClaimWork(db, { write, createClaim, fail }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS insurance_claim_work (
      claim_id TEXT PRIMARY KEY NOT NULL REFERENCES insurance_claims(id),
      assignee_id TEXT,
      status_id TEXT
    ) STRICT;
  `);
  const read = db.prepare(`SELECT c.id, c.version, w.assignee_id AS assigneeId, w.status_id AS statusId
    FROM insurance_claims c LEFT JOIN insurance_claim_work w ON w.claim_id = c.id
    WHERE c.id = ? AND ${openClaimWork}`);
  const save = db.prepare(`INSERT INTO insurance_claim_work (claim_id, assignee_id, status_id) VALUES (?, ?, ?)
    ON CONFLICT (claim_id) DO UPDATE SET assignee_id = excluded.assignee_id, status_id = excluded.status_id`);
  const advance = db.prepare('UPDATE insurance_claims SET version = version + 1 WHERE id = ?');
  const deleteWork = db.prepare('DELETE FROM insurance_claim_work WHERE claim_id = ?');
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");
  const checkStatus = id => exists.get('studio_definitions') && db.prepare(
    "SELECT 1 FROM studio_definitions WHERE category = 'claim-work-status' AND id = ? AND active = 1").get(id);

  function update(body, onChange) {
    const { items, assigneeId, statusId } = body ?? {};
    if (!Array.isArray(items) || !items.length || items.length > 500
      || items.some(item => !identifier(item?.id) || !Number.isSafeInteger(item.version) || item.version < 1)
      || new Set(items.map(item => item.id)).size !== items.length) {
      throw new TypeError('Seleziona da 1 a 500 pratiche diverse con la loro versione.');
    }
    if (assigneeId === undefined && statusId === undefined) throw new TypeError('Indica un assegnatario o uno stato di lavorazione.');
    return write(() => {
      if (assigneeId != null && (typeof assigneeId !== 'string' || !exists.get('auth_users')
        || !db.prepare('SELECT 1 FROM auth_users WHERE id = ? AND active = 1').get(assigneeId))) {
        throw new TypeError('Scegli un utente attivo.');
      }
      if (statusId != null && (typeof statusId !== 'string' || !checkStatus(statusId))) throw new TypeError('Scegli uno stato di lavorazione attivo.');
      const before = items.map(({ id, version }) => {
        const row = read.get(id);
        if (!row || row.version !== version) fail(409, 'Una pratica è cambiata o non è più in lavorazione. Aggiorna e riprova.');
        return row;
      });
      return before.flatMap(row => {
        const nextUser = assigneeId === undefined ? row.assigneeId : assigneeId;
        const nextStatus = statusId === undefined ? row.statusId : statusId;
        if (nextUser === row.assigneeId && nextStatus === row.statusId) return [];
        if (nextUser === null && nextStatus === null) deleteWork.run(row.id);
        else save.run(row.id, nextUser, nextStatus);
        advance.run(row.id);
        const after = { id: row.id, assigneeId: nextUser, statusId: nextStatus, version: row.version + 1 };
        onChange?.(row, after);
        return [after];
      });
    });
  }

  function createBatch(body, onCreate) {
    const { items } = body ?? {};
    if (!Array.isArray(items) || !items.length || items.length > 2000
      || items.some(item => !identifier(item?.patientId) || !identifier(item.coverageId) || !identifier(item.entryId))
      || new Set(items.map(item => item.entryId)).size !== items.length) {
      throw new TypeError('Seleziona da 1 a 2000 addebiti diversi con la loro copertura.');
    }
    const patients = new Map();
    for (const { patientId, coverageId, entryId } of items) {
      if (!patients.has(patientId)) patients.set(patientId, new Map());
      const coverages = patients.get(patientId);
      if (!coverages.has(coverageId)) coverages.set(coverageId, []);
      coverages.get(coverageId).push(entryId);
    }
    return [...patients].map(([patientId, coverages]) => {
      try {
        const claimIds = write(() => {
          const eligible = db.prepare(`SELECT (${unclaimedCoverage}) AS coverageId FROM account_entries e
            WHERE e.id = ? AND e.patient_id = ? AND ${withoutClaim}`);
          const ids = [...coverages].map(([coverageId, entryIds]) => {
            if (entryIds.some(id => eligible.get(id, patientId)?.coverageId !== coverageId)) {
              fail(409, 'I dati di un addebito sono cambiati. Aggiorna il report e riprova.');
            }
            return createClaim(patientId, { coverageId, entryIds }, { nested: true });
          });
          for (const id of ids) onCreate?.(id, patientId);
          return ids;
        });
        return { patientId, claimIds };
      } catch (error) {
        if (!(error instanceof TypeError) && ![400, 404, 409].includes(error.status)) throw error;
        return { patientId, error: error.message };
      }
    });
  }

  return { update, createBatch, users: () => claimWorkUsers(db, true) };
}
