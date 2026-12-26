import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { createAgendaServer } from './server.mjs';
import { createAgendaStore } from './store.mjs';
import { translate, translateError, translateMarkup, translateValue } from './public/i18n.mjs';
import { portuguese } from './public/messages-pt.mjs';

test('negotiates the language, persists a choice and localizes pages and API messages', async context => {
  const store = createAgendaStore();
  const server = createAgendaServer(store);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const base = 'http://127.0.0.1:' + server.address().port;

  const portuguese = await fetch(base + '/', { headers: { 'Accept-Language': 'pt-PT;q=0.9,it;q=0.8' } });
  assert.equal(portuguese.headers.get('content-language'), 'pt-PT');
  const agenda = await portuguese.text();
  assert.match(agenda, /<html lang="pt-PT">/);
  assert.match(agenda, />Nova marcação</);
  assert.match(agenda, /aria-label="Dia anterior"/);
  assert.match(agenda, /<option value="pt-PT" lang="pt-PT" selected>/);
  assert.equal((await fetch(base + '/i18n.mjs')).status, 200);
  assert.equal((await fetch(base + '/messages-pt.mjs')).status, 200);

  const login = await fetch(base + '/login?lang=pt_AO');
  assert.equal(login.headers.get('content-language'), 'pt-AO');
  assert.match(await login.text(), /Iniciar sessão no OpenDental Web/);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  assert.equal(cookie, 'odw-locale=pt-AO');
  const headers = { Cookie: cookie, 'Accept-Language': 'pt-PT' };
  const saved = await fetch(base + '/', { headers });
  assert.equal(saved.headers.get('content-language'), 'pt-AO');
  assert.match(await saved.text(), /Acções/);

  const response = await fetch(base + '/api/agenda?date=2026-12-04', { headers });
  const { operatories } = await response.json();
  assert.deepEqual(operatories[0], { id: 'chair-a', name: 'Cadeira 1' });
  const invalidDate = await fetch(base + '/api/agenda?date=bad', { headers });
  assert.deepEqual(await invalidDate.json(), { error: 'Data inválida.' });

  const italian = await fetch(base + '/', { headers: { 'Accept-Language': 'pt-AO;q=0,fr' } });
  assert.equal(italian.headers.get('content-language'), 'it-IT');
  assert.match(await italian.text(), /> Nuovo appuntamento</);
});

test('localizes module markup and interpolates API errors in both Portuguese variants', () => {
  const markup = '<label title="Nome utente">Password</label>';
  assert.equal(translateMarkup(markup, 'pt-AO'), '<label title="Nome de utilizador">Senha</label>');
  assert.equal(translateMarkup(markup, 'pt-PT'), '<label title="Nome de utilizador">Palavra-passe</label>');
  assert.equal(translateError('pt-PT', 'Cognome: inserisci un testo di massimo 60 caratteri senza caratteri di controllo.'),
    'Apelido: introduza um texto com até 60 caracteres, sem caracteres de controlo.');
  assert.equal(translateError('pt-AO', 'Voce 2: scegli prestazione e priorità valide.'),
    'Item 2: escolha um acto clínico e uma prioridade válidos.');
});

test('translates the messages of users, groups, profile and function permissions', async () => {
  const { permissionCatalog, defaultGroups } = await import('../auth/permissions.mjs');
  const { portuguese } = await import('./public/messages-pt.mjs');
  const labels = [...permissionCatalog.flatMap(module => [module.label, ...module.permissions.map(item => item.label)]),
    ...[...defaultGroups.values()].map(group => group.name)];
  assert.deepEqual(labels.filter(label => !Object.hasOwn(portuguese, label)), []);
  assert.equal(translateError('pt-PT', 'Il tuo gruppo può registrare e correggere movimenti fino a 7 giorni fa.'),
    'O seu grupo pode registar e corrigir movimentos até há 7 dias.');
  assert.equal(translateError('pt-PT', 'Nome del gruppo: inserisci un testo di massimo 60 caratteri senza caratteri di controllo.'),
    'Nome do grupo: introduza um texto com até 60 caracteres, sem caracteres de controlo.');
  assert.equal(translateError('pt-AO', 'Non puoi aumentare i tuoi permessi: chiedi a un altro amministratore.'),
    'Não pode aumentar as suas permissões: peça a outro administrador.');
});

