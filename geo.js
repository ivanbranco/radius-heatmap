// Calcoli sui cerchi: solo numeri, niente mappa né interfaccia.
// Un cerchio è { lat, lng, r } con r in metri. Con `band: true` non è un raggio esatto
// ma un intervallo di un km: da r (km interi) a r + 1 km.
// Sulla mappa ogni cerchio diventa un anello { lat, lng, inner, outer }: vedi ringOf.

export const EARTH = 6371008.8; // raggio medio terrestre, in metri
export const MIN_RADIUS = 1;
export const MAX_RADIUS = 5_000_000;
export const BAND = 1000; // ampiezza di un intervallo
export const MAX_CIRCLES = 200;
export const RAD = Math.PI / 180;

const TAU = 2 * Math.PI;
const hav = x => Math.sin(x / 2) ** 2;

export function distance(a, b) {
  const h = hav((b.lat - a.lat) * RAD)
    + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * hav((b.lng - a.lng) * RAD);
  return 2 * EARTH * Math.asin(Math.min(1, Math.sqrt(h)));
}

// Direzione da a verso b, in radianti: 0 = nord, in senso orario.
export function bearing(a, b) {
  const la = a.lat * RAD, lb = b.lat * RAD, d = (b.lng - a.lng) * RAD;
  return Math.atan2(
    Math.sin(d) * Math.cos(lb),
    Math.cos(la) * Math.sin(lb) - Math.sin(la) * Math.cos(lb) * Math.cos(d),
  );
}

export function destination(from, meters, direction) {
  const d = meters / EARTH, la = from.lat * RAD;
  const lat = Math.asin(Math.sin(la) * Math.cos(d) + Math.cos(la) * Math.sin(d) * Math.cos(direction));
  const lng = from.lng * RAD + Math.atan2(
    Math.sin(direction) * Math.sin(d) * Math.cos(la),
    Math.cos(d) - Math.sin(la) * Math.sin(lat),
  );
  return { lat: lat / RAD, lng: lng / RAD };
}

// Il bordo esterno senza margine: la fine dell'intervallo, oppure il raggio esatto.
export const outerRadius = ({ r, band }) => (band ? r + BAND : r);

// La zona da colorare: l'intervallo o il raggio esatto, allargati di `margin` metri per lato.
// Se il raggio non supera il margine il buco sparisce e resta un cerchio pieno.
export const ringOf = (c, margin) => ({
  lat: c.lat, lng: c.lng, inner: Math.max(0, c.r - margin), outer: outerRadius(c) + margin,
});

// Riquadro [ovest, sud, est, nord] che contiene tutti gli anelli dati.
export function bounds(rings) {
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const c of rings) {
    const d = c.outer / EARTH, lat = c.lat * RAD;
    // Se il cerchio contiene un polo, abbraccia tutte le longitudini.
    const half = Math.abs(lat) + d < Math.PI / 2 ? Math.asin(Math.sin(d) / Math.cos(lat)) / RAD : 180;
    box[0] = Math.min(box[0], c.lng - half);
    box[1] = Math.min(box[1], Math.max(-85, c.lat - d / RAD));
    box[2] = Math.max(box[2], c.lng + half);
    box[3] = Math.max(box[3], Math.min(85, c.lat + d / RAD));
  }
  return box;
}

