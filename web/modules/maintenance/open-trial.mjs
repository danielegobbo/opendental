// Solo per il controllo delle copie (restore.mjs): apre con il programma la copia di prova indicata, così gli
// aggiornamenti dello schema vengono eseguiti davvero. L'esito esce in JSON.
import { createAgendaStore } from '../agenda/store.mjs';

let result = {};
try {
  createAgendaStore(process.argv[2]).close();
} catch (error) {
  result = { error: error.message };
}
console.log(JSON.stringify(result));
