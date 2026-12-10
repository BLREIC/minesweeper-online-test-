/* ============================================================
   扫雷 · 联机后端（零依赖，纯 Node 内置模块）
   - 手写 WebSocket（RFC6455）服务端
   - 房间 / 竞速(race) / 合作(coop)
   - 同时静态托管 public/index.html 与 game-core.js
   运行： node server.js    （默认端口 8787，可用 PORT 环境变量覆盖）
   ============================================================ */
'use strict';
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const MSCore = require('./game-core.js');

const PORT = parseInt(process.env.PORT || '8787', 10);
const ROOT = __dirname;
const DIFFS = {
  easy:   { rows: 9,  cols: 9,  mines: 10 },
  medium: { rows: 16, cols: 16, mines: 40 },
  hard:   { rows: 16, cols: 30, mines: 99 },
};

/* -------------------- 静态文件 -------------------- */
function serveFile(res, file, type) {
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}
const server = http.createServer((req, res) => {
  let url = (req.url || '/').split('?')[0];
  if (url === '/' || url === '/index.html') {
    return serveFile(res, path.join(ROOT, 'public', 'index.html'), 'text/html; charset=utf-8');
  }
  if (url === '/game-core.js') {
    return serveFile(res, path.join(ROOT, 'game-core.js'), 'application/javascript; charset=utf-8');
  }
  if (url === '/health') { res.writeHead(200); return res.end('ok'); }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Not found');
});

/* -------------------- WebSocket 底层 -------------------- */
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const clients = new Set();          // 所有连接
const rooms = new Map();            // code -> room

function encodeFrame(opcode, payload) {
  const len = payload.length;
  let header;
  if (len < 126) { header = Buffer.from([0x80 | opcode, len]); }
  else if (len < 65536) { header = Buffer.alloc(4); header[0] = 0x80 | opcode; header[1] = 126; header.writeUInt16BE(len, 2); }
  else { header = Buffer.alloc(10); header[0] = 0x80 | opcode; header[1] = 127; header.writeUInt32BE(0, 2); header.writeUInt32BE(len, 6); }
  return Buffer.concat([header, payload]);
}
function wsSend(conn, obj) {
  if (!conn.socket || conn.closed) return;
  try { conn.socket.write(encodeFrame(0x1, Buffer.from(JSON.stringify(obj), 'utf8'))); } catch (e) {}
}

server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (!key) { socket.destroy(); return; }
  const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n'
  );
  socket.setNoDelay(true);
  const conn = {
    id: crypto.randomBytes(5).toString('hex'),
    socket, closed: false, buf: Buffer.alloc(0), frag: '',
    name: null, roomCode: null,
  };
  clients.add(conn);
  wsSend(conn, { t: 'welcome', id: conn.id });

  socket.on('data', (chunk) => {
    conn.buf = Buffer.concat([conn.buf, chunk]);
    parseFrames(conn);
  });
  socket.on('error', () => cleanup(conn));
  socket.on('close', () => cleanup(conn));
  socket.on('end', () => cleanup(conn));
});

function parseFrames(conn) {
  while (!conn.closed) {
    const buf = conn.buf;
    if (buf.length < 2) return;
    const b0 = buf[0], b1 = buf[1];
    const fin = (b0 & 0x80) !== 0;
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f;
    let offset = 2;
    if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); offset = 4; }
    else if (len === 127) { if (buf.length < 10) return; const hi = buf.readUInt32BE(2), lo = buf.readUInt32BE(6); len = hi * 4294967296 + lo; offset = 10; }
    let maskKey = null;
    if (masked) { if (buf.length < offset + 4) return; maskKey = buf.slice(offset, offset + 4); offset += 4; }
    if (buf.length < offset + len) return;
    const payload = Buffer.from(buf.slice(offset, offset + len));
    if (masked) for (let i = 0; i < len; i++) payload[i] ^= maskKey[i % 4];
    conn.buf = buf.slice(offset + len);

    if (opcode === 0x8) { closeConn(conn); return; }
    else if (opcode === 0x9) { try { conn.socket.write(encodeFrame(0xA, payload)); } catch (e) {} }
    else if (opcode === 0xA) { /* pong */ }
    else if (opcode === 0x1 || opcode === 0x0) {
      conn.frag += payload.toString('utf8');
      if (fin) { const txt = conn.frag; conn.frag = ''; onMessage(conn, txt); }
    }
  }
}
function closeConn(conn) {
  if (conn.closed) return;
  try { conn.socket.write(encodeFrame(0x8, Buffer.alloc(0))); } catch (e) {}
  try { conn.socket.end(); } catch (e) {}
  cleanup(conn);
}

