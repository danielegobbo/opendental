// Prova di carico sulla demo in memoria: pazienti, due anni di agenda e movimenti contabili sintetici,
// poi tempi delle richieste principali via HTTP. Uso: node web/e2e/load.mjs [pazienti] [giorni]
import { once } from 'node:events';
import { performance } from 'node:perf_hooks';
import { createAgendaServer } from '../modules/agenda/server.mjs';
import { createAgendaStore } from '../modules/agenda/store.mjs';

const patientCount = Number(process.argv[2] ?? 5000);
const days = Number(process.argv[3] ?? 730);
const names = ['Ana', 'Bia', 'Caio', 'Dora', 'Enzo', 'Flavia', 'Gino', 'Ilda', 'Luca', 'Marta', 'Nino', 'Olga', 'Piero', 'Rosa', 'Sara', 'Tito'];
const surnames = ['Rossi', 'Bianchi', 'Verdi', 'Neri', 'Russo', 'Ferrari', 'Esposito', 'Romano', 'Colombo', 'Ricci', 'Marino', 'Greco'];
const store = createAgendaStore();
const operatories = ['chair-a', 'chair-b'];
const end = Date.parse(new Date().toISOString().slice(0, 10) + 'T00:00:00Z');
const iso = time => new Date(time).toISOString().slice(0, 10);
const last = iso(end - 86_400_000);
const yearAgo = iso(end - 365 * 86_400_000);
const monthAgo = iso(end - 30 * 86_400_000);
let weekdayTime = end - 86_400_000;
while ([0, 6].includes(new Date(weekdayTime).getUTCDay())) weekdayTime -= 86_400_000;
const weekday = iso(weekdayTime);
const start = end - days * 86_400_000;

let seeded = performance.now();
const patients = [];
for (let index = 0; index < patientCount; index++) {
  const patient = store.patients.create({
    firstName: names[index % names.length], lastName: surnames[(index * 7) % surnames.length] + ' ' + index,
    birthDate: String(1940 + (index % 70)) + '-0' + (1 + (index % 9)) + '-1' + (index % 9), phone: String(3_000_000 + index),
  });
  patients.push(patient);
}
let appointments = 0;
let entries = 0;
for (let day = 0; day < days; day++) {
  const date = new Date(start + day * 86_400_000);
  if ([0, 6].includes(date.getUTCDay())) continue;
  for (let slot = 0; slot < 16; slot++) {
    for (const operatoryId of operatories) {
      const patient = patients[(day * 32 + slot * 2 + operatories.indexOf(operatoryId)) % patients.length];
      store.save({ operatoryId, startMinute: (start + day * 86_400_000) / 60_000 + 8 * 60 + slot * 30, pattern: 'XXXXXX',
        patientId: patient.id, patientName: patient.firstName + ' ' + patient.lastName, status: 'scheduled' });
      appointments++;
      if (slot % 4 === 0) {
        const isoDate = date.toISOString().slice(0, 10);
        store.account.add(patient.id, { kind: 'debit', amountCents: 5000 + slot * 500, date: isoDate, label: 'Prestazione' });
        store.account.add(patient.id, { kind: 'payment', amountCents: 4000, date: isoDate, label: 'Incasso', method: 'card' });
        entries += 2;
      }
    }
  }
}
seeded = performance.now() - seeded;

const server = createAgendaServer(store);
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;
const sample = patients[(Math.round((weekdayTime - start) / 86_400_000) * 32) % patients.length];
const checks = [
  ['Ricerca pazienti', '/api/patients?q=Rosa'],
  ['Ricerca per telefono', '/api/patients?q=' + sample.phone],
  ['Agenda del giorno', '/api/agenda?date=' + weekday],
  ['Agenda della settimana', '/api/agenda?days=7&date=' + weekday],
  ['Vista mensile', '/api/agenda/month?date=' + weekday],
  ['Scheda contabile', '/api/patients/' + sample.id + '/account'],
  ['Report giornaliero 366 giorni', `/api/reports?from=${yearAgo}&to=${last}`],
  ['Report produzione 366 giorni', `/api/reports?type=production&from=${yearAgo}&to=${last}`],
  ['Anzianità dei crediti', `/api/reports?type=aging&asOf=${last}`],
  ['Incassi per metodo 366 giorni', `/api/reports?type=payments&from=${yearAgo}&to=${last}`],
  ['Coda richiami', `/api/recalls?through=${last}`],
  ['Esportazione CSV agenda 31 giorni', `/api/exchange/agenda.csv?from=${monthAgo}&to=${last}`],
  ['Esportazione CSV anagrafiche', '/api/exchange/patients.csv'],
];
const results = [];
for (const [label, path] of checks) {
  const times = [];
  let status;
  let bytes;
  for (let run = 0; run < 5; run++) {
    const began = performance.now();
    const response = await fetch(origin + path);
    bytes = (await response.arrayBuffer()).byteLength;
    status = response.status;
    times.push(performance.now() - began);
  }
  times.sort((a, b) => a - b);
  results.push({ richiesta: label, stato: status, 'mediana ms': Math.round(times[2]), 'massimo ms': Math.round(times[4]), 'KiB': Math.round(bytes / 1024) });
}
console.log(`Dati: ${patientCount} pazienti, ${appointments} appuntamenti, ${entries} movimenti in ${(seeded / 1000).toFixed(1)} s`);
console.table(results);
server.close();
store.close();
