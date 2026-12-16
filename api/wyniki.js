import { createHash } from 'node:crypto';
import { get, head, put, BlobNotFoundError, BlobPreconditionFailedError } from '@vercel/blob';

const ids = ['P1', 'P2', 'P3', 'P4', 'P5'];
const methods = ['Adaptacyjna', 'Otsu', 'K-means', 'U-Net', 'DeepLabV3', 'DeepLabV3+', 'YOLO11n-seg'];
const hash = text => createHash('sha256').update(text).digest('hex');
const permutation = (a, expected) => Array.isArray(a) && a.length === expected.length &&
  expected.every(k => a.includes(k));
const timestamp = t => typeof t === 'string' && t.length === 24 &&
  Number.isFinite(Date.parse(t)) && new Date(t).toISOString() === t;

function normalize(s) {
  if (s?.format !== 'wybor-segmentacji-5x7-v1' || typeof s.code !== 'string' ||
      !/^E-[0-9A-F]{12}$/.test(s.code) || !timestamp(s.created) ||
      !permutation(s.order, ids) || !Number.isInteger(s.index) || !ids[s.index]) return null;

  const items = {};
  const selected = {};
  for (const id of ids) {
    const row = s.items?.[id];
    if (!row || !permutation(row.mapping, methods) || typeof row.confirmed !== 'boolean') return null;
    const base = { mapping: row.mapping, confirmed: row.confirmed };
    if (!row.confirmed) {
      // Szkice i niezatwierdzone komentarze zostają na urządzeniu.
      items[id] = { ...base, choice: null, time: null, note: '', E: 0, W: 0, seen: [] };
      continue;
    }
    const { choice, time, note, E, W, seen } = row;
    if (typeof choice !== 'string' || !/^[A-G]$/.test(choice) || !timestamp(time) ||
        typeof note !== 'string' || note.length > 500 || ![0, 1, 2].includes(E) ||
        ![0, 1, 2].includes(W) || !Array.isArray(seen) || seen.length > 2 ||
        !seen.every(d => d === 'E' || d === 'W') || new Set(seen).size !== seen.length) return null;
    items[id] = { ...base, choice, time, note, E, W, seen };
    selected[id] = row.mapping['ABCDEFG'.indexOf(choice)];
  }
  const confirmed = Object.keys(selected).length;
  if (!confirmed) return null;
  return { format: s.format, code: s.code, created: s.created, index: s.index, order: s.order,
    confirmed, complete: confirmed === ids.length, selected, items };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const fail = (status, error) => res.status(status).json({ error });
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return fail(405, 'method');
  }
  const origin = req.headers.origin;
  const host = req.headers.host;
  if (!host || !origin || (origin !== 'https://' + host &&
      !(process.env.NODE_ENV !== 'production' && origin === 'http://' + host)) ||
      (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')) {
    return fail(403, 'origin');
  }
  if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') return fail(415, 'type');
  if (Number(req.headers['content-length']) > 24576) return fail(413, 'size');
  let body;
  try {
    body = req.body;
    if (!body || Buffer.byteLength(JSON.stringify(body)) > 24576) return fail(413, 'size');
  } catch { return fail(400, 'json'); }
  const { secret, revision } = body;
  const session = normalize(body.session);
  if (!session || typeof secret !== 'string' || !/^[a-f0-9]{64}$/.test(secret) ||
      !Number.isSafeInteger(revision) || revision <= 0) return fail(400, 'format');
  // SDK samo wybiera poświadczenia OIDC projektu albo lokalny token Blob.

  // Oddzielny katalog dla syntetycznych prób wdrożeniowych.
  const path = (body.test === true ? 'testy/' : 'wyniki/') + session.code + '.json';
  const owner = hash(secret);
  const digest = hash(JSON.stringify(session));
  const ok = () => res.status(200).json({ saved: true, revision, confirmed: session.confirmed });
  try {
    // Odczytujemy wersję bezpośrednio z metadanych magazynu przed pobraniem treści.
    // Warunek zapisu musi dotyczyć obiektu, a nie reprezentacji HTTP strumienia.
    let metadata;
    try { metadata = await head(path); }
    catch (error) { if (!(error instanceof BlobNotFoundError)) throw error; }
    if (metadata) {
      const current = await get(path, { access: 'private', useCache: false });
      if (!current || !metadata.etag) return fail(503, 'read');
      const previous = await new Response(current.stream).json();
      if (previous.owner !== owner || previous.revision > revision) return fail(409, 'conflict');
      if (previous.revision === revision) {
        return previous.digest === digest ? ok() : fail(409, 'conflict');
      }
      if (previous.created !== session.created ||
          JSON.stringify(previous.order) !== JSON.stringify(session.order) ||
          ids.some(id => JSON.stringify(previous.items[id].mapping) !== JSON.stringify(session.items[id].mapping) ||
            (previous.items[id].confirmed && !session.items[id].confirmed))) return fail(409, 'conflict');
    }
    const saved = { ...session, updated: new Date().toISOString(), revision, owner, digest };
    await put(path, JSON.stringify(saved, null, 2), {
      access: 'private', addRandomSuffix: false, contentType: 'application/json',
      ...(metadata ? { ifMatch: metadata.etag, allowOverwrite: true } : { allowOverwrite: false })
    });
    return ok();
  } catch (error) {
    if (error instanceof BlobPreconditionFailedError) return fail(409, 'concurrent-write');
    console.error('Blob write failed', error?.name);
    return fail(503, 'storage');
  }
}
