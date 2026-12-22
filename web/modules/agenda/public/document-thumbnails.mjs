import { applyLevels, drawView, neutralView } from './image-view.mjs';
import { imageItems } from './mount-layouts.mjs';

const side = 160;
const parallel = 3;

/**
 * Miniature dell'elenco. Ogni immagine si scarica una volta sola, quando sta per comparire, e resta come piccolo canvas
 * finché non cambia paziente o regolazione: ridisegnare l'elenco non ripete le richieste.
 */
export function createThumbnails({ sourceOf }) {
  let ready = new Map();
  let queue = [];
  let running = 0;
  const wanted = new WeakMap();
  const observer = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      observer.unobserve(target);
      wanted.get(target)?.();
    }
  }, { rootMargin: '200px' });

  function next() {
    while (running < parallel && queue.length) {
      const job = queue.shift();
      running++;
      job().finally(() => { running--; next(); });
    }
  }

  // Canvas in cache con l'immagine come si vede in elenco.
  function picture({ id, view = neutralView }) {
    const key = id + JSON.stringify(view);
    if (!ready.has(key)) {
      const own = ready;
      ready.set(key, new Promise((resolve, reject) => {
        queue.push(async () => {
          // Il paziente è cambiato mentre l'immagine era in attesa.
          if (own !== ready) return reject(new Error('stale'));
          try {
            const image = new Image();
            image.src = sourceOf(id);
            await image.decode();
            const canvas = document.createElement('canvas');
            drawView(canvas, image, view, side);
            applyLevels(canvas, view);
            resolve(canvas);
          } catch (error) {
            own.delete(key);
            reject(error);
          }
        });
        next();
      }));
    }
    return ready.get(key);
  }

  function box(draw) {
    const node = document.createElement('span');
    node.className = 'documents-thumb';
    node.setAttribute('aria-hidden', 'true');
    wanted.set(node, async () => {
      try {
        const source = await draw();
        const canvas = document.createElement('canvas');
        canvas.width = source.width;
        canvas.height = source.height;
        canvas.getContext('2d').drawImage(source, 0, 0);
        node.replaceChildren(canvas);
      } catch { /* senza miniatura resta il riquadro vuoto */ }
    });
    observer.observe(node);
    return node;
  }

  return {
    image: item => box(() => picture(item)),
    /** pictures: immagine { id, view } o null per ogni casella. */
    mount: ({ design }, pictures) => box(async () => {
      const loaded = await Promise.all(pictures.map(item => item && picture(item).catch(() => null)));
      const scale = side / Math.max(design.width, design.height);
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(design.width * scale);
      canvas.height = Math.round(design.height * scale);
      const pen = canvas.getContext('2d');
      pen.fillStyle = design.background;
      pen.fillRect(0, 0, canvas.width, canvas.height);
      for (const [index, cell] of imageItems(design).entries()) {
        const [x, y, width, height] = [cell.x, cell.y, cell.width, cell.height].map(value => value * scale);
        const drawn = loaded[index];
        if (drawn) {
          const fit = Math.min(width / drawn.width, height / drawn.height);
          pen.drawImage(drawn, x + (width - drawn.width * fit) / 2, y + (height - drawn.height * fit) / 2, drawn.width * fit, drawn.height * fit);
        }
        pen.strokeStyle = '#646464';
        pen.strokeRect(x, y, width, height);
      }
      return canvas;
    }),
    label(text) {
      const node = document.createElement('span');
      node.className = 'documents-thumb';
      node.setAttribute('aria-hidden', 'true');
      node.textContent = text;
      return node;
    },
    reset() {
      ready = new Map();
      const left = queue;
      queue = [];
      // Le attese si concludono, senza scaricare nulla.
      for (const job of left) job();
    },
  };
}
