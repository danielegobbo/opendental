import test from 'node:test';
import assert from 'node:assert/strict';
import { addDays } from '../modules/agenda/public/studio-zone.mjs';
import { selectPatient, startDemo, today } from './harness.mjs';

const phone = { width: 390, height: 844 };
const desktop = { width: 1366, height: 850 };

function seed(store) {
  const { id } = store.patientRegistry.register({ firstName: 'Ada', lastName: 'Sintetica', birthDate: '1960-05-04', phone: '5550100' }, { name: 'demo' });
  store.account.add(id, { kind: 'debit', amountCents: 12000, label: 'Visita e igiene', date: today() });
  store.account.add(id, { kind: 'payment', amountCents: 5000, label: 'Pagamento con carta', date: today(), method: 'card' });
  store.recalls.addRecall(id, { title: 'Controllo annuale', dueDate: addDays(today(), -10), duration: 30 });
  return id;
}

const open = async (page, module) => {
  await page.locator(`#${module}-module`).click();
  await page.locator(`#${module}-section`).waitFor();
};
const box = locator => locator.evaluate(node => {
  const { left, right, top, bottom, width, height } = node.getBoundingClientRect();
  return { left, right, top, bottom, width, height };
});

test('phone layout names every column and keeps the content inside the screen', async context => {
  const { page, store, errors } = await startDemo(context);
  seed(store);
  await page.setViewportSize(phone);
  await page.goto('/');
  await selectPatient(page, 'Sintetica');

  await open(page, 'account');
  const aging = page.locator('.account-aging');
  await aging.getByText('Oltre 90 giorni').waitFor();
  assert.equal(await aging.locator('thead').evaluate(node => getComputedStyle(node).position), 'static');
  const amount = page.locator('#account-entries tr').first().locator('td, th').nth(3);
  await page.waitForFunction(() => document.querySelector('#account-entries [data-label="Importo"]'));
  assert.equal(await amount.evaluate(node => getComputedStyle(node, '::before').content), '"Importo"');

  await open(page, 'recalls');
  const recall = page.locator('#recall-queue li').first();
  await recall.waitFor();
  assert.ok((await box(recall.locator('.recall-info'))).width > 240, 'il testo del richiamo ha spazio');
  assert.ok((await box(recall.locator('.recall-actions'))).top >= (await box(recall.locator('.recall-info'))).bottom);

  await open(page, 'documents');
  await page.locator('#documents-form-choice').waitFor();
  const overflowing = await page.locator('#documents-section').evaluate(section => {
    const { right } = section.getBoundingClientRect();
    return [...section.querySelectorAll('*')].filter(node => node.checkVisibility() && node.getBoundingClientRect().right > right + 1).map(node => node.id || node.tagName);
  });
  assert.deepEqual(overflowing, []);

  await open(page, 'reports');
  const chart = page.locator('.reports-chart-plot svg');
  await chart.waitFor();
  const axis = () => chart.locator('.reports-axis').first().evaluate(node => 11 * node.ownerSVGElement.getScreenCTM().a);
  assert.ok(await axis() >= 9, 'scritte degli assi leggibili');
  await page.setViewportSize(desktop);
  await page.waitForFunction(() => document.querySelector('.reports-chart-plot svg').viewBox.baseVal.width === 720);
  assert.deepEqual(errors, []);
});

test('desktop layout aligns checkboxes, month columns and ledger actions', async context => {
  const { page, store, errors } = await startDemo(context);
  seed(store);
  await page.setViewportSize(desktop);
  await page.goto('/');
  await selectPatient(page, 'Sintetica');

  await page.getByRole('button', { name: 'Mese', exact: true }).click();
  const insets = await page.locator('.agenda-month tbody tr').nth(1).evaluate(row => [...row.cells].map(cell =>
    Math.round(cell.firstElementChild.getBoundingClientRect().left - cell.getBoundingClientRect().left)));
  assert.equal(new Set(insets).size, 1, 'stesso rientro in tutti i giorni: ' + insets);

  await open(page, 'account');
  const unpaid = page.locator('#account-statement-unpaid');
  await unpaid.waitFor();
  const size = await box(unpaid);
  assert.ok(size.width < 24 && size.height < 24);
  const label = await box(unpaid.locator('xpath=..'));
  assert.ok(Math.abs((size.top + size.bottom) / 2 - (label.top + label.bottom) / 2) < 2, 'casella centrata sul testo');
  await page.locator('#account-entries tr').first().waitFor();
  const table = await page.locator('#account-table-wrap').evaluate(node => [node.scrollWidth, node.clientWidth]);
  assert.ok(table[0] <= table[1], 'azioni dei movimenti visibili senza scorrere: ' + table);
  assert.deepEqual(errors, []);
});

