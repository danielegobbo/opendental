import { locale, t, translateMarkup } from './i18n.mjs';

// Gestione › Utenti e gruppi: account locali (o persone del provider OIDC), gruppi con i permessi per funzione
// e, con OIDC, corrispondenza tra gruppi del provider e gruppi dell'applicazione. Il server ripete ogni controllo.
const endpoint = '/api/tables/users';
const dates = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' });

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function action(label, accessibleLabel, handle) {
  const button = element('button', label);
  button.type = 'button';
  button.setAttribute('aria-label', accessibleLabel);
  button.addEventListener('click', handle);
  return button;
}

// Password provvisoria generata nel browser: il server non la restituisce mai.
export function provisionalPassword() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const values = crypto.getRandomValues(new Uint32Array(20));
  return [...values].map(value => alphabet[value % alphabet.length]).join('').replace(/(.{5})(?!$)/g, '$1-');
}

export function mountUsers({ request, container }) {
  const details = element('details', undefined, 'price-tools');
  details.id = 'access-users';
  details.innerHTML = translateMarkup(`
    <summary>Utenti e gruppi</summary>
    <p class="muted">Ogni persona riceve i permessi dei gruppi assegnati. Le modifiche valgono subito, anche per chi è già collegato. Nessuno può aumentare i propri permessi o disattivarsi: serve un altro amministratore.</p>
    <p class="feedback" data-feedback role="status" hidden></p>
    <section aria-labelledby="access-users-title">
      <h3 id="access-users-title">Utenti</h3>
      <div class="table-wrap"><table aria-labelledby="access-users-title">
        <thead><tr><th scope="col">Nome</th><th scope="col">Accesso</th><th scope="col">Gruppi</th><th scope="col">Stato</th><th scope="col">Ultimo accesso</th><th scope="col">Azioni</th></tr></thead>
        <tbody data-users></tbody>
      </table></div>
      <form data-user-form class="clinical-fields">
        <h4 data-user-title>Nuovo utente</h4>
        <label data-local>Nome utente <input name="username" maxlength="64" autocomplete="off" spellcheck="false" required></label>
        <label data-local>Nome visualizzato <input name="name" maxlength="120" required></label>
        <fieldset data-local data-groups><legend>Gruppi</legend></fieldset>
        <label>Operatore dell’agenda <select name="providerId"></select></label>
        <label data-password>Password provvisoria <input name="password" minlength="15" maxlength="256" autocomplete="new-password" spellcheck="false"></label>
        <button type="button" data-generate data-password>Genera password</button>
        <p class="muted" data-password>Comunica la password di persona: va cambiata al primo accesso e non verrà più mostrata.</p>
        <button type="submit" class="primary">Salva utente</button>
        <button type="button" data-new>Nuovo utente</button>
      </form>
    </section>
    <section aria-labelledby="access-groups-title">
      <h3 id="access-groups-title">Gruppi</h3>
      <ul data-groups-list class="recall-rules-list" role="list"></ul>
      <form data-group-form class="clinical-fields">
        <h4 data-group-title>Nuovo gruppo</h4>
        <label>Nome del gruppo <input name="name" maxlength="60" required></label>
        <div data-permissions class="access-permissions"></div>
        <button type="submit" class="primary">Salva gruppo</button>
        <button type="button" data-new-group>Nuovo gruppo</button>
      </form>
    </section>
    <section aria-labelledby="access-provider-title" data-provider hidden>
      <h3 id="access-provider-title">Gruppi del provider di accesso</h3>
      <p class="muted">Un gruppo del provider con lo stesso nome di un gruppo predefinito vale come quel gruppo. Qui puoi abbinarlo ad altri gruppi oppure a nessuno.</p>
      <ul data-mappings class="recall-rules-list" role="list"></ul>
      <form data-mapping-form class="clinical-fields">
        <label>Gruppo del provider <input name="name" maxlength="255" required></label>
        <fieldset data-mapping-groups><legend>Gruppi dell’applicazione</legend></fieldset>
        <button type="submit">Salva corrispondenza</button>
      </form>
    </section>`);
  container.append(details);
  const find = selector => details.querySelector(selector);
  const feedback = find('[data-feedback]');
  const userForm = find('[data-user-form]');
  const groupForm = find('[data-group-form]');
  const mappingForm = find('[data-mapping-form]');
  let view = null;
  let editingUser = null;
  let editingGroup = null;
  let busy = false;

  function show(message = '', error = false) {
    feedback.textContent = message;
    feedback.classList.toggle('error', error);
    feedback.hidden = !message;
  }

  const groupName = id => {
    const group = view.groups.find(item => item.id === id);
    return group ? (group.builtin ? t(group.name) : group.name) : id;
  };

  async function perform(operation, message) {
    if (busy) return false;
    busy = true;
    details.setAttribute('aria-busy', 'true');
    try {
      render(await operation());
      show(message);
      return true;
    } catch (error) {
      show(error.message, true);
      return false;
    } finally {
      busy = false;
      details.setAttribute('aria-busy', 'false');
    }
  }

  function checkboxes(fieldset, selected) {
    fieldset.querySelectorAll('label').forEach(label => label.remove());
    for (const group of view.groups) {
      const label = element('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.value = group.id;
      box.checked = selected.includes(group.id);
      label.append(box, ' ' + groupName(group.id));
      fieldset.append(label);
    }
  }
  const checked = fieldset => [...fieldset.querySelectorAll('input:checked')].map(box => box.value);

  function editUser(user = null) {
    editingUser = user;
    const local = view.mode === 'local';
    find('[data-user-title]').textContent = user ? t('Modifica {0}', user.name) : t('Nuovo utente');
    // Con OIDC le persone arrivano dal provider: si modificano soltanto stato e operatore.
    userForm.hidden = !view.managed || (!local && !user);
    for (const node of userForm.querySelectorAll('[data-local]')) node.hidden = !local;
    for (const node of userForm.querySelectorAll('[data-password]')) node.hidden = !local || Boolean(user);
    const { username, name, password, providerId } = userForm.elements;
    username.value = user?.username ?? '';
    username.disabled = Boolean(user) || !local;
    name.value = user?.name ?? '';
    name.disabled = !local;
    password.value = '';
    password.required = local && !user;
    providerId.replaceChildren(new Option(t('Nessun operatore'), ''), ...view.providers
      .filter(item => item.active || item.id === user?.providerId).map(item => new Option(item.name, item.id)));
    providerId.value = user?.providerId ?? '';
    checkboxes(find('[data-groups]'), user?.groups ?? []);
  }

  function editGroup(group = null) {
    editingGroup = group;
    find('[data-group-title]').textContent = group ? t('Modifica gruppo {0}', groupName(group.id)) : t('Nuovo gruppo');
    groupForm.elements.name.value = group ? groupName(group.id) : '';
    groupForm.elements.name.disabled = Boolean(group?.builtin);
    find('[data-permissions]').replaceChildren(...view.catalog.map(module => {
      const fieldset = element('fieldset');
      fieldset.append(element('legend', t(module.label)));
      for (const permission of module.permissions) {
        const label = element('label');
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.value = permission.id;
        input.checked = Boolean(group?.permissions.includes(permission.id));
        label.append(input, ' ' + t(permission.label));
        fieldset.append(label);
        if (view.limitedPermissions.includes(permission.id)) {
          const days = element('label', t('Fino a giorni fa (vuoto = senza limite)') + ' ');
          const field = document.createElement('input');
          field.type = 'number';
          field.min = '1';
          field.max = '3650';
          field.dataset.limit = permission.id;
          field.value = group?.limits[permission.id] ?? '';
          days.append(field);
          fieldset.append(days);
        }
      }
      return fieldset;
    }));
  }

  function userRow(user) {
    const row = document.createElement('tr');
    const state = [user.active ? t('Attivo') : t('Disattivato'), user.mustChangePassword && t('Password provvisoria'),
      user.totp && t('Verifica in due passaggi'), user.sessions && t('{0} sessioni aperte', user.sessions)].filter(Boolean).join(' · ');
    const login = view.mode === 'local' ? user.username : (user.providerGroups ?? []).join(', ') || '—';
    for (const value of [user.name + (user.self ? ' (' + t('tu') + ')' : ''), login, user.groups.map(groupName).join(', ') || '—', state,
      user.lastLoginAt ? dates.format(new Date(user.lastLoginAt)) : '—']) row.append(element('td', value));
    const controls = element('td');
    controls.append(action(t('Modifica'), t('Modifica utente {0}', user.name), () => { editUser(user); userForm.elements.providerId.focus(); }));
    if (!user.self) {
      controls.append(action(t(user.active ? 'Disattiva' : 'Riattiva'), t(user.active ? 'Disattiva utente {0}' : 'Riattiva utente {0}', user.name),
        () => perform(() => request(endpoint + '/' + user.id, { method: 'PATCH', body: {
          version: user.version, name: user.name, groups: user.groups, providerId: user.providerId, active: !user.active,
        } }), t('Utente aggiornato.'))));
      if (view.mode === 'local') {
        controls.append(action(t('Reimposta password'), t('Reimposta password di {0}', user.name), () => {
          const password = provisionalPassword();
          if (!window.confirm(t('Nuova password provvisoria per {0}: {1}. Annotala ora: non verrà più mostrata. Confermi?', user.name, password))) return;
          perform(() => request(endpoint + '/' + user.id + '/password', { method: 'POST', body: { version: user.version, password } }),
            t('Password reimpostata: le sessioni di {0} sono state chiuse.', user.name));
        }));
        if (user.totp) controls.append(action(t('Azzera verifica'), t('Azzera la verifica in due passaggi di {0}', user.name), () => {
          if (window.confirm(t('Azzerare la verifica in due passaggi di {0}?', user.name))) {
            perform(() => request(endpoint + '/' + user.id + '/totp-reset', { method: 'POST', body: { version: user.version } }), t('Verifica azzerata.'));
          }
        }));
      }
      if (user.sessions) controls.append(action(t('Chiudi sessioni'), t('Chiudi le sessioni di {0}', user.name),
        () => perform(() => request(endpoint + '/' + user.id + '/sessions', { method: 'POST', body: {} }), t('Sessioni chiuse.'))));
    }
    row.append(controls);
    return row;
  }

  function render(next) {
    view = next;
    find('[data-users]').replaceChildren(...view.users.map(userRow));
    find('[data-groups-list]').replaceChildren(...view.groups.map(group => {
      const item = element('li');
      const users = view.users.filter(user => user.groups.includes(group.id)).length;
      item.append(element('span', [groupName(group.id), group.builtin && t('Predefinito'), group.customized && t('Modificato'),
        t('{0} permessi', group.permissions.length), t('{0} utenti', users)].filter(Boolean).join(' · ')),
      action(t('Modifica'), t('Modifica gruppo {0}', groupName(group.id)), () => { editGroup(group); groupForm.querySelector('input[type="checkbox"]').focus(); }));
      if (group.customized) item.append(action(t('Ripristina'), t('Ripristina i permessi predefiniti di {0}', groupName(group.id)),
        () => perform(() => request('/api/tables/groups/' + group.id + '/restore', { method: 'POST', body: { version: group.version } }), t('Gruppo ripristinato.'))));
      if (!group.builtin) item.append(action(t('Elimina'), t('Elimina gruppo {0}', group.name), () => {
        if (window.confirm(t('Eliminare il gruppo «{0}»?', group.name))) {
          perform(() => request('/api/tables/groups/' + group.id, { method: 'DELETE', body: { version: group.version } }), t('Gruppo eliminato.'));
        }
      }));
      return item;
    }));
    find('[data-provider]').hidden = view.mode !== 'oidc';
    if (view.mode === 'oidc') {
      find('[data-mappings]').replaceChildren(...view.providerGroups.map(mapping => {
        const item = element('li');
        item.append(element('span', mapping.name + ' → ' + (mapping.groups.map(groupName).join(', ') || t('nessun accesso'))),
          action(t('Modifica'), t('Modifica corrispondenza {0}', mapping.name), () => {
            mappingForm.elements.name.value = mapping.name;
            checkboxes(find('[data-mapping-groups]'), mapping.groups);
          }),
          action(t('Elimina'), t('Elimina corrispondenza {0}', mapping.name), () => perform(() => request('/api/tables/provider-groups',
            { method: 'PUT', body: { name: mapping.name, groups: null, version: mapping.version } }), t('Corrispondenza eliminata.'))));
        return item;
      }));
      checkboxes(find('[data-mapping-groups]'), []);
    }
    editUser();
    editGroup();
  }

  details.addEventListener('toggle', () => { if (details.open && !busy) perform(() => request(endpoint)); });
  find('[data-new]').addEventListener('click', () => { editUser(); userForm.elements.username.focus(); });
  find('[data-new-group]').addEventListener('click', () => { editGroup(); groupForm.elements.name.focus(); });
  find('[data-generate]').addEventListener('click', () => {
    userForm.elements.password.value = provisionalPassword();
    userForm.elements.password.select();
  });
  userForm.addEventListener('submit', event => {
    event.preventDefault();
    const { username, name, password, providerId } = userForm.elements;
    const groups = checked(find('[data-groups]'));
    const user = editingUser;
    perform(() => user
      ? request(endpoint + '/' + user.id, { method: 'PATCH', body: { version: user.version, name: name.value,
        groups: view.mode === 'local' ? groups : user.groups, providerId: providerId.value || null, active: user.active } })
      : request(endpoint, { method: 'POST', body: { username: username.value, name: name.value, groups, providerId: providerId.value || null, password: password.value } }),
    user ? t('Utente aggiornato.') : t('Utente creato. Comunica la password provvisoria di persona.'));
  });
  groupForm.addEventListener('submit', event => {
    event.preventDefault();
    const box = find('[data-permissions]');
    const permissions = [...box.querySelectorAll('input[type="checkbox"]:checked')].map(input => input.value);
    const limits = Object.fromEntries([...box.querySelectorAll('[data-limit]')].map(field => [field.dataset.limit, field.value ? Number(field.value) : null]));
    const group = editingGroup;
    const body = { name: groupForm.elements.name.value, permissions, limits };
    perform(() => group ? request('/api/tables/groups/' + group.id, { method: 'PATCH', body: { ...body, version: group.version } })
      : request('/api/tables/groups', { method: 'POST', body }), t('Gruppo salvato.'));
  });
  mappingForm.addEventListener('submit', event => {
    event.preventDefault();
    const name = mappingForm.elements.name.value.trim();
    const current = view.providerGroups.find(item => item.name === name);
    perform(() => request('/api/tables/provider-groups', { method: 'PUT', body: {
      name, groups: checked(find('[data-mapping-groups]')), version: current?.version ?? null } }), t('Corrispondenza salvata.'));
  });
  return { open: () => { details.open = true; } };
}
