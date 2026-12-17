#!/usr/bin/env node
/*
 * Frame Art - makes a museum list from the Cleveland Museum of Art Open Access API (version 5).
 * Run by hand on the Mac with Node 22; the TV app never calls the API.
 *
 *   node tools/cleveland-list.js --artist 'Claude Monet' --id cleveland-monet --title 'Claude Monet'
 *        [--subtitle 'Cleveland Museum of Art'] [--type Painting] [--limit 100] [--min 3]
 *
 * It asks GET /api/artworks/ with artists, cc0=1, has_image=1, type and fields, page by page
 * (limit and skip), and keeps only works that:
 *   - have share_license_status CC0;
 *   - name the asked artist among their creators;
 *   - have both a "web" JPEG (the preview, about 900 px) and a "print" JPEG (the TV picture,
 *     about 3400 px) on the museum's picture host, as FrameConfig.checkUrl allows;
 *   - would not need to be enlarged more than FrameConfig.LIMITS.maxUpscale to fit the TV.
 * The fit is "crop" when the print picture is already within 1% of 16 by 9, otherwise "border".
 *
 * It writes lists/<id>.json, adds or replaces the entry in lists/index.json, and then writes
 * app/js/bundled-lists.js again (tools/bundle-lists.js). With fewer than --min usable works it
 * writes nothing and says so.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const FrameConfig = require('../app/js/config.js');
const FrameListFormat = require('../app/js/listformat.js');
const bundleLists = require('./bundle-lists.js');

const ROOT = path.join(__dirname, '..');
const LISTS_DIR = path.join(ROOT, 'lists');
const API_RULE = FrameConfig.TOOL_HOST_RULES.filter((r) => r.group === 'cleveland-api')[0];
const API_URL = API_RULE.scheme + '//' + API_RULE.host + '/api/artworks/';
const FIELDS = 'id,accession_number,title,creators,creation_date,images,share_license_status,creditline';
const SOURCE = 'Cleveland Museum of Art Open Access';
const MUSEUM = 'Cleveland Museum of Art';
const MAX_PAGES = 20;
const SIXTEEN_NINE = 16 / 9;

/*
 * buildQueryUrl({ artist, type, limit, skip }) -> the v5 artworks address. It passes
 * FrameConfig.checkToolUrl (checked here too).
 */
function buildQueryUrl(opts) {
  const o = opts || {};
  if (typeof o.artist !== 'string' || !o.artist.trim()) {
    throw new Error('An artist name is needed.');
  }
  const limit = Number.isInteger(o.limit) && o.limit >= 1 && o.limit <= 1000 ? o.limit : 100;
  const skip = Number.isInteger(o.skip) && o.skip >= 0 ? o.skip : 0;
  const q = new URLSearchParams();
  q.set('artists', o.artist.trim());
  q.set('cc0', '1');
  q.set('has_image', '1');
  q.set('type', typeof o.type === 'string' && o.type ? o.type : 'Painting');
  q.set('limit', String(limit));
  q.set('skip', String(skip));
  q.set('fields', FIELDS);
  const url = API_URL + '?' + q.toString();
  const r = FrameConfig.checkToolUrl(url);
  if (!r.ok) {
    throw new Error('The museum address is not allowed: ' + r.problem);
  }
  return url;
}

