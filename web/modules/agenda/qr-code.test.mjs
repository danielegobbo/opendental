import assert from 'node:assert/strict';
import test from 'node:test';
import { encodeQr, qrCodeSvg } from './public/qr-code.mjs';

// Vettore noto: «HELLO WORLD» in modalità byte, correzione M, versione 1, maschera 4
// (confrontato con un encoder di riferimento indipendente).
const helloWorld = [
  '111111101100101111111',
  '100000100001001000001',
  '101110100101001011101',
  '101110101001001011101',
  '101110101110101011101',
  '100000101001001000001',
  '111111101010101111111',
  '000000001001100000000',
  '100010111111011111001',
  '000100001011100001111',
  '001111110011011010010',
  '111110001100010000000',
  '111110101010101100110',
  '000000001010111101011',
  '111111101110101011010',
  '100000100101110110011',
  '101110101101011000110',
  '101110100100100011011',
  '101110100111000111000',
  '100000100001010000000',
  '111111101111111110101',
];

test('encodes the known HELLO WORLD vector at version 1-M', () => {
  const code = encodeQr('HELLO WORLD');
  assert.equal(code.version, 1);
  assert.equal(code.size, 21);
  assert.equal(code.mask, 4);
  assert.deepEqual(code.modules.map(row => row.map(dark => dark ? '1' : '0').join('')), helloWorld);
});

test('fits the check-in URL of about 120 characters and produces an SVG', () => {
  const url = 'https://studio.example.org/checkin?lang=it-IT#' + 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ';
  const code = encodeQr(url);
  assert.ok(code.version >= 6 && code.size === code.version * 4 + 17);
  const svg = qrCodeSvg('HELLO WORLD', { label: 'Codice QR di accettazione' });
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svg, /aria-label="Codice QR di accettazione"/);
  assert.match(svg, /<path d="M/);
  assert.throws(() => encodeQr('x', { level: 'H' }), RangeError);
  assert.throws(() => encodeQr('x'.repeat(300)), RangeError);
});
