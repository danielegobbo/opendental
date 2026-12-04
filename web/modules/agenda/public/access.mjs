function element(tag, text, className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

function status(message) {
  const paragraph = element('p', message, 'access-status');
  paragraph.setAttribute('role', 'status');
  return paragraph;
}

function button(label) {
  const control = element('button', label, 'access-button');
  control.type = 'button';
  return control;
}

function displayFailure(container) {
  const retry = button('Riprova');
  retry.addEventListener('click', () => window.location.reload());
  container?.replaceChildren(status('Verifica dell’accesso non disponibile.'), retry);
}

function showAccount(container, user) {
  if (!container) return;
  const fullName = user.name || 'Utente autenticato';
  const displayName = element('span', fullName, 'access-name');
  const logout = button('Esci');
  const feedback = status('');
  feedback.hidden = true;
  container.replaceChildren(displayName, logout, feedback);

  logout.addEventListener('click', async () => {
    logout.disabled = true;
    feedback.hidden = true;
    try {
      const response = await fetch('/auth/logout', {
        method: 'POST',
        mode: 'same-origin',
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'manual',
      });
      if (!response.ok && response.type !== 'opaqueredirect' && response.status !== 401) {
        throw new Error('Logout non disponibile');
      }
      window.location.replace('/login');
    } catch {
      feedback.textContent = 'Uscita non riuscita. Riprova.';
      feedback.hidden = false;
      logout.disabled = false;
    }
  });
}

function isSession(value) {
  return (value?.mode === 'demo' || value?.mode === 'oidc') && typeof value.user?.name === 'string'
    && Array.isArray(value.user.roles) && value.user.roles.every(role => typeof role === 'string')
    && Array.isArray(value.permissions) && value.permissions.every(permission => typeof permission === 'string');
}

/** Return the current app session, or null until access has been established. */
export async function initializeAccess(container = document.querySelector('#app-access')) {
  container?.classList.add('app-access');
  container?.replaceChildren(status('Verifica dell’accesso…'));
  try {
    const response = await fetch('/api/session', {
      mode: 'same-origin',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    if (response.status === 401) {
      window.location.replace('/login');
      return null;
    }
    if (!response.ok) throw new Error('Sessione non disponibile');
    const session = await response.json();
    if (!isSession(session)) throw new Error('Sessione non valida');
    if (session.mode === 'oidc') showAccount(container, session.user);
    else container?.replaceChildren();
    return session;
  } catch {
    displayFailure(container);
    return null;
  }
}
