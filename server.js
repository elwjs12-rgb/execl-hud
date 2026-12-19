
const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const broadcastStats = require('./broadcast-stats');

const app = express();
app.set('trust proxy', 1);
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

const PORT = process.env.PORT || 3000;
const KEY = process.env.HUD_KEY || '';
const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const BUCKET = 'hud-sigs';
const STATE_ID = 'main';
const SITE_DONATION_TABLE = 'hud_site_donation_history';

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
    sigGapSeconds: 1.5,
    maxRows: 15,
  },
  bjs: [],
  streamers: [],
  bjsPresets: [],
  teams: [],
  alerts: [],
  sigs: [],
  queue: [],
  current: null,
  paused: false,
  sigLimit: { enabled: false, manwon: 1, declaredAt: null, declarationId: null },
  sigLimitPending: [],
  broadcastStats: null,
  history: [],
  siteConfig: {
    name: '시그 후원',
    subtitle: '원하는 시그를 선택해 후원해 보세요',
    accent: '#d7a64a',
    levels: [
      { name: 'General', threshold: 0, color: '#c6cbd4' },
      { name: 'VIP', threshold: 500000, color: '#f2aeb9' },
      { name: 'MVP', threshold: 1000000, color: '#c4a5ff' },
      { name: 'NOVEL', threshold: 2000000, color: '#83c9ff' },
      { name: 'BLACK', threshold: 5000000, color: '#b7bdca' },
      { name: 'SAPPHIRE', threshold: 10000000, color: '#65e0df' }
    ]
  },
  siteUsers: [],
  supporterRank: { entries: [], design: { title: '후원 순위', titleColor: '#ffffff', nameColor: '#ffd36a', amountColor: '#ffd36a', background: 'transparent', maxRows: 10 } },
  sigHunter: {
    count: 10,
    borderColor: '#7aa7ff',
    borderWidth: 3,
    gap: 6,
    radius: 8,
    tileBackground: '#171b28',
    autoSoldOut: false,
    tiles: [],
    rolling: false
  }
});

let state = initial();
let lastAlert = null;
let nextSigTimer = null;
let nextSigPending = false;
let supabaseStateReady = false;
let remoteSaveChain = Promise.resolve();

try {
  const old = JSON.parse(fs.readFileSync(DATA, 'utf8'));
  state = normalizeState(old);
} catch {
  state = initial();
}

// 현재 시그가 끝난 뒤 설정된 시간만큼 쉬고 다음 시그를 시작합니다.
function advanceQueueWithGap() {
  state.current = null;
  if (nextSigTimer) clearTimeout(nextSigTimer);
  nextSigPending = state.queue.length > 0;
  if (!nextSigPending) return;
  nextSigTimer = setTimeout(() => {
    nextSigTimer = null;
    nextSigPending = false;
    if (!state.paused && !state.current) {
      state.current = state.queue.shift() || null;
      if (state.current) state.current.startedAt = Date.now();
      push();
    }
  }, Math.max(0, Math.min(30000, Number(state.settings?.sigGapSeconds ?? 1.5) * 1000)));
}

// ==============================
// 상태 정규화
// ==============================

function normalizeStreamer(s) {
  return {
    ...s,
    id: String(s.id || id()),
    name: String(s.name || '').trim().slice(0, 30),
    team: String(s.team || '').slice(0, 30),
    grade: String(s.grade || '').slice(0, 30),
    amount: Math.max(0, Number(s.amount) || 0),
    avatar: String(s.avatar || ''),
    pin: s.pin === 'top' || s.pin === 'bottom' ? s.pin : ''
  };
}

function normalizeSigLimit(value) {
  const manwon = Number(value?.manwon);
  return { enabled: value?.enabled === true && Number.isSafeInteger(manwon) && manwon > 0 && Number.isSafeInteger(manwon * 10000),
    manwon: Number.isSafeInteger(manwon) && manwon > 0 && Number.isSafeInteger(manwon * 10000) ? manwon : 1,
    declaredAt: Number.isSafeInteger(value?.declaredAt) && value.declaredAt > 0 ? value.declaredAt : null,
    declarationId: typeof value?.declarationId === 'string' ? value.declarationId : null };
}

function normalizeState(raw) {
  const defaults = initial();
  const old = raw && typeof raw === 'object' ? raw : {};

  const next = {
    ...defaults,
    ...old,
    settings: { ...defaults.settings, ...(old.settings || {}) },
    siteConfig: { ...defaults.siteConfig, ...(old.siteConfig || {}), levels: normalizeSiteLevels(old.siteConfig?.levels || defaults.siteConfig.levels) },
    siteUsers: Array.isArray(old.siteUsers) ? old.siteUsers : [],
    supporterRank: {
      entries: Array.isArray(old.supporterRank?.entries) ? old.supporterRank.entries.map(x => ({ id: String(x.id || id()), userId: String(x.userId || ''), name: String(x.name || '익명').slice(0,24), amount: Math.max(0, Number(x.amount) || 0), updatedAt: Number(x.updatedAt) || Date.now() })).filter(x => x.userId && x.amount > 0) : [],
      design: { ...defaults.supporterRank.design, ...(old.supporterRank?.design || {}) }
    },
    bjs: Array.isArray(old.bjs) ? old.bjs : [],
    streamers: Array.isArray(old.streamers)
      ? old.streamers
      : (Array.isArray(old.bjs) ? old.bjs : []),
    bjsPresets: Array.isArray(old.bjsPresets) ? old.bjsPresets : [],
    teams: Array.isArray(old.teams) ? old.teams : [],
    alerts: Array.isArray(old.alerts) ? old.alerts : [],
    sigs: Array.isArray(old.sigs) ? old.sigs : [],
    queue: Array.isArray(old.queue) ? old.queue : [],
    current: old.current || null,
    paused: !!old.paused,
    sigLimit: normalizeSigLimit(old.sigLimit),
    sigLimitPending: Array.isArray(old.sigLimitPending) ? old.sigLimitPending :
      (Array.isArray(old.history) ? old.history.filter(e => e?.sigLimitSuppressed && !e.sigLimitReleased) : []),
    history: Array.isArray(old.history) ? old.history : [],
    sigHunter: {
      count: Math.max(1, Math.min(20, Number(old.sigHunter?.count) || 10)),
      rows: Math.max(1, Math.min(20, Number(old.sigHunter?.rows) || 2, Math.floor(20 / Math.max(1, Math.min(20, Number(old.sigHunter?.columns) || 5))))),
      columns: Math.max(1, Math.min(20, Number(old.sigHunter?.columns) || 5)),
      borderColor: /^#[0-9a-fA-F]{6}$/.test(old.sigHunter?.borderColor || '') ? old.sigHunter.borderColor : '#7aa7ff',
      borderWidth: Math.max(1, Math.min(12, Number(old.sigHunter?.borderWidth) || 3)),
      gap: Math.max(0, Math.min(24, Number(old.sigHunter?.gap) || 6)),
      radius: Math.max(0, Math.min(30, Number(old.sigHunter?.radius) || 8)),
      tileBackground: /^#[0-9a-fA-F]{6}$/.test(old.sigHunter?.tileBackground || '') ? old.sigHunter.tileBackground : '#171b28',
      autoSoldOut: !!old.sigHunter?.autoSoldOut,
      tiles: Array.isArray(old.sigHunter?.tiles) ? old.sigHunter.tiles.slice(0, 20).map(t => ({
        sigId: String(t?.sigId || ''),
        soldOut: !!t?.soldOut
      })) : [],
      rolling: false
    }
  };

  const cleanLegacyMessage = event => {
    if (event && typeof event.message === 'string') {
      event.message = event.message.replace(/^후원 메시지\s*:\s*/, '');
    }
    return event;
  };
  next.alerts = next.alerts.map(cleanLegacyMessage);
  next.queue = next.queue.map(cleanLegacyMessage);
  next.history = next.history.map(cleanLegacyMessage);
  if (next.current) next.current = cleanLegacyMessage(next.current);

  next.streamers = next.streamers
    .map(normalizeStreamer)
    .filter(s => s.name);

  const masterById = new Map(
    next.streamers.map(s => [s.id, s])
  );

  next.bjs = next.bjs.map(b => {
    const bj = normalizeStreamer(b);
    const master = masterById.get(bj.id);

    if (!master) {
      const added = { ...bj };
      next.streamers.push(added);
      masterById.set(added.id, added);
      return { ...added };
    }

    return {
      ...master,
      ...bj,
      amount: Math.max(0, Number(bj.amount) || 0)
    };
  });

  for (const bj of next.bjs) {
    const master = masterById.get(bj.id);
    if (master) {
      master.amount = bj.amount;
      master.pin = bj.pin;
    }
  }

  next.bjsPresets = next.bjsPresets
    .filter(p => p && typeof p === 'object')
    .slice(0, 50)
    .map(p => ({
      id: String(p.id || id()),
      name: String(p.name || '새 프리셋').trim().slice(0, 30),
      members: Array.isArray(p.members)
        ? p.members.slice(0, 100).map(m => {
            const found = next.streamers.find(s =>
              String(s.id) === String(m.id) ||
              String(s.name).toLowerCase() ===
                String(m.name || '').toLowerCase()
            );

            return found
              ? { id: found.id, name: found.name }
              : null;
          }).filter(Boolean)
        : []
    }));

  next.teams = [...new Set(
    next.teams.map(x => String(x).trim().slice(0, 30)).filter(Boolean)
  )].slice(0, 30);

  return next;
}