/* -------------------- 房间 / 玩家工具 -------------------- */
function randCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s;
  do { s = ''; for (let i = 0; i < 4; i++) s += A[(Math.random() * A.length) | 0]; } while (rooms.has(s));
  return s;
}
function defName(conn) { return conn.name || ('玩家' + conn.id.slice(0, 4).toUpperCase()); }
function makeRoom(code, hostConn, mode) {
  const room = {
    code, hostId: hostConn.id, mode,            // 'race' | 'coop'
    gameplay: 'logic', diff: 'easy',
    status: 'lobby', players: [],               // {id, name, conn}
    game: null, race: null,
  };
  rooms.set(code, room);
  return room;
}
function addPlayer(room, conn) {
  room.players.push({ id: conn.id, name: defName(conn), conn });
  conn.roomCode = room.code;
}
function roomPlayerList(room) {
  return room.players.map(p => ({ id: p.id, name: p.name, host: p.id === room.hostId, connected: !p.conn.closed }));
}
function broadcast(room, obj) { room.players.forEach(p => wsSend(p.conn, obj)); }
function sendRoom(room) {
  broadcast(room, { t: 'room', code: room.code, mode: room.mode, gameplay: room.gameplay, diff: room.diff, status: room.status, players: roomPlayerList(room) });
}
function findPlayer(room, id) { return room.players.find(p => p.id === id); }

/* -------------------- 消息分发 -------------------- */
function onMessage(conn, txt) {
  let m; try { m = JSON.parse(txt); } catch (e) { return; }
  if (!m || typeof m.t !== 'string') return;
  switch (m.t) {
    case 'hello': conn.name = String(m.name || '').slice(0, 16); wsSend(conn, { t: 'welcome', id: conn.id }); break;
    case 'create': handleCreate(conn, m); break;
    case 'join': handleJoin(conn, m); break;
    case 'setDiff': handleSetDiff(conn, m); break;
    case 'setGameplay': handleSetGameplay(conn, m); break;
    case 'start': handleStart(conn); break;
    case 'coopAction': handleCoopAction(conn, m); break;
    case 'progress': handleProgress(conn, m); break;
    case 'raceDone': handleRaceDone(conn, m); break;
    case 'raceBoom': handleRaceBoom(conn); break;
    case 'leave': handleLeave(conn); break;
    default: break;
  }
}

function handleCreate(conn, m) {
  if (conn.roomCode) handleLeave(conn);
  const mode = (m.mode === 'coop') ? 'coop' : 'race';
  if (m.name) conn.name = String(m.name).slice(0, 16);
  const code = randCode();
  const room = makeRoom(code, conn, mode);
  if (DIFFS[m.diff]) room.diff = m.diff;
  if (m.gameplay === 'classic' || m.gameplay === 'logic') room.gameplay = m.gameplay;
  addPlayer(room, conn);
  sendRoom(room);
}
function handleJoin(conn, m) {
  const code = String(m.code || '').toUpperCase().trim();
  const room = rooms.get(code);
  if (!room) { wsSend(conn, { t: 'error', msg: '房间不存在：' + code }); return; }
  if (room.status === 'playing') { wsSend(conn, { t: 'error', msg: '该房间已开始游戏' }); return; }
  if (room.players.length >= 4) { wsSend(conn, { t: 'error', msg: '房间已满（最多 4 人）' }); return; }
  if (conn.roomCode) handleLeave(conn);
  if (m.name) conn.name = String(m.name).slice(0, 16);
  addPlayer(room, conn);
  sendRoom(room);
}
function isHost(room, conn) { return room.hostId === conn.id; }

function handleSetDiff(conn, m) {
  const room = rooms.get(conn.roomCode); if (!room || !isHost(room, conn) || room.status !== 'lobby') return;
  if (DIFFS[m.diff]) { room.diff = m.diff; sendRoom(room); }
}
function handleSetGameplay(conn, m) {
  const room = rooms.get(conn.roomCode); if (!room || !isHost(room, conn) || room.status !== 'lobby') return;
  if (m.gameplay === 'classic' || m.gameplay === 'logic') { room.gameplay = m.gameplay; sendRoom(room); }
}

