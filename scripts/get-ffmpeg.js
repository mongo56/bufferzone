// Downloads the FFmpeg program that the Windows app uses to convert E-AC3 sound (local-audio.js).
// One pinned LGPL build of BtbN/FFmpeg-Builds (a month-end build, which BtbN keeps); its SHA-256 is checked.
// Puts ffmpeg.exe and its LICENSE.txt into vendor/ffmpeg/win32-x64/ (git ignores vendor/).
// Does nothing when that build is already there.
// Usage: npm run ffmpeg
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const TAG = 'autobuild-2026-11-30-12-45';
const NAME = 'ffmpeg-n9.1-7-gb19b76de55-win64-lgpl-9.1';
const ZIP_URL = `https://github.com/BtbN/FFmpeg-Builds/releases/download/${TAG}/${NAME}.zip`;
const SHA256 = 'b6542fbb6d391bab3c52f77210e2403b3804b90241c3099f8497d8f4ca772536';

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'vendor', 'ffmpeg', 'win32-x64');
const EXE = path.join(OUT, 'ffmpeg.exe');
const STAMP = path.join(OUT, 'SOURCE.txt');
const stampText = `${NAME}\n${ZIP_URL}\nsha256 ${SHA256}\n`;

function version() {
  if (process.platform !== 'win32') return NAME;
  return execFileSync(EXE, ['-hide_banner', '-version'], { encoding: 'utf8' }).split('\n')[0].trim();
}

function download(url, file, redirects = 5) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'buffer-zone-build' } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects > 0) {
        res.resume();
        return resolve(download(new URL(res.headers.location, url).toString(), file, redirects - 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`download failed: HTTP ${res.statusCode} ${url}`)); }
      const hash = crypto.createHash('sha256');
      const out = fs.createWriteStream(file);
      res.on('data', (d) => hash.update(d));
      res.pipe(out);
      out.on('finish', () => resolve(hash.digest('hex')));
      out.on('error', reject);
      res.on('error', reject);
    }).on('error', reject);
  });
}

// Windows 10+ has bsdtar in System32, which reads zip files; Git's GNU tar does not.
function tarCmd() {
  const sys = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  return process.platform === 'win32' && fs.existsSync(sys) ? sys : 'tar';
}

async function main() {
  if (fs.existsSync(EXE) && fs.existsSync(STAMP) && fs.readFileSync(STAMP, 'utf8') === stampText) {
    console.log(version());
    console.log(`ok ${SHA256} (already there)`);
    return;
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bz-ffmpeg-'));
  try {
    const zip = path.join(tmp, `${NAME}.zip`);
    console.log(`downloading ${ZIP_URL}`);
    const sha = await download(ZIP_URL, zip);
    if (sha !== SHA256) throw new Error(`SHA-256 mismatch: got ${sha}, expected ${SHA256}`);
    execFileSync(tarCmd(), ['-xf', zip, '-C', tmp, `${NAME}/bin/ffmpeg.exe`, `${NAME}/LICENSE.txt`], { stdio: 'inherit' });
    fs.mkdirSync(OUT, { recursive: true });
    fs.copyFileSync(path.join(tmp, NAME, 'bin', 'ffmpeg.exe'), EXE);
    fs.copyFileSync(path.join(tmp, NAME, 'LICENSE.txt'), path.join(OUT, 'LICENSE.txt'));
    fs.writeFileSync(STAMP, stampText);
    console.log(version());
    console.log(`ok ${sha}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main().catch((e) => { console.error(String(e.message || e)); process.exit(1); });
