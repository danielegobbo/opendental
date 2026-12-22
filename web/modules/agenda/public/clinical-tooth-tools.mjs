import { locale, t, translateMarkup } from './i18n.mjs';
import { today } from './studio-zone.mjs';
import { chartSize, drawCanvas, odontogramScene, renderSvg } from './odontogram-chart.mjs';

const movements = { shiftM: ['Verso mesiale (mm)', 20], shiftO: ['Verso occlusale (mm)', 20], shiftB: ['Verso vestibolare (mm)', 20],
  rotate: ['Rotazione (°)', 180], tipM: ['Inclinazione mesiale (°)', 90], tipB: ['Inclinazione vestibolare (°)', 90] };
const modes = { pointer: 'Seleziona denti', pen: 'Penna', text: 'Testo', recolor: 'Cambia colore', eraser: 'Gomma' };
const dayFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
const day = value => dayFormat.format(new Date(value + 'T00:00:00Z'));

function create(tag, text) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  return element;
}

/**
 * Strumenti dell'odontogramma: vista a una data, dentizione, denti nascosti, movimenti, disegno e immagine.
 * `svg` è il grafico della Cartella; `state()` dà i dati mostrati e `send` salva una modifica della scheda.
 */
export function mountToothTools({ container, dateContainer, svg, canWrite, canSaveImage, state, send, saveImage, onDate }) {
  dateContainer.innerHTML = translateMarkup(`
    <label>Odontogramma alla data <input name="date" type="date"></label>
    <input name="slider" type="range" min="0" step="1" aria-label="Scorri le date delle prestazioni">
    <button type="button" data-now>Torna a oggi</button>
    <button type="button" data-enlarge>Ingrandisci</button>
    <span class="clinical-meta" data-date aria-live="polite"></span>`);
  container.innerHTML = translateMarkup(`
    <summary>Dentizione, movimenti e disegno</summary>
    <fieldset><legend>Dentizione</legend>
      <button type="button" data-teeth="primary">Segna decidui</button>
      <button type="button" data-teeth="permanent">Segna permanenti</button>
      <button type="button" data-preset="mixed">Tutta la bocca: mista</button>
      <button type="button" data-preset="primary">Tutta la bocca: decidua</button>
      <button type="button" data-preset="permanent">Tutta la bocca: permanente</button>
    </fieldset>
    <fieldset><legend>Denti nascosti</legend>
      <button type="button" data-teeth="hide">Nascondi i denti scelti</button>
      <span data-hidden></span>
    </fieldset>
    <form><fieldset><legend>Movimenti dei denti scelti</legend>
      ${Object.entries(movements).map(([name, [label, limit]]) =>
        `<label><span>${label}</span><input name="${name}" type="number" min="${-limit}" max="${limit}" step="0.5"></label>`).join('')}
      <button type="submit">Applica movimenti</button>
      <button type="button" data-teeth="reset">Azzera movimenti</button>
    </fieldset></form>
    <fieldset><legend>Disegno</legend>
      ${Object.entries(modes).map(([value, label]) => `<label><input type="radio" name="mode" value="${value}"${value === 'pointer' ? ' checked' : ''}> <span>${label}</span></label>`).join('')}
      <label><span>Colore del segno</span><input name="color" type="color" value="#c4362c"></label>
      <label><span>Testo da inserire</span><input name="text" maxlength="60"></label>
    </fieldset>
    <p class="feedback" role="status" hidden></p>`);
  container.hidden = !canWrite;
  const find = selector => container.querySelector(selector);
  const feedback = find('.feedback');
  const form = find('form');
  const dateInput = dateContainer.querySelector('[name="date"]');
  const slider = dateContainer.querySelector('[name="slider"]');
  const dateLabel = dateContainer.querySelector('[data-date]');
  let dates = [];
  let stroke = null;
  let disabled = true;

  function notice(text = '', error = false) {
    feedback.textContent = text;
    feedback.classList.toggle('error', error);
    feedback.hidden = !text;
  }
  const mode = () => canWrite && !disabled ? find('[name="mode"]:checked').value : 'pointer';
  const color = () => find('[name="color"]').value;

  function layout(body, message, accept) {
    send({ form: container, suffix: '/layout', method: 'PUT', body, message, accept });
  }
  function chosen() {
    const teeth = [...state().selection].sort();
    if (!teeth.length) notice(t('Seleziona prima uno o più denti.'), true);
    return teeth;
  }

  container.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button || disabled) return;
    const { teeth: action, preset, show } = button.dataset;
    if (preset) {
      if (window.confirm(t('Cambiare la dentizione di tutta la bocca?'))) layout({ preset }, t('Dentizione aggiornata.'));
    } else if (show) layout({ teeth: [show], changes: { hidden: false } }, t('Dente {0} di nuovo visibile.', show));
    else if (action) {
      const teeth = chosen();
      if (!teeth.length) return;
      const changes = { primary: { primary: true }, permanent: { primary: false }, hide: { hidden: true },
        reset: Object.fromEntries(Object.keys(movements).map(name => [name, 0])) }[action];
      layout({ teeth, changes }, t({ hide: 'Denti nascosti.', reset: 'Movimenti azzerati.' }[action] ?? 'Dentizione aggiornata.'));
    }
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (disabled) return;
    const teeth = chosen();
    if (!teeth.length) return;
    // I campi vuoti non cambiano: con più denti si applica solo ciò che è scritto.
    const changes = Object.fromEntries(Object.keys(movements).filter(name => form.elements[name].value !== '')
      .map(name => [name, Number(form.elements[name].value)]));
    if (!Object.keys(changes).length) notice(t('Scrivi almeno un movimento.'), true);
    // Dopo il salvataggio i campi si svuotano, per non applicare gli stessi valori al dente successivo.
    else layout({ teeth, changes }, t('Movimenti registrati.'), () => form.reset());
  });

  // Disegno nelle coordinate del grafico, qualunque sia la sua larghezza sullo schermo.
  function position(event) {
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(svg.getScreenCTM().inverse());
    const within = (value, limit) => Math.round(Math.min(Math.max(value, 0), limit) * 10) / 10;
    return [within(point.x, chartSize.width), within(point.y, chartSize.height)];
  }
  function endStroke(save) {
    if (!stroke) return;
    const { points, line } = stroke;
    stroke = null;
    line.remove();
    if (!save || points.length < 2) return;
    const step = Math.ceil(points.length / 400);
    const kept = points.filter((_, index) => index % step === 0 || index === points.length - 1);
    send({ form: container, suffix: '/marks', body: { kind: 'line', color: color(), points: kept }, message: t('Segno aggiunto.') });
  }
  svg.addEventListener('pointerdown', event => {
    if (mode() !== 'pen' || event.button !== 0) return;
    event.preventDefault();
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
    for (const [name, value] of [['fill', 'none'], ['stroke', color()], ['stroke-width', '2.5'], ['stroke-linecap', 'round']]) line.setAttribute(name, value);
    svg.append(line);
    stroke = { points: [position(event)], line };
    svg.setPointerCapture(event.pointerId);
  });
  svg.addEventListener('pointermove', event => {
    if (!stroke) return;
    const next = position(event);
    const last = stroke.points.at(-1);
    if (Math.hypot(next[0] - last[0], next[1] - last[1]) < 2) return;
    stroke.points.push(next);
    stroke.line.setAttribute('points', stroke.points.map(point => point.join(',')).join(' '));
  });
  svg.addEventListener('pointerup', () => endStroke(true));
  svg.addEventListener('pointercancel', () => endStroke(false));
  svg.addEventListener('click', event => {
    const current = mode();
    if (current === 'text') {
      const text = find('[name="text"]').value.trim();
      if (!text) return notice(t('Scrivi il testo, poi tocca il punto in cui inserirlo.'), true);
      const [x, y] = position(event);
      send({ form: container, suffix: '/marks', body: { kind: 'text', color: color(), text, x, y }, message: t('Segno aggiunto.') });
    } else if (current === 'eraser' || current === 'recolor') {
      const id = event.target.closest('[data-mark]')?.dataset.mark;
      if (!id) return;
      const erase = current === 'eraser';
      send({ form: container, suffix: '/marks/' + id, method: erase ? 'DELETE' : 'PATCH', body: erase ? undefined : { color: color() },
        message: erase ? t('Segno cancellato.') : t('Colore aggiornato.') });
    }
  });
  container.addEventListener('change', event => {
    if (event.target.name === 'mode') svg.dataset.mode = mode();
  });

  // Date delle prestazioni, più oggi: il cursore le scorre e il campo accetta qualsiasi giorno passato.
  function goTo(date) {
    onDate(!date || date >= today() ? null : date);
  }
  slider.addEventListener('change', () => goTo(dates[Number(slider.value)]));
  slider.addEventListener('input', () => { dateLabel.textContent = day(dates[Number(slider.value)]); });
  dateInput.addEventListener('change', () => dateInput.reportValidity() && goTo(dateInput.value));
  dateContainer.querySelector('[data-now]').addEventListener('click', () => goTo(null));

  function title() {
    const { patientName, asOf } = state();
    return [patientName, t('Odontogramma'), day(asOf ?? today())].filter(Boolean).join(' · ');
  }
  dateContainer.querySelector('[data-enlarge]').addEventListener('click', () => {
    const scene = odontogramScene(state().scene);
    const heading = title();
    const date = state().asOf ?? today();
    const dialog = create('dialog');
    dialog.className = 'clinical-chart-large';
    dialog.setAttribute('aria-label', t('Odontogramma ingrandito'));
    const large = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    large.setAttribute('role', 'img');
    large.setAttribute('aria-label', heading);
    renderSvg(large, scene);
    const status = create('p');
    status.className = 'feedback';
    status.setAttribute('role', 'status');
    status.hidden = true;
    const actions = create('div');
    actions.className = 'dialog-actions';
    const close = create('button', t('Chiudi'));
    close.type = 'button';
    close.addEventListener('click', () => dialog.close());
    actions.append(close);
    if (canSaveImage) {
      const save = create('button', t('Salva nei Documenti'));
      save.type = 'button';
      save.className = 'primary';
      save.addEventListener('click', async () => {
        save.disabled = true;
        const canvas = drawCanvas(create('canvas'), scene, { title: heading });
        try {
          await saveImage({ name: `Odontogramma ${date}.png`, category: 'image', mimeType: 'image/png', description: heading, acquiredOn: date,
            contentBase64: canvas.toDataURL('image/png').split(',')[1] });
          status.textContent = t('Immagine salvata nei Documenti del paziente.');
          status.classList.remove('error');
        } catch (error) {
          status.textContent = error.message;
          status.classList.add('error');
          save.disabled = false;
        }
        status.hidden = false;
      });
      actions.append(save);
    }
    dialog.append(create('h2', heading), large, status, actions);
    dialog.addEventListener('close', () => dialog.remove());
    document.body.append(dialog);
    dialog.showModal();
  });

  return {
    refresh({ enabled, workDates, hidden }) {
      const { asOf } = state();
      disabled = !enabled || Boolean(asOf);
      dates = [...new Set([...workDates.filter(date => date < today()), ...(asOf ? [asOf] : []), today()])].sort();
      slider.max = String(dates.length - 1);
      slider.value = String(dates.indexOf(asOf ?? today()));
      slider.disabled = dates.length < 2;
      dateInput.max = today();
      dateInput.value = asOf ?? today();
      dateContainer.querySelector('[data-now]').hidden = !asOf;
      dateLabel.textContent = asOf ? t('Com’era registrato il {0}: sola consultazione.', day(asOf)) : '';
      for (const control of container.querySelectorAll('button, input')) control.disabled = disabled;
      find('[data-hidden]').replaceChildren(...hidden.map(tooth => {
        const button = create('button', t('Mostra {0}', tooth));
        button.type = 'button';
        button.dataset.show = tooth;
        button.disabled = disabled;
        return button;
      }));
      svg.dataset.mode = mode();
    },
    selecting: () => mode() === 'pointer',
    reset() {
      form.reset();
      find('[name="mode"][value="pointer"]').checked = true;
      find('[name="text"]').value = '';
      notice();
    },
  };
}