function fold(text) {
  return String(text || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function oneLine(text, max) {
  if (typeof text !== 'string') {
    return null;
  }
  const t = text.replace(/\s+/g, ' ').trim();
  if (!t) {
    return null;
  }
  return t.length > max ? t.slice(0, max - 3).trim() + '...' : t;
}

function toPositiveInt(v) {
  const n = typeof v === 'number' ? v : (typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v.trim()) : NaN);
  return Number.isInteger(n) && n > 0 ? n : null;
}

// "Claude Monet (French, 1840-1926)" -> "Claude Monet"
function creatorName(description) {
  if (typeof description !== 'string') {
    return null;
  }
  return oneLine(description.replace(/\s*\([^()]*\)\s*$/, ''), 200);
}

function artistOf(record, wanted) {
  const creators = Array.isArray(record.creators) ? record.creators : [];
  const target = wanted ? fold(wanted) : null;
  for (const c of creators) {
    if (!c || typeof c.description !== 'string') {
      continue;
    }
    if (target && fold(c.description).indexOf(target) === -1) {
      continue;
    }
    return creatorName(c.description);
  }
  return target ? null : (creators[0] ? creatorName(creators[0].description) : null);
}

function fitFor(width, height) {
  return Math.abs((width / height) / SIXTEEN_NINE - 1) <= 0.01 ? 'crop' : 'border';
}

/*
 * itemsFromApi(json, opts { artist?, id?, onSkip?(text), maxUpscale? }) -> list items (the list
 * file's item shape). json is one page of the API answer, { info, data: [...] }.
 */
function itemsFromApi(json, opts) {
  const o = opts || {};
  const skip = typeof o.onSkip === 'function' ? o.onSkip : () => {};
  const maxUpscale = typeof o.maxUpscale === 'number' ? o.maxUpscale : FrameConfig.LIMITS.maxUpscale;
  const listId = typeof o.id === 'string' && o.id ? o.id : 'cleveland-check';
  const data = json && Array.isArray(json.data) ? json.data : [];
  const out = [];
  const seen = new Set();
  for (const rec of data) {
    if (!rec || typeof rec !== 'object' || !Number.isInteger(rec.id)) {
      skip('A record without a usable id was left out.');
      continue;
    }
    const id = 'cma-' + rec.id;
    const label = id + (typeof rec.title === 'string' ? ' (' + oneLine(rec.title, 60) + ')' : '');
    if (seen.has(id)) {
      continue;
    }
    if (rec.share_license_status !== 'CC0') {
      skip(label + ': not CC0, left out.');
      continue;
    }
    const artist = artistOf(rec, o.artist);
    if (o.artist && !artist) {
      skip(label + ': not by ' + o.artist + ', left out.');
      continue;
    }
    const images = rec.images && typeof rec.images === 'object' ? rec.images : {};
    const web = images.web && typeof images.web === 'object' ? images.web : null;
    const print = images.print && typeof images.print === 'object' ? images.print : null;
    if (!web || !print || typeof web.url !== 'string' || typeof print.url !== 'string') {
      skip(label + ': no web and print pictures, left out.');
      continue;
    }
    const wc = FrameConfig.checkUrl(web.url, 'preview');
    const pc = FrameConfig.checkUrl(print.url, 'picture');
    if (!wc.ok || !pc.ok || wc.group !== 'cleveland' || pc.group !== 'cleveland') {
      skip(label + ': its pictures are not JPEGs on the museum picture host, left out.');
      continue;
    }
    const width = toPositiveInt(print.width);
    const height = toPositiveInt(print.height);
    if (!width || !height) {
      skip(label + ': the print picture has no size, left out.');
      continue;
    }
    const scale = Math.min(FrameConfig.LIMITS.tvWidth / width, FrameConfig.LIMITS.tvHeight / height);
    if (scale > maxUpscale) {
      skip(label + ': the print picture is too small for the TV, left out.');
      continue;
    }
    const title = oneLine(rec.title, 200) || 'Untitled';
    const credit = oneLine(typeof rec.creditline === 'string' && rec.creditline.trim()
      ? MUSEUM + ', ' + rec.creditline : MUSEUM, 200);
    const item = {
      id: id,
      title: title,
      artist: artist || oneLine(o.artist, 200),
      date: oneLine(rec.creation_date, 200),
      credit: credit,
      licence: 'CC0',
      previewUrl: wc.url,
      fullUrl: pc.url,
      fullWidth: width,
      fullHeight: height,
      fullBytes: toPositiveInt(print.filesize),
      fit: fitFor(width, height)
    };
    if (item.artist === null) {
      delete item.artist;
    }
    if (item.date === null) {
      delete item.date;
    }
    try {
      FrameListFormat.makeItem(Object.assign({ collectionId: listId, localId: id, sourceKind: 'list' }, item));
    } catch (e) {
      skip(label + ': ' + e.message);
      continue;
    }
    seen.add(id);
    out.push(item);
  }
  return out;
}

/*
 * listFromItems(meta { id, title, madeAt }, items) -> a list object in the agreed format.
 */
function listFromItems(meta, items) {
  return {
    format: FrameListFormat.FORMAT_LIST,
    version: FrameListFormat.VERSION,
    id: meta.id,
    title: meta.title,
    source: SOURCE,
    licence: 'CC0',
    madeAt: meta.madeAt,
    madeBy: 'tools/cleveland-list.js',
    items: items
  };
}

/*
 * upsertIndex(index|null, entry) -> a new index. The entry replaces one with the same id, or is
 * added after the last museum list (so Frame Crop entries stay at the end of Home).
 */
function upsertIndex(index, entry) {
  const base = index && Array.isArray(index.collections)
    ? index
    : { format: FrameListFormat.FORMAT_INDEX, version: FrameListFormat.VERSION, collections: [] };
  const collections = base.collections.map((c) => Object.assign({}, c));
  const at = collections.findIndex((c) => c && c.id === entry.id);
  const copy = Object.assign({}, entry);
  if (at !== -1) {
    collections[at] = copy;
  } else {
    let lastList = -1;
    collections.forEach((c, i) => {
      if (c && c.kind === 'list') {
        lastList = i;
      }
    });
    collections.splice(lastList + 1, 0, copy);
  }
  return { format: FrameListFormat.FORMAT_INDEX, version: FrameListFormat.VERSION, collections: collections };
}

function parseArgs(argv) {
  const out = { type: 'Painting', limit: 100, min: 3, subtitle: MUSEUM };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const v = argv[i + 1];
    switch (a) {
      case '--artist': out.artist = v; i += 1; break;
      case '--id': out.id = v; i += 1; break;
      case '--title': out.title = v; i += 1; break;
      case '--subtitle': out.subtitle = v; i += 1; break;
      case '--type': out.type = v; i += 1; break;
      case '--limit': out.limit = Number(v); i += 1; break;
      case '--min': out.min = Number(v); i += 1; break;
      default: throw new Error('Unknown option ' + a + '.');
    }
  }
  if (typeof out.artist !== 'string' || !out.artist.trim()) {
    throw new Error('--artist is needed, for example --artist \'Claude Monet\'.');
  }
  if (typeof out.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(out.id)) {
    throw new Error('--id is needed: lower-case letters, digits and hyphens, for example cleveland-monet.');
  }
  if (typeof out.title !== 'string' || !out.title.trim()) {
    out.title = out.artist.trim();
  }
  if (!Number.isInteger(out.limit) || out.limit < 1 || out.limit > 1000) {
    throw new Error('--limit must be a whole number from 1 to 1000.');
  }
  if (!Number.isInteger(out.min) || out.min < 1) {
    throw new Error('--min must be a whole number of 1 or more.');
  }
  return out;
}

