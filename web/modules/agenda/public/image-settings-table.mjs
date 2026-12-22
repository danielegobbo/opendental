import { t, translateMarkup } from './i18n.mjs';

const path = '/api/tables/image-settings';

/** Tabelle: luminosità, contrasto e negativo con cui nascono le nuove radiografie. */
export function mountImageSettings({ request, container, writable }) {
  container.innerHTML = translateMarkup(`
    <details class="price-tools" id="studio-image-settings">
      <summary>Regolazioni predefinite delle radiografie</summary>
      <p class="muted">Valgono per i nuovi file PNG e JPEG nella cartella Radiografie. I file DICOM usano la finestra indicata dal dispositivo.
        Ogni immagine si può poi regolare in Documenti e immagini.</p>
      <form class="agenda-views">
        <fieldset>
          <label>Luminosità (%) <input name="brightness" type="number" min="50" max="200" required></label>
          <label>Contrasto (%) <input name="contrast" type="number" min="50" max="200" required></label>
          <label><input name="invert" type="checkbox"> Negativo</label>
          <button type="submit">Salva</button>
        </fieldset>
      </form>
      <p class="feedback" role="status" hidden></p>
    </details>`);
  const section = container.querySelector('#studio-image-settings');
  const form = section.querySelector('form');
  const controls = form.querySelector('fieldset');
  const feedback = section.querySelector('[role="status"]');
  const fields = form.elements;
  let version = null;
  controls.disabled = true;

  async function run(options, message = '') {
    controls.disabled = true;
    feedback.classList.remove('error');
    try {
      const { settings } = await request(path, options);
      ({ version } = settings);
      fields.brightness.value = settings.brightness;
      fields.contrast.value = settings.contrast;
      fields.invert.checked = settings.invert;
      feedback.textContent = message;
    } catch (error) {
      feedback.textContent = error.message;
      feedback.classList.add('error');
    } finally {
      feedback.hidden = !feedback.textContent;
      controls.disabled = version === null || !writable;
    }
  }
  section.addEventListener('toggle', () => { if (section.open) run(); });
  form.addEventListener('submit', event => {
    event.preventDefault();
    run({ method: 'PUT', body: { version, brightness: fields.brightness.valueAsNumber, contrast: fields.contrast.valueAsNumber,
      invert: fields.invert.checked } }, t('Impostazioni salvate.'));
  });
}