// ==============================
// 로컬 및 Supabase 저장
// ==============================

function saveStateToSupabase(snapshot) {
  if (!supabaseEnabled() || !supabaseStateReady) {
    return Promise.resolve();
  }

  const data = JSON.stringify(snapshot);

  remoteSaveChain = remoteSaveChain
    .then(async () => {
      await sbRequest('/rest/v1/hud_state?on_conflict=id', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Prefer: 'resolution=merge-duplicates,return=minimal'
        },
        body: JSON.stringify([{
          id: STATE_ID,
          data: JSON.parse(data),
          updated_at: new Date().toISOString()
        }])
      });
    })
    .catch(e => {
      console.error('Supabase 상태 저장 실패:', e.message);
    });

  return remoteSaveChain;
}

function persist() {
  try {
    fs.writeFileSync(DATA + '.tmp', JSON.stringify(state));
    fs.renameSync(DATA + '.tmp', DATA);
  } catch (e) {
    console.error('로컬 저장 실패:', e);
  }

  if (supabaseStateReady) {
    saveStateToSupabase(state);
  }
}

const send = (ws, obj) => {
  if (ws.readyState === 1) ws.send(JSON.stringify(obj));
};

const broadcast = obj => wss.clients.forEach(ws => send(ws, obj));

function clientState() {
  const { siteUsers, broadcastStats: statsData, ...safe } = state;
  return safe;
}
const push = () => {
  persist();
  broadcast({ type: 'state', state: clientState() });
};

const authorized = req =>
  !!KEY && req.get('x-hud-key') === KEY;

// ==============================
// SUPABASE 공통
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

async function loadStateFromSupabase() {
  const rows = await sbRequest(
    `/rest/v1/hud_state?id=eq.${encodeURIComponent(STATE_ID)}&select=data`
  );

  if (!Array.isArray(rows) || !rows.length || !rows[0].data) {
    return null;
  }

  return rows[0].data;
}

function publicUrl(objectPath) {
  if (!objectPath) return '';

  return `${SUPABASE_URL}/storage/v1/object/public/${BUCKET}/` +
    objectPath.split('/').map(encodeURIComponent).join('/');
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

  await sbRequest(`/storage/v1/object/${BUCKET}/${filename}`, {
    method: 'POST',
    headers: {
      'Content-Type': contentType,
      'x-upsert': 'false'
    },
    body: buffer
  });

  return publicUrl(filename);
}

async function deleteStorageFile(objectPath) {
  if (!objectPath) return;

  await sbRequest(
    `/storage/v1/object/${BUCKET}/${objectPath.split('/').map(encodeURIComponent).join('/')}`,
    { method: 'DELETE' }
  );
}

// ==============================
// 시그 데이터베이스
// ==============================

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

      if (
        sig.audioUrl &&
        !audioPath &&
        sig.audioUrl.startsWith('/uploads/')
      ) {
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

// ==============================
// Supabase 초기화
// ==============================

async function initializeSupabase() {
  if (!supabaseEnabled()) {
    console.log('Supabase 미설정: 로컬 저장 방식 사용');
    return;
  }

  try {
    const remoteState = await loadStateFromSupabase();

    if (remoteState) {
      state = normalizeState(remoteState);
      console.log('Supabase HUD 상태 불러오기 완료');
    } else {
      console.log('Supabase HUD 데이터가 없습니다. 최초 저장을 진행합니다.');

      state = normalizeState(state);

      await sbRequest('/rest/v1/hud_state?on_conflict=id', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Prefer: 'resolution=merge-duplicates,return=minimal'
        },
        body: JSON.stringify([{
          id: STATE_ID,
          data: state,
          updated_at: new Date().toISOString()
        }])
      });

      console.log('기존 HUD 데이터 최초 이전 완료');
    }

    supabaseStateReady = true;

    let remoteSigs = await loadSigsFromDatabase();

    if (remoteSigs.length === 0 && state.sigs.length > 0) {
      console.log('기존 시그 이전을 시작합니다.');
      await migrateOldSigs();
      remoteSigs = await loadSigsFromDatabase();
    }

    state.sigs = remoteSigs;

    try { await migrateLegacySiteDonationHistory(); }
    catch (migrationError) { console.error('기존 사이트 후원 내역 이전 실패:', migrationError.message); }

    persist();

    console.log(`Supabase 시그 ${remoteSigs.length}개 불러오기 완료`);
    console.log('Supabase 전체 상태 저장 활성화');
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


// ==============================
// v3.0.0 시청자 후원 사이트 인증
// ==============================
const SITE_AUTH_SECRET = process.env.SITE_AUTH_SECRET || '';
const SITE_ADMIN_PASSWORD = process.env.SITE_ADMIN_PASSWORD || '';
const loginAttempts = new Map();

function hashSecret(value, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(value), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}
function verifySecret(value, stored) {
  try {
    const [salt, expected] = String(stored || '').split(':');
    const actual = crypto.scryptSync(String(value), salt, 64);
    const target = Buffer.from(expected, 'hex');
    return actual.length === target.length && crypto.timingSafeEqual(actual, target);
  } catch { return false; }
}
function signToken(payload) {
  if (!SITE_AUTH_SECRET) throw new Error('SITE_AUTH_SECRET 환경변수를 설정해야 합니다.');
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + 7 * 86400000 })).toString('base64url');
  const sig = crypto.createHmac('sha256', SITE_AUTH_SECRET).update(body).digest('base64url');
  return `${body}.${sig}`;
}
function readToken(req) {
  try {
    const token = String(req.get('authorization') || '').replace(/^Bearer\s+/i, '');
    const [body, sig] = token.split('.');
    const expected = crypto.createHmac('sha256', SITE_AUTH_SECRET).update(body).digest('base64url');
    const a = Buffer.from(sig || '');
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const data = JSON.parse(Buffer.from(body, 'base64url').toString());
    return data.exp > Date.now() ? data : null;
  } catch { return null; }
}
function requireViewer(req, res, next) {
  const token = readToken(req);
  if (!token || token.role !== 'viewer') return res.status(401).json({ error: '로그인이 필요합니다.' });
  const user = state.siteUsers.find(x => x.id === token.uid && !x.disabled);
  if (!user) return res.status(401).json({ error: '계정을 찾을 수 없습니다.' });
  req.siteUser = user;
  next();
}
function requireSiteAdmin(req, res, next) {
  const token = readToken(req);
  if (!token || token.role !== 'site-admin') return res.status(401).json({ error: '사이트 관리자 로그인이 필요합니다.' });
  next();
}
function normalizeSiteLevels(input) {
  const fallback = [
    { name: 'General', threshold: 0, color: '#c6cbd4' },
    { name: 'VIP', threshold: 500000, color: '#f2aeb9' },
    { name: 'MVP', threshold: 1000000, color: '#c4a5ff' },
    { name: 'NOVEL', threshold: 2000000, color: '#83c9ff' },
    { name: 'BLACK', threshold: 5000000, color: '#b7bdca' },
    { name: 'SAPPHIRE', threshold: 10000000, color: '#65e0df' }
  ];
  const source = Array.isArray(input) && input.length ? input.slice(0, 12) : fallback;
  const levels = source.map((x, i) => ({
    name: String(x?.name || `LEVEL ${i + 1}`).trim().slice(0, 24) || `LEVEL ${i + 1}`,
    threshold: i === 0 ? 0 : Math.max(1, Math.floor(Number(x?.threshold) || 1)),
    color: /^#[0-9a-fA-F]{6}$/.test(x?.color || '') ? x.color : fallback[Math.min(i, fallback.length - 1)].color
  }));
  levels[0].threshold = 0;
  for (let i = 1; i < levels.length; i++) {
    if (levels[i].threshold <= levels[i - 1].threshold) levels[i].threshold = levels[i - 1].threshold + 1;
  }
  return levels;
}
function getSiteLevel(totalDonated) {
  const total = Math.max(0, Number(totalDonated) || 0);
  const levels = normalizeSiteLevels(state.siteConfig?.levels);
  let currentIndex = 0;
  for (let i = 1; i < levels.length; i++) {
    if (total >= levels[i].threshold) currentIndex = i;
    else break;
  }
  const current = levels[currentIndex];
  const next = levels[currentIndex + 1] || null;
  return {
    level: current.name,
    levelColor: current.color,
    totalDonated: total,
    nextLevel: next ? next.name : null,
    nextThreshold: next ? next.threshold : null,
    remaining: next ? Math.max(0, next.threshold - total) : 0
  };
}
function safeUser(user) {
  return {
    id: user.id, username: user.username, nickname: user.nickname,
    balance: user.balance, createdAt: user.createdAt, disabled: !!user.disabled,
    ...getSiteLevel(user.totalDonated)
  };
}
function usernameValid(v) { return /^[A-Za-z0-9_]{4,20}$/.test(String(v || '')); }

