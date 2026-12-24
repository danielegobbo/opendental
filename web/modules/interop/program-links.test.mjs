import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { createLocalAuth, hashLocalPassword } from '../auth/local.mjs';
import { parseAllowedSchemes, renderProgramLink, validateProgramLink } from './program-links.mjs';

const patient = { id: '11111111-1111-4111-8111-111111111111', reference: 'A&1', firstName: 'Zoë & Co', lastName: 'D’Prova "%PATH%"',
  birthDate: '1980-02-03', sex: 'female', phone: '+39 555' };
const url = { name: 'Imaging', kind: 'url', template: 'https://imaging.example/open?id={id}&n={firstName}' };
const allowedSchemes = ['myimaging'];

test('accepts fixed http hosts and explicitly allowed schemes only', () => {
  assert.equal(validateProgramLink(url).encoding, 'url');
  for (const template of ['javascript:alert(1)', 'https://{id}.example/', 'https://user@imaging.example/', '//imaging.example/',
    'https://imaging.example/{segreto}', 'https://imaging.example/{id', 'data:text/html,x', ' ', 'https://imaging.example/a b', 'ftp://a/']) {
    assert.throws(() => validateProgramLink({ ...url, template }), TypeError, template);
  }
  const protocol = { name: 'Camera', kind: 'protocol', template: 'MyImaging://open?id={id}' };
  assert.throws(() => validateProgramLink(protocol), /non è tra quelli ammessi/);
  assert.equal(validateProgramLink(protocol, { allowedSchemes }).kind, 'protocol');
  for (const template of ['javascript:alert({id})', 'JaVaScRiPt:alert(1)', 'file:///c:/x', 'https://x.example/']) {
    assert.throws(() => validateProgramLink({ ...protocol, template }, { allowedSchemes: ['myimaging', 'javascript'] }), TypeError, template);
  }
  assert.deepEqual(parseAllowedSchemes(' MyImaging, dexis ,'), ['myimaging', 'dexis']);
  assert.throws(() => parseAllowedSchemes('javascript'), TypeError);
  for (const fileName of ['..\\x.bat', 'x.exe', 'a/b.txt', '']) {
    assert.throws(() => validateProgramLink({ name: 'File', kind: 'file', template: 'x', fileName }), TypeError, fileName);
  }
  assert.throws(() => validateProgramLink({ ...url, locations: [] }), TypeError);
  assert.throws(() => validateProgramLink({ ...url, locations: ['altro'] }), TypeError);
});

test('encodes patient data for URLs and neutralizes it in command, text and XML files', () => {
  const render = (input, subject = patient) => renderProgramLink(validateProgramLink(input, { allowedSchemes }), subject, { allowedSchemes });
  assert.equal(render(url).url, 'https://imaging.example/open?id=' + patient.id + '&n=Zo%C3%AB%20%26%20Co');
  assert.equal(render({ name: 'Camera', kind: 'protocol', template: 'myimaging://open?d={birthDateCompact}&s={sex}' }).url,
    'myimaging://open?d=19800203&s=F');
  const file = (fileName, template) => render({ name: 'File', kind: 'file', fileName, template }).content;
  const script = file('apri.bat', '@echo off\nstart "" "C:\\Imaging\\i.exe" "{lastName}" {reference}\n');
  assert.equal(script, '@echo off\r\nstart "" "C:\\Imaging\\i.exe" "DProva PATH" A1\r\n');
  assert.equal(file('bridge.txt', 'PN={lastName}\nDN={birthDateIt}'), 'PN=D’Prova "%PATH%"\nDN=03/02/1980');
  assert.equal(file('bridge.xml', '<p r="{reference}"/>'), '<p r="A&amp;1"/>');
  // Un dato non può aggiungere righe né richiamare altri segnaposto.
  assert.equal(render({ name: 'File', kind: 'file', fileName: 'a.txt', template: '{firstName}' }, { ...patient, firstName: 'A\r\n{phone}' }).content, 'A  {phone}');
  assert.throws(() => renderProgramLink({ ...validateProgramLink(url), enabled: false }, patient), /non è attivo/);
});

