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
  const inFolder = (await readdir('content/gifts')).filter((f) => MIME[path.extname(f).slice(1).toLowerCase()]);
  const downloads = list.filter((g) => g.type === 'download').length;
  const stem = (f) => path.parse(String(f)).name.trim().toLowerCase();
  for (const g of list) {
    if (g.type !== 'download') continue;
    // the name as written, else the same name with another ending (.jpeg/.jpg/none), else the only file there is
    const want = String(g.file || '').trim();
    const file = inFolder.find((f) => f.toLowerCase() === want.toLowerCase()) || inFolder.find((f) => want && stem(f) === stem(want))
      || (downloads === 1 && inFolder.length === 1 ? inFolder[0] : null);
    if (!file) { console.log(`  ! gift "${g.title}": no file "${want}" in content/gifts/ (there is: ${inFolder.join(', ') || 'nothing'}), showing it as empty`); g.type = 'empty'; continue; }
    const src = await readFile(path.join('content/gifts', file));
    console.log(`  gift "${g.title}": ${file}`);
    g.file = file; g.id = sha(src) + '-g'; g.name = file; g.mime = MIME[path.extname(g.file).slice(1).toLowerCase()] || 'application/octet-stream';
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
    const m = path.parse(f).name.match(/img\s*([1-8])/i);   // img1.png, Img3.PNG, 1797442076002_img2.png ... all fine
    if (!m) { console.log(`  ! decor1: "${f}" is not named img1 to img8, ignored`); continue; }
    const name = 'img' + m[1];
    const src = await readFile(path.join(dir, f)), id = sha(src);
    // the bars and boxes are a bit see-through in the mockup; files saved solid get the same look
    const soften = async (input) => {
      const { data, info } = await sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      if (name === 'img7') clearGrey(data, info.width, info.height);
      const soft = { img1: .65, img3: .78, img4: .82, img5: .6 }[name];
      const middle = data[(Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * 4 + 3];
      if (soft && middle >= 250) for (let i = 3; i < data.length; i += 4) data[i] = Math.round(data[i] * soft);
      return sharp(data, { raw: info }).png().toBuffer();
    };
    await ensure(`${id}-q`, async () => name === 'img6' ? cutMargins(src)
      : sharp(await soften(src)).resize({ width: 1600, withoutEnlargement: true }).webp({ quality: 92, alphaQuality: 100 }).toBuffer());
    out[name] = `${id}-q`;
    if (name === 'img3') {
      // "img3m": the box texture as ONE period that runs purple->yellow and then yellow->purple (mirrored),
      // so repeating it downwards alternates instead of jumping from yellow straight back to purple.
      // The mirror axes go through the middle of the first and last checker row, so the checker never doubles up.
      const { width, height } = await sharp(src).metadata();
      const w = width - 4, h = height - 4, row = h / 10, half = Math.round(row / 2), L = Math.round(row * 9);   // 2px outline trimmed, 10 checker rows
      await ensure(`${id}-qm`, async () => {
        const A = await sharp(src).extract({ left: 2, top: 2 + half, width: w, height: L }).png().toBuffer();
        const B = await sharp(A).flip().png().toBuffer();
        const part = (img, top, hh) => sharp(img).extract({ left: 0, top, width: w, height: hh }).png().toBuffer();
        const [t1, t2] = await Promise.all([part(B, L - half, half), part(B, 0, L - half)]);
        const both = await sharp({ create: { width: w, height: 2 * L, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
          .composite([{ input: t1, left: 0, top: 0 }, { input: A, left: 0, top: half }, { input: t2, left: 0, top: half + L }])
          .png().toBuffer();
        return sharp(await soften(both)).webp({ quality: 92, alphaQuality: 100 }).toBuffer();
      });
      out.img3m = `${id}-qm`;
    }
  }
  console.log('  drawings art: ' + (Object.keys(out).join(', ') || '(none yet, put img1 to img8 in content/decor1/)'));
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
// How far apart the lines of a grid picture are, across and down (0 if it has no regular grid).
async function gridCell(src) {
  const { data, info } = await sharp(src).flatten({ background: '#fff' }).greyscale().raw().toBuffer({ resolveWithObject: true });
  const period = (length, other, at) => {
    const line = Array.from({ length }, (_, i) => { let sum = 0; for (let j = 0; j < other; j++) sum += data[at(i, j) * info.channels]; return sum / other; });
    const reach = Math.max(8, length >> 4);
    const flat = line.map((v, i) => { const near = line.slice(Math.max(0, i - reach), i + reach + 1); return v - near.reduce((a, b) => a + b, 0) / near.length; });
    const match = [];
    for (let lag = 0; lag <= length / 3; lag++) { let sum = 0; for (let i = 0; i + lag < length; i++) sum += flat[i] * flat[i + lag]; match[lag] = sum / (length - lag); }
    let top = 0;
    for (let lag = 6; lag < match.length; lag++) top = Math.max(top, match[lag]);
    if (top < match[0] * 0.25) return 0;
    for (let lag = 6; lag < match.length - 1; lag++) if (match[lag] >= top * 0.7 && match[lag] >= match[lag - 1] && match[lag] >= match[lag + 1]) return lag;
    return 0;
  };
  return { x: period(info.width, info.height, (i, j) => j * info.width + i), y: period(info.height, info.width, (i, j) => i * info.width + j), width: info.width, height: info.height };
}

// A grid picture that was saved stretched gets its squares made square again (the width stays as it is).
async function squareGrid(src, label) {
  const small = await sharp(src).resize({ width: 1600, withoutEnlargement: true }).png().toBuffer();
  const cell = await gridCell(small), ratio = cell.x && cell.y ? cell.x / cell.y : 1;
  const fix = Math.abs(ratio - 1) > 0.06 && ratio > 0.4 && ratio < 2.5;
  if (fix) console.log(`  ${label}: its squares were stretched (${cell.x} x ${cell.y}), made square`);
  const pic = fix ? sharp(small).resize({ width: cell.width, height: Math.round(cell.height * ratio), fit: 'fill' }) : sharp(small);
  return pic.webp({ quality: 92, alphaQuality: 100 }).toBuffer();
}

async function decor2() {
  const dir = 'content/decor2';
  await mkdir(dir, { recursive: true });
  const out = {};
  for (const f of (await readdir(dir)).filter((f) => IMG.test(f))) {
    const base = path.parse(f).name;
    const m = base.match(/image\s*(1[0-2]|[1-69])(?!\d)/i);                  // Image1.png, image12.PNG ... all fine
    if (/(^|[^a-z])lo ?1$/i.test(base)) {                                    // the fading checker strip, kept purple-end up
      const src = await readFile(path.join(dir, f)), id = sha(src);
      await ensure(`${id}-strip`, async () => {
        let pic = await cutMargins(src);
        const size = await sharp(pic).metadata();
        if (size.width > size.height) pic = await sharp(pic).rotate(90).png().toBuffer();
        const { data, info } = await sharp(pic).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        const green = (from, to) => {
          let sum = 0, n = 0;
          for (let i = Math.floor(info.height * from) * info.width * 4; i < Math.floor(info.height * to) * info.width * 4; i += 4)
            if (data[i + 3] > 40) { sum += data[i + 1] - (data[i] + data[i + 2]) / 2; n++; }
          return n ? sum / n : 0;
        };
        const out2 = sharp(pic);
        if (green(0, 0.3) > green(0.7, 1)) out2.flip();
        return out2.resize({ height: 1400, withoutEnlargement: true }).webp({ quality: 94, alphaQuality: 100 }).toBuffer();
      });
      out.lo1 = `${id}-strip`;
      continue;
    }
    const leafName = base.match(/(leafbro|mcleaf|loh|leaf|^box)$/i)?.[1].toLowerCase();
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
    if (name === 'img2' || name === 'img6') {                                 // the green grid panel and the purple background
      await ensure(`${id}-sq`, () => squareGrid(src, f));
      out[name] = `${id}-sq`;
      continue;
    }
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
  const missing = ['img1', 'img2', 'img3', 'img4', 'img5', 'img6', 'img9', 'img10', 'img11', 'img12', 'leaf', 'leafbro', 'loh', 'mcleaf', 'lo1', 'box'].filter((n) => !out[n]);
  if (missing.length) console.log('  ! home art MISSING from content/decor2: ' + missing.join(', '));
  console.log('  home art: ' + (Object.keys(out).filter((k) => !k.endsWith('Ratio')).join(', ') || '(none yet, put Image1-6, Image9-12, leaf, leafbro, loh, mcleaf in content/decor2/)'));
  return out;
}

// Little things page art: content/decor4/ -> k1 ... k14
//   k1 top bar + shelves, k2 small right box, k3 title box, k4/k5 the two labels, k6/k7/k8 big panels,
//   k9 letter tile, k10 envelope, k11 gift, k12 side strips, k13 background, k14 gift tile
const SOFT = { k1: 0.65, k2: 0.7, k3: 0.75, k4: 0.9, k5: 0.9, k6: 0.55, k7: 0.55, k8: 0.55, k9: 0.5, k14: 0.5 };   // how see-through each box is in the mockup
// some pictures come with flat grey corners instead of see-through ones: clear the grey that touches the edge
function clearGrey(data, w, h) {
  const grey = (i) => data[i * 4 + 3] > 250 && [0, 1, 2].every((c) => Math.abs(data[i * 4 + c] - 128) < 14);
  if (![0, w - 1, w * (h - 1), w * h - 1].every(grey)) return;
  const todo = [];
  for (let x = 0; x < w; x++) todo.push(x, w * (h - 1) + x);
  for (let y = 0; y < h; y++) todo.push(y * w, y * w + w - 1);
  while (todo.length) {
    const i = todo.pop();
    if (!grey(i)) continue;
    data[i * 4 + 3] = 0;
    const x = i % w;
    if (x > 0) todo.push(i - 1); if (x < w - 1) todo.push(i + 1); if (i >= w) todo.push(i - w); if (i < w * (h - 1)) todo.push(i + w);
  }
}
async function decor4() {
  const dir = 'content/decor4';
  await mkdir(dir, { recursive: true });
  const out = {};
  for (const f of (await readdir(dir)).filter((f) => IMG.test(f))) {
    const name = path.parse(f).name.match(/(k(1[0-4]|[1-9])|dot)$/i)?.[0].toLowerCase();
    if (!name) { console.log(`  ! decor4: "${f}" is not a known name, ignored`); continue; }
    const src = await readFile(path.join(dir, f)), id = sha(src) + '-' + name;
    const pixels = async () => {
      const { data, info } = await sharp(src).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      clearGrey(data, info.width, info.height);
      return { data, info };
    };
    const webp = (data, info) => sharp(data, { raw: info }).webp({ quality: 92, alphaQuality: 100 }).toBuffer();
    await ensure(id, async () => {
      if (name === 'dot') return sharp(src).resize({ width: 1200, withoutEnlargement: true }).webp({ quality: 92 }).toBuffer();
      if (name === 'k13') return sharp(src).resize({ width: 1920, withoutEnlargement: true }).webp({ quality: 90 }).toBuffer();
      const { data, info } = await pixels();
      if (name === 'k10' || name === 'k11') return cutMargins(await sharp(data, { raw: info }).png().toBuffer());
      const middle = data[(Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * 4 + 3];
      if (SOFT[name] && middle >= 250) for (let i = 3; i < data.length; i += 4) data[i] = Math.round(data[i] * SOFT[name]);
      return webp(data, info);
    });
    out[name] = id;
    if (name === 'k1') {                       // the shelves use the same picture, but solid
      await ensure(id + '-solid', async () => { const { data, info } = await pixels(); return webp(data, info); });
      out.k1solid = id + '-solid';
    }
  }
  const missing = Array.from({ length: 14 }, (_, i) => 'k' + (i + 1)).filter((n) => !out[n]);
  if (missing.length) console.log('  ! little things art MISSING from content/decor4: ' + missing.join(', '));
  console.log('  little things art: ' + (Object.keys(out).join(', ') || '(none yet)'));
  return out;
}

// snowman hair: content/details/ -> a picture with "teto" in its name and one with "miku" (see-through background)
async function details() {
  const dir = 'content/details';
  await mkdir(dir, { recursive: true });
  const out = {};
  for (const f of (await readdir(dir)).filter((f) => IMG.test(f))) {
    const stem = path.parse(f).name.trim();
    const bar = stem.match(/^(image\s*\d+|h[123])$/i)?.[0].replace(/\s/g, '').toLowerCase();   // top bar pieces: Image1 ... Image23, h1 h2 h3
    if (bar) {
      const src = await readFile(path.join(dir, f)), id = sha(src) + '-bar';
      await ensure(id, async () => {
        const { data, info } = await sharp(src).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        clearGrey(data, info.width, info.height);          // grey corners left over from saving a shape as a picture
        const middle = data[(Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * 4 + 3];
        // the green (Image2) and sunset (Image3) strips are paler in the mockup than a solid file
        if ((bar === 'image2' || bar === 'image3') && middle >= 250) for (let i = 0; i < data.length; i += 4) for (let c = 0; c < 3; c++) data[i + c] = Math.round(data[i + c] * .65 + 255 * .35);
        const png = await sharp(data, { raw: info }).png().toBuffer();
        return sharp(await cutMargins(png)).resize({ width: 1600, withoutEnlargement: true }).webp({ quality: 94, alphaQuality: 100 }).toBuffer();
      });
      out[bar] = id;
      continue;
    }
    if (/^(sh[123]|sign)$/i.test(stem)) {                  // the little side shelves (sh1 sh2 sh3) and the board of the placeable sign
      const src = await readFile(path.join(dir, f)), id = sha(src) + '-deco';
      await ensure(id, async () => sharp(await cutMargins(src)).resize({ width: 800, withoutEnlargement: true, kernel: 'nearest' }).webp({ quality: 94, alphaQuality: 100 }).toBuffer());
      out[stem.toLowerCase()] = id;
      continue;
    }
    const name = stem.match(/teto|miku/i)?.[0].toLowerCase();
    if (!name) continue;                                   // other pictures in here are not used yet
    const src = await readFile(path.join(dir, f)), id = sha(src) + '-hair';
    await ensure(id, async () => sharp(await cutMargins(src)).resize({ height: 900, width: 900, fit: 'inside', withoutEnlargement: true }).webp({ quality: 92, alphaQuality: 100 }).toBuffer());
    out[name] = id;
  }
  console.log('  snowman hair: ' + (['teto', 'miku'].filter((n) => out[n]).join(', ') || '(none, put "teto hair" and "miku hair" in content/details)'));
  const missing = [...Array.from({ length: 24 }, (_, i) => 'image' + (i + 1)), 'h1', 'h2', 'h3'].filter((n) => !out[n]);
  const deco = ['sh1', 'sh2', 'sh3', 'sign'].filter((n) => !out[n]);
  console.log('  shelves and sign: ' + (deco.length ? 'MISSING ' + deco.join(', ') + ' (content/details)' : 'all there'));
  console.log('  top bar pieces: ' + (missing.length ? 'MISSING ' + missing.join(', ') : 'all there'));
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
  decor4: await decor4(),
  details: await details(),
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
