// Local sound conversion for the desktop app. Chromium cannot decode E-AC3 (Dolby Digital Plus, Atmos),
// and some servers refuse to convert 4K. So the server only sends the original file (Direct Play), and a
// bundled FFmpeg copies the video, converts the sound to AAC and writes Matroska to its stdout.
// Matroska keeps the file's own times (-copyts), so the player's time stays absolute; fragmented MP4 restarts at 0.
// A small HTTP server on 127.0.0.1 gives that stream to the <video> element.
// One FFmpeg process per stream: a pipe has no byte ranges, so Chromium can only seek to the start of the stream,
// and each seek of the player starts a new stream.
const http = require('http');
const fs = require('fs');
const crypto = require('crypto');
const { spawn } = require('child_process');

let binary = null;
let log = () => {};
let server = null;
let ready = null;            // Promise of the server port
const streams = new Map();   // id -> { proc, res, bytes, idle }

const IDLE_MS = 30000;       // a stream that nobody requests in this time is stopped
const MAX_WARNINGS = 20;     // FFmpeg warning lines logged per stream

const redact = (s) => String(s).replace(/((?:X-Plex-Token|ApiKey)=)[^&\s"]+/gi, '$1***');

function init(opts) {
  binary = opts.ffmpeg;
  if (opts.log) log = opts.log;
}

function available() {
  return !!binary && fs.existsSync(binary);
}

function listen() {
  if (ready) return ready;
  server = http.createServer(serve);
  ready = new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
  return ready;
}

function serve(req, res) {
  const m = /^\/s\/([0-9a-f]{32})$/.exec(String(req.url).split('?')[0]);
  const id = m && m[1];
  const s = id && streams.get(id);
  if (!s) { res.writeHead(404); res.end(); return; }
  if (s.res) {
    log('local audio second request refused', { id, range: req.headers.range || null });
    res.writeHead(409); res.end(); return;
  }
  s.res = res;
  clearTimeout(s.idle);
  const out = s.proc.stdout;
  // Send the header with the first data, so a failed start gives the player an error instead of an empty stream.
  out.once('data', (chunk) => {
    res.writeHead(200, { 'Content-Type': 'video/x-matroska', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' });
    res.write(chunk);
    out.pipe(res, { end: false });   // the exit code decides how the response ends (see 'close' in start)
  });
  out.on('data', (chunk) => { s.bytes += chunk.length; });
  out.resume();
  res.on('close', () => stop(id));
}

// req: { url, offset, audioIndex, channels }. Returns { id, url } of the local stream.
async function start(req) {
  if (!available()) throw new Error('ffmpeg not found');
  const port = await listen();
  const id = crypto.randomBytes(16).toString('hex');
  const offset = Math.max(0, Math.floor(req.offset || 0));
  const channels = Math.min(8, Math.max(1, req.channels || 6));
  const args = [
    '-hide_banner', '-nostdin', '-loglevel', 'warning',
    '-rw_timeout', '30000000', '-reconnect', '1', '-reconnect_on_network_error', '1', '-reconnect_delay_max', '5',
    '-ss', String(offset), '-i', req.url,
    '-copyts',
    '-map', '0:V:0', '-map', Number.isInteger(req.audioIndex) ? `0:${req.audioIndex}` : '0:a:0',
    '-c:v', 'copy',
    '-c:a', 'aac', '-b:a', `${Math.max(128, channels * 64)}k`,
    '-f', 'matroska',
    'pipe:1'
  ];
  const proc = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const s = { proc, res: null, bytes: 0, idle: null };
  streams.set(id, s);
  proc.stdout.pause();
  proc.on('error', (err) => log('local audio error', { id, error: String(err) }));
  let warnings = 0;
  let rest = '';
  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', (d) => {
    const lines = (rest + d).split(/\r?\n/);
    rest = lines.pop();
    for (const line of lines) {
      if (line.trim() && warnings++ < MAX_WARNINGS) log('local audio ffmpeg', { id, line: redact(line) });
    }
  });
  proc.on('close', (code, signal) => {
    log('local audio exit', { id, code, signal, bytes: s.bytes });
    const res = s.res;
    // A clean exit ends the stream (the film ends); a failure breaks it, so the player sees an error, not the end.
    if (res && !res.destroyed) {
      if (!res.headersSent) { res.writeHead(502); res.end(); }
      else if (code === 0) res.end();
      else res.destroy();
    }
    if (streams.get(id) === s) streams.delete(id);
    clearTimeout(s.idle);
  });
  s.idle = setTimeout(() => { if (!s.res) { log('local audio not requested, stopping', { id }); stop(id); } }, IDLE_MS);
  log('local audio start', { id, offset, audioIndex: req.audioIndex, channels });
  return { id, url: `http://127.0.0.1:${port}/s/${id}` };
}

function stop(id) {
  const s = streams.get(id);
  if (!s) return;
  streams.delete(id);
  clearTimeout(s.idle);
  if (s.proc.exitCode === null && s.proc.signalCode === null) s.proc.kill();
  s.proc.stdout.destroy();   // drop unread output, so the process handle closes
  if (s.res && !s.res.writableEnded) s.res.destroy();
}

function stopAll() {
  for (const id of [...streams.keys()]) stop(id);
}

module.exports = { init, available, start, stop, stopAll };
