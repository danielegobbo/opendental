import { t, translateMarkup } from './i18n.mjs';

/** Posizioni di una finestra, come nella barra «Windows» del desktop, in frazioni dell'area utile dello schermo. */
export const windowPlaces = {
  'half-left': ['Metà sinistra', 0, 0, 1 / 2, 1], 'half-right': ['Metà destra', 1 / 2, 0, 1 / 2, 1],
  'top-left': ['Quarto in alto a sinistra', 0, 0, 1 / 2, 1 / 2], 'top-right': ['Quarto in alto a destra', 1 / 2, 0, 1 / 2, 1 / 2],
  'bottom-left': ['Quarto in basso a sinistra', 0, 1 / 2, 1 / 2, 1 / 2], 'bottom-right': ['Quarto in basso a destra', 1 / 2, 1 / 2, 1 / 2, 1 / 2],
  full: ['Schermo intero', 0, 0, 1, 1],
};

export function placeRect(name, { left, top, width, height }) {
  const [, x, y, wide, high] = windowPlaces[name];
  return { left: Math.round(left + x * width), top: Math.round(top + y * height), width: Math.round(wide * width), height: Math.round(high * height) };
}

/** Affianca un numero qualsiasi di finestre in righe e colonne quasi quadrate. */
export function tileRects(count, { left, top, width, height }) {
  const columns = Math.ceil(Math.sqrt(count));
  const rows = Math.ceil(count / columns);
  return Array.from({ length: count }, (_, index) => ({
    left: Math.round(left + index % columns * width / columns), top: Math.round(top + Math.floor(index / columns) * height / rows),
    width: Math.round(width / columns), height: Math.round(height / rows),
  }));
}

export const screenArea = screen => ({ left: screen.availLeft ?? 0, top: screen.availTop ?? 0, width: screen.availWidth, height: screen.availHeight });

export function moveWindow(target, { left, top, width, height }) {
  target.moveTo(left, top);
  target.resizeTo(width, height);
}

/** Immagini e montaggi aperti in finestre del browser separate. Si chiudono quando cambia il paziente o si lascia la pagina. */
export function createImageWindows({ bar }) {
  const open = new Map();
  bar.innerHTML = translateMarkup(`
    <span data-count></span>
    <button type="button" data-show>Mostra tutte affiancate</button>
    <button type="button" data-close>Chiudi tutte</button>`);
  let timer;

  function refresh() {
    for (const [key, target] of open) if (target.closed) open.delete(key);
    bar.hidden = !open.size;
    bar.querySelector('[data-count]').textContent = t('Finestre aperte: {0}', open.size);
    if (!open.size) {
      clearInterval(timer);
      timer = undefined;
    }
  }
  function showAll() {
    refresh();
    const rects = tileRects(open.size, screenArea(window.screen));
    for (const [index, target] of [...open.values()].entries()) {
      moveWindow(target, rects[index]);
      target.focus();
    }
  }
  function close(except) {
    for (const target of open.values()) if (target !== except) target.close();
    setTimeout(refresh, 100);
  }
  bar.querySelector('[data-show]').addEventListener('click', showAll);
  bar.querySelector('[data-close]').addEventListener('click', () => close());
  window.addEventListener('message', event => {
    if (event.origin !== window.location.origin || ![...open.values()].includes(event.source)) return;
    if (event.data === 'image-windows:close-others') close(event.source);
    if (event.data === 'image-windows:show-all') showAll();
  });
  window.addEventListener('pagehide', () => close());
  bar.hidden = true;

  return {
    /** kind: 'document' o 'mount'. Restituisce false se il browser ha bloccato la finestra. */
    open(patientId, kind, id) {
      refresh();
      const known = open.get(id);
      if (known) {
        known.focus();
        return true;
      }
      const { left, top, width, height } = screenArea(window.screen);
      const step = open.size % 6 * 36;
      const features = ['popup', 'width=' + Math.min(900, width), 'height=' + Math.min(720, height), 'left=' + (left + 60 + step), 'top=' + (top + 40 + step)];
      const target = window.open('/image-window?' + new URLSearchParams({ patient: patientId, [kind]: id }), '', features.join(','));
      if (!target) return false;
      open.set(id, target);
      timer ??= setInterval(refresh, 1000);
      refresh();
      return true;
    },
    close: () => close(),
  };
}
