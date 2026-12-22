// PDF con un'immagine per pagina: le scansioni di più fogli diventano un solo documento, come dallo scanner multipagina del desktop.
const a4 = [595.28, 841.89];

/** pages: { data (JPEG, Uint8Array), width, height } in pixel. Ogni pagina è larga come un A4, in verticale o in orizzontale. */
export function imagesToPdf(pages) {
  const encoder = new TextEncoder();
  const parts = [];
  const offsets = [];
  let length = 0;
  const push = value => {
    const bytes = typeof value === 'string' ? encoder.encode(value) : value;
    parts.push(bytes);
    length += bytes.length;
  };
  const object = (number, ...content) => {
    offsets[number] = length;
    push(number + ' 0 obj\n');
    for (const part of content) push(part);
    push('\nendobj\n');
  };
  const stream = (head, data) => ['<< ' + head + ' /Length ' + data.length + ' >>\nstream\n', data, '\nendstream'];
  push('%PDF-1.4\n%\u00e2\u00e3\n');
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(2, '<< /Type /Pages /Count ' + pages.length + ' /Kids [' + pages.map((_page, index) => 3 + index * 3 + ' 0 R').join(' ') + '] >>');
  for (const [index, { data, width, height }] of pages.entries()) {
    const first = 3 + index * 3;
    const wide = a4[width > height ? 1 : 0];
    const high = wide * height / width;
    const size = wide.toFixed(2) + ' ' + high.toFixed(2);
    object(first, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${size}] /Resources << /XObject << /Im0 ${first + 1} 0 R >> >> /Contents ${first + 2} 0 R >>`);
    object(first + 1, ...stream(`/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`, data));
    object(first + 2, ...stream('', encoder.encode(`q ${wide.toFixed(2)} 0 0 ${high.toFixed(2)} 0 0 cm /Im0 Do Q`)));
  }
  const start = length;
  push('xref\n0 ' + offsets.length + '\n0000000000 65535 f \n' + offsets.slice(1).map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join(''));
  push('trailer\n<< /Size ' + offsets.length + ' /Root 1 0 R >>\nstartxref\n' + start + '\n%%EOF\n');
  const result = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    result.set(part, at);
    at += part.length;
  }
  return result;
}