// Senza traduzione il testo resta in italiano senza alcun errore: il controllo legge i sorgenti dell'interfaccia.
test('every interface text has a Portuguese translation', () => {
  const folder = new URL('./public/', import.meta.url);
  const untranslated = new Set(['Authorization: Bearer &lt;token&gt;', 'apri-imaging.bat', 'DEMO-VISITA, DEMO-IGIENE']);
  const missing = [];
  const check = (file, text) => {
    const key = text.trim();
    if (/\p{L}/u.test(key) && !Object.hasOwn(portuguese, key) && !untranslated.has(key)) missing.push(file + ': ' + key);
  };
  for (const file of readdirSync(folder).filter(name => name.endsWith('.mjs') && !['i18n.mjs', 'messages-pt.mjs'].includes(name))) {
    const source = readFileSync(new URL(file, folder), 'utf8');
    for (const [, , text] of source.matchAll(/\bt\(\s*(['"])((?:\\.|(?!\1).)*)\1/g)) check(file, text.replace(/\\(.)/g, '$1'));
    for (const [, template] of source.matchAll(/`((?:\\.|[^`\\])*)`/g)) {
      if (!/<[a-z]/.test(template)) continue;
      for (const [, content, attribute] of template.matchAll(/>([^<>]+)<|\s(?:aria-label|title|placeholder|alt)="([^"]*)"/g)) {
        const text = content ?? attribute;
        if (/\p{L}{3}/u.test(text) && !text.includes('${')) check(file, text);
      }
    }
  }
  assert.deepEqual(missing, []);
});

test('translates the stored values shown in accounts, reports and exports', () => {
  const portugal = text => translate('pt-PT', text);
  assert.equal(translateValue('Contanti', portugal), 'Numerário');
  assert.equal(translateValue('Storno: Visita', portugal), 'Estorno: Consulta');
  assert.equal(translateValue('Storno: Acconto $& {0}', portugal), 'Estorno: Acconto $& {0}');
  assert.equal(translateValue('Descrizione libera', portugal), 'Descrizione libera');
  assert.equal(translateValue('Storno: Visita'), 'Storno: Visita');
  assert.equal(translate('pt-PT', 'Selezione multipla'), 'Seleção múltipla');
  assert.equal(translate('pt-AO', 'Selezione multipla'), 'Selecção múltipla');
  assert.equal(translate('pt-AO', 'Operatori (nessuna spunta: tutti)'), 'Profissionais (sem selecção: todos)');
});

test('translates the errors that carry a list of names', () => {
  assert.equal(translateError('pt-PT', 'Per la fattura elettronica mancano: codice fiscale, indirizzo.'),
    'Para a fatura eletrónica faltam: número de identificação fiscal, morada.');
  assert.equal(translateError('pt-PT', 'Colonne non riconosciute: nome, foo.'), 'Colunas não reconhecidas: nome, foo.');
});

test('keeps the Angolan spelling consistent in the whole catalogue', () => {
  const angola = text => translate('pt-AO', text);
  assert.equal(angola('Stampa estratto conto'), 'Imprimir extracto');
  assert.equal(angola('Fatture'), 'Facturas');
  assert.equal(angola('Password'), 'Senha');
  assert.equal(translate('pt-PT', 'Fatture'), 'Faturas');
  const modern = /(?<!\p{L})(?:(?:des|in|re)?a(?:tiv|tual|ção|ções)|atos?(?!\p{L})|extra(?:to|ção)|fatur|fratur|dire(?:ção|to)|corre(?:ção|ções|t[ao])|sele(?:ção|cion)|obje(?:to|tiv)|respetiv|efe(?:tu|tiv)|el[eé]tr|rece(?:ção|cion)|retific|carateres)/iu;
  assert.deepEqual(Object.keys(portuguese).map(angola).filter(text => modern.test(text)), []);
  // Le parole che iniziano o finiscono in modo simile restano uguali nelle due varianti.
  for (const key of Object.keys(portuguese)) {
    for (const [word] of portuguese[key].matchAll(/(?<!\p{L})(?:negativ|demonstra|alternativ|administra|informativ|direit)\p{L}*/giu)) {
      assert.ok(angola(key).includes(word), key);
    }
  }
});

test('uses one Portuguese term for recalls and another for reminders', () => {
  for (const [key, text] of Object.entries(portuguese)) {
    if (!/\brichiam[oi]\b/i.test(key)) continue;
    assert.match(text, /chamadas? de revisão/i, key);
    assert.doesNotMatch(text, /lembrete|convoca|rechamada|chamadas?(?! de revisão)(?!\p{L})/iu, key);
  }
  for (const [key, text] of Object.entries(portuguese)) {
    if (/\bpromemoria\b/i.test(key)) assert.match(text, /lembrete/i, key);
  }
  // I rimandi al modulo usano il nome che si legge nel menu.
  const module = portuguese['Richiami e comunicazioni'];
  assert.ok(portuguese['Apri il richiamo {0} nel modulo Richiami'].includes(module));
  assert.ok(portuguese['Questo messaggio si gestisce dalla Coda dei messaggi in Richiami e comunicazioni.'].includes(module));
});