test('configures links in Gestione, launches them with permission and audits each step', async context => {
  const password = 'Prova-interop-1234';
  const passwordHash = await hashLocalPassword(password);
  const store = createAgendaStore(':memory:', { programLinkSchemes: allowedSchemes });
  const localAuth = createLocalAuth([
    { username: 'admin', name: 'Admin', roles: ['amministratore'], passwordHash },
    { username: 'banco', name: 'Banco', roles: ['reception'], passwordHash },
    { username: 'conti', name: 'Conti', roles: ['contabilita'], passwordHash },
  ], { requireMfa: false });
  const server = createAgendaServer(store, { localAuth });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  async function signIn(username) {
    const response = await fetch(origin + '/auth/login', { method: 'POST', redirect: 'manual',
      headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }) });
    const Cookie = response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
    return (path, method = 'GET', body) => fetch(origin + path, { method, headers: { Cookie, Origin: origin, 'Content-Type': 'application/json' },
      ...(body && { body: JSON.stringify(body) }) });
  }
  const [admin, desk, accounts] = [await signIn('admin'), await signIn('banco'), await signIn('conti')];
  const subject = store.patientRegistry.register({ firstName: 'Ida', lastName: 'Prova', birthDate: '1990-01-01', phone: '', sex: 'female' });
  const table = '/api/tables/program-links';

  assert.equal((await desk(table, 'POST', url)).status, 403);
  assert.equal((await admin(table, 'POST', { ...url, template: 'javascript:alert(1)' })).status, 400);
  const created = await admin(table, 'POST', { ...url, locations: ['patient', 'clinical'] });
  assert.equal(created.status, 201);
  const [link] = (await created.json()).links;
  assert.equal((await admin(table, 'POST', url)).status, 409, 'nome ripetuto');
  await admin(table, 'POST', { name: 'Avvio', kind: 'file', fileName: 'avvio.cmd', template: 'echo {lastName}' });

  const { links } = await (await desk('/api/program-links')).json();
  assert.deepEqual(links.map(item => item.name), ['Avvio', 'Imaging']);
  assert.equal('template' in links[0], false);
  assert.equal((await accounts('/api/program-links')).status, 403);
  const launch = (id, location = 'patient') => `/api/patients/${subject.id}/program-links/${id}/launch?location=${location}`;
  assert.equal((await accounts(launch(link.id))).status, 403);
  assert.equal((await (await desk(launch(link.id))).json()).url, 'https://imaging.example/open?id=' + subject.id + '&n=Ida');
  assert.equal((await desk(launch(link.id, 'documents'))).status, 409);
  assert.equal((await desk(launch(link.id).split('?')[0])).status, 400, 'posizione obbligatoria');
  const file = await desk(launch(links[0].id));
  assert.match(file.headers.get('content-disposition'), /avvio\.cmd/);
  assert.equal(await file.text(), 'echo Prova');
  const event = store.audit.latest().find(item => item.operation === 'programs:launch' && item.changes);
  assert.equal(event.targetId, subject.id);
  assert.equal(event.changes.collegamento[1], 'Avvio');

  assert.equal((await admin(table + '/' + link.id, 'PUT', { ...link, enabled: false })).status, 200);
  assert.equal((await admin(table + '/' + link.id, 'PUT', link)).status, 409, 'versione superata');
  assert.equal((await desk(launch(link.id))).status, 409, 'collegamento disattivato');
  assert.equal((await admin(table + '/' + link.id, 'DELETE', {})).status, 400);
  assert.equal((await admin(table + '/' + link.id, 'DELETE', { version: link.version + 1 })).status, 200);
  assert.equal((await desk(launch(link.id))).status, 404);
});
