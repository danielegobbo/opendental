const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const internationalPhone = /^\+[1-9]\d{6,14}$/;

export function normalizeAddress(channel, address) {
  const value = String(address ?? '').trim();
  if (channel === 'email') return validEmail.test(value) ? value : '';
  const phone = value.replace(/[ ().-]/g, '').replace(/^00/, '+');
  return internationalPhone.test(phone) ? phone : '';
}