app.get('/api/site/public', (req, res) => {
  res.json({
    config: state.siteConfig,
    sigs: state.sigs.map(x => ({ id: x.id, name: x.name, price: x.price, url: x.url })),
    bjs: state.bjs.map(x => ({ id: x.id, name: x.name, grade: x.grade || '' }))
  });
});

app.post('/api/site/signup', (req, res) => {
  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');
  const pin = String(req.body?.pin || '');
  const nickname = String(req.body?.nickname || username).trim().slice(0, 24);
  if (!usernameValid(username)) return res.status(400).json({ error: '아이디는 영문/숫자/_ 조합 4~20자로 입력하세요.' });
  if (password.length < 8 || password.length > 72) return res.status(400).json({ error: '비밀번호는 8~72자로 입력하세요.' });
  if (!/^\d{4}$/.test(pin)) return res.status(400).json({ error: '2차 인증번호는 숫자 4자리여야 합니다.' });
  if (state.siteUsers.some(x => x.username.toLowerCase() === username.toLowerCase())) return res.status(409).json({ error: '이미 사용 중인 아이디입니다.' });
  const user = { id: id(), username, nickname: nickname || username, passwordHash: hashSecret(password), pinHash: hashSecret(pin), balance: 0, totalDonated: 0, createdAt: Date.now(), disabled: false };
  state.siteUsers.push(user);
  push();
  res.json({ ok: true, token: signToken({ uid: user.id, role: 'viewer' }), user: safeUser(user) });
});

app.post('/api/site/login', (req, res) => {
  const username = String(req.body?.username || '').trim();
  const ip = req.ip || 'unknown';
  const record = loginAttempts.get(ip) || { count: 0, until: 0 };
  if (record.until > Date.now()) return res.status(429).json({ error: '로그인 시도가 너무 많습니다. 잠시 후 다시 시도하세요.' });
  const user = state.siteUsers.find(x => x.username.toLowerCase() === username.toLowerCase());
  const ok = user && !user.disabled && verifySecret(req.body?.password || '', user.passwordHash) && verifySecret(req.body?.pin || '', user.pinHash);
  if (!ok) {
    record.count++;
    if (record.count >= 8) { record.count = 0; record.until = Date.now() + 10 * 60 * 1000; }
    loginAttempts.set(ip, record);
    return res.status(401).json({ error: '아이디, 비밀번호 또는 2차 인증번호를 확인하세요.' });
  }
  loginAttempts.delete(ip);
  res.json({ ok: true, token: signToken({ uid: user.id, role: 'viewer' }), user: safeUser(user) });
});

app.get('/api/site/me', requireViewer, (req, res) => res.json({ user: safeUser(req.siteUser) }));

function formatTargetName(person) {
  const grade = String(person?.grade || '').trim();
  const name = String(person?.name || '').trim();
  return [grade, name].filter(Boolean).join(' ');
}

// 이벤트별 점수 반영 내역을 먼저 되돌린 뒤 새 대상에게 다시 배분합니다.
// 따라서 같은 기록을 여러 번 수정해도 점수가 중복 누적되지 않습니다.
function setEventScoreParticipants(event, participantIds) {
  const applied = event.scoreApplied && typeof event.scoreApplied === 'object' ? event.scoreApplied : {};
  const previous = event.replay ? {} : (Object.keys(applied).length ? applied : (event.splitAmounts && typeof event.splitAmounts === 'object' ? event.splitAmounts : {}));
  for (const [pid, raw] of Object.entries(previous)) {
    const share = Math.max(0, Number(raw) || 0);
    const active = state.bjs.find(x => String(x.id) === String(pid));
    const master = state.streamers.find(x => String(x.id) === String(pid));
    if (active) active.amount = Math.max(0, (Number(active.amount) || 0) - share);
    if (master) master.amount = Math.max(0, (Number(master.amount) || 0) - share);
  }
  const ids = [...new Set((participantIds || []).map(String))];
  const people = ids.map(pid => state.bjs.find(x => String(x.id) === pid));
  if (people.some(x => !x)) throw new Error('참여 스트리머 정보를 찾을 수 없습니다.');
  const allocations = {};
  const amount = Math.max(0, Number(event.amount) || 0);
  if (!event.replay && people.length) {
    const each = Math.floor(amount / people.length);
    const remainder = amount - each * people.length;
    people.forEach((person, index) => {
      const share = each + (index === 0 ? remainder : 0);
      person.amount = (Number(person.amount) || 0) + share;
      const master = state.streamers.find(x => String(x.id) === String(person.id));
      if (master) master.amount = (Number(master.amount) || 0) + share;
      allocations[person.id] = share;
    });
  }
  event.scoreApplied = { ...allocations };
  event.splitAmounts = { ...allocations };
  event.splitParticipants = people.map(person => ({ id: person.id, name: person.name, amount: allocations[person.id] }));
  event.participantIds = people.map(x => x.id);
  event.bjId = people[0]?.id || '';
  event.targetName = people.length ? people.map(formatTargetName).join(', ') : '미지정';
  return people;
}

