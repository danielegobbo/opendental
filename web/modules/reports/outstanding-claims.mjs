// Pratiche assicurative in sospeso: anzianità dall'invio per fasce, compagnia, stato, operatore e ultimo sollecito.
// Le bozze non ancora inviate contano dalla creazione. Le date seguono il fuso dello studio.
import { studioClock } from '../studio/clock.mjs';

const dayMs = 86_400_000;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export const outstandingStatuses = { sent: ['sent'], denied: ['denied'], draft: ['draft'], all: ['sent', 'denied', 'draft'] };
const statusLabels = { sent: 'Inviata', denied: 'Respinta da ripresentare', draft: 'Bozza da inviare' };
const buckets = [['days0to30', 30], ['days31to60', 60], ['days61to90', 90], ['days90plus', Infinity]];
export const outstandingRowLimit = 2000;

export const claimDays = (clock, today, timestamp) => Math.max(0,
  Math.round((Date.parse(today) - Date.parse(clock.dateOfTime(Date.parse(timestamp)))) / dayMs));
export const claimAgeBucket = age => buckets.find(([, limit]) => age <= limit)[0];

export function attachOutstandingClaims(db) {
  const clock = studioClock(db);
  const hasTables = () => ['insurance_claims', 'insurance_claim_followups', 'account_entries']
    .every(name => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
  const hasProviders = () => ['agenda_providers', 'completed_appointment_procedures', 'clinical_procedures']
    .every(name => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
  let statements;
  const prepare = () => {
    // Operatore di ogni addebito della pratica: quello della visita completata o della prestazione registrata in Cartella.
    const lineProvider = hasProviders() ? `COALESCE(
        (SELECT a.provider_id FROM completed_appointment_procedures d JOIN appointments a ON a.id = d.appointment_id
          WHERE d.charge_id = line.entry_id LIMIT 1),
        (SELECT c.provider_id FROM clinical_procedures c WHERE c.charge_id = line.entry_id LIMIT 1))` : 'NULL';
    return {
      claims: db.prepare(`
        SELECT c.id, c.patient_id AS patientId, p.first_name AS firstName, p.last_name AS lastName, i.insurer, i.ordinal,
          c.status, c.service_date AS serviceDate, c.created_at AS createdAt, c.sent_at AS sentAt, c.fee_cents AS feeCents,
          c.estimate_cents AS estimateCents, c.version
        FROM insurance_claims c JOIN patients p ON p.id = c.patient_id JOIN patient_insurance i ON i.id = c.coverage_id
        WHERE c.status IN (SELECT value FROM json_each(:statuses)) AND (c.status <> 'denied' OR c.resubmitted_as IS NULL)
          AND (:insurer = '' OR i.insurer = :insurer COLLATE NOCASE)
        ORDER BY COALESCE(c.sent_at, c.created_at), c.id`),
      providers: db.prepare(`SELECT DISTINCT ${lineProvider} AS providerId FROM insurance_claim_lines line WHERE line.claim_id = ?`),
      lastFollowup: db.prepare(`SELECT due_date AS dueDate, note, created_at AS createdAt, closed_at AS closedAt, outcome
        FROM insurance_claim_followups WHERE claim_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`),
      insurers: db.prepare(`SELECT DISTINCT i.insurer FROM insurance_claims c JOIN patient_insurance i ON i.id = c.coverage_id
        WHERE c.status IN ('sent', 'denied', 'draft') ORDER BY i.insurer COLLATE NOCASE`),
      providerNames: hasProviders() ? db.prepare('SELECT id, name FROM agenda_providers ORDER BY name COLLATE NOCASE, id') : null,
    };
  };

  return function outstandingClaims({ status = 'sent', insurer = '', provider = '', full = false } = {}, now = Date.now()) {
    if (!Object.hasOwn(outstandingStatuses, status)) throw new TypeError('Stato della pratica non valido.');
    if (typeof insurer !== 'string' || insurer.length > 120 || /\p{Cc}/u.test(insurer)) throw new TypeError('Compagnia non valida.');
    if (typeof provider !== 'string' || (provider && provider !== 'unassigned' && !uuid.test(provider))) {
      throw new TypeError('Operatore non disponibile.');
    }
    const today = clock.today(now);
    const empty = { type: 'outstanding-claims', asOf: today, status, insurers: [], providers: [] };
    const columns = [
      { key: 'patient', label: 'Paziente', kind: 'text' }, { key: 'insurer', label: 'Compagnia', kind: 'text' },
      { key: 'statusLabel', label: 'Stato', kind: 'enum' }, { key: 'sentDate', label: 'Inviata il', kind: 'date' },
      { key: 'ageDays', label: 'Giorni', kind: 'count' }, { key: 'provider', label: 'Operatore', kind: 'text' },
      { key: 'lastFollowup', label: 'Ultimo sollecito', kind: 'text' }, { key: 'nextFollowup', label: 'Prossimo sollecito', kind: 'date' },
      { key: 'feeCents', label: 'Totale prestazioni', kind: 'cents' }, { key: 'estimateCents', label: 'Importo atteso', kind: 'cents' },
      { key: 'days0to30', label: '0–30 giorni', kind: 'cents' }, { key: 'days31to60', label: '31–60 giorni', kind: 'cents' },
      { key: 'days61to90', label: '61–90 giorni', kind: 'cents' }, { key: 'days90plus', label: 'Oltre 90 giorni', kind: 'cents' },
    ];
    const totals = { ageDays: null, feeCents: 0, estimateCents: 0, ...Object.fromEntries(buckets.map(([key]) => [key, 0])) };
    const counts = Object.fromEntries(buckets.map(([key]) => [key, 0]));
    if (!hasTables()) return { ...empty, columns, rows: [], totals, counts, truncated: false };
    statements ??= prepare();
    const names = new Map((statements.providerNames?.all() ?? []).map(row => [row.id, row.name]));
    if (provider && provider !== 'unassigned' && !names.has(provider)) throw new TypeError('Operatore non disponibile.');
    const rows = [];
    let matched = 0;
    db.exec('SAVEPOINT read_outstanding_claims');
    try {
      for (const claim of statements.claims.iterate({ statuses: JSON.stringify(outstandingStatuses[status]), insurer: insurer.trim() })) {
        const providerIds = statements.providers.all(claim.id).map(row => row.providerId);
        if (provider === 'unassigned' ? !providerIds.includes(null) : provider && !providerIds.includes(provider)) continue;
        const start = clock.dateOfTime(Date.parse(claim.sentAt ?? claim.createdAt));
        const ageDays = claimDays(clock, today, claim.sentAt ?? claim.createdAt);
        const bucket = claimAgeBucket(ageDays);
        matched++;
        totals.feeCents += claim.feeCents;
        totals.estimateCents += claim.estimateCents;
        totals[bucket] += claim.estimateCents;
        counts[bucket]++;
        if (!full && rows.length >= outstandingRowLimit) continue;
        const followup = statements.lastFollowup.get(claim.id);
        const done = followup?.closedAt;
        rows.push({
          id: claim.id, patientId: claim.patientId, version: claim.version, status: claim.status,
          patient: claim.lastName + ' ' + claim.firstName,
          insurer: claim.insurer + (claim.ordinal === 2 ? ' (2ª)' : ''), statusLabel: statusLabels[claim.status],
          sentDate: claim.sentAt ? start : null, createdDate: clock.dateOfTime(Date.parse(claim.createdAt)), serviceDate: claim.serviceDate, ageDays,
          provider: providerIds.map(id => id === null ? '—' : names.get(id) ?? '—').filter((name, index, all) => all.indexOf(name) === index).join(', ') || '—',
          lastFollowup: followup ? (done ? clock.dateOfTime(Date.parse(done)) + ' · ' + (followup.outcome ?? '') : followup.note).trim() : '',
          nextFollowup: followup && !done ? followup.dueDate : null,
          feeCents: claim.feeCents, estimateCents: claim.estimateCents,
          ...Object.fromEntries(buckets.map(([key]) => [key, key === bucket ? claim.estimateCents : 0])),
        });
      }
      return {
        ...empty, columns, rows, totals, counts, claims: matched, truncated: matched > rows.length,
        insurers: statements.insurers.all().map(row => row.insurer), providers: [...names].map(([id, name]) => ({ id, name })),
      };
    } finally {
      db.exec('RELEASE read_outstanding_claims');
    }
  };
}