async function fetchAll(args, fetchFn, log) {
  const records = [];
  let skip = 0;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const url = buildQueryUrl({ artist: args.artist, type: args.type, limit: args.limit, skip: skip });
    const res = await fetchFn(url, { method: 'GET', redirect: 'error', headers: { accept: 'application/json' } });
    if (!res || res.status !== 200) {
      throw new Error('The museum answered ' + (res ? res.status : 'nothing') + ' for page ' + (page + 1) + '.');
    }
    const json = await res.json();
    const data = json && Array.isArray(json.data) ? json.data : null;
    if (!data) {
      throw new Error('The museum answer for page ' + (page + 1) + ' has no data list.');
    }
    records.push(...data);
    const total = json.info && Number.isInteger(json.info.total) ? json.info.total : null;
    log('Page ' + (page + 1) + ': ' + data.length + ' records' + (total !== null ? ' of ' + total : '') + '.');
    if (data.length < args.limit || (total !== null && records.length >= total)) {
      return records;
    }
    skip += args.limit;
  }
  log('Stopped after ' + MAX_PAGES + ' pages.');
  return records;
}

/*
 * main(argv, deps { fetch, writeFile, readFile, now, log, listsDir, outFile }) -> Promise<exit code>.
 * 0 written; 1 failed; 3 skipped (fewer than --min usable works, nothing written).
 */
async function main(argv, deps) {
  const d = deps || {};
  const log = d.log || ((line) => process.stdout.write(line + '\n'));
  const fetchFn = d.fetch || globalThis.fetch;
  const readFile = d.readFile || ((p) => fs.readFileSync(p, 'utf8'));
  const writeFile = d.writeFile || ((p, text) => fs.writeFileSync(p, text, 'utf8'));
  const now = d.now || (() => new Date());
  const listsDir = d.listsDir || LISTS_DIR;
  let args;
  try {
    args = parseArgs(argv || []);
  } catch (e) {
    log(e.message);
    return 1;
  }
  try {
    const records = await fetchAll(args, fetchFn, log);
    const items = itemsFromApi({ data: records }, {
      artist: args.artist,
      id: args.id,
      onSkip: (line) => log('  ' + line)
    });
    if (items.length < args.min) {
      log('Skipped ' + args.artist + ': only ' + items.length + ' usable works (at least ' + args.min +
        ' are needed). Nothing was written.');
      return 3;
    }
    const madeAt = now().toISOString().slice(0, 10);
    const list = listFromItems({ id: args.id, title: args.title.trim(), madeAt: madeAt }, items);
    const check = FrameListFormat.validateList(list, args.id);
    if (!check.ok || check.problems.length) {
      throw new Error('The list did not pass the checks: ' + check.problems.join(' '));
    }
    const file = args.id + '.json';
    writeFile(path.join(listsDir, file), JSON.stringify(list, null, 2) + '\n');
    let index = null;
    try {
      index = JSON.parse(readFile(path.join(listsDir, 'index.json')));
    } catch (e) {
      index = null;
    }
    const next = upsertIndex(index, {
      id: args.id,
      kind: 'list',
      title: args.title.trim(),
      subtitle: args.subtitle,
      file: file,
      count: items.length
    });
    const ci = FrameListFormat.validateIndex(next);
    if (!ci.ok || ci.problems.length) {
      throw new Error('The index did not pass the checks: ' + ci.problems.join(' '));
    }
    writeFile(path.join(listsDir, 'index.json'), JSON.stringify(next, null, 2) + '\n');
    log('Wrote lists/' + file + ' with ' + items.length + ' works and updated lists/index.json.');
    bundleLists.main({ readFile: readFile, writeFile: writeFile, listsDir: listsDir, outFile: d.outFile, log: log });
    return 0;
  } catch (e) {
    log('Could not make the list: ' + e.message);
    return 1;
  }
}

module.exports = { buildQueryUrl, itemsFromApi, listFromItems, upsertIndex, parseArgs, main, fitFor, creatorName, API_URL, FIELDS };

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
