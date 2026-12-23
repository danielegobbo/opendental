// Elenchi di pazienti, provenienze e cure (Lists del desktop).
import { localMinuteOfDay } from '../agenda/public/studio-zone.mjs';
import { column, keepsProvider, plainText, providerFilter, providerName, sumOf } from './list-helpers.mjs';

const dayMs = 86_400_000;
const toDay = date => Date.parse(date + 'T00:00:00Z') / dayMs;
const daysBetween = (from, to) => Math.round(toDay(to) - toDay(from));
const isLeap = year => year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
const ageOn = (birth, date) => {
  if (!birth || birth > date) return null;
  const [year, month, day] = date.split('-').map(Number);
  const [birthYear, birthMonth, birthDay] = birth.split('-').map(Number);
  return year - birthYear - (month < birthMonth || (month === birthMonth && day < birthDay) ? 1 : 0);
};
const minuteDate = (ctx, minute) => ctx.clock.dateOfMinute(minute);
const minuteTime = (ctx, minute) => {
  const local = localMinuteOfDay(minute, ctx.clock.timeZone());
  return String(Math.floor(local / 60)).padStart(2, '0') + ':' + String(local % 60).padStart(2, '0');
};
const isoDate = (ctx, value) => value ? ctx.clock.dateOfTime(Date.parse(value)) : '';
const nameOf = row => (row.last_name ?? '') + ' ' + (row.first_name ?? '');

// Le schede unite restano sempre fuori; archiviati e deceduti compaiono solo con la spunta corrispondente.
const includeFilter = {
  key: 'include', label: 'Includi anche', kind: 'checks',
  options: [{ value: 'archived', label: 'Archiviati' }, { value: 'deceased', label: 'Deceduti' }],
};
function visiblePatient(alias, include = []) {
  const parts = [`${alias}.merged_at IS NULL`];
  if (!include.includes('archived')) parts.push(`${alias}.archived_at IS NULL`);
  if (!include.includes('deceased')) parts.push(`COALESCE(${alias}.deceased_on, '') = ''`);
  return parts.join(' AND ');
}
const noRows = columns => ({ columns, rows: [], totals: {} });

// Quota delle assicurazioni con lo stesso calcolo di Piani di cura: le voci da fare di un piano insieme, così franchigia e massimali si applicano una volta.
function planEstimates(ctx, lines) {
  const plans = new Map();
  for (const line of lines) {
    if (!plans.has(line.planId)) plans.set(line.planId, []);
    plans.get(line.planId).push(line);
  }
  const result = new Map();
  for (const items of plans.values()) {
    // Il calcolo accetta al massimo 60 voci per volta.
    for (let start = 0; start < items.length; start += 60) {
      const part = items.slice(start, start + 60);
      const { coverages, lines: shares } = ctx.estimateLines(part[0].patientId, { date: ctx.today,
        lines: part.map(({ code, quantity, totalCents }) => ({ code, quantity, amountCents: totalCents })) });
      const remaining = coverages.find(({ ordinal }) => ordinal === 1)?.annualRemainingCents ?? null;
      part.forEach((line, index) => result.set(line, { remaining, covered: coverages.length > 0, cents: shares[index].primaryCents + shares[index].secondaryCents }));
    }
  }
  return result;
}

