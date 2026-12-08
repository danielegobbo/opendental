import { t } from './i18n.mjs';

// Avviso di scadenza per inattività. Un'interazione (tasto, clic, tocco) rinnova la sessione sul server
// al massimo una volta al minuto, così un testo lungo in compilazione non fa scadere la sessione.
let lastContact = Date.now();

export function noteContact() {
  lastContact = Date.now();
}

export function watchSession(info, { ping = () => fetch('/api/session', { credentials: 'same-origin' }), now = Date.now } = {}) {
  if (!info?.idleTimeoutSeconds) return null;
  const idle = info.idleTimeoutSeconds * 1000;
  const absoluteDeadline = now() + Date.parse(info.expiresAt) - Date.parse(info.idleExpiresAt) + idle;
  let lastInput = 0;
  let pinging = false;

  const warning = document.createElement('div');
  warning.className = 'session-idle-warning';
  warning.setAttribute('role', 'alert');
  warning.hidden = true;
  const message = document.createElement('span');
  const stay = document.createElement('button');
  stay.type = 'button';
  stay.textContent = t('Resta connesso');
  warning.append(message, stay);
  document.body.append(warning);

  async function refresh() {
    if (pinging) return;
    pinging = true;
    try {
      const response = await ping();
      if (response.status === 401) expire('idle');
      else if (response.ok) noteContact();
    } catch {
      // La rete non è disponibile: il controllo successivo riprova.
    } finally {
      pinging = false;
    }
  }

  function expire(reason) {
    window.location.replace('/login?expired=' + reason);
  }

  for (const type of ['keydown', 'pointerdown', 'touchstart']) {
    document.addEventListener(type, () => { lastInput = now(); }, { capture: true, passive: true });
  }
  stay.addEventListener('click', refresh);

  function check() {
    const current = now();
    if (current >= absoluteDeadline) return expire('limit');
    if (lastInput > lastContact && current - lastContact >= 60_000) refresh();
    const remaining = Math.min(lastContact + idle, absoluteDeadline) - current;
    if (remaining <= 0) return expire('idle');
    warning.hidden = remaining > 120_000;
    if (!warning.hidden) {
      const seconds = Math.ceil(remaining / 1000);
      message.textContent = current + remaining >= absoluteDeadline
        ? t('La sessione raggiunge la durata massima tra {0} s: salva il lavoro.', seconds)
        : t('La sessione scade per inattività tra {0} s.', seconds);
      stay.hidden = current + remaining >= absoluteDeadline;
    }
  }
  const timer = setInterval(check, 5000);
  return { check, stop: () => clearInterval(timer) };
}
