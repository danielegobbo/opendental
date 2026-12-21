import { today as studioToday } from './studio-zone.mjs';
import { t, translateMarkup } from './i18n.mjs';
import { can } from './access.mjs';

// Strumenti sui movimenti del conto: modifica dei campi non contabili con storico, rettifiche multiple
// e prestazione non eseguita (storno dell'addebito con rimborso di quanto pagato).
const fieldNames = { label: 'Descrizione', note: 'Motivazione', providerId: 'Operatore', method: 'Metodo', adjustmentType: 'Tipo di rettifica' };
const stamp = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' });

function element(tag, properties = {}, children = []) {
  const node = Object.assign(document.createElement(tag), properties);
  node.append(...children);
  return node;
}

function labelled(text, control) {
  return element('label', {}, [t(text), control]);
}

function select(options, value, empty) {
  const node = element('select');
  node.append(...(empty ? [new Option(t(empty), '')] : []), ...options.map(([id, name]) => new Option(name, id)));
  node.value = value ?? '';
  return node;
}

// Un movimento è in aumento se è una rettifica di tipo addebito.
export const isChargeAdjustment = entry => entry.subtype === 'adjustment' && entry.kind === 'debit';
// Addebiti ordinari ancora validi, a cui si collegano rettifiche, rimborsi e la prestazione non eseguita.
export const isOpenDebit = entry => entry.kind === 'debit' && !entry.subtype && !entry.reversesId && !entry.reversedBy;