/* ---------------- 开始游戏 ---------------- */
function handleStart(conn) {
  const room = rooms.get(conn.roomCode); if (!room || !isHost(room, conn)) return;
  const cfg = DIFFS[room.diff] || DIFFS.easy;
  const seed = (Math.random() * 0x7fffffff) | 0;
  const startIdx = Math.floor(cfg.rows / 2) * cfg.cols + Math.floor(cfg.cols / 2);
  room.status = 'playing';
  if (room.mode === 'coop') startCoop(room, cfg, seed, startIdx);
  else startRace(room, cfg, seed, startIdx);
}

function startCoop(room, cfg, seed, startIdx) {
  const nb = MSCore.makeNeighbors(cfg.rows, cfg.cols);
  const b = MSCore.generateBoard(room.gameplay, cfg.rows, cfg.cols, cfg.mines, startIdx, seed);
  const revealed = new Uint8Array(cfg.rows * cfg.cols);
  const flagged = new Uint8Array(cfg.rows * cfg.cols);
  MSCore.revealCascade(b.mine, b.num, revealed, startIdx, nb);
  const revealedCount = MSCore.countRevealedSafe(revealed, b.mine);
  room.game = {
    rows: cfg.rows, cols: cfg.cols, mines: cfg.mines, nb,
    mine: b.mine, num: b.num, revealed, flagged, revealedCount,
    totalSafe: cfg.rows * cfg.cols - cfg.mines,
    phase: 'playing', boom: -1,
  };
  broadcast(room, { t: 'start', mode: 'coop', diff: room.diff, gameplay: room.gameplay, rows: cfg.rows, cols: cfg.cols, mines: cfg.mines, players: roomPlayerList(room) });
  // 合作模式：把雷盘下发（双方本地持有 mine，自行算号 => 点击可本地即时渲染，无需等待往返）
  const initList = [];
  for (let i = 0; i < revealed.length; i++) if (revealed[i] && !b.mine[i]) initList.push([i, b.num[i]]);
  const flags = [];
  for (let i = 0; i < flagged.length; i++) if (flagged[i]) flags.push(i);
  broadcast(room, {
    t: 'coopInit', rows: cfg.rows, cols: cfg.cols, mines: cfg.mines,
    mine: Array.from(b.mine), revealed: initList, flags,
    phase: 'playing', boom: -1, revealedCount, totalSafe: room.game.totalSafe,
  });
}
// 构造增量消息（只携带本次变化的格子），合作模式大幅减少流量与重绘
function coopDeltaMsg(g, extra) {
  const msg = { t: 'coopDelta', phase: g.phase, boom: g.boom, revealedCount: g.revealedCount, totalSafe: g.totalSafe };
  if (extra) for (const k in extra) msg[k] = extra[k];
  if (g.phase === 'lost') {
    const minesList = [];
    for (let i = 0; i < g.mine.length; i++) if (g.mine[i]) minesList.push(i);
    msg.minesList = minesList;
  }
  return msg;
}
function handleCoopAction(conn, m) {
  const room = rooms.get(conn.roomCode); if (!room || room.mode !== 'coop' || !room.game) return;
  const g = room.game; if (g.phase !== 'playing') return;
  const i = m.i | 0; if (i < 0 || i >= g.rows * g.cols) return;
  const kind = m.kind;
  if (kind === 'flag') {
    if (g.revealed[i]) return;
    g.flagged[i] = g.flagged[i] ? 0 : 1;
    broadcast(room, coopDeltaMsg(g, { flags: [[i, g.flagged[i]]] })); return;
  }
  if (kind === 'reveal') {
    if (g.revealed[i] || g.flagged[i]) return;
    const r = MSCore.revealCascade(g.mine, g.num, g.revealed, i, g.nb);
    if (r.hitMine) { g.phase = 'lost'; g.boom = i; broadcast(room, coopDeltaMsg(g, { revealed: [] })); return; }
    g.revealedCount = MSCore.countRevealedSafe(g.revealed, g.mine);
    if (g.revealedCount >= g.totalSafe) g.phase = 'won';
    const del = r.list.filter(x => !g.mine[x]).map(x => [x, g.num[x]]);
    broadcast(room, coopDeltaMsg(g, { revealed: del, lastBy: defName(conn) })); return;
  }
  if (kind === 'chord') {
    if (!g.revealed[i]) return;
    const r = MSCore.applyChord(g.mine, g.num, g.revealed, g.flagged, i, g.nb);
    if (r.hitMine) { g.phase = 'lost'; g.boom = r.mineIdx; broadcast(room, coopDeltaMsg(g, { revealed: [] })); return; }
    g.revealedCount = MSCore.countRevealedSafe(g.revealed, g.mine);
    if (g.revealedCount >= g.totalSafe) g.phase = 'won';
    const del = r.list.filter(x => !g.mine[x]).map(x => [x, g.num[x]]);
    broadcast(room, coopDeltaMsg(g, { revealed: del, lastBy: defName(conn) })); return;
  }
}

