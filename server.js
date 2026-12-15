
const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

const PORT = process.env.PORT || 3000;
const KEY = process.env.HUD_KEY || '';
const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const BUCKET = 'hud-sigs';

const DATA = path.join(__dirname, 'data.json');
const UP = path.join(__dirname, 'uploads');
fs.mkdirSync(UP, { recursive: true });

const id = () => crypto.randomBytes(8).toString('hex');
const supabaseEnabled = () => !!(SUPABASE_URL && SUPABASE_KEY);

const initial = () => ({
  settings: {
    title: '엑셀 방송 순위',
    accent: '#f5bd55',
    unit: '점',
    duration: 7,
    maxRows: 15,
    sortMode: 'amount'
  },
  bjs: [],
  teams: [],
  alerts: [],
  sigs: [],
  queue: [],
  current: null,
  paused: false,
  history: []
});

let state = initial();

try {
  const old = JSON.parse(fs.readFileSync(DATA, 'utf8'));
  state = {
    ...state,
    ...old,
    settings: { ...state.settings, ...old.settings },
    bjs: Array.isArray(old.bjs) ? old.bjs : [],
    teams: Array.isArray(old.teams) ? old.teams : [],
    alerts: Array.isArray(old.alerts) ? old.alerts : [],
    sigs: Array.isArray(old.sigs) ? old.sigs : [],
    queue: Array.isArray(old.queue) ? old.queue : [],
    current: old.current || null,
    paused: !!old.paused,
    history: Array.isArray(old.history) ? old.history : []
  };
} catch {}

let lastAlert = null;

const persist = () => {
  try {
    fs.writeFileSync(DATA + '.tmp', JSON.stringify(state));
    fs.renameSync(DATA + '.tmp', DATA);
  } catch (e) {
    console.error('persist failed', e);
  }
};

const send = (ws, obj) => {
  if (ws.readyState === 1) ws.send(JSON.stringify(obj));
};

const broadcast = obj => wss.clients.forEach(ws => send(ws, obj));

const push = () => {
  persist();
  broadcast({ type: 'state', state });
};

const authorized = req =>
  !KEY || req.get('x-hud-key') === KEY;

// ==============================
// SUPABASE
// ==============================

async function sbRequest(endpoint, options = {}) {
  if (!supabaseEnabled()) {
    throw new Error('Supabase 환경변수가 설정되지 않았습니다.');
  }

  const response = await fetch(`${SUPABASE_URL}${endpoint}`, {
    ...options,
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${SUPABASE_KEY}`,
      ...(options.headers || {})
    }
  });

  const body = await response.text();

  if (!response.ok) {
    throw new Error(`Supabase 오류 ${response.status}: ${body}`);
  }

  if (!body) return null;

  try {
    return JSON.parse(body);
  } catch {
    return body;
  }
}

function publicUrl(objectPath) {
  if (!objectPath) return '';

  return `${SUPABASE_URL}/storage/v1/object/public/${BUCKET}/${objectPath
    .split('/')
    .map(encodeURIComponent)
    .join('/')}`;
}

function storagePathFromUrl(url) {
  const prefix =
    `${SUPABASE_URL}/storage/v1/object/public/${BUCKET}/`;

  if (!url || !url.startsWith(prefix)) return null;

  return url.slice(prefix.length)
    .split('/')
    .map(part => decodeURIComponent(part))
    .join('/');
}

async function uploadToSupabase(buffer, contentType, extension) {
  const filename = `${id()}.${extension}`;

  await sbRequest(
    `/storage/v1/object/${BUCKET}/${filename}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': contentType,
        'x-upsert': 'false'
      },
      body: buffer
    }
  );

  return publicUrl(filename);
}

async function deleteStorageFile(objectPath) {
  if (!objectPath) return;

  await sbRequest(
    `/storage/v1/object/${BUCKET}/${objectPath
      .split('/')
      .map(encodeURIComponent)
      .join('/')}`,
    { method: 'DELETE' }
  );
}

async function saveSigToDatabase(sig) {
  const imagePath = storagePathFromUrl(sig.url);
  const audioPath = sig.audioUrl
    ? storagePathFromUrl(sig.audioUrl)
    : null;

  if (!imagePath) {
    throw new Error('시그 이미지 주소가 Supabase Storage 주소가 아닙니다.');
  }

  await sbRequest('/rest/v1/hud_sigs?on_conflict=id', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Prefer: 'resolution=merge-duplicates,return=minimal'
    },
    body: JSON.stringify([{
      id: sig.id,
      name: sig.name,
      price: sig.price,
      image_path: imagePath,
      audio_path: audioPath
    }])
  });
}