for (const language of ['pt-PT', 'pt-AO']) {
  test('Portuguese texts fit the phone and desktop layouts in ' + language, async context => {
    const { page, store, api, errors } = await startDemo(context);
    const id = seed(store);
    await api('/api/patients/' + id + '/clinical/procedures', { method: 'POST', body: { code: 'DEMO-RESTAURO', date: today(), tooth: '16', surfaces: 'MO' } });
    await page.setViewportSize(phone);
    await page.goto('/?lang=' + language);
    await selectPatient(page, 'Sintetica');

    await open(page, 'reports');
    await page.locator('.reports-chart-plot svg').waitFor();
    const dates = (await page.locator('.reports-chart-plot .reports-axis').allTextContents()).filter(text => text.includes('/'));
    assert.ok(dates.length > 0);
    for (const date of dates) assert.match(date, /^\d{2}\/\d{2}$/);
    assert.ok((await box(page.locator('#reports-type'))).right <= (await box(page.locator('#reports-filter'))).right + 1, 'scelta del report dentro il modulo');

    await page.locator('#messages-module').click();
    const from = page.locator('.mail input[name="from"]');
    await from.waitFor();
    const widths = [(await box(from)).width, (await box(page.locator('.mail input[name="to"]'))).width];
    assert.ok(Math.abs(widths[0] - widths[1]) < 2 && widths[1] > 140, 'date della posta: ' + widths);

    await open(page, 'clinical');
    const broken = await page.locator('.clinical-log-table').evaluate(table => [...table.tHead.querySelectorAll('th')].filter(cell => {
      const text = [...cell.childNodes].find(node => node.nodeType === 3 && node.data.trim());
      if (!text || /\s/.test(text.data.trim())) return false;
      const range = document.createRange();
      range.selectNodeContents(text);
      return new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size > 1;
    }).map(cell => cell.textContent));
    assert.deepEqual(broken, []);

    await page.setViewportSize(desktop);
    await open(page, 'insurance');
    const panel = await box(page.locator('#insurance-section'));
    for (const name of ['insurance-submissions', 'insurance-lists']) {
      const section = await box(page.locator('#' + name));
      assert.ok(section.left - panel.left > 10 && panel.right - section.right > 10, name + ' staccata dal bordo');
    }
    assert.equal(await page.locator('#insurance-worklist-link').evaluate(node => getComputedStyle(node).color), 'rgb(23, 78, 61)');

    await open(page, 'documents');
    const field = await box(page.locator('#documents-letter-note'));
    assert.ok((await box(page.locator('#documents-letter-form [type="submit"]'))).top - field.bottom >= 8, 'pulsante staccato dai campi');
    const fits = await page.locator('#documents-letter-template').evaluate(select => {
      const style = getComputedStyle(select);
      const pen = document.createElement('canvas').getContext('2d');
      pen.font = style.font;
      const text = Math.max(...[...select.options].map(option => pen.measureText(option.text).width));
      return [text + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight), select.clientWidth];
    });
    assert.ok(fits[0] <= fits[1], 'modelli di lettera leggibili: ' + fits);

    await open(page, 'account');
    const print = page.locator('#account-statement [type="submit"]');
    await print.waitFor();
    assert.ok((await box(print)).height < 50, 'pulsante su una riga');
    assert.deepEqual(errors, []);
  });
}

test('the Patients module shows one column, with the patient details under the search', async context => {
  const { page, store, errors } = await startDemo(context);
  seed(store);
  for (const size of [desktop, phone]) {
    await page.setViewportSize(size);
    await page.goto('/');
    await page.locator('#patients-module').click();
    await page.locator('#patient-query').fill('Sintetica');
    await page.locator('#patient-results button[data-patient]').first().click();
    await page.locator('#patient-name').getByText('Ada Sintetica').waitFor();
    const [search, results, profile] = [await box(page.locator('#patient-search')), await box(page.locator('#patient-results')), await box(page.locator('#patient-profile'))];
    assert.ok(profile.top >= results.bottom, 'dettaglio sotto i risultati');
    assert.ok(Math.abs(profile.left - search.left) < 1 && Math.abs(profile.width - search.width) < 1, 'stessa larghezza della ricerca');
    assert.ok(profile.top < size.height, 'nome del paziente visibile dopo la scelta');
  }
  assert.deepEqual(errors, []);
});
