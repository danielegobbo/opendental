import { resolve } from 'node:path';
import { createDicomListener, readAeTitle } from './dicom-network.mjs';
import { createScannerFolder } from './scanner.mjs';

const scanIntervalMs = 5000;

// Dispositivi di acquisizione dalle variabili d'ambiente: senza porta DICOM e senza cartella dello scanner tutto resta spento.
export function captureDevicesFromEnv(env = {}) {
  let dicom = null;
  if (env.OPENDENTAL_DICOM_PORT) {
    const port = Number(env.OPENDENTAL_DICOM_PORT);
    if (!/^\d+$/.test(env.OPENDENTAL_DICOM_PORT) || port < 1 || port > 65535) {
      throw new TypeError('OPENDENTAL_DICOM_PORT deve essere una porta TCP valida.');
    }
    const callingAes = (env.OPENDENTAL_DICOM_CALLING_AES ?? '').split(',').map(value => value.trim()).filter(Boolean)
      .map(value => readAeTitle(value, 'OPENDENTAL_DICOM_CALLING_AES'));
    if (!callingAes.length) throw new TypeError('Indica in OPENDENTAL_DICOM_CALLING_AES i titoli AE dei dispositivi ammessi.');
    dicom = { host: env.OPENDENTAL_DICOM_HOST || '127.0.0.1', port, callingAes,
      aeTitle: readAeTitle(env.OPENDENTAL_DICOM_AE_TITLE || 'OPENDENTALWEB', 'OPENDENTAL_DICOM_AE_TITLE') };
  }
  const after = env.OPENDENTAL_SCANNER_AFTER || 'move';
  if (!['move', 'delete'].includes(after)) throw new TypeError('OPENDENTAL_SCANNER_AFTER deve valere move o delete.');
  const scanner = env.OPENDENTAL_SCANNER_DIR ? { directory: resolve(env.OPENDENTAL_SCANNER_DIR), after } : null;
  return { dicom, scanner };
}

// Avvia ascolto DICOM e controllo della cartella; restituisce la funzione di arresto.
export function startCaptureDevices(captures, { dicom, scanner }, { log = console } = {}) {
  const onError = error => log.error('Dispositivi di acquisizione:', error.code ?? error.message);
  let listener;
  if (dicom) {
    listener = createDicomListener({ ...dicom, onStore: captures.receiveDicom, onError,
      onRefused: ({ callingAe, reason }) => log.error('Associazione DICOM rifiutata:', JSON.stringify(callingAe), 'motivo ' + reason) });
    listener.on('error', onError);
    listener.listen(dicom.port, dicom.host, () => {
      captures.connect({ dicom });
      log.log('Servizio DICOM ' + dicom.aeTitle + ' in ascolto su ' + dicom.host + ':' + dicom.port);
    });
  }
  let folder;
  let timer;
  if (scanner) {
    folder = createScannerFolder({ ...scanner, onFile: captures.receiveScan });
    captures.connect({ scanner: folder });
    folder.scan();
    timer = setInterval(() => folder.scan(), scanIntervalMs);
  }
  return async () => {
    clearInterval(timer);
    listener?.closeAll();
    await folder?.pending();
  };
}