async function loadSigsFromDatabase() {
  const rows = await sbRequest(
    '/rest/v1/hud_sigs?select=id,name,price,image_path,audio_path&order=created_at.asc'
  );

  return (rows || []).map(row => ({
    id: row.id,
    name: row.name,
    price: Number(row.price),
    url: publicUrl(row.image_path),
    audioUrl: row.audio_path ? publicUrl(row.audio_path) : ''
  }));
}

// 기존 로컬 시그 이전
async function migrateOldSigs() {
  if (!state.sigs.length) return;

  for (const sig of state.sigs) {
    try {
      let imagePath = storagePathFromUrl(sig.url);
      let audioPath = sig.audioUrl
        ? storagePathFromUrl(sig.audioUrl)
        : null;

      if (!imagePath && sig.url.startsWith('/uploads/')) {
        const localFile = path.join(UP, path.basename(sig.url));

        if (fs.existsSync(localFile)) {
          const ext = path.extname(localFile).slice(1) || 'png';

          const mimeTypes = {
            gif: 'image/gif',
            png: 'image/png',
            jpg: 'image/jpeg',
            jpeg: 'image/jpeg',
            webp: 'image/webp'
          };

          const url = await uploadToSupabase(
            fs.readFileSync(localFile),
            mimeTypes[ext] || 'image/png',
            ext
          );

          imagePath = storagePathFromUrl(url);
          sig.url = url;
        }
      }

      if (sig.audioUrl && !audioPath &&
          sig.audioUrl.startsWith('/uploads/')) {
        const localFile = path.join(UP, path.basename(sig.audioUrl));

        if (fs.existsSync(localFile)) {
          const url = await uploadToSupabase(
            fs.readFileSync(localFile),
            'audio/mpeg',
            'mp3'
          );

          audioPath = storagePathFromUrl(url);
          sig.audioUrl = url;
        }
      }

      if (imagePath) {
        await saveSigToDatabase(sig);
      }
    } catch (e) {
      console.error('기존 시그 이전 실패:', sig.name, e.message);
    }
  }
}

async function initializeSupabase() {
  if (!supabaseEnabled()) {
    console.log('Supabase 미설정: 기존 로컬 저장 방식 사용');
    return;
  }

  try {
    let remoteSigs = await loadSigsFromDatabase();

    if (remoteSigs.length === 0 && state.sigs.length > 0) {
      console.log('기존 시그 이전을 시작합니다.');
      await migrateOldSigs();
      remoteSigs = await loadSigsFromDatabase();
    }

    state.sigs = remoteSigs;
    persist();

    console.log(`Supabase 시그 ${remoteSigs.length}개 불러오기 완료`);
  } catch (e) {
    console.error('Supabase 초기화 실패:', e.message);
    console.error('Supabase 설정과 SQL 테이블을 확인하세요.');
  }
}

// ==============================
// 기본 서버
// ==============================

app.use(express.json({ limit: '3mb' }));
app.use('/uploads', express.static(UP));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/health', (req, res) => res.json({ ok: true }));

app.get('/api/state', (req, res) =>
  authorized(req)
    ? res.json(state)
    : res.status(401).json({ error: '인증 코드가 올바르지 않습니다.' })
);

app.use('/api', (req, res, next) =>
  authorized(req)
    ? next()
    : res.status(401).json({ error: '인증 코드가 올바르지 않습니다.' })
);

app.put('/api/state', (req, res) => {
  const b = req.body || {};

  if (b.settings) {
    state.settings = { ...state.settings, ...b.settings };
  }

  if (Array.isArray(b.bjs)) {
    state.bjs = b.bjs.slice(0, 100).map(x => ({
      id: String(x.id || id()),
      name: String(x.name || '').slice(0, 30),
      team: '',
      grade: '',
      amount: Math.max(0, Number(x.amount) || 0),
      avatar: ''
    }));
  }

  if (Array.isArray(b.teams)) {
    state.teams = [...new Set(
      b.teams.map(x => String(x).trim().slice(0, 30)).filter(Boolean)
    )].slice(0, 30);
  }

  push();
  res.json({ ok: true, state });
});

// ==============================
// 파일 업로드
// ==============================

const raw = express.raw({ type: () => true, limit: '25mb' });

