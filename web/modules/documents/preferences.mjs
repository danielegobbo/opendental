// Come ogni utente vede l'elenco dei documenti: cartelle chiuse, raggruppamento e miniature.
const initial = { grouped: true, thumbnails: true, collapsed: [] };

export function attachDocumentPreferences(db) {
  db.exec('CREATE TABLE IF NOT EXISTS document_preferences (actor TEXT PRIMARY KEY NOT NULL, data TEXT NOT NULL) STRICT');
  const read = db.prepare('SELECT data FROM document_preferences WHERE actor = ?');
  const write = db.prepare('INSERT INTO document_preferences (actor, data) VALUES (?, ?) ON CONFLICT(actor) DO UPDATE SET data = excluded.data');
  return {
    get: actor => ({ ...initial, ...JSON.parse(read.get(actor)?.data ?? '{}') }),
    save(actor, body) {
      const { grouped, thumbnails, collapsed } = body ?? {};
      if (typeof grouped !== 'boolean' || typeof thumbnails !== 'boolean' || !Array.isArray(collapsed) || collapsed.length > 200
        || !collapsed.every(id => typeof id === 'string' && /^[\w-]{1,64}$/.test(id))) throw new TypeError('Preferenze dell’elenco non valide.');
      write.run(actor, JSON.stringify({ grouped, thumbnails, collapsed: [...new Set(collapsed)] }));
    },
  };
}
