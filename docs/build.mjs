// Compresses images and keeps encrypted songs under 1 MB in docs/data/.
// Run with:  npm run build
import { readdir, readFile, writeFile, mkdir, stat, access, unlink, mkdtemp, rm } from 'node:fs/promises';
import { createHash, randomBytes, pbkdf2Sync, createCipheriv, createDecipheriv } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promptHidden } from '../hidden-prompt.js';
import sharp from 'sharp';
import ffmpegPath from 'ffmpeg-static';

const ITER = 600000;
const DATA = 'docs/data';
const ENCRYPTION_OVERHEAD = 12 + 16;
const SONG_SIZE_LIMIT = 900 * 1024;
const SONG_RAW_LIMIT = 1_000_000 - ENCRYPTION_OVERHEAD;
const execFileAsync = promisify(execFile);
const IMG = /\.(jpe?g|png|webp|gif|bmp|tiff?)$/i;
const sha = (b) => createHash('sha256').update(b).digest('hex').slice(0, 20);
const exists = (p) => access(p).then(() => true, () => false);

// ---- passphrase + key ----
let pass = process.env.PASSPHRASE;
if (!pass) {
  try { pass = await promptHidden('Passphrase: '); }
  catch (error) {
    if (error.code === 'ABORT_ERR') process.exit(130);
    throw error;
  }
}
if (pass.length < 12) { console.error('Too short. Use 4+ random words (12+ characters).'); process.exit(1); }

await mkdir(DATA, { recursive: true });
const saltFile = 'docs/salt.txt';
if (!(await exists(saltFile))) await writeFile(saltFile, randomBytes(16).toString('base64'));
const salt = Buffer.from((await readFile(saltFile, 'utf8')).trim(), 'base64');
const km = pbkdf2Sync(pass, salt, ITER, 64, 'sha256'); // first 32 bytes = encryption key, last 32 = shared Supabase password
const key = km.subarray(0, 32);
const authPw = km.subarray(32).toString('hex');

const encrypt = (buf) => {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(buf), c.final()]);
  return Buffer.concat([iv, ct, c.getAuthTag()]); // iv | ciphertext | tag
};
const decrypt = (buf) => {
  const d = createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(buf.length - 16));
  return Buffer.concat([d.update(buf.subarray(12, buf.length - 16)), d.final()]);
};

// If a site already exists, make sure this is the same passphrase.
const manifestFile = `${DATA}/manifest.enc`;
let oldManifest = null;
if (await exists(manifestFile)) {
  try { oldManifest = decrypt(await readFile(manifestFile)).toString(); }
  catch {
    console.error('\nThis passphrase does not match the existing site.\n' +
      'If you want a NEW passphrase, delete docs/salt.txt and everything inside docs/data/, then run again.');
    process.exit(1);
  }
}

// ---- helpers ----
const used = new Set(['manifest.enc']);
async function ensure(name, make) {
  used.add(`${name}.enc`);
  const out = `${DATA}/${name}.enc`;
  if (await exists(out)) return;            // already built: skip (keeps git small)
  await writeFile(out, encrypt(await make()));
  console.log('  + ' + name);
}

async function images(section) {
  const dir = `content/${section}`;
  await mkdir(dir, { recursive: true });
  const metaFile = `content/${section}.json`;   // edit this file: title, date, frame colour per image
  const meta = (await exists(metaFile)) ? JSON.parse(await readFile(metaFile, 'utf8')) : {};
  const items = [];
  for (const f of (await readdir(dir)).filter((f) => IMG.test(f))) {
    const p = path.join(dir, f);
    const src = await readFile(p);
    const st = await stat(p);
    const id = sha(src);
    const base = () => sharp(src).rotate();
    await ensure(`${id}-t`, () => base().resize({ width: 400, withoutEnlargement: true }).webp({ quality: 70 }).toBuffer());
    await ensure(`${id}-f`, () => base().resize({ width: 1600, withoutEnlargement: true }).webp({ quality: 80 }).toBuffer());
    const m = (meta[f] ??= { title: path.parse(f).name.replace(/[-_]+/g, ' '), date: new Date(st.mtimeMs).toISOString().slice(0, 10), frame: '#9b6dff' });
    items.push({ id, title: m.title, date: m.date, frame: m.frame });
  }
  await writeFile(metaFile, JSON.stringify(meta, null, 2));
  return items.sort((a, b) => b.date.localeCompare(a.date));
}