export function mountEntryTools({ container, request, path, patient, names, formatAmount, parseAmount, entryLabel, onAccount }) {
  // Finestra di modifica: un solo dialog per il conto, riempito con i campi del movimento scelto.
  const dialog = element('dialog', { className: 'account-entry-dialog' });
  dialog.setAttribute('aria-labelledby', 'account-entry-dialog-title');
  container.append(dialog);

  function choices(map, onlyActive, current) {
    return Object.entries(map).filter(([id, item]) => !onlyActive || item.active || id === current).map(([id, item]) => [id, item.name]);
  }

  async function openEditor(entry) {
    const form = element('form', { method: 'dialog' });
    const fields = [];
    const add = (key, text, control) => {
      control.name = key;
      fields.push(key);
      form.append(labelled(text, control));
    };
    const editableLabel = !entry.procedureCode && !entry.subtype && !entry.householdPaymentId;
    if (editableLabel) add('label', 'Descrizione', element('input', { value: entry.label, maxLength: 120, required: true }));
    add('note', entry.subtype ? 'Motivazione' : 'Nota', element('input', { value: entry.note ?? '', maxLength: 300, required: Boolean(entry.subtype) }));
    add('providerId', 'Operatore', select(choices(names.providers, true, entry.providerId), entry.providerId, 'Non indicato'));
    if ((entry.kind === 'payment' && !entry.subtype) || entry.subtype === 'refund') {
      add('method', 'Metodo', select(choices(names.methods, true, entry.method), entry.method, 'Non indicato'));
    }
    if (entry.subtype === 'adjustment') {
      const direction = isChargeAdjustment(entry) ? 'charge' : 'credit';
      const types = Object.fromEntries(Object.entries(names.adjustmentTypes).filter(([, type]) => (type.direction ?? 'credit') === direction));
      add('adjustmentType', 'Tipo di rettifica', select(choices(types, true, entry.adjustmentType), entry.adjustmentType, 'Non indicato'));
    }
    const feedback = element('p', { className: 'feedback', hidden: true });
    feedback.setAttribute('role', 'status');
    const history = element('ol', { className: 'account-entry-history' });
    const save = element('button', { type: 'submit', className: 'primary', textContent: t('Salva modifiche') });
    const close = element('button', { type: 'button', textContent: t('Chiudi') });
    close.addEventListener('click', () => dialog.close());
    dialog.replaceChildren(
      element('h3', { id: 'account-entry-dialog-title', textContent: t('Modifica movimento') }),
      element('p', { className: 'account-meta', textContent: entryLabel(entry) + ' · ' + formatAmount(entry.amountCents) }),
      element('p', { className: 'muted', textContent: t('Importo, data e tipo non si modificano: per correggerli storna il movimento.') }),
      form,
      element('h4', { textContent: t('Modifiche precedenti') }),
      history,
    );
    form.append(element('div', { className: 'dialog-actions' }, [save, close]), feedback);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const body = { version: entry.version };
      for (const key of fields) {
        const value = form.elements[key].value;
        const previous = entry[key] ?? '';
        if (value.trim() !== previous) body[key] = key === 'label' || key === 'note' ? value : value || null;
      }
      if (Object.keys(body).length === 1) {
        dialog.close();
        return;
      }
      save.disabled = true;
      try {
        const { account } = await request(path(patient()) + '/entries/' + encodeURIComponent(entry.id), { method: 'PATCH', body });
        dialog.close();
        onAccount(account, t('Movimento modificato.'));
      } catch (error) {
        feedback.textContent = error.message;
        feedback.classList.add('error');
        feedback.hidden = false;
      } finally {
        save.disabled = false;
      }
    });
    dialog.showModal();
    try {
      const { revisions } = await request(path(patient()) + '/entries/' + encodeURIComponent(entry.id) + '/history');
      const describe = (field, value) => value === null || value === '' ? '—'
        : field === 'providerId' ? names.providers[value]?.name ?? value
          : field === 'method' ? names.methods[value]?.name ?? value
            : field === 'adjustmentType' ? names.adjustmentTypes[value]?.name ?? value : value;
      history.replaceChildren(...revisions.map(revision => element('li', {}, [
        element('strong', { textContent: stamp.format(new Date(revision.changedAt)) + ' · ' + revision.actor }),
        element('ul', {}, Object.entries(revision.changes).map(([field, [was, now]]) =>
          element('li', { textContent: t(field === 'note' && !entry.subtype ? 'Nota' : fieldNames[field] ?? field) + ': ' + describe(field, was) + ' → ' + describe(field, now) }))),
      ])));
      if (!revisions.length) history.replaceChildren(element('li', { className: 'muted', textContent: t('Nessuna modifica.') }));
    } catch {
      history.replaceChildren(element('li', { className: 'muted', textContent: t('Storico non disponibile.') }));
    }
  }

  // Prestazione non eseguita: richiede la motivazione e, se l'addebito era pagato, il metodo del rimborso.
  function notPerformedForm(entry, paidCents, actions, onDone) {
    const reason = element('input', { maxLength: 300, required: true, placeholder: t('Motivazione') });
    reason.setAttribute('aria-label', t('Motivazione'));
    const method = paidCents > 0 ? select(choices(names.methods, true), '', 'Metodo del rimborso') : null;
    if (method) {
      method.required = true;
      method.setAttribute('aria-label', t('Metodo del rimborso'));
    }
    const confirm = element('button', { type: 'button', textContent: paidCents > 0
      ? t('Storna e rimborsa {0}', formatAmount(paidCents)) : t('Conferma storno') });
    confirm.addEventListener('click', async () => {
      if (!reason.reportValidity() || (method && !method.reportValidity())) return;
      confirm.disabled = true;
      try {
        const { account } = await request(path(patient()) + '/entries/' + encodeURIComponent(entry.id) + '/not-performed',
          { method: 'POST', body: { note: reason.value, ...(method && { method: method.value }) } });
        onAccount(account, paidCents > 0 ? t('Addebito stornato e rimborso registrato.') : t('Addebito stornato.'));
      } catch (error) {
        confirm.disabled = false;
        onDone(error.message);
      }
    });
    actions.replaceChildren(...[reason, method, confirm].filter(Boolean));
    reason.focus();
  }

  // Rettifiche multiple: stessa direzione, tipo, data e motivazione; importo fisso o percentuale del residuo per addebito.
  const multiple = element('details', { className: 'account-ledger', hidden: !can('account:adjust') });
  multiple.innerHTML = translateMarkup(`
    <summary>Rettifiche multiple</summary>
    <form class="account-multiple">
      <ul class="account-invoiceable" role="list"></ul>
      <div class="account-form-grid">
        <label>Direzione<select name="direction">
          <option value="credit">Rettifica a credito</option>
          <option value="charge">Rettifica in aumento</option>
        </select></label>
        <label>Tipo di rettifica<select name="type"></select></label>
        <label>Calcolo<select name="mode">
          <option value="percent">Percentuale del residuo</option>
          <option value="fixed">Importo fisso per addebito</option>
        </select></label>
        <label>Valore<input name="value" inputmode="decimal" maxlength="18" required placeholder="10"></label>
        <label>Data<input name="date" type="date" required></label>
        <label>Descrizione<input name="label" maxlength="60" placeholder="Rettifica"></label>
        <label>Motivazione<input name="note" maxlength="300" required></label>
        <button type="submit">Registra rettifiche</button>
      </div>
      <p class="account-meta" aria-live="polite"></p>
      <p class="feedback" role="status" hidden></p>
    </form>`);
  container.append(multiple);
  const multipleForm = multiple.querySelector('form');
  const debitList = multiple.querySelector('ul');
  const [preview, multipleFeedback] = multipleForm.querySelectorAll('p');
  let openDebits = [];

  function syncTypes() {
    const direction = multipleForm.elements.direction.value;
    const types = Object.fromEntries(Object.entries(names.adjustmentTypes).filter(([, type]) => (type.direction ?? 'credit') === direction));
    const previous = multipleForm.elements.type.value;
    multipleForm.elements.type.replaceChildren(new Option(t('Non indicato'), ''), ...choices(types, true).map(([id, name]) => new Option(name, id)));
    if ([...multipleForm.elements.type.options].some(option => option.value === previous)) multipleForm.elements.type.value = previous;
  }

  // Importi per addebito: la percentuale si arrotonda al centesimo; a credito non supera il residuo.
  function items() {
    const { mode, value, direction } = multipleForm.elements;
    const chosen = openDebits.filter(debit => debitList.querySelector(`input[value="${debit.id}"]`)?.checked);
    let amount;
    if (mode.value === 'percent') {
      const match = /^(\d{1,3})(?:[,.](\d{1,2}))?$/.exec(value.value.trim());
      const basisPoints = match ? Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0')) : 0;
      if (!basisPoints || basisPoints > 10000) return null;
      amount = debit => Math.round(debit.openCents * basisPoints / 10000);
    } else {
      const cents = parseAmount(value.value);
      if (cents === null) return null;
      amount = () => cents;
    }
    return chosen.map(debit => ({ debitId: debit.id, amountCents: direction.value === 'credit' ? Math.min(amount(debit), debit.openCents) : amount(debit) }))
      .filter(item => item.amountCents > 0);
  }

  function syncPreview() {
    const list = items();
    preview.textContent = list?.length
      ? t('{0} rettifiche, totale {1}', list.length, formatAmount(list.reduce((total, item) => total + item.amountCents, 0))) : '';
  }

  multipleForm.addEventListener('input', syncPreview);
  multipleForm.elements.direction.addEventListener('change', syncTypes);
  multipleForm.addEventListener('submit', async event => {
    event.preventDefault();
    const list = items();
    const show = (message, error = false) => {
      multipleFeedback.textContent = message;
      multipleFeedback.classList.toggle('error', error);
      multipleFeedback.hidden = !message;
    };
    if (!list?.length) {
      show(t('Seleziona almeno un addebito e indica un valore valido.'), true);
      return;
    }
    const { direction, type, date, note, label } = multipleForm.elements;
    const button = multipleForm.querySelector('button');
    button.disabled = true;
    try {
      const { account } = await request(path(patient()) + '/adjustments', { method: 'POST', body: {
        items: list, direction: direction.value, date: date.value, note: note.value,
        ...(type.value && { adjustmentType: type.value }), ...(label.value.trim() && { label: label.value }) } });
      multipleForm.reset();
      onAccount(account, t('Rettifiche registrate.'));
    } catch (error) {
      show(error.message, true);
    } finally {
      button.disabled = false;
    }
  });

  return {
    openEditor,
    notPerformedForm,
    // Aggiorna l'elenco degli addebiti della sezione con i residui attuali.
    render(entries, residual) {
      openDebits = entries.filter(isOpenDebit).map(entry => ({ ...entry, openCents: residual(entry) }));
      const checked = new Set([...debitList.querySelectorAll('input:checked')].map(input => input.value));
      debitList.replaceChildren(...openDebits.map(debit => {
        const box = element('input', { type: 'checkbox', value: debit.id, checked: checked.has(debit.id) });
        return element('li', {}, [element('label', {}, [box, ' ' + entryLabel(debit) + ' · ' + t('residuo {0}', formatAmount(debit.openCents))])]);
      }));
      multiple.hidden = !can('account:adjust') || openDebits.length === 0;
      const date = multipleForm.elements.date;
      date.max = studioToday();
      if (!date.value) date.value = date.max;
      syncTypes();
      syncPreview();
    },
    reset() {
      multipleForm.reset();
      multipleFeedback.hidden = true;
      if (dialog.open) dialog.close();
    },
  };
}
