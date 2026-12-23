import assert from 'node:assert/strict';
import test from 'node:test';
import { startDemo } from './harness.mjs';

test('closes the server and the archive when the browser does not start', async () => {
  const closers = [];
  const previous = process.env.OPENDENTAL_E2E_BROWSER;
  let used;
  process.env.OPENDENTAL_E2E_BROWSER = import.meta.dirname + '/browser-che-non-esiste.exe';
  try {
    await assert.rejects(startDemo({ after: close => closers.push(close) }, store => { used = store; return {}; }));
  } finally {
    if (previous === undefined) delete process.env.OPENDENTAL_E2E_BROWSER;
    else process.env.OPENDENTAL_E2E_BROWSER = previous;
  }
  assert.equal(closers.length, 1);
  await closers[0]();
  assert.throws(() => used.patients.search(''), /not open|finalized/);
});
