import { can } from './access.mjs';
import { t, translateMarkup } from './i18n.mjs';
import { openForm } from './inventory-form.mjs';
import { button, element, table } from './list-tools.mjs';

const path = '/api/tables/mail';

/** Gestione › Posta: indirizzi dello studio, firme e modelli (Email Addresses, Autographs e Templates del desktop). */
export function mountMailSettings({ request, container }) {
  const canWrite = can('tables:write');
  const details = element('details', undefined, 'price-tools');
  details.id = 'mail-settings';
  details.innerHTML = translateMarkup(`
    <summary>Posta: indirizzi, firme e modelli</summary>
    <div class="billing-tools">
      <p class="muted">Il mittente principale è l’e-mail dei Dati dello studio. Il servizio di invio deve accettare anche gli altri indirizzi.</p>
      <p class="feedback" role="status" data-status></p>
      <h3>Altri indirizzi</h3><div data-addresses></div><div class="account-operation-actions"><button type="button" data-new-address>Nuovo indirizzo</button></div>
      <h3>Firme</h3><p class="muted">Una firma legata a un indirizzo si propone quando scrivi da quell’indirizzo.</p><div data-signatures></div>
      <div class="account-operation-actions"><button type="button" data-new-signature>Nuova firma</button></div>
      <h3>Modelli di e-mail</h3><p class="muted">Nel modello puoi usare {nome}, {cognome} e {studio}.</p><div data-templates></div>
      <div class="account-operation-actions"><button type="button" data-new-template>Nuovo modello</button></div>
      <div data-editor></div>
    </div>`);
  container.append(details);
  const $ = selector => details.querySelector(selector);
  let data;

  const kinds = {
    address: { part: 'addresses', title: 'Indirizzo dello studio', remove: 'Eliminare l’indirizzo {0}?', label: item => item.address,
      fields: () => [{ name: 'address', label: t('Indirizzo e-mail'), type: 'email', maximum: 254, required: true }, { name: 'name', label: t('Nome del mittente'), maximum: 120 }] },
    signature: { part: 'texts', title: 'Firma', remove: 'Eliminare la firma {0}?', label: item => item.name,
      fields: () => [{ name: 'name', label: t('Nome'), maximum: 80, required: true },
        { name: 'address', label: t('Indirizzo'), type: 'select', options: [['', t('Tutti gli indirizzi')], ...[data.studioAddress, ...data.addresses.map(({ address }) => address)].filter(Boolean).map(address => [address, address])] },
        { name: 'body', label: t('Testo della firma'), type: 'textarea', maximum: 5000, required: true, wide: true }] },
    template: { part: 'texts', title: 'Modello di e-mail', remove: 'Eliminare il modello {0}?', label: item => item.name,
      fields: () => [{ name: 'name', label: t('Nome'), maximum: 80, required: true }, { name: 'subject', label: t('Oggetto'), maximum: 200 },
        { name: 'body', label: t('Testo del modello'), type: 'textarea', maximum: 5000, required: true, wide: true }] },
  };
  function edit(kind, item) {
    const { part, title, remove, label, fields } = kinds[kind];
    const send = async (suffix, options) => { data = await request(`${path}/${part}${suffix}`, options); render(); };
    openForm($('[data-editor]'), { title: t(title), fields: fields(), values: item,
      ...(canWrite && { onSave: values => send(item ? '/' + item.id : '', { method: item ? 'PATCH' : 'POST', body: { ...values, ...(kind !== 'address' && { kind }), ...(item && { version: item.version }) } }) }),
      ...(canWrite && item && { deleteText: t(remove, label(item)), onDelete: () => send('/' + item.id + '?version=' + item.version, { method: 'DELETE' }) }) });
  }
  function show(target, kind, items, headings, cells) {
    $(target).replaceChildren(items.length ? table([...headings.map(label => t(label)), ''], items.map(item => {
      const row = element('tr');
      const actions = element('td', undefined, 'billing-actions');
      actions.append(button(t('Apri'), () => edit(kind, item), t('Apri: {0}', kinds[kind].label(item))));
      row.append(...cells(item).map(text => element('td', text)), actions);
      return row;
    })) : element('p', t('Nessuna voce.'), 'muted'));
  }
  function render() {
    show('[data-addresses]', 'address', data.addresses, ['Indirizzo', 'Nome del mittente'], item => [item.address, item.name]);
    show('[data-signatures]', 'signature', data.texts.filter(item => item.kind === 'signature'), ['Nome', 'Indirizzo'], item => [item.name, item.address || t('Tutti gli indirizzi')]);
    show('[data-templates]', 'template', data.texts.filter(item => item.kind === 'template'), ['Nome', 'Oggetto'], item => [item.name, item.subject]);
  }
  for (const kind of Object.keys(kinds)) {
    $(`[data-new-${kind}]`).hidden = !canWrite;
    $(`[data-new-${kind}]`).addEventListener('click', () => edit(kind));
  }
  details.addEventListener('toggle', async () => {
    if (!details.open) return;
    try {
      data = await request(path);
      render();
      $('[data-status]').textContent = '';
    } catch (error) {
      $('[data-status]').textContent = error.message;
      $('[data-status]').classList.add('error');
    }
  });
}
