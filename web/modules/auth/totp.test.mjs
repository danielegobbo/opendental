import assert from 'node:assert/strict';
import test from 'node:test';
import { base32Decode, base32Encode, generateTotpSecret, totpCode, totpSecretPattern, totpUri, verifyTotp } from './totp.mjs';

const rfcKey = Buffer.from('12345678901234567890');

test('totpCode matches the RFC 6238 SHA-1 test vectors', () => {
  for (const [seconds, expected] of [[59, '94287082'], [1111111109, '07081804'], [1234567890, '89005924'], [2000000000, '69279037']]) {
    assert.equal(totpCode(rfcKey, Math.floor(seconds / 30), 8), expected);
  }
  assert.equal(totpCode(rfcKey, 1), '287082');
});

test('base32 round-trips and generated secrets carry 160 bits', () => {
  assert.equal(base32Encode(rfcKey), 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.deepEqual(base32Decode('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'), rfcKey);
  const secret = generateTotpSecret();
  assert.match(secret, totpSecretPattern);
  assert.equal(base32Decode(secret).length, 20);
  assert.throws(() => base32Decode('abc'), /non valido/);
});

test('verifyTotp accepts one step of drift and rejects replays and malformed codes', () => {
  const now = 1_700_000_000_000;
  const step = Math.floor(now / 30_000);
  assert.equal(verifyTotp(rfcKey, totpCode(rfcKey, step), now), step);
  assert.equal(verifyTotp(rfcKey, totpCode(rfcKey, step - 1), now), step - 1);
  assert.equal(verifyTotp(rfcKey, totpCode(rfcKey, step + 1), now), step + 1);
  assert.equal(verifyTotp(rfcKey, totpCode(rfcKey, step - 2), now), null);
  assert.equal(verifyTotp(rfcKey, totpCode(rfcKey, step), now, step), null);
  assert.equal(verifyTotp(rfcKey, '12345', now), null);
  assert.equal(verifyTotp(rfcKey, undefined, now), null);
  assert.match(totpUri({ secret: 'ABC', account: 'ana.demo' }), /^otpauth:\/\/totp\/OpenDental%20Web:ana.demo\?secret=ABC&issuer=OpenDental%20Web/);
});
