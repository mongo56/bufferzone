// Play check of the local sound converter (local-audio.js) in a packaged build, for the Mac workflow and a dry run on Windows.
// Usage: npx electron scripts/check-local-sound.js <resources folder> <test file>
// <resources folder> holds app.asar and ffmpeg/ (dist/win-unpacked/resources, or Buffer Zone.app/Contents/Resources).
// The test file needs video as stream 0 and E-AC3 sound as stream 1, and at least 20 s of length.
// It plays the file from 10 s through the packaged local-audio.js and the bundled FFmpeg in a hidden window,
// prints one line per check and "OK" at the end. A failed check or 60 s without a result exits with 1.
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const { spawnSync } = require('child_process');

const [resources, file] = process.argv.slice(-2).map((p) => path.resolve(p));
const ffmpeg = path.join(resources, 'ffmpeg', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
const OFFSET = 10;

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

let localAudio = null;
let server = null;
let exitLogged = null;   // resolves when local-audio.js logs "local audio exit"
let onExit = () => {};

function fail(msg) {
  console.log(`FAIL: ${msg}`);
  try { if (localAudio) localAudio.stopAll(); } catch {}
  setTimeout(() => app.exit(1), 500);
}

const timer = setTimeout(() => fail('no result within 60 s'), 60000);

const LAYOUTS = { mono: 1, stereo: 2, '2.1': 3, '3.0': 3, quad: 4, '4.0': 4, '5.0': 5, '5.1': 6, '6.1': 7, '7.1': 8 };

// Reads the streams of the test file with the bundled FFmpeg (the build has no ffprobe).
function probe() {
  const r = spawnSync(ffmpeg, ['-hide_banner', '-i', file], { encoding: 'utf8', windowsHide: true });
  const text = String(r.stderr || '');
  const v = /Stream #0:0\S*: Video: (\w+).*?, (\d{2,5})x(\d{2,5})/.exec(text);
  const a = /Stream #0:1\S*: Audio: (\w+)[^,]*, \d+ Hz, ([^,]+),/.exec(text);
  if (!v || !a) throw new Error('test file streams not found:\n' + text);
  const layout = a[2].trim();
  const n = /^(\d+) channels/.exec(layout);
  const channels = n ? Number(n[1]) : (LAYOUTS[layout.replace(/\(.*\)$/, '')] || 0);
  return { video: v[1], width: Number(v[2]), height: Number(v[3]), audio: a[1], channels };
}

// Serves the test file with byte ranges, like the media server does for Direct Play.
function serveFile() {
  const size = fs.statSync(file).size;
  server = http.createServer((req, res) => {
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    let start = 0;
    let end = size - 1;
    if (m && m[1]) { start = Number(m[1]); if (m[2]) end = Math.min(Number(m[2]), size - 1); }
    else if (m && m[2]) start = Math.max(0, size - Number(m[2]));
    if (start > end) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); res.end(); return; }
    const headers = { 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1, 'Content-Type': 'video/x-matroska' };
    if (m) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    res.writeHead(m ? 206 : 200, headers);
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(file, { start, end }).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}/test.mkv`)));
}

// Runs in the hidden window: plays the local stream and measures it.
const PLAY = `(async (src) => {
  const v = document.createElement('video');
  v.preload = 'auto';
  v.autoplay = true;
  v.src = src;
  document.body.appendChild(v);
  await new Promise((resolve, reject) => {
    v.addEventListener('playing', resolve, { once: true });
    v.addEventListener('error', () => reject(new Error('video error ' + (v.error && v.error.code) + ' ' + (v.error && v.error.message))), { once: true });
    v.play().catch(() => {});
  });
  const t0 = v.currentTime;
  await new Promise((r) => setTimeout(r, 1000));
  return { t0, t1: v.currentTime, width: v.videoWidth, height: v.videoHeight, audioBytes: v.webkitAudioDecodedByteCount, paused: v.paused };
})`;

async function run() {
  if (!fs.existsSync(ffmpeg)) throw new Error(`ffmpeg not found: ${ffmpeg}`);
  if (!fs.existsSync(file)) throw new Error(`test file not found: ${file}`);
  const src = probe();
  console.log(`source: ${src.video} + ${src.audio} ${src.channels}ch`);
  if (src.audio !== 'eac3') throw new Error('the sound of the test file is not E-AC3');

  localAudio = require(path.join(resources, 'app.asar', 'local-audio.js'));
  exitLogged = new Promise((resolve) => { onExit = resolve; });
  localAudio.init({
    ffmpeg,
    log: (msg, data) => {
      console.log(`log: ${msg} ${data ? JSON.stringify(data) : ''}`);
      if (msg === 'local audio exit') onExit(data);
    }
  });

  const url = await serveFile();
  const stream = await localAudio.start({ url, offset: OFFSET, audioIndex: 1, channels: src.channels });

  const win = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
  await win.loadURL('about:blank');
  const r = await win.webContents.executeJavaScript(`${PLAY}(${JSON.stringify(stream.url)})`);

  console.log(`start at ${OFFSET}: currentTime ${r.t0.toFixed(2)}`);
  if (!(r.t0 >= OFFSET - 2.1 && r.t0 <= OFFSET + 0.5)) throw new Error(`currentTime ${r.t0} is not near ${OFFSET}`);
  console.log(`1 s later: currentTime ${r.t1.toFixed(2)}`);
  if (!(r.t1 - r.t0 >= 0.5) || r.paused) throw new Error('playback did not advance');
  console.log('1 s later: currentTime advanced');
  console.log(`audio decoded bytes: ${r.audioBytes}`);
  if (!(r.audioBytes > 0)) throw new Error('no sound was decoded');
  console.log('audio decoded bytes > 0');
  console.log(`video ${r.width}x${r.height}`);
  if (r.width !== src.width || r.height !== src.height) throw new Error(`video size is not ${src.width}x${src.height}`);

  localAudio.stopAll();
  win.destroy();
  const exit = await Promise.race([exitLogged, new Promise((resolve) => setTimeout(() => resolve(null), 10000))]);
  if (!exit) throw new Error('the converter did not exit within 10 s of stop');
  console.log('stop: converter exit logged');

  server.closeAllConnections();
  server.close();
  clearTimeout(timer);
  console.log('OK');
  app.exit(0);
}

app.whenReady().then(run).catch((err) => fail(err && err.stack ? err.stack : String(err)));