app.post('/api/upload', raw, async (req, res) => {
  try {
    const type = (req.get('content-type') || '')
      .split(';')[0].toLowerCase();

    const types = {
      'image/gif': ['gif', 'image/gif'],
      'image/png': ['png', 'image/png'],
      'image/jpeg': ['jpg', 'image/jpeg'],
      'image/webp': ['webp', 'image/webp'],
      'audio/mpeg': ['mp3', 'audio/mpeg'],
      'audio/mp3': ['mp3', 'audio/mpeg']
    };

    const info = types[type];

    if (!info || !req.body || !req.body.length) {
      return res.status(400).json({
        error: 'GIF/PNG/JPG/WEBP 이미지 또는 MP3 파일만 지원합니다.'
      });
    }

    const [extension, contentType] = info;

    if (extension === 'mp3' &&
        req.body.length > 25 * 1024 * 1024) {
      return res.status(413).json({
        error: 'MP3 파일은 25MB 이하로 올려주세요.'
      });
    }

    if (supabaseEnabled()) {
      const url = await uploadToSupabase(
        req.body,
        contentType,
        extension
      );

      return res.json({ ok: true, url });
    }

    const filename = `${id()}.${extension}`;
    fs.writeFileSync(path.join(UP, filename), req.body);

    res.json({ ok: true, url: `/uploads/${filename}` });
  } catch (e) {
    console.error('업로드 실패:', e);
    res.status(500).json({
      error: '파일 업로드에 실패했습니다.'
    });
  }
});

// ==============================
// 시그 등록 및 삭제
// ==============================

app.post('/api/sig', async (req, res) => {
  try {
    const b = req.body || {};
    const url = String(b.url || '');
    const audioUrl = String(b.audioUrl || '');
    const name = String(b.name || '시그').trim().slice(0, 24);
    const price = Math.max(1, Number(b.price) || 0);

    if (!url.startsWith('/uploads/') &&
        !storagePathFromUrl(url)) {
      return res.status(400).json({
        error: '시그 이미지 파일을 업로드하세요.'
      });
    }

    if (audioUrl && !audioUrl.startsWith('/uploads/') &&
        !storagePathFromUrl(audioUrl)) {
      return res.status(400).json({
        error: 'MP3 파일 주소가 올바르지 않습니다.'
      });
    }

    if (!price) {
      return res.status(400).json({
        error: '시그 가격을 입력하세요.'
      });
    }

    const sig = { id: id(), name, url, audioUrl, price };

    if (supabaseEnabled()) {
      await saveSigToDatabase(sig);
    }

    state.sigs.push(sig);
    push();

    res.json({ ok: true, sig, state });
  } catch (e) {
    console.error('시그 저장 실패:', e);

    res.status(500).json({
      error: '시그 저장에 실패했습니다. Supabase 설정을 확인하세요.'
    });
  }
});

app.delete('/api/sig/:id', async (req, res) => {
  try {
    const i = state.sigs.findIndex(x => x.id === req.params.id);

    if (i >= 0) {
      const [sig] = state.sigs.splice(i, 1);

      if (supabaseEnabled()) {
        const imagePath = storagePathFromUrl(sig.url);
        const audioPath = storagePathFromUrl(sig.audioUrl);

        await sbRequest(
          `/rest/v1/hud_sigs?id=eq.${encodeURIComponent(sig.id)}`,
          { method: 'DELETE' }
        );

        await deleteStorageFile(imagePath);
        await deleteStorageFile(audioPath);
      } else {
        for (const url of [sig.url, sig.audioUrl]) {
          if (url && url.startsWith('/uploads/')) {
            try {
              fs.unlinkSync(path.join(UP, path.basename(url)));
            } catch {}
          }
        }
      }

      push();
    }

    res.json({ ok: true, state });
  } catch (e) {
    console.error('시그 삭제 실패:', e);

    res.status(500).json({
      error: '시그 삭제에 실패했습니다.'
    });
  }
});

// ==============================
// 후원 및 대기열
// ==============================

