import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { attachAccountStore } from '../account/store.mjs';
import { attachInsuranceStore } from '../insurance/store.mjs';
import { attachPatientStore } from '../patients/store.mjs';
import { analyticsCsv } from './analytics.mjs';
import { attachOutstandingClaims } from './outstanding-claims.mjs';

test('ages outstanding claims from submission into buckets with filters, follow-ups and totals', () => {
  const db = new DatabaseSync(':memory:');
  const patients = attachPatientStore(db);
  const account = attachAccountStore(db);
  const insurance = attachInsuranceStore(db, { account, findProcedure: account.findActiveProcedure });
  const report = attachOutstandingClaims(db);
  const ana = patients.create({ firstName: 'Ana', lastName: 'Sospesa' }).id;
  const bia = patients.create({ firstName: 'Bia', lastName: 'Sospesa' }).id;
  const now = Date.parse('2026-06-30T12:00:00Z');
  const claim = (patient, insurer, sentDaysAgo, amountCents = 10000) => {
    const coverage = insurance.add(patient, { insurer, coverageBps: 5000, validFrom: '2026-01-01' });
    const entry = account.add(patient, { kind: 'debit', amountCents, date: '2026-01-15', label: 'Prestazione sintetica' });
    const id = insurance.createClaim(patient, { coverageId: coverage.id, entryIds: [entry.id] });
    if (sentDaysAgo !== null) {
      insurance.changeClaimStatus(patient, id, { action: 'send', version: 1 });
      db.prepare('UPDATE insurance_claims SET sent_at = ? WHERE id = ?').run(new Date(now - sentDaysAgo * 86_400_000).toISOString(), id);
    }
    return id;
  };
  const recent = claim(ana, 'Mutua Alfa', 10);
  claim(ana, 'Mutua Alfa', 45);
  claim(bia, 'Mutua Beta', 75, 20000);
  const old = claim(bia, 'Mutua Beta', 120);
  claim(bia, 'Mutua Beta', null);
  db.prepare("INSERT INTO insurance_claim_followups (id, claim_id, due_date, note, created_at) VALUES ('f1', ?, '2026-07-05', 'Chiamare', '2026-06-01T08:00:00Z')").run(old);

  const sent = report({}, now);
  assert.equal(sent.claims, 4);
  assert.deepEqual(sent.rows.map(row => [row.patient, row.ageDays]), [['Sospesa Bia', 120], ['Sospesa Bia', 75], ['Sospesa Ana', 45], ['Sospesa Ana', 10]]);
  assert.deepEqual(sent.counts, { days0to30: 1, days31to60: 1, days61to90: 1, days90plus: 1 });
  assert.deepEqual([sent.totals.days0to30, sent.totals.days61to90, sent.totals.estimateCents], [5000, 10000, 25000]);
  assert.deepEqual([sent.rows[0].nextFollowup, sent.rows[0].lastFollowup], ['2026-07-05', 'Chiamare']);
  assert.deepEqual(sent.insurers, ['Mutua Alfa', 'Mutua Beta']);
  assert.deepEqual(report({ insurer: 'mutua alfa' }, now).rows.map(row => row.id).at(-1), recent);
  assert.equal(report({ status: 'draft' }, now).rows[0].sentDate, null);
  assert.equal(report({ status: 'all' }, now).claims, 5);
  // Gli addebiti manuali non hanno operatore: la pratica ricade tra quelle senza operatore assegnato.
  assert.equal(report({ provider: 'unassigned' }, now).claims, 4);
  assert.throws(() => report({ status: 'paid' }), TypeError);
  assert.throws(() => report({ provider: '00000000-0000-0000-0000-000000000000' }), /Operatore non disponibile/);

  insurance.changeClaimStatus(bia, old, { action: 'deny', version: 2, reason: 'Documentazione mancante' });
  assert.equal(report({ status: 'denied' }, now).rows[0].id, old);
  insurance.resubmitClaim(bia, old, { version: 3 });
  assert.equal(report({ status: 'denied' }, now).claims, 0, 'resubmitted claims leave the list');

  const csv = analyticsCsv(sent, { spreadsheet: true });
  const lines = csv.trim().split('\r\n');
  assert.equal(lines.length, 6);
  assert.match(lines[1], /^Sospesa Bia;Mutua Beta;Inviata;/);
  assert.match(lines.at(-1), /^Totale;;;;;;;;500,00;250,00;50,00;50,00;100,00;50,00$/);
  db.close();
});
