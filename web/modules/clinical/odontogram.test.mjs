import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSurfaces, odontogramOverlay } from './odontogram.mjs';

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
    { tooth: '16', surfaces: 'MOD', treated: 2, planned: ['Corona'], problems: ['Carie'] },
    { tooth: '21', treated: 1 },
    { tooth: '24', planned: ['OTT'] },
  ]);
});
