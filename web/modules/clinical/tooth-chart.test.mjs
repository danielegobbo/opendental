import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { odontogramScene, visibleTeeth, workColors } from '../agenda/public/odontogram-chart.mjs';
import { apiRule } from '../auth/permissions.mjs';

const actor = { name: 'Prova' };
const line = { kind: 'line', color: '#c4362c', points: [[10, 10], [20.04, 30]] };

function open(context) {
  const store = createAgendaStore();
  context.after(() => store.close());
  return { store, chart: store.toothChart, id: store.patients.create({ firstName: 'Olga', lastName: 'Odontogramma' }).id };
}

test('hides, moves and marks teeth as primary, keeping only what changes', context => {
  const { store, chart, id } = open(context);
  assert.deepEqual(chart.get(id), {});
  chart.setLayout(id, { teeth: ['18', '28'], changes: { hidden: true } }, actor);
  chart.setLayout(id, { teeth: ['16'], changes: { shiftM: 2.04, rotate: -30 } }, actor);
  // Il deciduo scelto si conserva sulla posizione permanente.
  chart.setLayout(id, { teeth: ['55'], changes: { primary: true } }, actor);
  assert.deepEqual(chart.get(id).layout, [{ tooth: '15', primary: true }, { tooth: '16', shiftM: 2, rotate: -30 },
    { tooth: '18', hidden: true }, { tooth: '28', hidden: true }]);
  chart.setLayout(id, { teeth: ['16'], changes: { shiftM: 0, rotate: 0 } }, actor);
  chart.setLayout(id, { teeth: ['18'], changes: { hidden: false } }, actor);
  assert.deepEqual(chart.get(id).layout.map(item => item.tooth), ['15', '28']);
  chart.setLayout(id, { preset: 'mixed' }, actor);
  assert.equal(chart.get(id).layout.filter(item => item.primary).length, 20);
  assert.equal(chart.get(id).layout.find(item => item.tooth === '28').hidden, true);
  chart.setLayout(id, { preset: 'permanent' }, actor);
  assert.deepEqual(chart.get(id).layout, [{ tooth: '28', hidden: true }]);
  for (const body of [{}, { preset: 'x' }, { teeth: ['16'] }, { teeth: ['16'], changes: {} }, { teeth: ['99'], changes: { hidden: true } },
    { teeth: ['16'], changes: { hidden: 1 } }, { teeth: ['16'], changes: { shiftM: 21 } }, { teeth: ['16'], changes: { tipM: '3' } },
    { teeth: ['16'], changes: { altro: 1 } }]) assert.throws(() => chart.setLayout(id, body, actor), TypeError);
  assert.deepEqual(store.patients.get(id).id, id);
});

test('draws, recolors and erases marks inside the chart', context => {
  const { chart, id } = open(context);
  const mark = chart.addMark(id, line, actor);
  const text = chart.addMark(id, { kind: 'text', color: '#000000', text: ' Impianto ', x: 500, y: 20 }, actor);
  assert.deepEqual(chart.get(id).marks[0].points, [[10, 10], [20, 30]]);
  assert.equal(chart.get(id).marks[1].text, 'Impianto');
  chart.recolorMark(id, text, { color: '#257de0' });
  chart.removeMark(id, mark, actor);
  assert.deepEqual(chart.get(id).marks.map(item => item.color), ['#257de0']);
  assert.throws(() => chart.removeMark(id, mark, actor), error => error.status === 404);
  for (const body of [null, { ...line, color: 'red' }, { ...line, points: [[1, 1]] }, { ...line, points: [[1, 1], [1001, 1]] },
    { ...line, points: Array(501).fill([1, 1]) }, { ...line, kind: 'x' }, { kind: 'text', color: '#000000', text: '', x: 1, y: 1 },
    { kind: 'text', color: '#000000', text: 'A\nB', x: 1, y: 1 }, { kind: 'text', color: '#000000', text: 'A', x: 1 }]) {
    assert.throws(() => chart.addMark(id, body, actor), TypeError);
  }
});

test('shows the chart as it was recorded on a day', context => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-05-04T10:00:00Z') });
  const { store, chart, id } = open(context);
  chart.setLayout(id, { teeth: ['16'], changes: { rotate: 10 } }, actor);
  const mark = chart.addMark(id, line, actor);
  store.clinical.setTooth(id, { tooth: '16', status: 'observed' });
  context.mock.timers.setTime(Date.parse('2026-05-06T10:00:00Z'));
  chart.setLayout(id, { teeth: ['16'], changes: { rotate: 0, hidden: true } }, actor);
  chart.removeMark(id, mark, actor);
  store.clinical.setTooth(id, { tooth: '16', status: 'missing' });
  assert.deepEqual(chart.get(id, '2026-05-03'), {});
  assert.deepEqual([chart.get(id, '2026-05-05').layout, chart.get(id, '2026-05-05').marks.length], [[{ tooth: '16', rotate: 10 }], 1]);
  assert.deepEqual(chart.get(id, '2026-05-06'), chart.get(id));
  assert.deepEqual(['2026-05-03', '2026-05-05', '2026-05-06'].map(date => chart.statusesAt(id, date)[0]?.status), [undefined, 'observed', 'missing']);
});