// Quanti anelli si sovrappongono nella zona più coperta.
// Quella zona è sempre delimitata da archi di bordi (esterni o interni) di anelli che la
// contengono: basta quindi percorrere ogni bordo e contare quanti altri anelli ne coprono
// ogni tratto. Si cammina 1 mm dentro l'anello, così i bordi che coincidono non si confondono.
export function maxOverlap(rings) {
  let best = 0;
  const enter = new Float64Array(rings.length * 2), exit = new Float64Array(rings.length * 2);
  for (const a of rings) {
    const others = rings.filter(b => b !== a).map(b => ({ b, d: distance(a, b) / EARTH, to: bearing(a, b) }));
    for (const path of a.inner > 0 ? [a.outer - 0.001, a.inner + 0.001] : [a.outer - 0.001]) {
      const ra = path / EARTH;
      let count = 1; // a stesso, più gli anelli che coprono il punto di partenza del giro
      let arcs = 0;
      for (const { b, d, to } of others) {
        // Un anello è il disco esterno (+1) meno il disco interno (-1).
        for (const sign of b.inner > 0 ? [1, -1] : [1]) {
          const rb = (sign > 0 ? b.outer : b.inner) / EARTH;
          if (d >= ra + rb) continue; // lontani
          if (d + ra <= rb) { count += sign; continue; } // il giro è tutto dentro il disco
          if (d + rb <= ra) continue; // il disco è tutto dentro il giro e non lo tocca
          const q = (2 * (hav(ra) + hav(d) - hav(rb)) - 4 * hav(ra) * hav(d)) / (Math.sin(ra) * Math.sin(d));
          const half = Math.acos(Math.max(-1, Math.min(1, q)));
          const start = (((to - half) % TAU) + TAU) % TAU;
          let end = start + 2 * half;
          if (end > TAU) { count += sign; end -= TAU; }
          // Entrare nel buco vuol dire uscire dall'anello, e viceversa.
          enter[arcs] = sign > 0 ? start : end;
          exit[arcs] = sign > 0 ? end : start;
          arcs++;
        }
      }
      best = Math.max(best, count);
      const exits = exit.subarray(0, arcs).sort();
      let gone = 0;
      for (const angle of enter.subarray(0, arcs).sort()) {
        // A parità di angolo prima si esce e poi si entra: due archi che si toccano non si sommano.
        while (exits[gone] <= angle) { count--; gone++; }
        best = Math.max(best, ++count);
      }
    }
  }
  return best;
}

// Il punto più interessante entro `reach` metri da un tocco: quello coperto da più anelli e, a parità,
// il più vicino. Il dito è impreciso e un anello di 20 m visto da lontano è più sottile di un pixel:
// oltre a una griglia si provano quindi il centro di ogni anello e gli incroci fra coppie di anelli.
// Restituisce null se lì vicino non c'è nulla di colorato.
export function pickPoint(rings, at, reach) {
  const near = [];
  for (const c of rings) {
    const d = distance(c, at), mid = (c.inner + c.outer) / 2;
    if (d > c.inner - reach && d < c.outer + reach) near.push({ c, d, mid });
  }
  const points = [at];
  for (let i = 1; i <= 5; i++) {
    for (let k = 0; k < 6 * i; k++) points.push(destination(at, reach * i / 5, TAU * k / (6 * i)));
  }
  near.forEach(({ c, mid }, i) => {
    points.push(destination(c, mid, bearing(c, at)));
    for (const { c: b, mid: other } of near.slice(i + 1)) {
      const cross = crossing(c, mid, b, other);
      if (cross) for (const side of [-1, 1]) points.push(destination(c, mid, cross.to + side * cross.half));
    }
  });
  let best = null;
  for (const p of points) {
    const away = distance(at, p);
    if (away > reach * 1.001) continue;
    const count = near.filter(({ c }) => { const d = distance(c, p); return d >= c.inner && d <= c.outer; }).length;
    if (count && (!best || count > best.count || (count === best.count && away < best.away))) best = { p, count, away };
  }
  return best?.p ?? null;
}

// Dove il cerchio (a, ra) attraversa il cerchio (b, rb): alle direzioni to ± half viste da a.
// Restituisce null se i due bordi non si incrociano. Raggi in metri.
function crossing(a, ra, b, rb) {
  const d = distance(a, b);
  if (d >= ra + rb || d <= Math.abs(ra - rb)) return null;
  const x = ra / EARTH, y = rb / EARTH, z = d / EARTH;
  const q = (2 * (hav(x) + hav(z) - hav(y)) - 4 * hav(x) * hav(z)) / (Math.sin(x) * Math.sin(z));
  return { to: bearing(a, b), half: Math.acos(Math.max(-1, Math.min(1, q))) };
}

