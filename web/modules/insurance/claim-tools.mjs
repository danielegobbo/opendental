// Strumenti sull'elenco delle pratiche (Send Claims del desktop): controllo dei dati mancanti, cambio di stato in blocco,
// stampa in serie, etichette per le compagnie e storico dei passaggi.
const maxItems = 200;

export function attachClaimTools(db, write, { ClaimError, hasTable, waitingFor, changeStatus }) {
  const fail = (status, message) => { throw new ClaimError(status, message); };
  const fresh = !hasTable('insurance_claim_events');
  write(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS insurance_claim_events (
        id INTEGER PRIMARY KEY,
        claim_id TEXT NOT NULL REFERENCES insurance_claims(id),
        action TEXT NOT NULL,
        at TEXT NOT NULL,
        actor TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT ''
      ) STRICT;
      CREATE INDEX IF NOT EXISTS insurance_claim_events_claim ON insurance_claim_events (claim_id, id);
    `);
    // Pratiche registrate prima dello storico: invio e chiusura dalle loro date.
    if (fresh) {
      db.exec(`INSERT INTO insurance_claim_events (claim_id, action, at, actor) SELECT id, action, at, '' FROM (
        SELECT id, 'send' AS action, sent_at AS at FROM insurance_claims WHERE sent_at IS NOT NULL
        UNION ALL SELECT id, CASE status WHEN 'paid' THEN 'pay' WHEN 'denied' THEN 'deny' ELSE 'cancel' END, closed_at FROM insurance_claims
          WHERE closed_at IS NOT NULL AND status IN ('paid', 'denied', 'cancelled')) ORDER BY at`);
    }
  });
  const insertEvent = db.prepare('INSERT INTO insurance_claim_events (claim_id, action, at, actor, note) VALUES (?, ?, ?, ?, ?)');
  const readEvents = db.prepare('SELECT action, at, actor, note FROM insurance_claim_events WHERE claim_id = ? ORDER BY id');

  // Preparate al primo uso: anagrafica, compagnie e Cartella sono collegate dopo le assicurazioni.
  let queries;
  function prepared() {
    if (queries) return queries;
    const registration = hasTable('patient_registration');
    const carriers = hasTable('insurance_carriers');
    const providers = hasTable('completed_appointment_procedures') && hasTable('clinical_procedures');
    queries = {
      claim: db.prepare(`SELECT c.id, c.patient_id AS patientId, c.status, c.service_date AS serviceDate, c.fee_cents AS feeCents, c.estimate_cents AS estimateCents,
          c.sent_at AS sentAt, i.insurer, i.policy, i.ordinal, i.verification_status AS verification,
          p.first_name AS firstName, p.last_name AS lastName, p.birth_date AS birthDate,
          ${registration ? 'r.address, r.postal_code AS postalCode, r.city' : "'' AS address, '' AS postalCode, '' AS city"},
          ${carriers ? 'k.name AS carrierName, k.address AS carrierAddress, k.payer_id AS payerId' : 'NULL AS carrierName, NULL AS carrierAddress, NULL AS payerId'}
        FROM insurance_claims c JOIN patients p ON p.id = c.patient_id JOIN patient_insurance i ON i.id = c.coverage_id
        ${registration ? 'LEFT JOIN patient_registration r ON r.patient_id = c.patient_id' : ''}
        ${carriers ? `LEFT JOIN insurance_carriers k ON k.code = COALESCE((SELECT s.carrier_code FROM insurance_plans s WHERE s.id = i.shared_plan_id),
          (SELECT n.code FROM insurance_carriers n WHERE n.name = i.insurer COLLATE NOCASE ORDER BY n.archived, n.code LIMIT 1))` : ''}
        WHERE c.id = ?`),
      lines: db.prepare(`SELECT l.date, l.code, l.label, l.fee_cents AS feeCents, l.estimate_cents AS estimateCents, COALESCE(e.provider_id${providers ? `,
          (SELECT a.provider_id FROM completed_appointment_procedures d JOIN appointments a ON a.id = d.appointment_id WHERE d.charge_id = l.entry_id LIMIT 1),
          (SELECT x.provider_id FROM clinical_procedures x WHERE x.charge_id = l.entry_id LIMIT 1)` : ', NULL'}) AS providerId
        FROM insurance_claim_lines l LEFT JOIN account_entries e ON e.id = l.entry_id WHERE l.claim_id = ? ORDER BY l.position`),
    };
    return queries;
  }

  function missing(claimId) {
    const claim = prepared().claim.get(claimId);
    const lines = prepared().lines.all(claimId);
    return [
      !claim.birthDate && 'Data di nascita',
      !(claim.address && claim.postalCode && claim.city) && 'Indirizzo del paziente',
      !claim.policy && 'Numero di polizza',
      !claim.carrierName && 'Compagnia in anagrafica',
      claim.carrierName && !claim.carrierAddress && !claim.payerId && 'Recapito della compagnia',
      claim.verification === 'invalid' && 'Copertura non valida alla verifica',
      lines.some(line => !line.code) && 'Codice della prestazione',
      lines.some(line => !line.providerId) && 'Operatore della prestazione',
      waitingFor(claimId).length > 0 && 'Prestazioni in più visite da concludere',
    ].filter(Boolean);
  }

  function requireIds(ids) {
    if (!Array.isArray(ids) || !ids.length || ids.length > maxItems || ids.some(id => typeof id !== 'string')) fail(400, `Scegli da 1 a ${maxItems} pratiche.`);
    return [...new Set(ids)].map(id => prepared().claim.get(id) ?? fail(404, 'Pratica non trovata.'));
  }

  return {
    missing,
    record: (claimId, action, actor, note = '') => insertEvent.run(claimId, action, new Date().toISOString(), actor, note),
    history: claimId => readEvents.all(claimId).map(row => ({ ...row })),
    // Ogni pratica ha la propria transazione: quelle che non si possono cambiare restano com'erano, con il motivo.
    changeMany(body, actor) {
      const { action, items, force = false, reason } = body ?? {};
      if (!['send', 'undo-send', 'cancel', 'deny'].includes(action) || typeof force !== 'boolean') fail(400, 'Operazione sulla pratica non valida.');
      if (!Array.isArray(items) || items.some(item => !Number.isSafeInteger(item?.version))) fail(400, `Scegli da 1 a ${maxItems} pratiche.`);
      const claims = requireIds(items.map(item => item.id));
      const versions = new Map(items.map(item => [item.id, item.version]));
      const changed = [];
      const failed = [];
      for (const claim of claims) {
        const row = { id: claim.id, name: claim.lastName + ' ' + claim.firstName };
        const lacking = action === 'send' && !force ? missing(claim.id) : [];
        if (lacking.length) {
          failed.push({ ...row, error: 'Dati mancanti.', missing: lacking });
          continue;
        }
        try {
          changeStatus(claim.patientId, claim.id, { action, version: versions.get(claim.id), ...(reason && { reason }) }, actor);
          changed.push(claim.id);
        } catch (error) {
          if (!(error instanceof ClaimError || error instanceof TypeError)) throw error;
          failed.push({ ...row, error: error.message });
        }
      }
      return { changed, failed };
    },
    printable: ids => requireIds(ids).map(({ verification: _verification, payerId: _payer, ...claim }) => ({ ...claim,
      lines: prepared().lines.all(claim.id).map(({ providerId: _provider, ...line }) => line) })),
    // Un'etichetta per compagnia, anche con più pratiche.
    labels(ids) {
      const labels = new Map();
      const without = new Set();
      for (const claim of requireIds(ids)) {
        if (!claim.carrierAddress) without.add(claim.carrierName ?? claim.insurer);
        else labels.set(claim.carrierName, { name: claim.carrierName, address: claim.carrierAddress, claims: (labels.get(claim.carrierName)?.claims ?? 0) + 1 });
      }
      return { labels: [...labels.values()], without: [...without] };
    },
  };
}
