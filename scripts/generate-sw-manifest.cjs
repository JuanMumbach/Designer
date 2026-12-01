const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const distDir = path.resolve(__dirname, '..', 'dist');
const swPath = path.join(distDir, 'sw.js');

if (!fs.existsSync(distDir) || !fs.existsSync(swPath)) {
  throw new Error(`Expected dist directory and dist/sw.js to exist at ${swPath}`);
}

const files = [];
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full);
      continue;
    }
    const rel = '/' + path.relative(distDir, full).split(path.sep).join('/');
    if (rel === '/sw.js' || rel.endsWith('.map')) continue;
    const stat = fs.statSync(full);
    files.push({ rel, size: stat.size, mtimeMs: Math.trunc(stat.mtimeMs) });
  }
}

walk(distDir);
files.sort((a, b) => a.rel.localeCompare(b.rel));

const hash = crypto
  .createHash('sha256')
  .update(JSON.stringify(files))
  .digest('hex')
  .slice(0, 12);

const urls = ['/', ...files.map((f) => f.rel)];
const uniqueUrls = [...new Set(urls)];

const existingSw = fs.readFileSync(swPath, 'utf8');
const cleanedSw = existingSw.replace(/^self\.__CACHE_VERSION[\s\S]*?\n\n/, '');
const header =
  `self.__CACHE_VERSION = ${JSON.stringify(`designer-shell-${hash}`)};\n` +
  `self.__PRECACHE_MANIFEST = ${JSON.stringify(uniqueUrls)};\n\n`;

fs.writeFileSync(swPath, header + cleanedSw, 'utf8');
console.log(`Generated SW manifest (${uniqueUrls.length} URLs, version designer-shell-${hash}).`);