async function stickers() {
  const dir = 'content/stickers';
  await mkdir(dir, { recursive: true });
  const items = [];
  for (const f of (await readdir(dir)).filter((f) => IMG.test(f))) {
    const src = await readFile(path.join(dir, f)); const id = sha(src);
    await ensure(`${id}-s`, () => sharp(src).resize({ width: 320, height: 320, fit: 'inside', withoutEnlargement: true }).webp({ quality: 85, alphaQuality: 100 }).toBuffer());
    items.push({ id });
  }
  return items;
}

const AUDIO = /\.(mp3|m4a|aac|ogg|oga|wav|flac|webm)$/i;
const SONG_MIME = { mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg', wav: 'audio/wav', flac: 'audio/flac', webm: 'audio/webm' };
async function compressSong(src, filename) {
  if (!ffmpegPath) throw new Error('FFmpeg is unavailable; cannot compress songs on this platform.');
  const dir = await mkdtemp(path.join(tmpdir(), 'our-place-song-'));
  const input = path.join(dir, `input${path.extname(filename).toLowerCase()}`);
  const output = path.join(dir, 'output.ogg');
  try {
    await writeFile(input, src);
    let bitrate = 64;
    while (bitrate >= 16) {
      try {
        await execFileAsync(ffmpegPath, [
          '-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-i', input,
          '-vn', '-ac', '1', '-codec:a', 'libopus', '-b:a', `${bitrate}k`,
          '-vbr', 'constrained', '-application', 'audio', '-map_metadata', '-1', output,
        ], { windowsHide: true });
      } catch (error) {
        throw new Error(`Could not compress song "${filename}": ${error.stderr || error.message}`, { cause: error });
      }
      const compressed = await readFile(output);
      if (compressed.length <= SONG_SIZE_LIMIT && compressed.length < src.length) return compressed;
      if (bitrate === 16) break;
      bitrate = Math.max(16, Math.floor(bitrate * 0.85));
    }
    throw new Error(`Could not compress song "${filename}" below 900 KB without reducing it below 16 kbps.`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
async function songs() {
  const dir = 'content/songs';
  await mkdir(dir, { recursive: true });
  const files = await readdir(dir);
  const covers = new Map(files.filter((f) => IMG.test(f)).map((f) => [path.parse(f).name.toLowerCase(), f]));
  const items = [];
  for (const f of files.filter((name) => AUDIO.test(name))) {
    const src = await readFile(path.join(dir, f));
    let data = src, mime;
    if (src.length > SONG_SIZE_LIMIT) {
      const smaller = await compressSong(src, f);
      if (smaller.length >= src.length) throw new Error(`Compressed song "${f}" is not smaller than its source.`);
      if (smaller.length > SONG_RAW_LIMIT) throw new Error(`Compressed song "${f}" exceeds the 1 MB encrypted asset limit.`);
      data = smaller; mime = 'audio/ogg';
    }
    const id = sha(data) + '-song';
    await ensure(id, () => data);
    const coverFile = covers.get(path.parse(f).name.toLowerCase());
    let cover;
    if (coverFile) {
      const image = await readFile(path.join(dir, coverFile));
      cover = sha(image);
      await ensure(`${cover}-sc`, () => sharp(image).resize({ width: 480, height: 480, fit: 'cover', withoutEnlargement: true }).webp({ quality: 78 }).toBuffer());
    }
    const ext = path.extname(f).slice(1).toLowerCase();
    items.push({ id, title: path.parse(f).name.replace(/[-_]+/g, ' '), mime: mime || SONG_MIME[ext] || 'application/octet-stream', cover });
  }
  return items;
}

async function gifts() {
  const f = 'content/gifts.json';              // your gift boxes: edit this file
  await mkdir('content/gifts', { recursive: true });
  if (!(await exists(f))) await writeFile(f, JSON.stringify([
    { type: 'download', title: 'A picture for you', file: 'put-your-image-here.jpg', note: 'There is more to this picture than meets the eye.' },
    { type: 'wordle', title: 'Guess it', word: 'change', hint: 'Edit content/gifts.json to set your own word.', reward: 'You got it! 💜' },
    { type: 'empty', title: 'Later…' },
    { type: 'letter', title: 'A tiny letter', from: 'Me', unlock: '', text: 'Edit me in content/gifts.json.' },
  ], null, 2));
  const list = JSON.parse(await readFile(f, 'utf8'));
  const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf', mp3: 'audio/mpeg' };
  for (const g of list) {
    if (g.type !== 'download') continue;
    const p = path.join('content/gifts', g.file || '');
    if (!g.file || !(await exists(p))) { console.log(`  ! gift "${g.title}": no file "${g.file}" in content/gifts/, showing it as empty`); g.type = 'empty'; continue; }
    const src = await readFile(p);
    g.id = sha(src) + '-g'; g.name = g.file; g.mime = MIME[path.extname(g.file).slice(1).toLowerCase()] || 'application/octet-stream';
    await ensure(g.id, async () => src);       // original bytes on purpose: metadata stays intact
  }
  return list;
}

const DECOR = ['bg', 'bg-tile', 'window', 'titlebar', 'lace-top', 'lace-bottom', 'bow', 'frame', 'envelope', 'giftbox', 'paper'];
async function decor() {
  const dir = 'content/decor';                 // drop decoration images here, named exactly like the list above
  await mkdir(dir, { recursive: true });
  const readme = `${dir}/README.txt`;
  if (!(await exists(readme))) await writeFile(readme, 'Name your images exactly like this (png, jpg or webp), then run: npm run build\n\n' + DECOR.join('\n') + '\n');
  const out = {};
  for (const f of (await readdir(dir)).filter((f) => IMG.test(f))) {
    const name = path.parse(f).name.toLowerCase();
    if (!DECOR.includes(name)) { console.log(`  ! decor: "${f}" is not a known name, ignored (known: ${DECOR.join(', ')})`); continue; }
    const src = await readFile(path.join(dir, f)), id = sha(src), cap = name === 'bg' ? 1920 : name === 'bg-tile' ? 600 : 1400;
    await ensure(`${id}-d`, () => sharp(src).resize({ width: cap, withoutEnlargement: true }).webp({ quality: 85, alphaQuality: 100 }).toBuffer());
    out[name] = id;
  }
  return out;
}


// Drawings page art: content/decor1/img1 ... img7 (png / webp / jpg). Transparency is kept.
// img3 also gets a mirrored copy ("img3m") so it can repeat downwards, alternating purple->yellow / yellow->purple.
async function decor1() {
  const dir = 'content/decor1';
  await mkdir(dir, { recursive: true });
  const out = {};
  for (const f of (await readdir(dir)).filter((f) => IMG.test(f))) {
    const m = path.parse(f).name.match(/img\s*([1-7])/i);   // img1.png, Img3.PNG, 1797442076002_img2.png ... all fine
    if (!m) { console.log(`  ! decor1: "${f}" is not named img1 to img7, ignored`); continue; }
    const name = 'img' + m[1];
    const src = await readFile(path.join(dir, f)), id = sha(src);
    const keep = () => sharp(src).resize({ width: 1600, withoutEnlargement: true }).webp({ quality: 92, alphaQuality: 100 }).toBuffer();
    await ensure(`${id}-p`, keep);
    out[name] = `${id}-p`;
    if (name === 'img3') {
      // "img3m": the box texture as ONE period that runs purple->yellow and then yellow->purple (mirrored),
      // so repeating it downwards alternates instead of jumping from yellow straight back to purple.
      // The mirror axes go through the middle of the first and last checker row, so the checker never doubles up.
      const { width, height } = await sharp(src).metadata();
      const w = width - 4, h = height - 4, row = h / 10, half = Math.round(row / 2), L = Math.round(row * 9);   // 2px outline trimmed, 10 checker rows
      await ensure(`${id}-pm`, async () => {
        const A = await sharp(src).extract({ left: 2, top: 2 + half, width: w, height: L }).png().toBuffer();
        const B = await sharp(A).flip().png().toBuffer();
        const part = (img, top, hh) => sharp(img).extract({ left: 0, top, width: w, height: hh }).png().toBuffer();
        const [t1, t2] = await Promise.all([part(B, L - half, half), part(B, 0, L - half)]);
        return sharp({ create: { width: w, height: 2 * L, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
          .composite([{ input: t1, left: 0, top: 0 }, { input: A, left: 0, top: half }, { input: t2, left: 0, top: half + L }])
          .webp({ quality: 92, alphaQuality: 100 }).toBuffer();
      });
      out.img3m = `${id}-pm`;
    }
  }
  console.log('  drawings art: ' + (Object.keys(out).join(', ') || '(none yet, put img1 to img7 in content/decor1/)'));
  return out;
}

// Cuts off only the fully see-through margins (coloured borders are kept). Works with any version of sharp.
async function cutMargins(src) {
  const { data, info } = await sharp(src).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let left = info.width, top = info.height, right = -1, bottom = -1;
  for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) {
    if (data[(y * info.width + x) * info.channels + info.channels - 1] <= 10) continue;
    left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
  }
  const image = right < 0 ? sharp(src) : sharp(src).extract({ left, top, width: right - left + 1, height: bottom - top + 1 });
  return image.webp({ quality: 92, alphaQuality: 100 }).toBuffer();
}

// Home page art: content/decor2/ (png / webp / jpg). Transparency is kept.
//   Image1 = the two checkerboards (one file): the build cuts it into "img1t" (top, small) and "img1b" (bottom, big)
//   Image2 = green grid panel, Image3 = plaid top strip, Image4 = pill (search bar),
//   Image5 = the two angled boxes with the flowers (storage + days of us), Image6 = purple page background,
//   Image9 = side checker strip, Image10 = three purple squares, Image11 = big olive bar, Image12 = thin olive bar,
//   leaf = side vines, leafbro = hanging garland, loh = berry vine, mcleaf = pixel leaves
async function decor2() {
  const dir = 'content/decor2';
  await mkdir(dir, { recursive: true });
  const out = {};
  for (const f of (await readdir(dir)).filter((f) => IMG.test(f))) {
    const base = path.parse(f).name;
    const m = base.match(/image\s*(1[0-2]|[1-69])(?!\d)/i);                  // Image1.png, image12.PNG ... all fine
    const leafName = base.match(/(leafbro|mcleaf|loh|leaf)$/i)?.[1].toLowerCase();
    if (!m && !leafName) { console.log(`  ! decor2: "${f}" is not a known name, ignored`); continue; }
    const name = m ? 'img' + m[1] : leafName;
    if (leafName || ['img10', 'img11', 'img12'].includes(name)) {
      // cut off empty transparent margins, so each picture lands exactly where the mockup has it
      const src = await readFile(path.join(dir, f)), id = sha(src);
      await ensure(`${id}-v`, () => cutMargins(src));
      out[name] = `${id}-v`;
      continue;
    }
    const src = await readFile(path.join(dir, f)), id = sha(src);
    await ensure(`${id}-h`, () => sharp(src).resize({ width: 1600, withoutEnlargement: true }).webp({ quality: 92, alphaQuality: 100 }).toBuffer());
    out[name] = `${id}-h`;
    if (name === 'img1') {
      // find the two blocks by looking for the fully transparent rows between them
      const { data, info } = await sharp(src).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      const rows = [];
      for (let y = 0, start = -1; y <= info.height; y++) {
        let solid = false;
        if (y < info.height) for (let x = 0; x < info.width && !solid; x++) solid = data[(y * info.width + x) * info.channels + info.channels - 1] > 10;
        if (solid && start < 0) start = y;
        if (!solid && start >= 0) { rows.push([start, y - 1]); start = -1; }
      }
      if (rows.length >= 2) {
        for (const [key, [a, b]] of [['img1t', rows[0]], ['img1b', rows[rows.length - 1]]]) {
          await ensure(`${id}-${key}`, () => sharp(src).extract({ left: 0, top: a, width: info.width, height: b - a + 1 }).webp({ quality: 92, alphaQuality: 100 }).toBuffer());
          out[key] = `${id}-${key}`;
          out[key + 'Ratio'] = (info.width / (b - a + 1)).toFixed(4);
        }
      } else console.log('  ! decor2: could not find two checkerboards in Image1 (expected a transparent gap between them)');
    }
  }
  const missing = ['img1', 'img2', 'img3', 'img4', 'img5', 'img6', 'img9', 'img10', 'img11', 'img12', 'leaf', 'leafbro', 'loh', 'mcleaf'].filter((n) => !out[n]);
  if (missing.length) console.log('  ! home art MISSING from content/decor2: ' + missing.join(', '));
  console.log('  home art: ' + (Object.keys(out).filter((k) => !k.endsWith('Ratio')).join(', ') || '(none yet, put Image1-6, Image9-12, leaf, leafbro, loh, mcleaf in content/decor2/)'));
  return out;
}

// Little things page art: content/decor3/ -> gift, letter1, lo1 ... lo7
//   lo1 side strips, lo2 top bar, lo3 title bar, lo4 big panel, lo5 background, lo6 letter tile, lo7 gift tile
const SOFT = { lo2: 0.7, lo3: 0.6, lo4: 0.55, lo6: 0.5, lo7: 0.55 };   // how see-through each box is in the mockup
async function decor3() {
  const dir = 'content/decor3';
  await mkdir(dir, { recursive: true });
  const out = {};
  for (const f of (await readdir(dir)).filter((f) => IMG.test(f))) {
    const name = path.parse(f).name.match(/(gift|letter1|lo[1-7])$/i)?.[1].toLowerCase();
    if (!name) { console.log(`  ! decor3: "${f}" is not a known name, ignored`); continue; }
    const src = await readFile(path.join(dir, f)), id = sha(src) + '-' + name;
    await ensure(id, async () => {
      if (name === 'lo1' || name === 'gift' || name === 'letter1') return cutMargins(src);
      if (!SOFT[name]) return sharp(src).resize({ width: 1920, withoutEnlargement: true }).webp({ quality: 88 }).toBuffer();
      const { data, info } = await sharp(src).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      // a solid picture gets the mockup's see-through look; one you already made see-through is left alone
      const middle = data[(Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * 4 + 3];
      if (middle >= 250) for (let i = 3; i < data.length; i += 4) data[i] = Math.round(data[i] * SOFT[name]);
      return sharp(data, { raw: info }).webp({ quality: 92, alphaQuality: 100 }).toBuffer();
    });
    out[name] = id;
  }
  const missing = ['gift', 'letter1', 'lo1', 'lo2', 'lo3', 'lo4', 'lo5', 'lo6', 'lo7'].filter((n) => !out[n]);
  if (missing.length) console.log('  ! little things art MISSING from content/decor3: ' + missing.join(', '));
  console.log('  little things art: ' + (Object.keys(out).join(', ') || '(none yet)'));
  return out;
}

const MC_RESERVED = ['paper', 'crafting', 'hotbar'];
// Minecraft items: content/minecraft/<name>.png (make the background transparent yourself).
async function minecraft() {
  const dir = 'content/minecraft';
  await mkdir(dir, { recursive: true });
  const out = {};
  for (const f of (await readdir(dir)).filter((f) => IMG.test(f))) {
    const name = path.parse(f).name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
    const src = await readFile(path.join(dir, f)), id = sha(src) + '-m';
    const big = ['crafting', 'hotbar', 'paper'].includes(name);   // items are kept as you drew them (just capped in size, pixels stay sharp)
    await ensure(id, () => sharp(src).resize({ width: big ? 900 : 256, height: big ? undefined : 256, fit: 'inside', withoutEnlargement: true, kernel: 'nearest' }).png().toBuffer());
    out[name] = id;
  }
  console.log('  minecraft items: ' + (Object.keys(out).join(', ') || '(none yet, put images in content/minecraft/)'));
  return out;
}

async function letters() {
  const dir = 'content/letters';
  const items = [];
  for (const f of (await readdir(dir)).filter((f) => f.endsWith('.txt'))) {
    const raw = (await readFile(path.join(dir, f), 'utf8')).replace(/\r/g, '');
    const [head, ...rest] = raw.split(/\n---\n/);
    const meta = Object.fromEntries(head.split('\n').filter((l) => l.includes(':'))
      .map((l) => [l.slice(0, l.indexOf(':')).trim(), l.slice(l.indexOf(':') + 1).trim()]));
    const id = sha(raw) + '-l';
    await ensure(id, async () => Buffer.from(rest.join('\n---\n').trim()));
    items.push({ id, title: meta.title || path.parse(f).name, from: meta.from || '', unlock: meta.unlock || '' });
  }
  return items.sort((a, b) => (b.unlock || '').localeCompare(a.unlock || ''));
}

// ---- build ----
console.log('Building…');
const content = {
  gallery: await images('gallery'),
  letters: await letters(),
  stickers: await stickers(),
  songs: await songs(),
  gifts: await gifts(),
  decor: await decor(),
  decor1: await decor1(),
  decor2: await decor2(),
  decor3: await decor3(),
  mc: await minecraft(),
};
let usedBytes = 0;
for (const f of used) if (f !== 'manifest.enc') usedBytes += (await stat(`${DATA}/${f}`)).size;
content.used = usedBytes;
const manifest = JSON.stringify(content);
if (manifest !== oldManifest) await writeFile(manifestFile, encrypt(Buffer.from(manifest)));

for (const f of await readdir(DATA)) if (!used.has(f)) await unlink(`${DATA}/${f}`); // remove stale files
console.log('Done. Now: npm run preview  (then git commit + push)');
console.log('\nShared Supabase account password (only needed once, see LIVE_SETUP.md):\n' + authPw);