function composeDonationMessage(targetName, customMessage) {
  const target = targetName && targetName !== '미지정' ? targetName : '';
  const extra = String(customMessage || '').trim();
  return [target, extra].filter(Boolean).join(' · ').slice(0, 220);
}

app.post('/api/site/send', requireViewer, async (req, res) => {
  const user = req.siteUser;
  const sig = state.sigs.find(x => x.id === String(req.body?.sigId || ''));
  const ids = Array.isArray(req.body?.bjIds) ? req.body.bjIds.map(String) : [String(req.body?.bjId || '')].filter(Boolean);
  const participants = [...new Set(ids)].map(pid => state.bjs.find(x => x.id === pid));
  const viewerMessage = String(req.body?.message || '').trim().slice(0, 160);
  if (!sig) return res.status(400).json({ error: '시그를 찾을 수 없습니다.' });
  if (!participants.length || participants.some(x => !x)) return res.status(400).json({ error: '후원 대상을 한 명 이상 선택하세요.' });
  const price = Math.max(0, Number(sig.price) || 0);
  if (price <= 0 || user.balance < price) return res.status(400).json({ error: '보유 잔액이 부족합니다.' });
  const nextTotalDonated = Math.max(0, Number(user.totalDonated) || 0) + price;
  const anonymous = req.body?.anonymous === true;
  const donorLevelInfo = getSiteLevel(nextTotalDonated);
  const donorLevel = anonymous ? '익명' : donorLevelInfo.level;
  const targetName = participants.map(formatTargetName).join(', ');
  const ev = {
    id: id(), name: anonymous ? '익명' : (user.nickname || user.username), amount: price,
    anonymous, siteUserId: user.id, siteUsername: user.username,
    message: composeDonationMessage(targetName, viewerMessage),
    donorLevel, donorLevelColor: anonymous ? '#b8becb' : donorLevelInfo.levelColor,
    sig: sig.url || '', audio: sig.audioUrl || '', sigName: sig.name,
    bjId: participants[0].id, targetName, participantIds: participants.map(x => x.id),
    splitParticipants: [], splitAmounts: {}, scoreApplied: {},
    enqueuedAt: Date.now(), source: 'viewer-site'
  };
  try {
    await saveSiteDonationHistory(ev, user, sig, price);
  } catch (error) {
    console.error('사이트 후원 내역 저장 실패:', error.message);
    return res.status(503).json({ error: '후원 내역 저장에 실패했습니다. 잔액은 차감되지 않았습니다. 관리자에게 문의하세요.' });
  }
  user.balance -= price;
  user.totalDonated = nextTotalDonated;
  if (!anonymous) {
    const ranks = state.supporterRank.entries;
    let rank = ranks.find(x => x.userId === user.id);
    if (!rank) { rank = { id: id(), userId: user.id, name: user.nickname || user.username, amount: 0, updatedAt: Date.now() }; ranks.push(rank); }
    rank.name = String(user.nickname || user.username).slice(0,24);
    rank.amount += price; rank.updatedAt = Date.now();
    ranks.sort((a,b) => b.amount - a.amount || a.updatedAt - b.updatedAt);
    state.supporterRank.entries = ranks.slice(0, 200);
  }
  setEventScoreParticipants(ev, participants.map(x => x.id));
  if (state.sigHunter?.autoSoldOut) {
    state.sigHunter.tiles = Array.from({ length: state.sigHunter.count }, (_, i) => {
      const tile = state.sigHunter.tiles?.[i] || { sigId: '', soldOut: false };
      return String(tile.sigId) === String(sig.id) ? { ...tile, soldOut: true } : { ...tile };
    });
  }
  state.alerts.unshift(ev); state.alerts = state.alerts.slice(0, 100);
  deliverDonation(ev, sig);
  push();
  res.json({ ok: true, balance: user.balance, event: ev });
});

// 사이트 후원 내역은 HUD의 과거 시그 기록과 분리된 Supabase 테이블에 저장합니다.
async function saveSiteDonationHistory(event, user, sig, price) {
  if (!supabaseEnabled() || !supabaseStateReady) {
    throw new Error('Supabase 연결이 준비되지 않았습니다.');
  }
  const row = {
    id: event.id,
    event_id: event.id,
    user_id: user.id,
    username: user.username,
    nickname: user.nickname || user.username,
    amount: price,
    sig_name: String(sig.name || ''),
    target_name: String(event.targetName || ''),
    message: String(event.message || ''),
    donor_level: String(event.donorLevel || ''),
    created_at: new Date(event.enqueuedAt || Date.now()).toISOString()
  };
  await sbRequest(`/rest/v1/${SITE_DONATION_TABLE}?on_conflict=event_id`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Prefer: 'resolution=ignore-duplicates,return=minimal' },
    body: JSON.stringify([row])
  });
}

async function getSiteDonationHistory(userId, limit, offset) {
  if (!supabaseEnabled() || !supabaseStateReady) throw new Error('Supabase 연결이 준비되지 않았습니다.');
  const params = new URLSearchParams({
    select: 'id,username,nickname,amount,sig_name,target_name,message,donor_level,created_at',
    user_id: `eq.${userId}`,
    order: 'created_at.desc,id.desc',
    limit: String(limit),
    offset: String(offset)
  });
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${SITE_DONATION_TABLE}?${params}`, {
    headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}`, Prefer: 'count=exact' }
  });
  const body = await response.text();
  if (!response.ok) throw new Error(`Supabase 오류 ${response.status}: ${body}`);
  const range = response.headers.get('content-range') || '';
  const totalText = (range.split('/')[1] || '').trim();
  const total = totalText === '*' || !totalText ? null : Number(totalText);
  return { rows: body ? JSON.parse(body) : [], total: Number.isFinite(total) ? total : null };
}

async function migrateLegacySiteDonationHistory() {
  if (!supabaseEnabled() || !supabaseStateReady || !Array.isArray(state.history)) return;
  const legacy = state.history.filter(event => event && event.source === 'viewer-site' && event.siteUsername);
  if (!legacy.length) return;
  const rows = [];
  for (const event of legacy) {
    const user = state.siteUsers.find(x => x.id === event.siteUserId || x.username === event.siteUsername);
    if (!user) continue;
    const eventId = String(event.id || id());
    rows.push({
      id: eventId, event_id: eventId, user_id: user.id,
      username: String(event.siteUsername), nickname: String(event.name || user.nickname || user.username),
      amount: Math.max(0, Number(event.amount) || 0), sig_name: String(event.sigName || ''),
      target_name: String(event.targetName || ''), message: String(event.message || ''),
      donor_level: String(event.donorLevel || ''),
      created_at: new Date(Number(event.enqueuedAt || event.startedAt || Date.now())).toISOString()
    });
  }
  if (rows.length) {
    await sbRequest(`/rest/v1/${SITE_DONATION_TABLE}?on_conflict=event_id`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Prefer: 'resolution=ignore-duplicates,return=minimal' },
      body: JSON.stringify(rows)
    });
    console.log(`기존 사이트 후원 내역 ${rows.length}건 이전 확인`);
  }
}

