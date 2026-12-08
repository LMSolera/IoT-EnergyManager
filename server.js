/*
  Servidor do painel: arquivos estáticos + API + gravação do histórico (MQTT -> SQLite).
  Requer Node >= 22.5 (usa o módulo embutido node:sqlite; nas versões 22.5-22.12 rode com --experimental-sqlite).
  Variáveis de ambiente: PORT, DB_FILE, BROKER_URL, ADMIN_PASSWORD, RETENTION_DAYS, MQTT_DISABLED
*/
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = +process.env.PORT || 3000;
const BROKER = process.env.BROKER_URL || 'mqtt://broker.hivemq.com:1883';
const DAYS = +process.env.RETENTION_DAYS || 30;
const PUB = path.join(__dirname, 'public');
const SESSAO_MS = 30 * 864e5;

const db = new DatabaseSync(process.env.DB_FILE || path.join(__dirname, 'painel.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS settings(user_id INTEGER PRIMARY KEY, system_id TEXT, board_code TEXT);
  CREATE TABLE IF NOT EXISTS history(id INTEGER PRIMARY KEY, system_id TEXT NOT NULL, ts INTEGER NOT NULL, solar REAL, eolica REAL, bat REAL);
  CREATE INDEX IF NOT EXISTS idx_hist ON history(system_id, ts);
`);

// ---------- Usuários e sessões ----------
const hashPw = (pw, salt) => crypto.scryptSync(pw, salt, 64).toString('hex');
function criarUsuario(nome, senha) {
  const salt = crypto.randomBytes(16).toString('hex');
  db.prepare('INSERT INTO users(username,salt,hash) VALUES(?,?,?)').run(nome, salt, hashPw(senha, salt));
}
if (process.argv[2] === 'add-user') {           // node server.js add-user <usuario> <senha>
  criarUsuario(process.argv[3], process.argv[4]);
  console.log('Usuário criado:', process.argv[3]); process.exit(0);
}
if (!db.prepare('SELECT 1 FROM users').get()) {
  const senha = process.env.ADMIN_PASSWORD || crypto.randomBytes(6).toString('hex');
  criarUsuario('admin', senha);
  console.log(`Usuário inicial criado -> usuário: admin | senha: ${senha}  (troque criando outro usuário)`);
}

function cookieSid(req) {
  const m = /(?:^|;\s*)sid=([a-f0-9]{64})/.exec(req.headers.cookie || '');
  return m && m[1];
}
function usuarioDa(req) {
  const sid = cookieSid(req);
  if (!sid) return null;
  return db.prepare('SELECT u.id, u.username FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires>?')
           .get(sid, Date.now()) || null;
}

const tentativas = new Map();                   // limite simples de tentativas de login por IP
function limitado(ip) {
  const t = tentativas.get(ip) || { n: 0, ate: Date.now() + 60000 };
  if (Date.now() > t.ate) { t.n = 0; t.ate = Date.now() + 60000; }
  t.n++; tentativas.set(ip, t);
  return t.n > 5;
}

// ---------- HTTP ----------
const json = (res, code, obj, extra = {}) => {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra });
  res.end(JSON.stringify(obj));
};
const corpo = req => new Promise((ok, erro) => {
  let b = '';
  req.on('data', c => { b += c; if (b.length > 10000) { req.destroy(); erro(new Error('grande')); } });
  req.on('end', () => { try { ok(b ? JSON.parse(b) : {}); } catch (e) { erro(e); } });
});

async function api(req, res, url) {
  const rota = req.method + ' ' + url.pathname;

  if (rota === 'POST /api/login') {
    if (limitado(req.socket.remoteAddress)) return json(res, 429, { erro: 'muitas tentativas' });
    const { user, pass } = await corpo(req);
    const u = db.prepare('SELECT * FROM users WHERE username=?').get(String(user || ''));
    const ok = u && crypto.timingSafeEqual(Buffer.from(hashPw(String(pass || ''), u.salt), 'hex'), Buffer.from(u.hash, 'hex'));
    if (!ok) return json(res, 401, { erro: 'credenciais inválidas' });
    const token = crypto.randomBytes(32).toString('hex');
    db.prepare('INSERT INTO sessions(token,user_id,expires) VALUES(?,?,?)').run(token, u.id, Date.now() + SESSAO_MS);
    return json(res, 200, { ok: true }, { 'Set-Cookie': `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSAO_MS / 1000}` });
  }

  if (rota === 'POST /api/logout') {
    const sid = cookieSid(req);
    if (sid) db.prepare('DELETE FROM sessions WHERE token=?').run(sid);
    return json(res, 200, { ok: true }, { 'Set-Cookie': 'sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
  }

  const usuario = usuarioDa(req);
  if (!usuario) return json(res, 401, { erro: 'não autenticado' });
  const cfg = db.prepare('SELECT system_id, board_code FROM settings WHERE user_id=?').get(usuario.id) || {};

  if (rota === 'GET /api/me') return json(res, 200, { user: usuario.username, systemId: cfg.system_id || '', code: cfg.board_code || '' });

  if (rota === 'POST /api/connection') {
    const { systemId, code } = await corpo(req);
    if (!/^[\w-]{6,64}$/.test(String(systemId)) || typeof code !== 'string' || !code || code.length > 64)
      return json(res, 400, { erro: 'dados inválidos' });
    db.prepare(`INSERT INTO settings(user_id,system_id,board_code) VALUES(?,?,?)
                ON CONFLICT(user_id) DO UPDATE SET system_id=excluded.system_id, board_code=excluded.board_code`)
      .run(usuario.id, systemId, code);
    assinar(systemId);
    return json(res, 200, { ok: true });
  }

  if (rota === 'GET /api/history') {
    if (!cfg.system_id) return json(res, 200, []);
    const faixa = Math.min(Math.max(+url.searchParams.get('range') || 300, 60), 7 * 86400);
    const desde = Date.now() - faixa * 1000;
    let linhas;
    if (faixa <= 900) {
      linhas = db.prepare('SELECT ts, solar, eolica, bat FROM history WHERE system_id=? AND ts>=? ORDER BY ts').all(cfg.system_id, desde);
    } else {                                    // média por intervalo (~600 pontos)
      const b = Math.floor(faixa * 1000 / 600);
      linhas = db.prepare(`SELECT (CAST(ts / CAST(? AS INTEGER) AS INTEGER) * CAST(? AS INTEGER)) AS ts,
                           AVG(solar) AS solar, AVG(eolica) AS eolica, AVG(bat) AS bat
                           FROM history WHERE system_id=? AND ts>=? GROUP BY 1 ORDER BY 1`).all(b, b, cfg.system_id, desde);
    }
    return json(res, 200, linhas);
  }
  return json(res, 404, { erro: 'rota inexistente' });
}

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml' };
const servidor = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    const alvo = path.normalize(path.join(PUB, url.pathname === '/' ? 'index.html' : url.pathname));
    if (!alvo.startsWith(PUB) || !fs.existsSync(alvo) || fs.statSync(alvo).isDirectory()) { res.writeHead(404); return res.end('Não encontrado'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(alvo)] || 'application/octet-stream' });
    fs.createReadStream(alvo).pipe(res);
  } catch (e) { if (!res.headersSent) json(res, 400, { erro: 'requisição inválida' }); }
});

// ---------- Gravação do histórico (MQTT -> SQLite) ----------
let mqttCli = null;
const ultimo = new Map();
const inserir = db.prepare('INSERT INTO history(system_id,ts,solar,eolica,bat) VALUES(?,?,?,?,?)');
function assinar(id) { if (mqttCli && mqttCli.connected) mqttCli.subscribe(`energia/${id}/estado`); }
function iniciarMqtt() {
  if (process.env.MQTT_DISABLED) return console.log('MQTT desativado (MQTT_DISABLED).');
  mqttCli = require('mqtt').connect(BROKER, { reconnectPeriod: 5000 });
  mqttCli.on('connect', () => {
    console.log('MQTT conectado ao broker:', BROKER);
    for (const r of db.prepare('SELECT DISTINCT system_id FROM settings WHERE system_id IS NOT NULL').all()) assinar(r.system_id);
  });
  mqttCli.on('error', e => console.log('MQTT erro:', e.message));
  mqttCli.on('message', (topico, msg) => {
    const id = topico.split('/')[1], agora = Date.now();
    if (agora - (ultimo.get(id) || 0) < 1000) return;       // no máximo 1 amostra por segundo
    try {
      const d = JSON.parse(msg.toString());
      if ([d.solar, d.eolica, d.bat].every(Number.isFinite)) { inserir.run(id, agora, d.solar, d.eolica, d.bat); ultimo.set(id, agora); }
    } catch (e) { /* mensagem inválida: ignora */ }
  });
}
setInterval(() => {
  db.prepare('DELETE FROM history WHERE ts<?').run(Date.now() - DAYS * 864e5);
  db.prepare('DELETE FROM sessions WHERE expires<?').run(Date.now());
}, 3600e3);

if (require.main === module) servidor.listen(PORT, () => { console.log(`Painel em http://localhost:${PORT}`); iniciarMqtt(); });
