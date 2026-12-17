import { t } from './i18n.mjs';

const endpoint = '/api/agenda/views';

export function mountSavedViews(container, { request, readView, applyView, onChange }) {
  const form = container.querySelector('form');
  const list = container.querySelector('select');
  const apply = container.querySelector('[data-apply]');
  const remove = container.querySelector('[data-remove]');
  const feedback = container.querySelector('[role="status"]');
  let views = [];
  let busy = false;

  function updateButtons() {
    apply.disabled = busy || !list.value;
    remove.disabled = busy || !list.value;
    form.querySelector('button').disabled = busy;
  }

  async function load(selected) {
    ({ views } = await request(endpoint));
    list.replaceChildren(new Option(t('Seleziona vista'), ''), ...views.map(view => new Option(view.name, view.id)));
    if (views.some(view => view.id === selected)) list.value = selected;
  }

  async function perform(task) {
    if (busy) return;
    busy = true;
    updateButtons();
    feedback.textContent = '';
    feedback.hidden = true;
    try { await task(); } catch (error) {
      feedback.textContent = error.message;
      feedback.hidden = false;
    } finally {
      busy = false;
      updateButtons();
    }
  }

  container.addEventListener('toggle', () => { if (container.open) perform(() => load(list.value)); });
  list.addEventListener('change', updateButtons);
  apply.addEventListener('click', () => {
    const view = views.find(view => view.id === list.value);
    if (view) applyView(view);
  });
  remove.addEventListener('click', () => perform(async () => {
    await request(endpoint + '/' + list.value, { method: 'DELETE' });
    await load();
    await onChange();
  }));
  form.addEventListener('submit', event => {
    event.preventDefault();
    perform(async () => {
      const { view } = await request(endpoint, { method: 'POST', body: { ...readView(), name: form.elements.name.value } });
      form.reset();
      await load(view.id);
      await onChange();
    });
  });
  updateButtons();
}