// 사이트 관리자 로그인: SITE_ADMIN_PASSWORD 환경변수로 별도 보호
app.post('/api/site/admin/login', (req, res) => {
  if (!SITE_ADMIN_PASSWORD || !SITE_AUTH_SECRET) return res.status(503).json({ error: 'Render 환경변수 SITE_ADMIN_PASSWORD와 SITE_AUTH_SECRET을 먼저 설정하세요.' });
  const ip = `admin:${req.ip || 'unknown'}`;
  const attempt = loginAttempts.get(ip) || { count: 0, until: 0 };
  if (attempt.until > Date.now()) return res.status(429).json({ error: '로그인 시도가 너무 많습니다. 잠시 후 다시 시도하세요.' });
  const pass = String(req.body?.password || '');
  const given = Buffer.from(pass.padEnd(128).slice(0,128));
  const expected = Buffer.from(SITE_ADMIN_PASSWORD.padEnd(128).slice(0,128));
  if (!crypto.timingSafeEqual(given, expected) || pass.length !== SITE_ADMIN_PASSWORD.length) {
    attempt.count++;
    if (attempt.count >= 8) { attempt.count = 0; attempt.until = Date.now() + 10 * 60 * 1000; }
    loginAttempts.set(ip, attempt);
    return res.status(401).json({ error: '관리자 비밀번호가 올바르지 않습니다.' });
  }
  loginAttempts.delete(ip);
  res.json({ ok: true, token: signToken({ role: 'site-admin' }) });
});

app.get('/api/site/admin/users', requireSiteAdmin, (req, res) => res.json({ users: state.siteUsers.map(safeUser) }));
app.get('/api/site/admin/users/:id/history', requireSiteAdmin, async (req, res) => {
  const user = state.siteUsers.find(x => x.id === req.params.id);
  if (!user) return res.status(404).json({ error: '계정을 찾을 수 없습니다.' });
  const limit = Math.max(1, Math.min(100, Number.parseInt(req.query.limit, 10) || 50));
  const requestedOffset = Number.parseInt(req.query.offset, 10) || 0;
  const offset = Number.isSafeInteger(requestedOffset) ? Math.max(0, requestedOffset) : 0;
  try {
    const result = await getSiteDonationHistory(user.id, limit, offset);
    res.json({ user: { id: user.id, username: user.username, nickname: user.nickname }, rows: result.rows, total: result.total, limit, offset });
  } catch (error) {
    console.error('사이트 후원 내역 조회 실패:', error.message);
    res.status(503).json({ error: '후원 내역을 불러오지 못했습니다. Supabase 후원 내역 테이블 설정을 확인하세요.' });
  }
});
app.post('/api/site/admin/users/:id/balance', requireSiteAdmin, (req, res) => {
  const user = state.siteUsers.find(x => x.id === req.params.id);
  if (!user) return res.status(404).json({ error: '계정을 찾을 수 없습니다.' });
  const delta = Number(req.body?.delta);
  if (!Number.isSafeInteger(delta) || !delta || !Number.isSafeInteger(user.balance + delta) || user.balance + delta < 0) return res.status(400).json({ error: '잔액 변경값을 확인하세요.' });
  user.balance += delta; push(); res.json({ ok: true, user: safeUser(user) });
});
app.patch('/api/site/admin/users/:id', requireSiteAdmin, (req, res) => {
  const user = state.siteUsers.find(x => x.id === req.params.id);
  if (!user) return res.status(404).json({ error: '계정을 찾을 수 없습니다.' });
  const b = req.body || {};
  if (b.username !== undefined) {
    const username = String(b.username).trim();
    if (!usernameValid(username)) return res.status(400).json({ error: '아이디 형식이 올바르지 않습니다.' });
    if (state.siteUsers.some(x => x.id !== user.id && x.username.toLowerCase() === username.toLowerCase())) return res.status(409).json({ error: '이미 사용 중인 아이디입니다.' });
    user.username = username;
  }
  if (b.nickname !== undefined) user.nickname = String(b.nickname).trim().slice(0,24);
  if (b.password) { if (String(b.password).length < 8) return res.status(400).json({ error: '비밀번호는 8자 이상이어야 합니다.' }); user.passwordHash = hashSecret(b.password); }
  if (b.pin) { if (!/^\d{4}$/.test(String(b.pin))) return res.status(400).json({ error: '2차 인증번호는 숫자 4자리여야 합니다.' }); user.pinHash = hashSecret(b.pin); }
  if (b.disabled !== undefined) user.disabled = !!b.disabled;
  push(); res.json({ ok: true, user: safeUser(user) });
});
app.delete('/api/site/admin/users/:id', requireSiteAdmin, (req, res) => {
  const before = state.siteUsers.length;
  state.siteUsers = state.siteUsers.filter(x => x.id !== req.params.id);
  if (before === state.siteUsers.length) return res.status(404).json({ error: '계정을 찾을 수 없습니다.' });
  push(); res.json({ ok: true });
});
app.put('/api/site/admin/config', requireSiteAdmin, (req, res) => {
  const b = req.body || {};
  state.siteConfig = {
    name: String(b.name || '시그 후원').trim().slice(0,40),
    subtitle: String(b.subtitle || '').trim().slice(0,100),
    accent: /^#[0-9a-fA-F]{6}$/.test(b.accent || '') ? b.accent : '#d7a64a',
    levels: normalizeSiteLevels(b.levels ?? state.siteConfig.levels)
  };
  push(); res.json({ ok: true, config: state.siteConfig });
});


app.get('/health', (req, res) => res.json({ ok: true }));

// Display state is protected like every other HUD endpoint. A valid ?key=... URL
// parameter or x-hud-key header is required; display pages use the URL key automatically.
app.get('/api/display/state', (req, res) =>
  (authorized(req) || (!!KEY && req.query?.key === KEY))
    ? res.json(clientState())
    : res.status(401).json({ error: '인증 코드가 올바르지 않습니다.' })
);

app.get('/api/state', (req, res) =>
  authorized(req)
    ? res.json(clientState())
    : res.status(401).json({
        error: '인증 코드가 올바르지 않습니다.'
      })
);

app.use('/api', (req, res, next) =>
  authorized(req)
    ? next()
    : res.status(401).json({
        error: '인증 코드가 올바르지 않습니다.'
      })
);

app.put('/api/sig-limit', (req, res) => {
  const { enabled, manwon } = req.body || {};
  if (typeof enabled !== 'boolean' || !Number.isSafeInteger(manwon) || manwon < 1 || !Number.isSafeInteger(manwon * 10000)) {
    return res.status(400).json({ error: '제한 금액은 1 이상의 정수 만원 단위로 입력하세요.' });
  }
  if (enabled) {
    // 새 선언은 이전 보류함을 종료합니다. 기록은 지난 시그에 보존합니다.
    for (const pending of state.sigLimitPending) {
      const record = state.history.find(x => x.id === pending.id);
      if (record) record.sigLimitArchived = true;
      else state.history.unshift({ ...pending, sigLimitArchived: true, completedAt: Date.now() });
    }
    state.history = state.history.slice(0, 200);
    state.sigLimitPending = [];
  }
  state.sigLimit = { enabled, manwon, declaredAt: enabled ? Date.now() : state.sigLimit.declaredAt,
    declarationId: enabled ? id() : state.sigLimit.declarationId };
  push();
  res.json({ ok: true, sigLimit: state.sigLimit });
});

app.get('/api/broadcast-stats', (req, res) => {
  const previous = state.broadcastStats;
  const result = broadcastStats.summary(state);
  if (previous !== state.broadcastStats) push();
  res.json(result);
});
app.post('/api/broadcast-stats/reset', (req, res) => {
  broadcastStats.reset(state);
  push();
  res.json({ ok: true, stats: broadcastStats.summary(state) });
});

// 새 시그의 송출 여부만 결정합니다. 점수와 후원 기록은 별도로 유지합니다.
function deliverDonation(event, sig) {
  broadcastStats.record(state, event, sig);
  const limit = state.sigLimit;
  if (sig && limit?.enabled && Number(event.amount) <= limit.manwon * 10000) {
    event.sigLimitAfterDeclaration = true;
    event.sigLimitDeclarationId = limit.declarationId;
    event.sigLimitDeclaredAt = limit.declaredAt;
  }
  if (sig && limit?.enabled && Number(event.amount) < limit.manwon * 10000) {
    event.sigLimitSuppressed = true;
    state.sigLimitPending.push({ ...event });
    state.history.unshift({ ...event, completedAt: Date.now() });
    state.history = state.history.slice(0, 200);
    return;
  }
  if (state.current || state.paused || nextSigPending) state.queue.push(event);
  else { state.current = event; state.current.startedAt = Date.now(); }
}

