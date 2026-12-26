import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { portuguese } from '../agenda/public/messages-pt.mjs';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { letterTemplates, renderLetter } from './letters.mjs';
import { consentTemplates } from './store.mjs';

const actor = { name: 'Demo' };
const signature = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 1)]).toString('base64');
const italianWords = /\b(?:il|della|dello|gli|sono|paziente|trattamento|studio|nelle|presso|per|Gentile|Istruzioni|sottoscritto)\b/i;

async function openServer(context) {
  const store = createAgendaStore(':memory:');
  const server = createAgendaServer(store);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => { await new Promise(resolve => server.close(resolve)); store.close(); });
  const call = async (path, { body, screen = 'it-IT' } = {}) => {
    const response = await fetch('http://127.0.0.1:' + server.address().port + path, {
      method: body ? 'POST' : 'GET', headers: { 'Accept-Language': screen, ...(body && { 'Content-Type': 'application/json' }) },
      ...(body && { body: JSON.stringify(body) }),
    });
    return { status: response.status, data: await response.json() };
  };
  const register = (firstName, preferredLanguage) => store.patientRegistry.register({ firstName, lastName: 'Lingua', birthDate: '1990-02-03',
    consentMarketing: 'yes', ...(preferredLanguage && { preferredLanguage }) }, actor).id;
  return { store, call, register };
}

test('every built-in letter and consent has a complete Portuguese text', () => {
  const placeholders = text => (text.match(/\{[a-z]+\}/g) ?? []).sort();
  for (const { title, body } of consentTemplates.values()) {
    assert.ok(Object.hasOwn(portuguese, title), title);
    assert.ok(Object.hasOwn(portuguese, body), body);
    assert.deepEqual(placeholders(portuguese[body]), placeholders(body));
  }
  const input = { patient: { firstName: 'Ana', lastName: 'Demo', birthDate: '1990-02-03' }, date: '2026-12-26', recipient: 'Dr. Bento', note: 'Dente 16', author: 'Dra. Lima' };
  for (const template of Object.keys(letterTemplates)) {
    const { title, paragraphs } = renderLetter(template, { ...input, language: 'pt-PT' });
    const text = [title, ...paragraphs].join('\n');
    assert.doesNotMatch(text, italianWords);
    for (const value of ['Ana Demo', '26/12/2026', 'Dr. Bento', 'Dente 16', 'Dra. Lima']) assert.ok(text.includes(value), template + ': ' + value);
  }
  assert.ok(renderLetter('referral', { ...input, language: 'pt-PT' }).paragraphs
    .includes('encaminho-lhe Ana Demo, nascido(a) a 03/02/1990, para avaliação da especialidade.'));
  assert.ok(renderLetter('referral', input).paragraphs.includes('le invio Ana Demo, nato/a il 03/02/1990 per una valutazione specialistica.'));
});

test('letters follow the contact language of the patient, then the language of the screen', async context => {
  const { store, call, register } = await openServer(context);
  const { definitions } = store.studio;
  definitions.save('patient-language', { ...definitions.get('patient-language', 'en-GB'), active: true });
  const [plain, angolan, italian, english] = [register('Ada'), register('Bia', 'pt-AO'), register('Cora', 'it-IT'), register('Dora', 'en-GB')];
  const title = async (id, screen) => (await call('/api/patients/' + id + '/letters?template=postop', { screen })).data.title;
  assert.equal(await title(plain, 'it-IT'), 'Istruzioni post-intervento');
  assert.equal(await title(plain, 'pt-PT'), 'Instruções pós-intervenção');
  assert.equal(await title(angolan, 'it-IT'), 'Instruções pós-intervenção');
  assert.equal(await title(italian, 'pt-PT'), 'Istruzioni post-intervento');
  assert.equal(await title(english, 'pt-PT'), 'Istruzioni post-intervento');

  const saved = await call('/api/patients/' + angolan + '/letters', { body: { template: 'attendance', recipient: 'Escola Demo', note: '' } });
  assert.equal(saved.status, 201);
  assert.match(saved.data.documents[0].name, /^Declaração de presença .*\.pdf$/);
  assert.equal(saved.data.documents[0].description, 'Destinatário: Escola Demo');

  // I modelli dello studio restano nella lingua in cui sono stati scritti.
  store.documents.settings.create({ kind: 'letter', title: 'Modello proprio', text: 'Testo per {paziente}', folder: 'altro' });
  const own = await call('/api/patients/' + angolan + '/letters?template=' + store.documents.settings.listActive('letter')[0].id);
  assert.equal(own.data.title, 'Modello proprio');
  assert.ok(own.data.paragraphs.includes('Testo per Bia Lingua'));

  const list = await call('/api/reports/list-actions', { body: { action: 'letter', report: 'active-patients', ids: [plain, angolan], template: 'attendance', recipient: '', note: '' } });
  assert.deepEqual(list.data.texts.map(item => item.title), ['Certificato di presenza', 'Declaração de presença']);
  const greetings = await call('/api/reports/list-actions', { body: { action: 'greetings', report: 'birthdays', ids: [plain, angolan] } });
  assert.deepEqual(greetings.data.texts.map(item => item.paragraphs.slice(0, 2)), [
    ['Gentile Ada Lingua,', 'tanti auguri di buon compleanno!'], ['Caro(a) Bia Lingua,', 'os nossos votos de um feliz aniversário!']]);
});

test('the signed consent keeps the Portuguese text shown in the preview', async context => {
  const { store, call, register } = await openServer(context);
  const id = register('Bia', 'pt-AO');
  const plan = store.treatment.create(id, { title: 'Plano demo', lines: [{ code: 'DEMO-VISITA', priority: 'normal', quantity: 1, unitCents: 4000 }] });
  const path = '/api/patients/' + id + '/documents/consents';
  const body = { template: 'trattamento', signer: 'Bia Lingua', planId: plan.id };
  const preview = await call(path, { body: { ...body, action: 'preview' } });
  assert.equal(preview.status, 200);
  assert.equal(preview.data.title, 'Consentimento informado para tratamento dentário');
  assert.match(preview.data.text, /^Eu, abaixo assinado\(a\), Bia Lingua, relativamente ao paciente Bia Lingua,/);
  assert.match(preview.data.text, /Plano de tratamento «Plano demo», revisão 1:\n- Consulta/);
  assert.doesNotMatch(preview.data.text, /[{}]|sottoscritto|Totale|Piano/);

  const signed = await call(path, { body: { ...body, signatureBase64: signature, textSha256: preview.data.textSha256 } });
  assert.equal(signed.status, 201);
  const [consent] = signed.data.consents;
  assert.equal(consent.text, preview.data.text);
  assert.equal(consent.textSha256, createHash('sha256').update(consent.text, 'utf8').digest('hex'));

  // Se la lingua cambia dopo l'anteprima, la firma non vale per un testo diverso.
  const other = register('Ada');
  const otherPath = '/api/patients/' + other + '/documents/consents';
  const shown = await call(otherPath, { screen: 'pt-PT', body: { template: 'privacy', signer: 'Ada', action: 'preview' } });
  const refused = await call(otherPath, { screen: 'it-IT', body: { template: 'privacy', signer: 'Ada', signatureBase64: signature, textSha256: shown.data.textSha256 } });
  assert.equal(refused.status, 400);
  assert.deepEqual(store.documents.consents(other), []);
});