test('merging two records moves layouts and marks', context => {
  const { store, chart, id } = open(context);
  const target = store.patients.create({ firstName: 'Olga', lastName: 'Odontogramma' }).id;
  chart.setLayout(id, { teeth: ['16'], changes: { hidden: true } }, actor);
  chart.setLayout(target, { teeth: ['16', '26'], changes: { rotate: 5 } }, actor);
  chart.addMark(id, line, actor);
  const preview = store.patientMerge.preview(id, target);
  store.patientMerge.merge(id, preview.source.version, target, preview.target.version, actor);
  assert.deepEqual(chart.get(id), {});
  assert.deepEqual(chart.get(target).layout.map(item => item.tooth), ['16', '26']);
  assert.equal(chart.get(target).marks.length, 1);
});

test('scene: mixed dentition, hidden teeth, status colors and movements', () => {
  const layout = [{ tooth: '15', primary: true }, { tooth: '17', primary: true }, { tooth: '18', hidden: true }, { tooth: '26', shiftM: 5, rotate: 45 }];
  const map = new Map(layout.map(item => [item.tooth, item]));
  const mixed = visibleTeeth('mixed', map);
  assert.equal(mixed.length, 31);
  assert.ok(mixed.some(item => item.tooth === '55') && !mixed.some(item => item.tooth === '15'));
  assert.equal(mixed.find(item => item.tooth === '17').unerupted, true);
  assert.equal(visibleTeeth('primary').length, 20);
  const scene = odontogramScene({ view: 'permanent', layout, odontogram: [{ tooth: '16', faces: { O: 'planned', M: 'existing' } }],
    marks: [{ id: 'm', kind: 'line', color: '#000000', points: [[1, 2], [3, 4]] }] });
  const shapes = tooth => scene.teeth.find(item => item.tooth === tooth).shapes;
  const fills = shapes('16').map(shape => shape.fill);
  assert.ok(fills.includes(workColors.planned) && fills.includes(workColors.existing) && !fills.includes(workColors.done));
  // Arcata superiore sinistra: verso mesiale significa verso il centro del disegno.
  const plain = odontogramScene({}).teeth.find(item => item.tooth === '26').shapes[1].x;
  assert.equal(shapes('26')[1].x, plain - 20);
  assert.ok(shapes('26').some(shape => shape.angle === 45));
  assert.equal(scene.marks[0].d, 'M1 2 L3 4');
  assert.deepEqual(scene.teeth.slice(0, 2).map(item => item.tooth), ['17', '16']);
});

test('HTTP: layout, marks, chart on a day, audit and permissions', async context => {
  const { store, id } = open(context);
  const server = createAgendaServer(store);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const base = `/api/patients/${id}/clinical`;
  const send = async (method, path, body) => {
    const response = await fetch(origin + path, { method, headers: { origin, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  const layout = await send('PUT', base + '/layout', { teeth: ['16'], changes: { hidden: true } });
  assert.deepEqual([layout.status, layout.body.layout], [200, [{ tooth: '16', hidden: true }]]);
  const added = await send('POST', base + '/marks', line);
  assert.equal(added.status, 201);
  const mark = base + '/marks/' + added.body.marks[0].id;
  assert.equal((await send('PATCH', mark, { color: '#000000' })).body.marks[0].color, '#000000');
  assert.equal((await send('DELETE', mark)).body.marks, undefined);
  assert.equal((await send('DELETE', mark)).status, 404);
  assert.equal((await send('PUT', base + '/layout', { teeth: ['16'], changes: { shiftM: 90 } })).status, 400);
  assert.equal((await send('PATCH', base + '/layout', {})).status, 405);
  const past = await send('GET', base + '/odontogram?date=2020-01-01');
  assert.deepEqual(past.body, { date: '2020-01-01', teeth: [], odontogram: [] });
  for (const date of ['', '2026-02-30', 'oggi']) assert.equal((await send('GET', base + '/odontogram?date=' + date)).status, 400);
  assert.equal((await send('GET', '/api/patients/00000000-0000-4000-8000-000000000000/clinical/odontogram?date=2020-01-01')).status, 404);
  assert.equal(apiRule(base + '/odontogram', 'GET').permission, 'clinical:read');
  for (const [path, method] of [[base + '/layout', 'PUT'], [base + '/marks', 'POST'], [mark, 'DELETE']]) assert.equal(apiRule(path, method).permission, 'clinical:write');
});