// 제한으로 보류한 시그만 재생합니다. 후원 점수는 다시 반영하지 않습니다.
function enqueueLimitReplay(original) {
  const record = state.history.find(x => x.id === original.id);
  const ev = { ...original, ...(record || {}), id: id(), enqueuedAt: Date.now(), replay: true, sigLimitSourceId: original.id };
  delete ev.completedAt;
  state.queue.push(ev);
  state.sigLimitPending = state.sigLimitPending.filter(x => x.id !== original.id);
  if (record) record.sigLimitReleased = true;
  return ev;
}

app.post('/api/sig-limit/replay-pending', (req, res) => {
  if (state.sigLimit.enabled) return res.status(409).json({ error: '금액 제한을 먼저 해제해 줘.' });
  const pending = [...state.sigLimitPending];
  for (const original of pending) enqueueLimitReplay(original);
  if (!state.current && !state.paused && !nextSigPending && state.queue.length) {
    state.current = state.queue.shift();
    state.current.startedAt = Date.now();
  }
  push();
  res.json({ ok: true, count: pending.length, state: clientState() });
});

// 후원자 순위 디자인 및 독립 초기화 (시그 기록과 별도 보관)
app.put('/api/supporter-rank/config', (req, res) => {
  const b = req.body || {};
  const d = state.supporterRank.design;
  const color = (v, fallback) => /^#[0-9a-fA-F]{6}$/.test(String(v || '')) ? v : fallback;
  state.supporterRank.design = {
    title: String(b.title || d.title || '후원 순위').trim().slice(0, 30),
    titleColor: color(b.titleColor, d.titleColor),
    nameColor: color(b.nameColor, d.nameColor),
    amountColor: color(b.amountColor, d.amountColor),
    background: color(b.background, d.background) === 'transparent' ? 'transparent' : color(b.background, d.background),
    maxRows: Math.max(3, Math.min(30, Math.floor(Number(b.maxRows) || d.maxRows || 10)))
  };
  push(); res.json({ ok: true, design: state.supporterRank.design });
});
app.post('/api/supporter-rank/reset', (req, res) => {
  const count = state.supporterRank.entries.length;
  state.supporterRank.entries = [];
  push(); res.json({ ok: true, cleared: count });
});

// ==============================
// 상태 저장
// ==============================

app.put('/api/state', (req, res) => {
  const b = req.body || {};

  if (b.settings) {
    state.settings = { ...state.settings, ...b.settings };
  }

  if (Array.isArray(b.streamers)) {
    const oldById = new Map(
      state.streamers.map(x => [String(x.id), x])
    );

    state.streamers = b.streamers
      .slice(0, 200)
      .map(x => {
        const sid = String(x.id || id());
        const old = oldById.get(sid) || {};

        return normalizeStreamer({
          ...old,
          ...x,
          id: sid,
          name: String(x.name || old.name || '')
            .trim()
            .slice(0, 30),
          amount: Math.max(
            0,
            Number(x.amount ?? old.amount) || 0
          )
        });
      })
      .filter(x => x.name);
  }

  if (Array.isArray(b.bjs)) {
    const oldById = new Map(
      state.bjs.map(x => [String(x.id), x])
    );

    state.bjs = b.bjs
      .slice(0, 100)
      .map(x => {
        const bjId = String(x.id || '');
        const master = state.streamers.find(s => s.id === bjId);

        if (!master) return null;

        const old = oldById.get(bjId) || {};

        const updated = normalizeStreamer({
          ...master,
          ...old,
          ...x,
          id: bjId,
          name: master.name,
          amount: Math.max(
            0,
            Number(x.amount ?? old.amount ?? master.amount) || 0
          ),
          pin: x.pin === 'top' || x.pin === 'bottom'
            ? x.pin
            : ''
        });

        master.amount = updated.amount;
        master.pin = updated.pin;

        return updated;
      })
      .filter(Boolean);
  }

  if (Array.isArray(b.bjsPresets)) {
    state.bjsPresets = b.bjsPresets
      .slice(0, 50)
      .map(p => ({
        id: String(p.id || id()),
        name: String(p.name || '').trim().slice(0, 30),
        members: Array.isArray(p.members)
          ? p.members
              .slice(0, 100)
              .map(m => {
                const s = state.streamers.find(
                  x => x.id === String(m.id)
                );

                return s
                  ? { id: s.id, name: s.name }
                  : null;
              })
              .filter(Boolean)
          : []
      }))
      .filter(p => p.name);
  }

  if (Array.isArray(b.teams)) {
    state.teams = [...new Set(
      b.teams
        .map(x => String(x).trim().slice(0, 30))
        .filter(Boolean)
    )].slice(0, 30);
  }

  push();
  res.json({ ok: true, state: clientState() });
});

// ==============================
// 시그헌터 설정 및 랜덤 추첨
// ==============================

app.put('/api/sig-hunter', (req, res) => {
  const body = req.body || {};
  const count = Math.max(1, Math.min(20, Number(body.count) || 10));
  const validSigIds = new Set(state.sigs.map(sig => String(sig.id)));

  const tiles = Array.from({ length: count }, (_, index) => {
    const old = Array.isArray(body.tiles) ? body.tiles[index] : null;
    const sigId = String(old?.sigId || '');
    return {
      sigId: validSigIds.has(sigId) ? sigId : '',
      soldOut: !!old?.soldOut
    };
  });

  state.sigHunter = {
    ...state.sigHunter,
    count,
    rows: Math.max(1, Math.min(20, Number(body.rows) || state.sigHunter.rows || 2, Math.floor(20 / Math.max(1, Math.min(20, Number(body.columns) || state.sigHunter.columns || 5))))),
    columns: Math.max(1, Math.min(20, Number(body.columns) || state.sigHunter.columns || 5)),
    borderColor: /^#[0-9a-fA-F]{6}$/.test(body.borderColor || '') ? body.borderColor : state.sigHunter.borderColor,
    borderWidth: Math.max(1, Math.min(12, Number(body.borderWidth) || 3)),
    gap: Math.max(0, Math.min(24, Number(body.gap) || 0)),
    radius: Math.max(0, Math.min(30, Number(body.radius) || 0)),
    tileBackground: /^#[0-9a-fA-F]{6}$/.test(body.tileBackground || '') ? body.tileBackground : state.sigHunter.tileBackground,
    autoSoldOut: body.autoSoldOut === undefined ? !!state.sigHunter.autoSoldOut : !!body.autoSoldOut,
    tiles,
    rolling: false
  };

  push();
  res.json({ ok: true, state: clientState() });
});

app.post('/api/sig-hunter/sold', (req, res) => {
  const index = Number(req.body?.index);
  if (!Number.isInteger(index) || index < 0 || index >= state.sigHunter.count) {
    return res.status(400).json({ error: '올바르지 않은 시그 칸입니다.' });
  }
  const tiles = Array.from({ length: state.sigHunter.count }, (_, i) => ({
    ...(state.sigHunter.tiles?.[i] || { sigId: '', soldOut: false })
  }));
  tiles[index].soldOut = !!req.body?.soldOut;
  state.sigHunter.tiles = tiles;
  push();
  res.json({ ok: true, state: clientState() });
});