/* ---------------- 竞速 ---------------- */
function startRace(room, cfg, seed, startIdx) {
  room.race = {
    seed, startIdx, rows: cfg.rows, cols: cfg.cols, mines: cfg.mines,
    progress: {}, done: {}, boom: {}, winnerId: null,
  };
  room.players.forEach(p => { room.race.progress[p.id] = 0; });
  broadcast(room, {
    t: 'start', mode: 'race', diff: room.diff, gameplay: room.gameplay,
    rows: cfg.rows, cols: cfg.cols, mines: cfg.mines, startIdx, seed,
    players: roomPlayerList(room),
  });
  broadcastRace(room);
}
function broadcastRace(room) {
  const r = room.race; if (!r) return;
  broadcast(room, {
    t: 'raceUpdate', winnerId: r.winnerId,
    progress: r.progress, done: r.done, boom: r.boom,
    players: roomPlayerList(room),
  });
}
function handleProgress(conn, m) {
  const room = rooms.get(conn.roomCode); if (!room || room.mode !== 'race' || !room.race || room.status !== 'playing') return;
  if (room.race.done[conn.id] != null) return;
  const v = Math.max(0, m.revealed | 0);
  room.race.progress[conn.id] = v;
  broadcastRace(room);
}
function handleRaceDone(conn, m) {
  const room = rooms.get(conn.roomCode); if (!room || room.mode !== 'race' || !room.race) return;
  const r = room.race;
  if (r.done[conn.id] != null) return;
  r.done[conn.id] = Math.max(0, m.ms | 0);
  r.progress[conn.id] = r.rows * r.cols - r.mines;
  if (r.winnerId == null) r.winnerId = conn.id;
  broadcastRace(room);
}
function handleRaceBoom(conn) {
  const room = rooms.get(conn.roomCode); if (!room || room.mode !== 'race' || !room.race) return;
  if (room.race.done[conn.id] != null) return;
  room.race.boom[conn.id] = true;
  broadcastRace(room);
}

/* ---------------- 离开 / 断线 ---------------- */
function handleLeave(conn) {
  const room = rooms.get(conn.roomCode);
  if (!room) { conn.roomCode = null; return; }
  const idx = room.players.findIndex(p => p.id === conn.id);
  if (idx >= 0) room.players.splice(idx, 1);
  conn.roomCode = null;
  if (room.players.length === 0) { rooms.delete(room.code); return; }
  // 若房主离开，移交房主
  if (room.hostId === conn.id) room.hostId = room.players[0].id;
  if (room.status === 'playing') {
    // 竞速：把该玩家标记离开；合作：继续
    if (room.mode === 'race' && room.race) { delete room.race.progress[conn.id]; broadcastRace(room); }
  }
  sendRoom(room);
  // 合作模式为增量同步：离开者的操作此前已通过 coopDelta 广播，剩余玩家状态已一致，无需重发整盘
}
function cleanup(conn) {
  if (conn.closed) { clients.delete(conn); return; }
  conn.closed = true;
  handleLeave(conn);
  clients.delete(conn);
}

/* -------------------- 启动 + 心跳 -------------------- */
setInterval(() => {
  clients.forEach(conn => { if (!conn.closed) { try { conn.socket.write(encodeFrame(0x9, Buffer.alloc(0))); } catch (e) {} } });
}, 25000);

server.listen(PORT, () => {
  console.log('扫雷联机服务器已启动:  http://localhost:' + PORT);
  console.log('在同一局域网/公网，用浏览器打开上面的地址即可联机。');
});