// Baricentro della zona di un solo colore che contiene il punto `at`.
// I bordi degli anelli dividono la mappa in zone: si raccolgono gli archi che delimitano quella di
// `at`, si uniscono in contorni chiusi e si calcola il baricentro del contorno esterno meno i buchi.
export function centroid(rings, at) {
  const edges = [];
  for (const c of rings) {
    for (const r of c.inner > 0 ? [c.outer, c.inner] : [c.outer]) {
      if (edges.some(e => Math.abs(e.r - r) < 0.001 && distance(e.c, c) < 0.001)) continue; // bordi uguali
      edges.push({ c, r, has: distance(c, at) < r });
    }
  }

  const arcs = [];
  for (const e of edges) {
    const cuts = [];
    let allowed = true;
    for (const o of edges) {
      if (o === e) continue;
      const cross = crossing(e.c, e.r, o.c, o.r);
      if (cross) cuts.push({ ...cross, has: o.has });
      else if ((distance(e.c, o.c) < o.r && e.r < o.r) !== o.has) { allowed = false; break; }
    }
    if (!allowed) continue;
    const angles = cuts.flatMap(({ to, half }) => [to - half, to + half])
      .map(x => ((x % TAU) + TAU) % TAU).sort((x, y) => x - y);
    if (!angles.length) angles.push(0);
    angles.forEach((from, i) => {
      const span = (angles[i + 1] ?? angles[0] + TAU) - from, middle = from + span / 2;
      if (!cuts.every(({ to, half, has }) => (Math.cos(middle - to) > Math.cos(half)) === has)) return;
      // Abbastanza punti da restare entro 10 cm dall'arco vero.
      const n = Math.ceil(span / Math.min(0.05, Math.sqrt(0.8 / e.r))) + 1;
      const points = Array.from({ length: n + 1 }, (_, k) => destination(e.c, e.r, from + span * k / n));
      arcs.push(e.has ? points.reverse() : points); // la zona resta sempre a sinistra
    });
  }

  const loops = [];
  while (arcs.length) {
    const loop = arcs.pop();
    for (;;) {
      const end = loop.at(-1);
      let next = -1, gap = distance(end, loop[0]);
      arcs.forEach((arc, i) => { const d = distance(end, arc[0]); if (d < gap) { gap = d; next = i; } });
      if (next < 0) break;
      for (const p of arcs.splice(next, 1)[0]) loop.push(p);
    }
    loops.push(loop);
  }

  // Contorni sul piano attorno ad `at`: area positiva = bordo esterno, negativa = buco.
  const flat = loops.map(loop => { const xy = project(loop, at); return { loop, xy, area: moments(xy).area }; });
  const around = ([x, y]) => flat.filter(f => f.area > 0 && contains(f.xy, x, y)).sort((a, b) => a.area - b.area)[0];
  const outside = around([0, 0]);
  if (!outside) return { lat: at.lat, lng: at.lng }; // tocco esattamente sul bordo
  const zone = [outside, ...flat.filter(f => f.area < 0 && around(f.xy[0]) === outside)].map(f => f.loop);

  // Si riproietta attorno al risultato, così il baricentro è giusto anche per zone di migliaia di km.
  let center = at;
  for (let i = 0; i < 20; i++) {
    let area = 0, x = 0, y = 0;
    for (const loop of zone) { const m = moments(project(loop, center)); area += m.area; x += m.x; y += m.y; }
    x /= area; y /= area;
    const shift = Math.hypot(x, y);
    center = destination(center, 2 * EARTH * Math.asin(Math.min(1, shift / 2 / EARTH)), Math.atan2(x, y));
    if (shift < 0.01) break;
  }
  return { lat: center.lat, lng: ((center.lng + 540) % 360) - 180 };
}

