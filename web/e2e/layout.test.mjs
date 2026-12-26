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