app.post('/api/donation', (req, res) => {
  const b = req.body || {};
  const amount = Math.max(0, Number(b.amount) || 0);
  const name = String(b.name || '').trim().slice(0, 30);
  const bj = state.bjs.find(x => x.id === b.bjId);
  const sig = state.sigs.find(x => x.id === b.sigId);

  // 지목 스트리머와 추가 참여 스트리머를 합쳐 중복 제거
  const splitIds = Array.isArray(b.splitBjIds)
    ? b.splitBjIds.map(x => String(x))
    : [];

  const participantIds = bj && b.addToBoard
    ? [...new Set([bj.id, ...splitIds])]
    : [];

  // 존재하는 스트리머인지 확인
  const participants = participantIds.map(pid =>
    state.bjs.find(x => x.id === pid)
  );

  if (participants.some(x => !x)) {
    return res.status(400).json({
      error: '참여 스트리머 정보를 찾을 수 없습니다. 새로고침 후 다시 시도하세요.'
    });
  }

  // 정수 점수 분배: 나머지는 지목 스트리머에게 배정
  const splitAmounts = {};

  if (participants.length > 0) {
    const each = Math.floor(amount / participants.length);
    const remainder = amount - each * participants.length;

    participants.forEach((person, index) => {
      const share = each + (index === 0 ? remainder : 0);

      person.amount = (Number(person.amount) || 0) + share;
      splitAmounts[person.id] = share;
    });
  }

  const ev = {
    id: id(),
    name: name || '익명',
    amount,
    message: String(b.message || '').slice(0, 180),
    sig: sig?.url || '',
    audio: sig?.audioUrl || '',
    sigName: sig?.name || '',
    bjId: bj?.id || '',
    targetName: participants.length
      ? participants.map(x => x.name).join(' + ')
      : '미지정',
    splitParticipants: participants.map(x => ({
      id: x.id,
      name: x.name,
      amount: splitAmounts[x.id]
    })),
    splitAmounts,
    enqueuedAt: Date.now()
  };

  lastAlert = ev;
  state.alerts.unshift(ev);
  state.alerts = state.alerts.slice(0, 100);

  if (state.current || state.paused) {
    state.queue.push(ev);
  } else {
    state.current = ev;
    state.current.startedAt = Date.now();
  }

  push();
  res.json({ ok: true, event: ev, state });
});

app.post('/api/queue/reorder', (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
  const map = new Map(state.queue.map(x => [x.id, x]));
  const reordered = ids.map(x => map.get(x)).filter(Boolean);

  for (const x of state.queue) {
    if (!ids.includes(x.id)) reordered.push(x);
  }

  state.queue = reordered;
  push();
  res.json({ ok: true, state });
});

app.delete('/api/queue/:id', (req, res) => {
  state.queue = state.queue.filter(x => x.id !== req.params.id);
  push();
  res.json({ ok: true, state });
});

app.post('/api/queue/complete', (req, res) => {
  if (state.current &&
      (!req.body?.id || req.body.id === state.current.id)) {
    const done = state.current;

    if (!done.replay) {
      state.history.unshift({
        ...done,
        completedAt: Date.now()
      });

      state.history = state.history.slice(0, 200);
    }

    state.current = null;

    if (!state.paused) {
      state.current = state.queue.shift() || null;
    }

    if (state.current) {
      state.current.startedAt = Date.now();
    }

    push();
    return res.json({ ok: true, state });
  }

  res.json({ ok: true, state, ignored: true });
});

app.post('/api/queue/pause', (req, res) => {
  state.paused = !!req.body?.paused;

  if (!state.paused && !state.current) {
    state.current = state.queue.shift() || null;
  }

  if (state.current && !state.current.startedAt) {
    state.current.startedAt = Date.now();
  }

  push();
  res.json({ ok: true, state });
});

app.post('/api/queue/replay/:id', (req, res) => {
  const old = state.history.find(x => x.id === req.params.id);

  if (!old) {
    return res.status(404).json({
      error: '지난 시그를 찾을 수 없습니다.'
    });
  }

  const ev = {
    ...old,
    id: id(),
    enqueuedAt: Date.now(),
    replay: true
  };

  delete ev.completedAt;
  state.queue.push(ev);

  if (!state.current && !state.paused) {
    state.current = state.queue.shift();
    state.current.startedAt = Date.now();
  }

  push();
  res.json({ ok: true, state, event: ev });
});

app.post('/api/replay', (req, res) => {
  if (state.current) {
    const ev = {
      ...state.current,
      id: id(),
      enqueuedAt: Date.now(),
      replay: true
    };

    state.queue.push(ev);
    push();

    return res.json({ ok: true, queued: true, state });
  }

  res.json({ ok: true, hasAlert: false, state });
});

app.post('/api/alert/stop', (req, res) => {
  state.current = null;

  if (!state.paused) {
    state.current = state.queue.shift() || null;
  }

  if (state.current) {
    state.current.startedAt = Date.now();
  }

  push();
  broadcast({ type: 'alertstop' });

  res.json({ ok: true, state });
});

// ==============================
// WebSocket
// ==============================

server.on('upgrade', (req, socket, head) => {
  const u = new URL(req.url, 'http://localhost');

  if (u.pathname !== '/ws' ||
      (KEY && u.searchParams.get('key') !== KEY)) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    socket.destroy();
    return;
  }

  wss.handleUpgrade(req, socket, head, ws =>
    wss.emit('connection', ws)
  );
});

wss.on('connection', ws =>
  send(ws, { type: 'state', state })
);

// Supabase 데이터 로딩 후 서버 시작
initializeSupabase().finally(() => {
  server.listen(PORT, () =>
    console.log('Excel HUD listening on ' + PORT)
  );
});
