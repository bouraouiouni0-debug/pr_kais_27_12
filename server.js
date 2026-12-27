const http = require('http');
const crypto = require('crypto');

const { DEVICE_TOKEN } = process.env;
const PORT = process.env.PORT || 3000;
if (!DEVICE_TOKEN) {
  console.error('Definir DEVICE_TOKEN');
  process.exit(1);
}

let state = null, seen = 0, queue = [];

const hash = s => crypto.createHash('sha256').update(String(s)).digest();
const same = (a, b) => crypto.timingSafeEqual(hash(a), hash(b));

function send(res, code, body, type = 'text/plain') {
  res.writeHead(code, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function readJson(req, cb) {
  let d = '';
  req.on('data', c => { d += c; if (d.length > 2000) req.destroy(); });
  req.on('end', () => { try { cb(JSON.parse(d)); } catch { cb(null); } });
}

function toCommand(c) {
  const int = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
  if (!c) return null;
  if (c.type === 'temps' && int(c.t1, 1, 1000) && int(c.t2, 1, 1000)) return `temps;${c.t1};${c.t2}`;
  if (c.type === 'date' && int(c.y, 2020, 2099) && int(c.mo, 1, 12) && int(c.d, 1, 31) &&
      int(c.h, 0, 23) && int(c.mi, 0, 59)) return `date;${c.y};${c.mo};${c.d};${c.h};${c.mi}`;
  if (c.type === 'restart') return 'restart';
  return null;
}

const PAGE = `<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Pompes ESP32</title>
<style>
 body{margin:0;font-family:Arial;background:#0f1b2d;color:#fff;text-align:center;padding:12px}
 #clock{font-size:clamp(40px,12vw,72px);font-weight:bold}
 .box{background:#1c2e4a;border-radius:12px;padding:14px;max-width:600px;margin:14px auto}
 .leds{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}
 .led{width:30px;height:30px;border-radius:50%;background:#444;margin:8px auto 0}
 .led.on{background:#2ecc71;box-shadow:0 0 16px #2ecc71}
 input{padding:8px;margin:6px;border-radius:6px;border:0}
 input[type=number]{width:80px}
 button{padding:10px 16px;margin:6px;border:0;border-radius:6px;background:#2563eb;color:#fff}
 .red{background:#c0392b}
</style></head><body>
<div id="clock">--:--:--</div><div id="date">--/--/----</div>
<p id="st">...</p>
<div class="box"><h3>Moteurs</h3><div class="leds" id="leds"></div></div>
<div class="box"><div id="mode">-</div><div id="rest">-</div></div>
<div class="box"><h3>Temporisations (min)</h3>
 TIME1 <input type="number" id="t1" min="1"> TIME2 <input type="number" id="t2" min="1">
 <br><button id="bt">Enregistrer</button></div>
<div class="box"><h3>Date / Heure RTC</h3>
 <input type="datetime-local" id="dt"><br><button id="bd">Mettre &agrave; jour</button></div>
<button class="red" id="br">Restart ESP32</button>
<p id="info"></p>
<script>
const $ = id => document.getElementById(id);
for (let i = 1; i <= 8; i++)
  $('leds').insertAdjacentHTML('beforeend', '<div>M' + i + '<div class="led" id="led' + i + '"></div></div>');
let filled = false;
async function refresh() {
  try {
    const d = await (await fetch('/api/state')).json();
    $('st').textContent = d.online ? '🟢 ESP32 en ligne' : '🔴 ESP32 hors ligne';
    const s = d.state; if (!s) return;
    $('clock').textContent = s.time; $('date').textContent = s.date;
    [...s.m].forEach((v, i) => $('led' + (i + 1)).className = v === '1' ? 'led on' : 'led');
    $('mode').textContent = 'Mode : ' + (s.auto ? 'AUTOMATIQUE' : 'MANUEL') +
      (s.sp === 0 ? ' (en attente de start)' : s.sp === 3 ? ' (arrêt urgence)' : '');
    $('rest').textContent = 'Restant : T1 ' + s.rt1 + ' s / T2 ' + s.rt2 + ' s';
    if (!filled) { $('t1').value = s.temps1; $('t2').value = s.temps2; filled = true; }
  } catch { $('st').textContent = 'Connexion perdue'; }
}
async function cmd(c) {
  const r = await fetch('/api/cmd', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(c) });
  $('info').textContent = await r.text();
}
$('bt').onclick = () => cmd({ type: 'temps', t1: +$('t1').value, t2: +$('t2').value });
$('bd').onclick = () => {
  const m = $('dt').value.match(/(\\d+)-(\\d+)-(\\d+)T(\\d+):(\\d+)/);
  if (m) cmd({ type: 'date', y: +m[1], mo: +m[2], d: +m[3], h: +m[4], mi: +m[5] });
};
$('br').onclick = () => { if (confirm('Redémarrer ? Les pompes seront coupées.')) cmd({ type: 'restart' }); };
refresh(); setInterval(refresh, 2000);
</script></body></html>`;

http.createServer((req, res) => {
  const url = req.url.split('?')[0];

  if (url === '/api/esp' && req.method === 'POST') {
    if (!same(req.headers['x-token'] || '', DEVICE_TOKEN)) return send(res, 401, 'token');
    return readJson(req, s => {
      if (!s || typeof s.m !== 'string') return send(res, 400, 'json');
      state = s; seen = Date.now();
      queue = queue.filter(q => Date.now() - q.at < 30000);
      send(res, 200, queue.length ? queue.shift().cmd : '');
    });
  }

  const online = Date.now() - seen < 12000;
  if (url === '/') return send(res, 200, PAGE, 'text/html');
  if (url === '/api/state') return send(res, 200, JSON.stringify({ online, state }), 'application/json');
  if (url === '/api/cmd' && req.method === 'POST') {
    if (!(req.headers['content-type'] || '').startsWith('application/json')) return send(res, 415, 'type');
    return readJson(req, c => {
      const cmd = toCommand(c);
      if (!cmd) return send(res, 400, 'Valeur invalide');
      if (!online) return send(res, 503, 'ESP32 hors ligne');
      if (queue.length >= 5) return send(res, 429, 'Patientez');
      queue.push({ cmd, at: Date.now() });
      send(res, 200, 'Commande envoyee');
    });
  }
  send(res, 404, 'Introuvable');
}).listen(PORT, () => console.log('Port ' + PORT));
