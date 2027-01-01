// Unlocks the built site data (docs/data) back into normal files, in a new folder called "recovered".
// Put this file in the project folder (the one that holds docs and content), then run:  node recover.mjs
// It only reads docs/ and only writes inside recovered/. Everything happens on this computer.
import { readdir, readFile, writeFile, mkdir, access } from 'node:fs/promises';
import { pbkdf2Sync, createDecipheriv } from 'node:crypto';
import path from 'node:path';

const exists = (p) => access(p).then(() => true, () => false);
const DATA = 'docs/data', OUT = 'recovered';
if (!(await exists(`${DATA}/manifest.enc`)) || !(await exists('docs/salt.txt'))) {
  console.error('I cannot find docs/data/manifest.enc and docs/salt.txt. Run this from the folder that holds "docs".');
  process.exit(1);
}

const ask = (question) => new Promise((done) => {          // typing stays invisible
  if (process.env.PASSPHRASE) return done(process.env.PASSPHRASE);
  process.stdout.write(question);
  const input = process.stdin; let text = '';
  input.setRawMode?.(true); input.setEncoding('utf8'); input.resume();
  input.on('data', function read(chunk) {
    for (const ch of chunk) {
      if (ch === '\u0003') process.exit(130);
      if (ch === '\r' || ch === '\n') { input.setRawMode?.(false); input.pause(); input.off('data', read); process.stdout.write('\n'); return done(text); }
      if (ch === '\b' || ch === '\u007f') text = text.slice(0, -1); else if (ch >= ' ') text += ch;
    }
  });
});

const salt = Buffer.from((await readFile('docs/salt.txt', 'utf8')).trim(), 'base64');
const key = pbkdf2Sync(await ask('Passphrase: '), salt, 600000, 64, 'sha256').subarray(0, 32);
const open = (buf) => {
  const d = createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(buf.length - 16));
  return Buffer.concat([d.update(buf.subarray(12, buf.length - 16)), d.final()]);
};

let manifest;
try { manifest = JSON.parse(open(await readFile(`${DATA}/manifest.enc`)).toString()); }
catch { console.error('That passphrase does not open this site. Nothing was written; try again.'); process.exit(1); }

// Every id mentioned in the manifest gets a readable name from where it is mentioned.
const names = new Map();
const clean = (s) => String(s).replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').trim().slice(0, 60) || 'item';
(function walk(node, trail) {
  if (typeof node === 'string') { if (node.length >= 16 && !names.has(node)) names.set(node, trail); return; }
  if (!node || typeof node !== 'object') return;
  for (const [k, v] of Object.entries(node)) {
    const label = Array.isArray(node) ? clean(v?.title || v?.name || v?.file && !/^[0-9a-f]{20}/.test(v.file) && v.file || Number(k) + 1) : clean(k);
    walk(v, ['id', 'file', 'img'].includes(k) ? trail : [...trail, label]);
  }
})(manifest, []);

const kind = (b) => {
  const head = b.subarray(0, 12).toString('latin1');
  if (head.startsWith('\x89PNG')) return 'png';
  if (head.startsWith('\xff\xd8')) return 'jpg';
  if (head.startsWith('GIF8')) return 'gif';
  if (head.startsWith('RIFF') && head.slice(8) === 'WEBP') return 'webp';
  if (head.startsWith('RIFF')) return 'wav';
  if (head.startsWith('OggS')) return 'ogg';
  if (head.startsWith('ID3')) return 'mp3';
  if (head.slice(4, 8) === 'ftyp') return 'm4a';
  if (head.startsWith('%PDF')) return 'pdf';
  if (head.startsWith('PK')) return 'zip';
  return b.includes(0) ? 'bin' : 'txt';
};

// PNG copies open everywhere (PowerPoint too). This needs sharp; without it the files stay as they are.
const sharp = await import('sharp').then((m) => m.default, () => null);

const write = async (file, data) => { await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, data); };
const taken = new Set();
let done = 0, failed = 0;
for (const f of (await readdir(DATA)).filter((f) => f.endsWith('.enc') && f !== 'manifest.enc')) {
  const base = f.slice(0, -4);
  let data;
  try { data = open(await readFile(`${DATA}/${f}`)); } catch { failed++; continue; }
  const id = [...names.keys()].filter((n) => base === n || base.startsWith(n + '-')).sort((a, b) => b.length - a.length)[0];
  const trail = id ? names.get(id) : ['other'];
  const extra = id ? base.slice(id.length) : base;
  let ext = kind(data);
  if (ext === 'webp' && sharp) try { data = await sharp(data).png().toBuffer(); ext = 'png'; } catch { /* keep the webp */ }
  const stem = path.join(OUT, ...trail.slice(0, -1), trail.at(-1) + (id ? extra : ' ' + extra));
  let file = `${stem}.${ext}`;
  for (let n = 2; taken.has(file.toLowerCase()); n++) file = `${stem} ${n}.${ext}`;
  taken.add(file.toLowerCase());
  await write(file, data); done++;
}
await write(path.join(OUT, 'site-text.json'), JSON.stringify(manifest, null, 2));   // titles, letters, gift notes
console.log(`\nUnlocked ${done} files into the "${OUT}" folder.` + (failed ? ` ${failed} could not be opened.` : ''));