// Proiezione che conserva le aree, in metri verso est e verso nord dal centro.
const project = (points, center) => points.map(p => {
  const d = 2 * EARTH * Math.sin(distance(center, p) / EARTH / 2), to = bearing(center, p);
  return [d * Math.sin(to), d * Math.cos(to)];
});

// Area con segno di un poligono, e area per baricentro.
function moments(xy) {
  let area = 0, x = 0, y = 0;
  xy.forEach(([bx, by], i) => {
    const [ax, ay] = xy.at(i - 1), w = (ax * by - bx * ay) / 2;
    area += w; x += w * (ax + bx) / 3; y += w * (ay + by) / 3;
  });
  return { area, x, y };
}

function contains(xy, x, y) {
  let inside = false;
  xy.forEach(([bx, by], i) => {
    const [ax, ay] = xy.at(i - 1);
    if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside;
  });
  return inside;
}

// geo: apre il punto nell'app di mappe scelta sul telefono; con ?q= le app mostrano anche un segnaposto.
export function geoUri({ lat, lng }) {
  const at = `${lat.toFixed(6)},${lng.toFixed(6)}`;
  return `geo:${at}?q=${at}`;
}
// Legge "500", "1,5" o "1.5". In metri "1.500" vale millecinquecento.
// Restituisce i metri, oppure null se il testo non è un raggio valido.
export function parseRadius(text, unit) {
  let s = text.replace(/\s/g, '');
  if (unit === 'm' && /^\d{1,3}([.,]\d{3})+$/.test(s)) s = s.replace(/[.,]/g, '');
  s = s.replace(',', '.');
  if (!/^(\d+\.?\d*|\.\d+)$/.test(s)) return null;
  const r = Number(s) * (unit === 'km' ? 1000 : 1);
  return r >= MIN_RADIUS && r <= MAX_RADIUS ? r : null;
}

const formats = {
  m: new Intl.NumberFormat('it-IT', { maximumFractionDigits: 1, useGrouping: false }),
  km: new Intl.NumberFormat('it-IT', { maximumFractionDigits: 3, useGrouping: false }),
};
export const formatRadius = (r, unit) => formats[unit].format(unit === 'km' ? r / 1000 : r);
export const unitFor = r => (r >= 1000 ? 'km' : 'm');

// Trascinando il bordo il raggio scatta su valori leggibili (tre cifre significative).
export function snapRadius(r) {
  const step = Math.max(1, 10 ** (Math.floor(Math.log10(r)) - 2));
  return Math.max(MIN_RADIUS, Math.min(MAX_RADIUS, Math.round(r / step) * step));
}

// Gli intervalli partono da un km intero: 1–2 km, 2–3 km…
export const isBandStart = r => r >= BAND && r <= MAX_RADIUS - BAND && r % BAND === 0;
export const snapBand = r => Math.max(BAND, Math.min(MAX_RADIUS - BAND, Math.floor(r / BAND) * BAND));

export const isCircle = c => [c?.lat, c?.lng, c?.r].every(Number.isFinite)
  && Math.abs(c.lat) <= 85 && Math.abs(c.lng) <= 180 && c.r >= MIN_RADIUS && c.r <= MAX_RADIUS
  && (!c.band || isBandStart(c.r));

// Testo da mettere dopo il # nel link: lat_lng_raggio~lat_lng_raggio… Gli intervalli hanno in più "_km".
export const encodeCircles = circles => circles
  .map(c => [c.lat.toFixed(6), c.lng.toFixed(6), Number(c.r.toFixed(1)), ...(c.band ? ['km'] : [])].join('_')).join('~');

export const decodeCircles = text => text.split('~')
  .map(part => {
    const [lat, lng, r] = part.split('_').map(parseFloat);
    return { lat, lng, r, ...(part.endsWith('_km') && { band: true }) };
  })
  .filter(isCircle).slice(0, MAX_CIRCLES);