export const patientLists = [
  {
    id: 'active-patients', label: 'Pazienti attivi', production: 'own', permissions: ['patients:read', 'clinical:read', 'agenda:read'],
    note: 'Pazienti con prestazioni eseguite nel periodo, con la quantità e gli operatori. L’ultima visita è l’ultimo appuntamento completato.',
    filters: ctx => [
      includeFilter,
      providerFilter(ctx),
      { key: 'billingType', label: 'Tipo di fatturazione', kind: 'select',
        options: [{ value: '', label: 'Tutti i tipi di fatturazione' }, { value: 'none', label: 'Senza tipo di fatturazione' },
          ...ctx.definitions('billing-type').map(({ id, name }) => ({ value: id, label: name, literal: true }))] },
    ],
    run(ctx, { include = [], providers = [], billingType = '' }) {
      const columns = [
        column('patient', 'Paziente'), column('birthDate', 'Data di nascita', 'date'),
        column('phone', 'Telefono'), column('phoneHome', 'Telefono casa'), column('phoneWork', 'Telefono lavoro'),
        column('email', 'E-mail'), column('billingType', 'Tipo di fatturazione'), column('lastVisit', 'Ultima visita', 'date'),
        column('quantity', 'Quantità', 'count'), column('provider', 'Operatore'),
      ];
      const billingNames = new Map(ctx.definitions('billing-type').map(({ id, name }) => [id, name]));
      const keep = keepsProvider(ctx, providers);
      const billingSql = billingType === 'none' ? "COALESCE(r.billing_type_id, '') = ''"
        : billingType ? 'COALESCE(r.billing_type_id, \'\') = ?' : '1';
      const sql = `SELECT c.patient_id AS patientId, p.last_name, p.first_name, p.birth_date, p.phone,
          COALESCE(r.phone_home, '') AS phoneHome, COALESCE(r.phone_work, '') AS phoneWork, COALESCE(r.email, '') AS email,
          COALESCE(r.billing_type_id, '') AS billingTypeId, COALESCE(c.provider_id, '') AS provider, SUM(c.quantity) AS quantity,
          (SELECT MAX(a.start_minute) FROM appointments a WHERE a.patient_id = c.patient_id AND a.completed_at IS NOT NULL) AS lastVisitMinute
        FROM clinical_procedures c JOIN patients p ON p.id = c.patient_id
        LEFT JOIN patient_registration r ON r.patient_id = p.id
        WHERE c.date BETWEEN ? AND ? AND c.status = 'done' AND c.voided_at IS NULL
          AND ${visiblePatient('r', include)} AND ${billingSql}
        GROUP BY c.patient_id, c.provider_id
        ORDER BY p.last_name COLLATE NOCASE, p.first_name COLLATE NOCASE, c.provider_id`;
      const params = billingType && billingType !== 'none' ? [ctx.from, ctx.to, billingType] : [ctx.from, ctx.to];
      const grouped = new Map();
      for (const row of ctx.query(sql).all(...params)) {
        if (!keep(row.provider)) continue;
        let item = grouped.get(row.patientId);
        if (!item) {
          item = { patientId: row.patientId, patient: nameOf(row), birthDate: row.birth_date, phone: row.phone,
            phoneHome: row.phoneHome, phoneWork: row.phoneWork, email: row.email,
            billingType: billingNames.get(row.billingTypeId) ?? row.billingTypeId, lastVisit: '', quantity: 0, providerNames: new Set() };
          grouped.set(row.patientId, item);
        }
        item.quantity += row.quantity;
        item.providerNames.add(providerName(ctx, row.provider));
        if (row.lastVisitMinute !== null && row.lastVisitMinute !== undefined) item.lastVisit = minuteDate(ctx, row.lastVisitMinute);
      }
      const rows = [...grouped.values()].map(({ providerNames, ...row }) => ({
        ...row, provider: [...providerNames].sort((a, b) => a.localeCompare(b, 'it')).join(', '),
      })).sort((a, b) => a.provider.localeCompare(b.provider, 'it') || a.patient.localeCompare(b.patient, 'it'));
      return { columns, rows, totals: sumOf(rows, 'quantity') };
    },
  },
  {
    id: 'appointment-list', label: 'Appuntamenti con recapiti', production: 'own', permissions: ['patients:read', 'agenda:read'],
    note: 'Appuntamenti del periodo con i recapiti del paziente. «Presi online» sono le richieste online approvate; «appena possibile» le visite assegnate da un’offerta della lista d’attesa.',
    filters: ctx => [
      includeFilter,
      { key: 'dateKind', label: 'Data del periodo', kind: 'select', value: 'visit',
        options: [{ value: 'visit', label: 'Data della visita' }, { value: 'created', label: 'Data di creazione' }] },
      { key: 'status', label: 'Stato', kind: 'select',
        options: [{ value: '', label: 'Tutti gli stati' }, { value: 'scheduled', label: 'In programma' },
          { value: 'completed', label: 'Completato' }, { value: 'missed', label: 'Mancato' },
          { value: 'cancelled', label: 'Disdetto' }, { value: 'broken', label: 'Disdetto (tipo non indicato)' }] },
      { key: 'newPatients', label: 'Solo nuovi pazienti', kind: 'check' },
      { key: 'recalls', label: 'Solo richiami', kind: 'check' },
      { key: 'online', label: 'Solo presi online', kind: 'check' },
      { key: 'asap', label: 'Solo appena possibile', kind: 'check' },
      providerFilter(ctx),
    ],
    run(ctx, { include = [], dateKind = 'visit', status = '', newPatients = false, recalls = false, online = false, asap = false, providers = [] }) {
      const columns = [
        column('date', 'Data', 'date'), column('time', 'Ora'), column('patient', 'Paziente'), column('age', 'Età', 'count'),
        column('phone', 'Telefono'), column('phoneHome', 'Telefono casa'), column('phoneWork', 'Telefono lavoro'),
        column('type', 'Tipo di appuntamento'), column('provider', 'Operatore'), column('minutes', 'Durata (minuti)', 'count'),
        column('status', 'Stato', 'enum'),
      ];
      if (!ctx.has('appointments')) return noRows(columns);
      const keepProvider = keepsProvider(ctx, providers);
      const visitRange = dateKind !== 'created';
      const span = visitRange ? [ctx.clock.dayRange(ctx.from).start, ctx.clock.dayRange(ctx.to).end] : [0, 0];
      const recallSql = ctx.has('appointment_recalls') ? 'EXISTS (SELECT 1 FROM appointment_recalls ar WHERE ar.appointment_id = a.id)' : '0';
      const onlineSql = ctx.has('online_booking_requests')
        ? "EXISTS (SELECT 1 FROM online_booking_requests ob WHERE ob.appointment_id = a.id AND ob.state = 'approved')" : '0';
      const asapSql = ctx.has('asap_offers')
        ? "EXISTS (SELECT 1 FROM asap_offers ao WHERE ao.appointment_id = a.id AND ao.status = 'assigned')" : '0';
      const createdSql = ctx.has('appointment_history')
        ? "(SELECT MIN(h.occurred_at) FROM appointment_history h WHERE h.appointment_id = a.id AND h.action = 'created')" : 'NULL';
      const sql = `SELECT a.id, a.patient_id AS patientId, p.last_name, p.first_name, p.birth_date, p.phone,
          COALESCE(r.phone_home, '') AS phoneHome, COALESCE(r.phone_work, '') AS phoneWork,
          a.start_minute AS startMinute, length(a.pattern) * 5 AS minutes, a.completed_at AS completedAt, a.status AS rawStatus,
          COALESCE(a.broken_kind, '') AS brokenKind, COALESCE(a.provider_id, '') AS providerId,
          COALESCE(t.name, '') AS typeName, a.is_new_patient AS isNewPatient,
          ${recallSql} AS isRecall, ${onlineSql} AS isOnline, ${asapSql} AS isAsap, ${createdSql} AS createdAt
        FROM appointments a JOIN patients p ON p.id = a.patient_id
        LEFT JOIN patient_registration r ON r.patient_id = p.id
        LEFT JOIN studio_appointment_types t ON t.id = a.type_id
        WHERE a.patient_id IS NOT NULL AND ${visiblePatient('r', include)}
          ${visitRange ? 'AND a.start_minute >= ? AND a.start_minute < ?' : ''}
        ORDER BY a.start_minute, a.rowid`;
      const raw = ctx.query(sql).all(...(visitRange ? span : []));
      const rows = [];
      for (const item of raw) {
        const date = minuteDate(ctx, item.startMinute);
        if (!visitRange && (isoDate(ctx, item.createdAt) < ctx.from || isoDate(ctx, item.createdAt) > ctx.to)) continue;
        const state = item.completedAt !== null ? 'completed' : item.rawStatus === 'scheduled' ? 'scheduled' : (item.brokenKind || 'broken');
        if (status && state !== status) continue;
        if (newPatients && item.isNewPatient !== 1) continue;
        if (recalls && !item.isRecall) continue;
        if (online && !item.isOnline) continue;
        if (asap && !item.isAsap) continue;
        if (!keepProvider(item.providerId)) continue;
        const statusLabel = { scheduled: 'In programma', completed: 'Completato', missed: 'Mancato',
          cancelled: 'Disdetto', broken: 'Disdetto (tipo non indicato)' }[state] ?? state;
        rows.push({ date, time: minuteTime(ctx, item.startMinute), patientId: item.patientId, patient: nameOf(item),
          age: ageOn(item.birth_date, date), phone: item.phone, phoneHome: item.phoneHome, phoneWork: item.phoneWork,
          type: item.typeName, provider: providerName(ctx, item.providerId), minutes: item.minutes, status: statusLabel });
      }
      return { columns, rows, totals: sumOf(rows, 'minutes') };
    },
  },
  {
    id: 'birthdays', label: 'Compleanni', permissions: ['patients:read'],
    note: 'Compleanni caduti nel periodo, anche a cavallo dell’anno. Chi è nato il 29 febbraio compare il 28 febbraio negli anni non bisestili. L’età è quella compiuta.',
    filters: () => [
      includeFilter,
      { key: 'marketingOnly', label: 'Solo con consenso alle comunicazioni promozionali', kind: 'check' },
    ],
    run(ctx, { include = [], marketingOnly = false }) {
      const columns = [
        column('date', 'Data', 'date'), column('patient', 'Paziente'), column('birthDate', 'Data di nascita', 'date'),
        column('age', 'Età compiuta', 'count'), column('phone', 'Telefono'), column('phoneHome', 'Telefono casa'),
        column('phoneWork', 'Telefono lavoro'), column('email', 'E-mail'), column('marketing', 'Consenso promozionale', 'enum'),
      ];
      if (!ctx.has('patients')) return noRows(columns);
      const people = ctx.query(`SELECT p.id, p.last_name, p.first_name, p.birth_date, p.phone,
          COALESCE(r.phone_home, '') AS phoneHome, COALESCE(r.phone_work, '') AS phoneWork, COALESCE(r.email, '') AS email,
          COALESCE(r.consent_marketing, '') AS consentMarketing
        FROM patients p LEFT JOIN patient_registration r ON r.patient_id = p.id
        WHERE p.birth_date <> '' AND ${visiblePatient('r', include)}`).all();
      const fromYear = Number(ctx.from.slice(0, 4));
      const toYear = Number(ctx.to.slice(0, 4));
      const rows = [];
      for (const person of people) {
        if (marketingOnly && person.consentMarketing !== 'yes') continue;
        const birthMonthDay = person.birth_date.slice(5);
        for (let year = fromYear; year <= toYear; year++) {
          const monthDay = birthMonthDay === '02-29' && !isLeap(year) ? '02-28' : birthMonthDay;
          const date = `${year}-${monthDay}`;
          if (date < ctx.from || date > ctx.to) continue;
          rows.push({ date, patientId: person.id, patient: nameOf(person), birthDate: person.birth_date,
            age: year - Number(person.birth_date.slice(0, 4)), phone: person.phone, phoneHome: person.phoneHome,
            phoneWork: person.phoneWork, email: person.email,
            marketing: person.consentMarketing === 'yes' ? 'Sì' : person.consentMarketing === 'no' ? 'No' : 'Non indicato' });
        }
      }
      rows.sort((a, b) => a.date.localeCompare(b.date) || a.patient.localeCompare(b.patient, 'it'));
      return { columns, rows, totals: {} };
    },
  },
  {
    id: 'broken-appointments', label: 'Appuntamenti mancati e disdetti', production: 'own', permissions: ['patients:read', 'agenda:read'],
    note: 'Visite disdette del periodo, distinte tra mancate e disdette dal paziente, con l’esito e l’eventuale nuova visita.',
    filters: ctx => [
      includeFilter,
      { key: 'brokenKind', label: 'Tipo di disdetta', kind: 'select',
        options: [{ value: '', label: 'Tutti i tipi' }, { value: 'missed', label: 'Mancato' },
          { value: 'cancelled', label: 'Disdetto' }, { value: 'none', label: 'Non indicato' }] },
      providerFilter(ctx),
    ],
    run(ctx, { include = [], brokenKind = '', providers = [] }) {
      const columns = [
        column('date', 'Data', 'date'), column('time', 'Ora'), column('patient', 'Paziente'), column('phone', 'Telefono'),
        column('provider', 'Operatore'), column('type', 'Tipo di appuntamento'), column('brokenKind', 'Tipo di disdetta', 'enum'),
        column('outcome', 'Esito', 'enum'), column('rescheduled', 'Nuova visita', 'date'), column('rescheduledTime', 'Ora della nuova visita'),
      ];
      if (!ctx.has('appointments')) return noRows(columns);
      const keepProvider = keepsProvider(ctx, providers);
      const bounds = [ctx.clock.dayRange(ctx.from).start, ctx.clock.dayRange(ctx.to).end];
      const rows = [];
      for (const item of ctx.query(`SELECT a.id, a.patient_id AS patientId, p.last_name, p.first_name, p.phone,
          a.start_minute AS startMinute, COALESCE(a.provider_id, '') AS providerId, COALESCE(t.name, '') AS typeName,
          COALESCE(a.broken_kind, '') AS brokenKind, COALESCE(a.broken_outcome, '') AS brokenOutcome,
          a.rescheduled_to AS rescheduledTo, a.unscheduled_closed_at AS closedAt, b.start_minute AS newStartMinute
        FROM appointments a JOIN patients p ON p.id = a.patient_id
        LEFT JOIN patient_registration r ON r.patient_id = p.id
        LEFT JOIN studio_appointment_types t ON t.id = a.type_id
        LEFT JOIN appointments b ON b.id = a.rescheduled_to
        WHERE a.status = 'broken' AND a.completed_at IS NULL AND a.start_minute >= ? AND a.start_minute < ?
          AND ${visiblePatient('r', include)}
        ORDER BY a.start_minute, a.rowid`).all(...bounds)) {
        if (brokenKind && (brokenKind === 'none' ? item.brokenKind !== '' : item.brokenKind !== brokenKind)) continue;
        if (!keepProvider(item.providerId)) continue;
        const outcomeLabel = { unscheduled: 'Da riprogrammare', kept: 'Lasciato in agenda', removed: 'Tolto dall’agenda' }[item.brokenOutcome]
          ?? (item.closedAt ? 'Chiuso senza nuova visita' : 'Non indicato');
        const moved = item.newStartMinute !== null;
        rows.push({ date: minuteDate(ctx, item.startMinute), time: minuteTime(ctx, item.startMinute), patientId: item.patientId,
          patient: nameOf(item), phone: item.phone, provider: providerName(ctx, item.providerId), type: item.typeName,
          brokenKind: { missed: 'Mancato', cancelled: 'Disdetto' }[item.brokenKind] ?? 'Non indicato',
          outcome: outcomeLabel,
          rescheduled: moved ? minuteDate(ctx, item.newStartMinute) : null, rescheduledTime: moved ? minuteTime(ctx, item.newStartMinute) : '' });
      }
      return { columns, rows, totals: {} };
    },
  },
  {
    id: 'insurance-plan-members', label: 'Assicurati per compagnia e piano', permissions: ['patients:read', 'insurance:read'], period: 'none',
    note: 'Coperture assicurative valide oggi, per compagnia e piano, con la percentuale di copertura e i massimali.',
    filters: ctx => {
      const insurers = ctx.has('patient_insurance')
        ? ctx.query("SELECT DISTINCT insurer FROM patient_insurance WHERE insurer <> '' ORDER BY insurer COLLATE NOCASE").all() : [];
      return [
        includeFilter,
        { key: 'insurer', label: 'Compagnia', kind: 'select',
          options: [{ value: '', label: 'Tutte le compagnie' }, ...insurers.map(({ insurer }) => ({ value: insurer, label: insurer, literal: true }))] },
      ];
    },
    run(ctx, { include = [], insurer = '' }) {
      const columns = [
        column('patient', 'Paziente'), column('birthDate', 'Data di nascita', 'date'), column('insurer', 'Compagnia'),
        column('plan', 'Piano'), column('policy', 'Polizza'), column('ordinal', 'Ordine', 'enum'),
        column('coverageBps', 'Copertura %', 'percent'), column('annualMaxCents', 'Massimale annuo', 'cents'),
        column('deductibleCents', 'Franchigia annua', 'cents'), column('limitCents', 'Massimale per prestazione', 'cents'),
        column('validFrom', 'Valida dal', 'date'), column('validTo', 'Valida fino al', 'date'),
      ];
      if (!ctx.has('patient_insurance')) return noRows(columns);
      const sql = `SELECT i.id, i.patient_id AS patientId, p.last_name, p.first_name, p.birth_date, COALESCE(i.insurer, '') AS insurer,
          COALESCE(pl.name, i.policy) AS plan, i.policy, i.ordinal, i.coverage_bps AS coverageBps,
          i.annual_max_cents AS annualMaxCents, COALESCE(i.deductible_cents, 0) AS deductibleCents,
          i.limit_cents AS limitCents, i.valid_from AS validFrom, i.valid_to AS validTo
        FROM patient_insurance i JOIN patients p ON p.id = i.patient_id
        LEFT JOIN patient_registration r ON r.patient_id = p.id
        LEFT JOIN insurance_plans pl ON pl.id = i.shared_plan_id
        WHERE i.valid_from <= ? AND (i.valid_to IS NULL OR i.valid_to >= ?) AND ${visiblePatient('r', include)}
          ${insurer ? 'AND i.insurer = ?' : ''}
        ORDER BY insurer COLLATE NOCASE, plan COLLATE NOCASE, p.last_name COLLATE NOCASE, p.first_name COLLATE NOCASE`;
      const params = insurer ? [ctx.today, ctx.today, insurer] : [ctx.today, ctx.today];
      const rows = ctx.query(sql).all(...params).map(row => ({
        patientId: row.patientId, patient: nameOf(row), birthDate: row.birth_date, insurer: row.insurer, plan: row.plan,
        policy: row.policy, ordinal: row.ordinal === 2 ? 'Secondaria' : 'Primaria',
        coverageBps: row.coverageBps / 100, annualMaxCents: row.annualMaxCents,
        deductibleCents: row.deductibleCents, limitCents: row.limitCents, validFrom: row.validFrom, validTo: row.validTo,
      }));
      return { columns, rows, totals: {} };
    },
  },
  {
    id: 'new-patients', label: 'Nuovi pazienti per prima prestazione', production: 'own', permissions: ['patients:read', 'clinical:read', 'account:read'],
    note: 'Pazienti la cui prima prestazione eseguita cade nel periodo. La provenienza è il primo referente in entrata o la fonte di invio dell’anagrafica; la produzione è quella netta del periodo.',
    filters: ctx => [includeFilter, providerFilter(ctx)],
    run(ctx, { include = [], providers = [] }) {
      const columns = [
        column('date', 'Data della prima prestazione', 'date'), column('patient', 'Paziente'),
        column('birthDate', 'Data di nascita', 'date'), column('phone', 'Telefono'), column('email', 'E-mail'),
        column('source', 'Provenienza'), column('provider', 'Operatore'), column('productionCents', 'Produzione del periodo', 'cents'),
      ];
      if (!ctx.has('clinical_procedures')) return noRows(columns);
      const keep = keepsProvider(ctx, providers);
      const firsts = new Map();
      for (const row of ctx.query(`SELECT c.patient_id AS patientId, c.date, COALESCE(c.provider_id, '') AS providerId,
          p.last_name, p.first_name, p.birth_date, p.phone, COALESCE(r.email, '') AS email,
          COALESCE(r.referral_source, '') AS referralSource
        FROM clinical_procedures c JOIN patients p ON p.id = c.patient_id
        LEFT JOIN patient_registration r ON r.patient_id = p.id
        WHERE c.status = 'done' AND c.voided_at IS NULL AND ${visiblePatient('r', include)}
        ORDER BY c.patient_id, c.date, c.created_at, c.rowid`).all()) {
        if (!firsts.has(row.patientId)) firsts.set(row.patientId, row);
      }
      const production = new Map();
      for (const item of ctx.facts(keep)) {
        if (!item.patientId) continue;
        production.set(item.patientId, (production.get(item.patientId) ?? 0) + (item.billedCents ?? 0) + (item.adjustmentCents ?? 0));
      }
      const referrers = ctx.has('patient_referrals') && ctx.has('referrers');
      const rows = [];
      for (const [patientId, row] of firsts) {
        if (row.date < ctx.from || row.date > ctx.to) continue;
        if (!keep(row.providerId)) continue;
        let source = row.referralSource;
        if (referrers) {
          const referrer = ctx.query(`SELECT f.last_name, f.first_name FROM patient_referrals pr
            JOIN referrers f ON f.id = pr.referrer_id WHERE pr.patient_id = ? AND pr.direction = 'from'
            ORDER BY pr.referred_on, pr.created_at, pr.id LIMIT 1`).get(patientId);
          if (referrer) source = [referrer.last_name, referrer.first_name].filter(Boolean).join(' ');
        }
        rows.push({ date: row.date, patientId, patient: nameOf(row), birthDate: row.birth_date, phone: row.phone,
          email: row.email, source, provider: providerName(ctx, row.providerId), productionCents: production.get(patientId) ?? 0 });
      }
      rows.sort((a, b) => a.date.localeCompare(b.date) || a.patient.localeCompare(b.patient, 'it'));
      return { columns, rows, totals: sumOf(rows, 'productionCents') };
    },
  },
  {
    id: 'patient-notes', label: 'Ricerca nelle note dei pazienti', permissions: ['patients:read', 'account:read', 'clinical:read'], period: 'none',
    note: 'Cerca nelle note anagrafiche, nelle note finanziarie (anche del nucleo) e nelle note cliniche. Il testo è obbligatorio e la ricerca non distingue accenti o maiuscole.',
    filters: () => [includeFilter, { key: 'text', label: 'Testo da cercare nelle note', kind: 'text' }],
    run(ctx, { include = [], text = '' }) {
      const columns = [column('patient', 'Paziente'), column('date', 'Data', 'date'), column('kind', 'Tipo di nota', 'enum'), column('note', 'Nota')];
      if (!text) return { columns, rows: [], totals: {}, note: 'Inserisci un testo per cercare nelle note.' };
      const needle = plainText(text);
      const matches = value => value && plainText(value).includes(needle);
      if (!ctx.has('patients')) return noRows(columns);
      const people = new Map(ctx.query(`SELECT p.id, p.last_name, p.first_name
        FROM patients p LEFT JOIN patient_registration r ON r.patient_id = p.id
        WHERE ${visiblePatient('r', include)}`).all().map(row => [row.id, row]));
      const rows = [];
      if (ctx.has('patient_registration')) {
        for (const row of ctx.query(`SELECT patient_id AS patientId, address_note AS note FROM patient_registration
          WHERE COALESCE(address_note, '') <> ''`).all()) {
          if (people.has(row.patientId) && matches(row.note)) rows.push({ patientId: row.patientId,
            patient: nameOf(people.get(row.patientId)), date: '', kind: 'Anagrafica', note: row.note });
        }
      }
      if (ctx.has('account_financial_notes')) {
        const members = new Map();
        if (ctx.has('patient_household_members')) {
          for (const row of ctx.query('SELECT household_id AS householdId, patient_id AS patientId FROM patient_household_members').all()) {
            if (!members.has(row.householdId)) members.set(row.householdId, []);
            members.get(row.householdId).push(row.patientId);
          }
        }
        for (const row of ctx.query(`SELECT owner_key AS ownerKey, note, urgent_note AS urgentNote, updated_at AS updatedAt
          FROM account_financial_notes WHERE COALESCE(note, '') <> '' OR COALESCE(urgent_note, '') <> ''`).all()) {
          const ids = row.ownerKey.startsWith('patient:') ? [row.ownerKey.slice(8)]
            : row.ownerKey.startsWith('household:') ? (members.get(row.ownerKey.slice(10)) ?? []) : [];
          const date = isoDate(ctx, row.updatedAt);
          for (const patientId of ids) {
            const person = people.get(patientId);
            if (!person) continue;
            if (matches(row.note)) rows.push({ patientId, patient: nameOf(person), date, kind: 'Finanziaria', note: row.note });
            if (matches(row.urgentNote)) rows.push({ patientId, patient: nameOf(person), date, kind: 'Finanziaria urgente', note: row.urgentNote });
          }
        }
      }
      // Le note cliniche entrano solo perché l'elenco dichiara clinical:read tra i permessi.
      if (ctx.has('clinical_notes')) {
        for (const row of ctx.query('SELECT patient_id AS patientId, text, created_at AS createdAt FROM clinical_notes').all()) {
          const person = people.get(row.patientId);
          if (person && matches(row.text)) rows.push({ patientId: row.patientId, patient: nameOf(person),
            date: isoDate(ctx, row.createdAt), kind: 'Clinica', note: row.text });
        }
      }
      rows.sort((a, b) => (b.date || '').localeCompare(a.date || '') || a.patient.localeCompare(b.patient, 'it')
        || a.kind.localeCompare(b.kind, 'it'));
      return { columns, rows, totals: {} };
    },
  },
  {
    id: 'prescriptions', label: 'Prescrizioni', permissions: ['patients:read', 'clinical:read'],
    note: 'Prescrizioni non annullate con data nel periodo. Filtra per parte del nome del paziente o del farmaco.',
    filters: () => [
      includeFilter,
      { key: 'patient', label: 'Paziente (nome o cognome)', kind: 'text' },
      { key: 'drug', label: 'Farmaco', kind: 'text' },
    ],
    run(ctx, { include = [], patient = '', drug = '' }) {
      const columns = [
        column('date', 'Data', 'date'), column('patient', 'Paziente'), column('drug', 'Farmaco'),
        column('sig', 'Posologia'), column('quantity', 'Quantità'), column('refills', 'Ripetizioni', 'count'),
        column('prescriber', 'Prescrittore'), column('note', 'Note'),
      ];
      if (!ctx.has('clinical_prescriptions')) return noRows(columns);
      const patientTerm = plainText(patient);
      const drugTerm = plainText(drug);
      const rows = [];
      for (const row of ctx.query(`SELECT pr.id, pr.patient_id AS patientId, p.last_name, p.first_name, pr.date, pr.drug, pr.sig,
          pr.quantity, pr.refills, pr.prescriber, pr.note
        FROM clinical_prescriptions pr JOIN patients p ON p.id = pr.patient_id
        LEFT JOIN patient_registration r ON r.patient_id = p.id
        WHERE pr.voided_at IS NULL AND pr.date BETWEEN ? AND ? AND ${visiblePatient('r', include)}
        ORDER BY pr.date, p.last_name COLLATE NOCASE, p.first_name COLLATE NOCASE, pr.created_at`).all(ctx.from, ctx.to)) {
        if (patientTerm && !plainText(nameOf(row)).includes(patientTerm) && !plainText(row.first_name + ' ' + row.last_name).includes(patientTerm)) continue;
        if (drugTerm && !plainText(row.drug).includes(drugTerm)) continue;
        rows.push({ date: row.date, patientId: row.patientId, patient: nameOf(row), drug: row.drug, sig: row.sig,
          quantity: row.quantity, refills: row.refills, prescriber: row.prescriber, note: row.note });
      }
      return { columns, rows, totals: {} };
    },
  },
  {
    id: 'referral-list', label: 'Referenti', permissions: ['patients:read'], period: 'none',
    note: 'Anagrafica dei referenti con i recapiti e il numero di pazienti inviati in entrata.',
    filters: ctx => [
      includeFilter,
      { key: 'name', label: 'Referente (nome o cognome)', kind: 'text' },
      { key: 'active', label: 'Stato del referente', kind: 'select',
        options: [{ value: '', label: 'Tutti i referenti' }, { value: 'active', label: 'Solo attivi' },
          { value: 'inactive', label: 'Solo disattivati' }] },
    ],
    run(ctx, { include = [], name = '', active = '' }) {
      const columns = [
        column('referrer', 'Referente'), column('specialty', 'Specialità'), column('phone', 'Telefono'),
        column('email', 'E-mail'), column('address', 'Indirizzo'), column('kind', 'Tipo', 'enum'), column('active', 'Stato', 'enum'),
        column('patients', 'Pazienti inviati', 'count'),
      ];
      if (!ctx.has('referrers')) return noRows(columns);
      const term = plainText(name);
      const incoming = new Map();
      if (ctx.has('patient_referrals')) {
        for (const row of ctx.query(`SELECT pr.referrer_id AS referrerId, COUNT(DISTINCT pr.patient_id) AS total
          FROM patient_referrals pr JOIN patients p ON p.id = pr.patient_id
          LEFT JOIN patient_registration r ON r.patient_id = p.id
          WHERE pr.direction = 'from' AND ${visiblePatient('r', include)} GROUP BY pr.referrer_id`).all()) {
          incoming.set(row.referrerId, row.total);
        }
      }
      const rows = ctx.query(`SELECT id, last_name AS lastName, first_name AS firstName, specialty, phone, email, address, is_doctor AS isDoctor, active
        FROM referrers ORDER BY last_name COLLATE NOCASE, first_name COLLATE NOCASE, id`).all()
        .filter(row => {
          const label = [row.lastName, row.firstName].filter(Boolean).join(' ');
          if (term && !plainText(label).includes(term)) return false;
          if (active === 'active' && row.active !== 1) return false;
          if (active === 'inactive' && row.active !== 0) return false;
          return true;
        })
        .map(row => ({ id: row.id, referrer: [row.lastName, row.firstName].filter(Boolean).join(' '),
          specialty: row.specialty, phone: row.phone, email: row.email, address: row.address,
          kind: row.isDoctor ? 'Medico' : 'Altro referente', active: row.active === 1 ? 'Attivo' : 'Disattivo',
          patients: incoming.get(row.id) ?? 0 }));
      return { columns, rows, totals: sumOf(rows, 'patients') };
    },
  },
  {
    id: 'referral-analysis', label: 'Analisi delle provenienze', production: 'all', permissions: ['patients:read', 'account:read'],
    note: 'Pazienti inviati in entrata con data dell’invio nel periodo. I nuovi hanno la prima prestazione eseguita nel periodo; la produzione è quella netta del periodo. Con «Solo pazienti nuovi» contano solo loro.',
    filters: ctx => [
      includeFilter,
      { key: 'referrer', label: 'Referente', kind: 'select',
        options: [{ value: '', label: 'Tutti i referenti' },
          ...(ctx.has('referrers') ? ctx.query(`SELECT id, last_name || ' ' || first_name AS name FROM referrers
            ORDER BY last_name COLLATE NOCASE, first_name COLLATE NOCASE, id`).all() : [])
            .map(row => ({ value: row.id, label: row.name, literal: true }))] },
      { key: 'newOnly', label: 'Solo pazienti nuovi', kind: 'check' },
    ],
    run(ctx, { include = [], referrer = '', newOnly = false }) {
      const columns = [
        column('referrer', 'Referente'), column('specialty', 'Specialità'), column('phone', 'Telefono'),
        column('email', 'E-mail'), column('patients', 'Pazienti', 'count'), column('newPatients', 'Nuovi pazienti', 'count'),
        column('productionCents', 'Produzione del periodo', 'cents'),
      ];
      if (!ctx.has('patient_referrals') || !ctx.has('referrers')) return noRows(columns);
      const firsts = new Map();
      if (ctx.has('clinical_procedures')) {
        for (const row of ctx.query(`SELECT patient_id AS patientId, MIN(date) AS firstDate FROM clinical_procedures
          WHERE status = 'done' AND voided_at IS NULL GROUP BY patient_id`).all()) firsts.set(row.patientId, row.firstDate);
      }
      const production = new Map();
      for (const item of ctx.facts(() => true)) {
        if (!item.patientId) continue;
        production.set(item.patientId, (production.get(item.patientId) ?? 0) + (item.billedCents ?? 0) + (item.adjustmentCents ?? 0));
      }
      const groups = new Map();
      const sql = `SELECT pr.referrer_id AS referrerId, pr.patient_id AS patientId, f.last_name, f.first_name, f.specialty, f.phone, f.email
        FROM patient_referrals pr JOIN referrers f ON f.id = pr.referrer_id
        JOIN patients p ON p.id = pr.patient_id LEFT JOIN patient_registration r ON r.patient_id = p.id
        WHERE pr.direction = 'from' AND pr.referred_on BETWEEN ? AND ? AND ${visiblePatient('r', include)}
          ${referrer ? 'AND pr.referrer_id = ?' : ''}
        ORDER BY f.last_name COLLATE NOCASE, f.first_name COLLATE NOCASE, pr.referred_on`;
      const params = referrer ? [ctx.from, ctx.to, referrer] : [ctx.from, ctx.to];
      for (const row of ctx.query(sql).all(...params)) {
        if (!groups.has(row.referrerId)) groups.set(row.referrerId, { referrerId: row.referrerId,
          referrer: [row.last_name, row.first_name].filter(Boolean).join(' '), specialty: row.specialty,
          phone: row.phone, email: row.email, patients: new Set() });
        groups.get(row.referrerId).patients.add(row.patientId);
      }
      const rows = [];
      for (const group of groups.values()) {
        const all = [...group.patients];
        const newIds = all.filter(id => firsts.get(id) >= ctx.from && firsts.get(id) <= ctx.to);
        const counted = newOnly ? newIds : all;
        if (!counted.length) continue;
        rows.push({ referrer: group.referrer, specialty: group.specialty, phone: group.phone, email: group.email,
          patients: counted.length, newPatients: newIds.length,
          productionCents: counted.reduce((sum, id) => sum + (production.get(id) ?? 0), 0) });
      }
      rows.sort((a, b) => b.patients - a.patients || b.newPatients - a.newPatients || a.referrer.localeCompare(b.referrer, 'it'));
      return { columns, rows, totals: sumOf(rows, 'patients', 'newPatients', 'productionCents') };
    },
  },
  {
    id: 'referred-out', label: 'Pazienti inviati ad altri', permissions: ['patients:read', 'clinical:read'],
    note: 'Invii in uscita con data nel periodo, stato, prestazione collegata e giorni di attesa: fino a oggi se l’invio è aperto o in corso, fino alla prestazione se chiuso con prestazione.',
    filters: () => [
      includeFilter,
      { key: 'status', label: 'Stato dell’invio', kind: 'select',
        options: [{ value: '', label: 'Tutti gli stati' }, { value: 'open', label: 'Aperto' },
          { value: 'in-progress', label: 'In corso' }, { value: 'closed', label: 'Chiuso' }] },
    ],
    run(ctx, { include = [], status = '' }) {
      const columns = [
        column('date', 'Data dell’invio', 'date'), column('patient', 'Paziente'), column('referrer', 'Inviato a'),
        column('status', 'Stato', 'enum'), column('procedure', 'Prestazione collegata'), column('procedureDate', 'Data della prestazione', 'date'),
        column('waitingDays', 'Giorni di attesa', 'count'), column('note', 'Note'),
      ];
      if (!ctx.has('patient_referrals') || !ctx.has('referrers')) return noRows(columns);
      const sql = `SELECT pr.id, pr.patient_id AS patientId, p.last_name, p.first_name, pr.referred_on AS date,
          pr.status, pr.note, COALESCE(f.last_name || ' ' || f.first_name, '') AS referrer,
          pr.procedure_id AS procedureId, COALESCE(c.code, '') AS code, COALESCE(c.label, c.code, '') AS label,
          c.date AS procedureDate
        FROM patient_referrals pr JOIN patients p ON p.id = pr.patient_id
        JOIN referrers f ON f.id = pr.referrer_id
        LEFT JOIN patient_registration r ON r.patient_id = p.id
        LEFT JOIN clinical_procedures c ON c.id = pr.procedure_id AND c.patient_id = pr.patient_id
        WHERE pr.direction = 'to' AND pr.referred_on BETWEEN ? AND ? AND ${visiblePatient('r', include)}
          ${status ? 'AND pr.status = ?' : ''}
        ORDER BY pr.referred_on, p.last_name COLLATE NOCASE, p.first_name COLLATE NOCASE, pr.id`;
      const params = status ? [ctx.from, ctx.to, status] : [ctx.from, ctx.to];
      const rows = ctx.query(sql).all(...params).map(row => {
        const procedure = row.procedureId ? [row.code, row.label].filter(Boolean).join(' · ') : '';
        const waitingDays = row.status === 'closed'
          ? (row.procedureDate ? Math.max(0, daysBetween(row.date, row.procedureDate)) : null)
          : Math.max(0, daysBetween(row.date, ctx.today));
        return { id: row.id, date: row.date, patientId: row.patientId, patient: nameOf(row), referrer: row.referrer,
          status: { open: 'Aperto', 'in-progress': 'In corso', closed: 'Chiuso' }[row.status] ?? row.status,
          procedure, procedureDate: row.procedureDate, waitingDays, note: row.note };
      });
      return { columns, rows, totals: {} };
    },
  },
  {
    id: 'treatment-finder', label: 'Cure da fare', production: 'own', permissions: ['patients:read', 'treatment:read', 'clinical:read', 'insurance:read'], period: 'none',
    note: 'Voci dei piani di cura non eseguite e senza una visita in programma, anche dei piani non accettati. La quota stimata usa lo stesso calcolo dei Piani di cura, per le voci da fare di ogni piano e le coperture valide oggi; il massimale residuo è quello della copertura primaria.',
    filters: ctx => [
      includeFilter,
      { key: 'planStatus', label: 'Stato del piano', kind: 'select',
        options: [{ value: '', label: 'Tutti gli stati del piano' }, { value: 'accepted', label: 'Accettato' },
          { value: 'proposed', label: 'In attesa' }, { value: 'declined', label: 'Rifiutato' }] },
      { key: 'code', label: 'Codice prestazione', kind: 'text' },
      providerFilter(ctx),
      { key: 'minAmount', label: 'Importo minimo (euro)', kind: 'number' },
      { key: 'minRemaining', label: 'Massimale assicurativo residuo almeno (euro)', kind: 'number' },
    ],
    run(ctx, { include = [], planStatus = '', code = '', providers = [], minAmount = '', minRemaining = '' }) {
      const columns = [
        column('patient', 'Paziente'), column('plan', 'Piano di cura'), column('planStatus', 'Stato del piano', 'enum'),
        column('code', 'Codice'), column('label', 'Prestazione'), column('tooth', 'Dente'),
        column('quantity', 'Quantità', 'count'), column('unitCents', 'Prezzo unitario', 'cents'),
        column('totalCents', 'Totale', 'cents'), column('provider', 'Operatore'),
        column('insuranceEstimateCents', 'Quota assicurazione stimata', 'cents'),
        column('insuranceRemainingCents', 'Massimale assicurativo residuo', 'cents'),
      ];
      if (!ctx.has('treatment_plans') || !ctx.has('treatment_plan_lines')) return noRows(columns);
      const keepProvider = keepsProvider(ctx, providers);
      const codeTerm = plainText(code);
      const minimum = minAmount === '' ? null : Number(minAmount) * 100;
      const minimumRemaining = minRemaining === '' ? null : Number(minRemaining) * 100;
      const sql = `SELECT tp.id AS planId, tp.patient_id AS patientId, p.last_name, p.first_name, tp.title,
          tp.status AS rawStatus, tp.declined_at AS declinedAt, line.position, line.code,
          COALESCE(line.label, line.code) AS label, line.tooth, line.surfaces, line.quantity,
          line.unit_cents AS unitCents, line.quantity * line.unit_cents AS totalCents,
          COALESCE(line.provider_id, tp.presenter_id, '') AS providerId
        FROM treatment_plans tp JOIN patients p ON p.id = tp.patient_id
        LEFT JOIN patient_registration r ON r.patient_id = p.id
        JOIN treatment_plan_lines line ON line.plan_id = tp.id
        WHERE ${visiblePatient('r', include)}
          AND NOT EXISTS (SELECT 1 FROM completed_appointment_procedures done WHERE done.plan_id = tp.id AND done.position = line.position)
          AND NOT EXISTS (SELECT 1 FROM clinical_procedures cp WHERE cp.patient_id = p.id AND cp.plan_id = tp.id
            AND cp.plan_position = line.position AND cp.source = 'chart' AND cp.status = 'done' AND cp.voided_at IS NULL)
          AND NOT EXISTS (SELECT 1 FROM appointment_treatment_plans link JOIN appointments a ON a.id = link.appointment_id
            WHERE link.plan_id = tp.id AND a.status = 'scheduled' AND a.completed_at IS NULL)
        ORDER BY p.last_name COLLATE NOCASE, p.first_name COLLATE NOCASE, tp.created_at, line.position`;
      const lines = ctx.query(sql).all();
      const estimates = planEstimates(ctx, lines);
      const rows = [];
      for (const row of lines) {
        if (!keepProvider(row.providerId)) continue;
        const state = row.declinedAt !== null ? 'declined' : row.rawStatus === 'accepted' ? 'accepted' : 'proposed';
        if (planStatus && state !== planStatus) continue;
        if (codeTerm && !plainText(row.code).includes(codeTerm)) continue;
        if (minimum !== null && row.totalCents < minimum) continue;
        const { remaining, covered, cents } = estimates.get(row);
        // Una copertura senza massimale annuo non ha limite; chi non è coperto non ha nulla da usare.
        if (minimumRemaining !== null && (!covered || remaining !== null && remaining < minimumRemaining)) continue;
        rows.push({ patientId: row.patientId, patient: nameOf(row), planId: row.planId, plan: row.title,
          planStatus: { accepted: 'Accettato', proposed: 'In attesa', declined: 'Rifiutato' }[state],
          code: row.code, label: row.label, tooth: row.tooth, surfaces: row.surfaces, quantity: row.quantity,
          unitCents: row.unitCents, totalCents: row.totalCents, provider: providerName(ctx, row.providerId),
          insuranceEstimateCents: cents,
          insuranceRemainingCents: remaining });
      }
      return { columns, rows, totals: sumOf(rows, 'totalCents', 'insuranceEstimateCents') };
    },
  },
  {
    id: 'discount-plan-members', label: 'Pazienti per piano sconto', permissions: ['patients:read', 'account:read'], period: 'none',
    note: 'Assegnazioni dei piani sconto ai pazienti, con periodo di validità e indicazione se in corso oggi.',
    filters: ctx => [
      includeFilter,
      { key: 'plan', label: 'Piano sconto', kind: 'select',
        options: [{ value: '', label: 'Tutti i piani' },
          ...(ctx.has('discount_plans') ? ctx.query('SELECT id, name FROM discount_plans ORDER BY name COLLATE NOCASE, id').all() : [])
            .map(row => ({ value: row.id, label: row.name, literal: true }))] },
      { key: 'currentOnly', label: 'Solo assegnazioni in corso', kind: 'check' },
    ],
    run(ctx, { include = [], plan = '', currentOnly = false }) {
      const columns = [
        column('patient', 'Paziente'), column('birthDate', 'Data di nascita', 'date'), column('plan', 'Piano sconto'),
        column('discount', 'Sconto'), column('startDate', 'Dal', 'date'), column('endDate', 'Al', 'date'), column('current', 'In corso', 'enum'),
      ];
      if (!ctx.has('patient_discount_plans') || !ctx.has('discount_plans')) return noRows(columns);
      const sql = `SELECT a.id, a.patient_id AS patientId, p.last_name, p.first_name, p.birth_date,
          dp.id AS planId, dp.name AS planName, dp.kind, dp.percent, COALESCE(fs.name, '') AS feeScheduleName,
          a.start_date AS startDate, a.end_date AS endDate
        FROM patient_discount_plans a JOIN discount_plans dp ON dp.id = a.plan_id
        JOIN patients p ON p.id = a.patient_id
        LEFT JOIN patient_registration r ON r.patient_id = p.id
        LEFT JOIN fee_schedules fs ON fs.id = dp.fee_schedule_id
        WHERE ${visiblePatient('r', include)} ${plan ? 'AND a.plan_id = ?' : ''}
        ORDER BY dp.name COLLATE NOCASE, p.last_name COLLATE NOCASE, p.first_name COLLATE NOCASE, a.start_date`;
      const params = plan ? [plan] : [];
      const rows = [];
      for (const row of ctx.query(sql).all(...params)) {
        const current = row.startDate <= ctx.today && (row.endDate === null || row.endDate >= ctx.today);
        if (currentOnly && !current) continue;
        rows.push({ patientId: row.patientId, patient: nameOf(row), birthDate: row.birth_date, plan: row.planName,
          discount: row.kind === 'percent' ? row.percent + '%' : row.feeScheduleName,
          startDate: row.startDate, endDate: row.endDate, current: current ? 'Sì' : 'No' });
      }
      return { columns, rows, totals: {} };
    },
  },
];
