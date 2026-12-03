export function mountExchange({ container }) {
  container.classList.add('schedule');
  container.setAttribute('aria-labelledby', 'exchange-title');
  container.innerHTML = `
    <header class="schedule-head"><h2 id="exchange-title">Scambio dati</h2></header>
    <div class="exchange-content">
      <p>Esporta gli appuntamenti e le prestazioni dimostrative del paziente in JSON, con formato versione 1.</p>
      <p class="muted">L’esportazione contiene gli identificativi e i dati operativi. Nome, recapiti, note, allegati e movimenti contabili sono esclusi.</p>
      <p id="exchange-patient" role="status">Seleziona un paziente per esportare.</p>
      <a id="exchange-download" class="exchange-download" download hidden>Scarica JSON</a>
    </div>`;
  const name = container.querySelector('#exchange-patient');
  const download = container.querySelector('#exchange-download');
  return {
    select(patient) {
      download.hidden = !patient;
      if (!patient) {
        name.textContent = 'Seleziona un paziente per esportare.';
        download.removeAttribute('href');
        return;
      }
      name.textContent = patient.firstName + ' ' + patient.lastName;
      download.href = '/api/patients/' + encodeURIComponent(patient.id) + '/exchange.json';
    },
  };
}
