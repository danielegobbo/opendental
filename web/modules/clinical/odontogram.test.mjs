import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSurfaces, odontogramOverlay, plansAt, problemsAt, proceduresAt } from './odontogram.mjs';

test('normalizeSurfaces maps vestibular and palatal faces and keeps a fixed order', () => {
  assert.equal(normalizeSurfaces('DVo'), 'ODB');
  assert.equal(normalizeSurfaces('PLM'), 'ML');
  assert.equal(normalizeSurfaces('x'), '');
});

test('odontogramOverlay merges treated surfaces, pending plan lines and active problems', () => {
  const overlay = odontogramOverlay({
    procedures: [{ tooth: '16', surfaces: 'MO' }, { tooth: '16', surfaces: 'OD' }, { tooth: '', code: 'VISITA' }, { tooth: '21' }],
    plans: [
      { status: 'proposed', lines: [{ tooth: '16', code: 'C1', label: 'Corona' }, { tooth: '36', code: 'E1', label: 'Estrazione', completed: true }, { tooth: '', code: 'IG' }] },
      { status: 'declined', lines: [{ tooth: '46', code: 'X' }] },
      { status: 'accepted', lines: [{ tooth: '24', code: 'OTT' }] },
    ],
    problems: [{ tooth: '16', description: 'Carie', status: 'active' }, { tooth: '17', description: 'Frattura', status: 'resolved' }],
  });
  assert.deepEqual(overlay, [
    { tooth: '16', surfaces: 'MOD', treated: 2, planned: ['Corona'], problems: ['Carie'], faces: { M: 'done', O: 'done', D: 'done' }, whole: 'planned' },
    { tooth: '21', treated: 1, whole: 'done' },
    { tooth: '24', planned: ['OTT'], whole: 'planned' },
  ]);
});

test('odontogramOverlay keeps one status per face: planned first, then condition, then the latest', () => {
  const [tooth] = odontogramOverlay({ procedures: [
    { tooth: '16', surfaces: 'O', status: 'done' }, { tooth: '16', surfaces: 'MO', status: 'existing' },
    { tooth: '16', surfaces: 'D', status: 'planned', label: 'Restauro' }, { tooth: '16', surfaces: 'D', status: 'done' },
    { tooth: '16', surfaces: 'B', status: 'condition', label: 'Carie' }, { tooth: '16', status: 'referred', label: 'Endodonzia' }] });
  assert.deepEqual(tooth.faces, { O: 'done', M: 'existing', D: 'planned', B: 'condition' });
  assert.deepEqual([tooth.whole, tooth.referred, tooth.treated], ['referred', ['Endodonzia'], 3]);
});

test('procedures, plans and problems as they were on a day', () => {
  const dayOf = timestamp => timestamp.slice(0, 10);
  const completed = { id: 'a', code: 'R', tooth: '16', date: '2026-05-10', createdAt: '2026-05-01T08:00:00Z', status: 'done',
    statusHistory: [{ fromStatus: 'planned', toStatus: 'done' }] };
  const voided = { id: 'b', code: 'V', tooth: '26', date: '2026-04-01', createdAt: '2026-04-01T08:00:00Z', status: 'done', voidedAt: '2026-05-05T08:00:00Z' };
  const at = date => proceduresAt([completed, voided], date, dayOf).map(item => item.id + ':' + item.status);
  assert.deepEqual(at('2026-04-30'), ['b:done']);
  assert.deepEqual(at('2026-05-04'), ['a:planned', 'b:done']);
  assert.deepEqual(at('2026-05-10'), ['a:done']);
  const plans = [{ createdAt: '2026-05-01T08:00:00Z', lines: [{ code: 'R', tooth: '16', completed: true }] }];
  assert.deepEqual(plansAt(plans, [completed], '2026-04-30', dayOf), []);
  assert.equal(plansAt(plans, [completed], '2026-05-04', dayOf)[0].lines[0].completed, false);
  assert.equal(plansAt(plans, [completed], '2026-05-10', dayOf)[0].lines[0].completed, true);
  const problems = [{ onset: '2026-05-02', resolvedOn: '2026-05-08', status: 'resolved' }];
  assert.deepEqual(['2026-05-01', '2026-05-07', '2026-05-08'].map(date => problemsAt(problems, date)[0]?.status), [undefined, 'active', 'resolved']);
});