app.post('/api/sig-hunter/roll', (req, res) => {
  if (state.sigHunter.rolling) {
    return res.status(409).json({ error: '이미 공개 연출이 진행 중입니다.' });
  }
  if (!state.sigs.length) {
    return res.status(400).json({ error: '먼저 관리자에서 시그를 등록해 주세요.' });
  }

  const mode = req.body?.mode === 'preset' ? 'preset' : 'random';
  const count = state.sigHunter.count;
  let finalTiles;

  if (mode === 'preset') {
    const requested = Array.isArray(req.body?.tiles) ? req.body.tiles : [];
    const validIds = new Set(state.sigs.map(sig => String(sig.id)));
    const chosen = requested.slice(0, count).map(t => String(t?.sigId || ''));
    const seen = new Set();
    finalTiles = Array.from({ length: count }, (_, i) => {
      const sigId = chosen[i] || '';
      if (!sigId || !validIds.has(sigId) || seen.has(sigId)) return { sigId: '', soldOut: false };
      seen.add(sigId);
      return { sigId, soldOut: false };
    });
  } else {
    const pool = [...state.sigs];
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const picked = pool.slice(0, Math.min(count, pool.length));
    finalTiles = Array.from({ length: count }, (_, i) => ({
      sigId: picked[i]?.id || '', soldOut: false
    }));
  }

  state.sigHunter.rolling = true;
  push();
  res.json({ ok: true, state: clientState(), duration: 2200 });

  setTimeout(() => {
    state.sigHunter.tiles = finalTiles;
    state.sigHunter.rolling = false;
    push();
  }, 2200);
});

// ==============================
// 스트리머별 점수 초기화
// ==============================

app.post('/api/streamers/:id/reset', (req, res) => {
  const sid = String(req.params.id);

  const streamer = state.streamers.find(s => s.id === sid);

  if (!streamer) {
    return res.status(404).json({
      error: '스트리머를 찾을 수 없습니다.'
    });
  }

  streamer.amount = 0;

  const active = state.bjs.find(b => b.id === sid);

  if (active) {
    active.amount = 0;
  }

  push();

  res.json({
    ok: true,
    streamer,
    state: clientState()
  });
});

// ==============================
// 프리셋
// ==============================

app.post('/api/presets', (req, res) => {
  const name = String(req.body?.name || '')
    .trim()
    .slice(0, 30);

  if (!name) {
    return res.status(400).json({
      error: '프리셋 이름을 입력하세요.'
    });
  }

  if (state.bjsPresets.length >= 50) {
    return res.status(400).json({
      error: '프리셋은 최대 50개까지 저장할 수 있습니다.'
    });
  }

  const members = Array.isArray(req.body?.members)
    ? req.body.members
    : [];

  const valid = members
    .map(m => state.streamers.find(s => s.id === String(m.id)))
    .filter(Boolean)
    .map(s => ({ id: s.id, name: s.name }));

  if (!valid.length) {
    return res.status(400).json({
      error: '프리셋에 포함할 스트리머를 선택하세요.'
    });
  }

  const preset = {
    id: id(),
    name,
    members: valid
  };

  state.bjsPresets.push(preset);

  push();
  res.json({ ok: true, preset, state: clientState() });
});

app.put('/api/presets/:id', (req, res) => {
  const preset = state.bjsPresets.find(
    p => p.id === req.params.id
  );

  if (!preset) {
    return res.status(404).json({
      error: '프리셋을 찾을 수 없습니다.'
    });
  }

  const name = String(
    req.body?.name ?? preset.name
  ).trim().slice(0, 30);

  if (!name) {
    return res.status(400).json({
      error: '프리셋 이름을 입력하세요.'
    });
  }

  preset.name = name;

  if (Array.isArray(req.body?.members)) {
    preset.members = req.body.members
      .map(m => state.streamers.find(
        s => s.id === String(m.id)
      ))
      .filter(Boolean)
      .map(s => ({ id: s.id, name: s.name }));
  }

  push();
  res.json({ ok: true, preset, state: clientState() });
});

app.delete('/api/presets/:id', (req, res) => {
  const before = state.bjsPresets.length;

  state.bjsPresets = state.bjsPresets.filter(
    p => p.id !== req.params.id
  );

  if (before === state.bjsPresets.length) {
    return res.status(404).json({
      error: '프리셋을 찾을 수 없습니다.'
    });
  }

  push();
  res.json({ ok: true, state: clientState() });
});

app.post('/api/presets/:id/load', (req, res) => {
  const preset = state.bjsPresets.find(
    p => p.id === req.params.id
  );

  if (!preset) {
    return res.status(404).json({
      error: '프리셋을 찾을 수 없습니다.'
    });
  }

  const oldById = new Map(
    state.bjs.map(b => [String(b.id), b])
  );

  state.bjs = preset.members
    .map(member => {
      const master = state.streamers.find(
        s => s.id === String(member.id)
      );

      if (!master) return null;

      const old = oldById.get(master.id) || {};

      return {
        ...master,
        ...old,
        id: master.id,
        name: master.name,
        amount: Math.max(0, Number(master.amount) || 0),
        pin: old.pin === 'top' || old.pin === 'bottom'
          ? old.pin
          : ''
      };
    })
    .filter(Boolean);

  push();
  res.json({ ok: true, state: clientState() });
});

app.delete('/api/streamers/:id', (req, res) => {
  const sid = String(req.params.id);

  state.streamers = state.streamers.filter(
    s => s.id !== sid
  );

  state.bjs = state.bjs.filter(
    b => b.id !== sid
  );

  state.bjsPresets = state.bjsPresets.map(p => ({
    ...p,
    members: p.members.filter(m => m.id !== sid)
  }));

  push();
  res.json({ ok: true, state: clientState() });
});

// ==============================
// 파일 업로드
// ==============================

const raw = express.raw({
  type: () => true,
  limit: '25mb'
});

app.post('/api/upload', raw, async (req, res) => {
  try {
    const type = (req.get('content-type') || '')
      .split(';')[0]
      .toLowerCase();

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

    if (info[0] === 'mp3' && req.body.length > 25 * 1024 * 1024) {
      return res.status(413).json({
        error: 'MP3 파일은 25MB 이하로 올려주세요.'
      });
    }

    if (supabaseEnabled()) {
      const url = await uploadToSupabase(
        req.body,
        info[1],
        info[0]
      );

      return res.json({ ok: true, url });
    }

    const filename = `${id()}.${info[0]}`;

    fs.writeFileSync(
      path.join(UP, filename),
      req.body
    );

    res.json({
      ok: true,
      url: `/uploads/${filename}`
    });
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
    const name = String(b.name || '시그')
      .trim()
      .slice(0, 24);
    const price = Math.max(1, Number(b.price) || 0);

    if (
      !url.startsWith('/uploads/') &&
      !storagePathFromUrl(url)
    ) {
      return res.status(400).json({
        error: '시그 이미지 주소를 업로드하세요.'
      });
    }

    if (
      audioUrl &&
      !audioUrl.startsWith('/uploads/') &&
      !storagePathFromUrl(audioUrl)
    ) {
      return res.status(400).json({
        error: 'MP3 파일 주소가 올바르지 않습니다.'
      });
    }

    if (!price) {
      return res.status(400).json({
        error: '시그 가격을 입력하세요.'
      });
    }

    const sig = {
      id: id(),
      name,
      url,
      audioUrl,
      price
    };

    if (supabaseEnabled()) {
      await saveSigToDatabase(sig);
    }

    state.sigs.push(sig);

    push();

    res.json({ ok: true, sig, state: clientState() });
  } catch (e) {
    console.error('시그 저장 실패:', e);

    res.status(500).json({
      error: '시그 저장에 실패했습니다. Supabase 설정을 확인하세요.'
    });
  }
});

app.delete('/api/sig/:id', async (req, res) => {
  try {
    const i = state.sigs.findIndex(
      x => x.id === req.params.id
    );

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
              fs.unlinkSync(
                path.join(UP, path.basename(url))
              );
            } catch {}
          }
        }
      }

      push();
    }

    res.json({ ok: true, state: clientState() });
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
  const name = String(b.name || '')
    .trim()
    .slice(0, 30);

  const bj = state.bjs.find(x => x.id === b.bjId);
  const sig = state.sigs.find(x => x.id === b.sigId);

  const splitIds = Array.isArray(b.splitBjIds)
    ? b.splitBjIds.map(x => String(x))
    : [];

  const participantIds = bj && b.addToBoard
    ? [...new Set([bj.id, ...splitIds])]
    : [];

  const participants = participantIds.map(pid =>
    state.bjs.find(x => x.id === pid)
  );

  if (participants.some(x => !x)) {
    return res.status(400).json({
      error: '참여 스트리머 정보를 찾을 수 없습니다. 새로고침 후 다시 시도하세요.'
    });
  }

  const splitAmounts = {};

  // 리모컨에서 특정 시그를 전송하면, 자동 품절 모드일 때
  // 시그헌터에 같은 시그가 여러 칸 있어도 해당 칸을 모두 품절 처리합니다.
  // 기존에 수동으로 지정한 다른 품절 상태는 절대 해제하지 않습니다.
  if (sig && state.sigHunter?.autoSoldOut) {
    let matched = false;
    state.sigHunter.tiles = Array.from({ length: state.sigHunter.count }, (_, index) => {
      const tile = state.sigHunter.tiles?.[index] || { sigId: '', soldOut: false };
      if (String(tile.sigId) === String(sig.id)) {
        matched = true;
        return { ...tile, soldOut: true };
      }
      return { ...tile };
    });
    if (matched) console.log(`[시그헌터] 자동 품절: ${sig.name}`);
  }

  const ev = {
    id: id(),
    name: name || '익명',
    amount,
    message: composeDonationMessage(participants.map(formatTargetName).join(', '), b.message),
    sig: sig?.url || '',
    audio: sig?.audioUrl || '',
    sigName: sig?.name || '',
    bjId: participants[0]?.id || bj?.id || '',
    targetName: participants.length ? participants.map(formatTargetName).join(', ') : '미지정',
    splitParticipants: [], splitAmounts: {}, scoreApplied: {}, participantIds: [],
    enqueuedAt: Date.now()
  };
  if (participants.length) setEventScoreParticipants(ev, participants.map(x => x.id));

  lastAlert = ev;

  state.alerts.unshift(ev);
  state.alerts = state.alerts.slice(0, 100);

  deliverDonation(ev, sig);

  push();

  res.json({
    ok: true,
    event: ev,
    state: clientState()
  });
});

// ==============================
// 대기열 전체 비우기
// 현재 재생 중인 시그는 유지
// ==============================

app.post('/api/event/:id/update', (req, res) => {
  const eventId = String(req.params.id);
  const event = (state.current?.id === eventId ? state.current : null)
    || state.queue.find(x => x.id === eventId)
    || state.history.find(x => x.id === eventId);
  if (!event) return res.status(404).json({ error: '수정할 후원 기록을 찾을 수 없습니다.' });
  const ids = Array.isArray(req.body?.participantIds) ? req.body.participantIds.map(String) : [];
  const people = ids.map(pid => state.bjs.find(x => x.id === pid));
  if (people.some(x => !x)) return res.status(400).json({ error: '선택한 스트리머를 찾을 수 없습니다.' });
  try {
    setEventScoreParticipants(event, ids);
    broadcastStats.update(state, event);
    const custom = String(req.body?.customMessage ?? '').trim().slice(0, 180);
    event.message = composeDonationMessage(event.targetName, custom);
    const alert = state.alerts.find(x => x.id === eventId);
    if (alert) Object.assign(alert, event);
    push();
    return res.json({ ok: true, event, state: clientState() });
  } catch (e) {
    return res.status(400).json({ error: e.message || '후원 기록 수정에 실패했습니다.' });
  }
});

app.post('/api/queue/clear', (req, res) => {
  const count = state.queue.length;

  state.queue = [];

  push();

  res.json({
    ok: true,
    cleared: count,
    state: clientState()
  });
});

// ==============================
// 지난 시그 기록 전체 삭제
// 현재 시그와 대기열은 유지
// ==============================

app.post('/api/history/clear', (req, res) => {
  const count = state.history.length;

  state.history = [];

  push();

  res.json({
    ok: true,
    cleared: count,
    state: clientState()
  });
});

// ==============================
// 대기열 순서 변경
// ==============================

app.post('/api/queue/reorder', (req, res) => {
  const ids = Array.isArray(req.body?.ids)
    ? req.body.ids
    : [];

  const map = new Map(
    state.queue.map(x => [x.id, x])
  );

  const reordered = ids
    .map(x => map.get(x))
    .filter(Boolean);

  for (const x of state.queue) {
    if (!ids.includes(x.id)) {
      reordered.push(x);
    }
  }

  state.queue = reordered;

  push();
  res.json({ ok: true, state: clientState() });
});

app.delete('/api/queue/:id', (req, res) => {
  state.queue = state.queue.filter(
    x => x.id !== req.params.id
  );

  push();
  res.json({ ok: true, state: clientState() });
});

app.post('/api/queue/complete', (req, res) => {
  if (
    state.current &&
    (!req.body?.id || req.body.id === state.current.id)
  ) {
    const done = state.current;

    if (!done.replay) {
      state.history.unshift({
        ...done,
        completedAt: Date.now()
      });

      state.history = state.history.slice(0, 200);
    }

    advanceQueueWithGap();
    push();

    return res.json({ ok: true, state: clientState() });
  }

  res.json({
    ok: true,
    state: clientState(),
    ignored: true
  });
});

app.post('/api/queue/pause', (req, res) => {
  state.paused = !!req.body?.paused;

  if (!state.paused && !state.current && !nextSigPending) {
    state.current = state.queue.shift() || null;
  }

  if (state.current && !state.current.startedAt) {
    state.current.startedAt = Date.now();
  }

  push();
  res.json({ ok: true, state: clientState() });
});

app.post('/api/queue/replay/:id', (req, res) => {
  const old = state.history.find(
    x => x.id === req.params.id
  );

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

  if (state.sigLimitPending.some(x => x.id === old.id)) {
    const queued = enqueueLimitReplay(old);
    if (!state.current && !state.paused && !nextSigPending) {
      state.current = state.queue.shift();
      state.current.startedAt = Date.now();
    }
    push();
    return res.json({ ok: true, state: clientState(), event: queued });
  }

  delete ev.completedAt;

  state.queue.push(ev);

  if (!state.current && !state.paused) {
    state.current = state.queue.shift();
    state.current.startedAt = Date.now();
  }

  push();

  res.json({
    ok: true,
    state: clientState(),
    event: ev
  });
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

    return res.json({
      ok: true,
      queued: true,
      state: clientState()
    });
  }

  res.json({
    ok: true,
    hasAlert: false,
    state: clientState()
  });
});

app.post('/api/alert/stop', (req, res) => {
  advanceQueueWithGap();
  push();
  broadcast({ type: 'alertstop' });

  res.json({ ok: true, state: clientState() });
});

// ==============================
// WebSocket
// ==============================

server.on('upgrade', (req, socket, head) => {
  const u = new URL(req.url, 'http://localhost');

  if (
    u.pathname !== '/ws' ||
    (!KEY || u.searchParams.get('key') !== KEY)
  ) {
    socket.write(
      'HTTP/1.1 401 Unauthorized\r\n\r\n'
    );

    socket.destroy();
    return;
  }

  wss.handleUpgrade(req, socket, head, ws =>
    wss.emit('connection', ws)
  );
});

wss.on('connection', ws => {
  send(ws, { type: 'state', state: clientState() });
});

// ==============================
// 서버 시작
// ==============================

initializeSupabase().finally(() => {
  server.listen(PORT, () => {
    console.log('Excel HUD listening on ' + PORT);
  });
});
