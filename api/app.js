// One endpoint for the whole portfolio. The data lives as a single JSON file in
// a private GitHub repo, so nothing depends on a database that can pause.
//   GET  /api/app?status=1   -> {configured, hasPasscode, authenticated}
//   GET  /api/app            -> holdings, sales, snapshots   (needs the cookie)
//   POST /api/app            -> {action, ...}                (needs the cookie)
const crypto = require('crypto');

const API = process.env.GITHUB_API_BASE || 'https://api.github.com';
const REPO = process.env.DATA_REPO || 'het7tejani/data';
const FILE = process.env.DATA_PATH || 'nse-portfolio/state.json';
const BRANCH = process.env.DATA_BRANCH || 'main';

const SCRYPT = { N: 32768, r: 8, p: 1, keylen: 32, maxmem: 96 * 1024 * 1024 };
const COOKIE = 'np_session';
const MAX_AGE = 30 * 24 * 3600;
const LOCK_AFTER = 5;
const LOCK_MINUTES = 15;
const SYMBOL = /^[A-Z0-9][A-Z0-9&-]{0,19}(\.NS)?$/;

function configured() {
  return Boolean(process.env.GITHUB_TOKEN || process.env.GITHUB_PAT);
}

function token() {
  const value = process.env.GITHUB_TOKEN || process.env.GITHUB_PAT;
  if (!value) {
    const error = new Error('This app is not connected to its data store yet. Add GITHUB_TOKEN in the Vercel project settings and redeploy.');
    error.code = 'NO_TOKEN';
    error.status = 503;
    throw error;
  }
  return value;
}

async function github(path, init) {
  const options = init || {};
  return fetch(API + path, {
    method: options.method || 'GET',
    headers: Object.assign({
      authorization: 'Bearer ' + token(),
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'nse-portfolio'
    }, options.headers || {}),
    body: options.body,
    signal: AbortSignal.timeout(10000)
  });
}

function emptyState() {
  return { version: 1, passcodeHash: '', holdings: [], sales: [], snapshots: [], failedAttempts: 0, lockedUntil: 0, updatedAt: null };
}

function tokenProblem(status) {
  const error = status === 401
    ? new Error('The GitHub token is expired or was revoked. Create a new fine-grained token with Contents read and write on ' + REPO + ' and update GITHUB_TOKEN in Vercel.')
    : new Error('The GitHub token cannot see ' + REPO + '. Check that the token lists that repository with Contents read and write.');
  error.code = 'TOKEN';
  error.status = 502;
  return error;
}

async function repoReachable() {
  const response = await github(`/repos/${REPO}`);
  return response.ok;
}

async function readState() {
  const response = await github(`/repos/${REPO}/contents/${FILE}?ref=${BRANCH}`);
  if (response.status === 401 || response.status === 403) throw tokenProblem(response.status);
  if (response.status === 404) {
    // A missing file is normal on first run, but a private repo the token cannot
    // see also answers 404. Tell those apart instead of pretending it is empty.
    if (await repoReachable()) return { state: emptyState(), sha: null };
    throw tokenProblem(404);
  }
  if (!response.ok) throw Object.assign(new Error(`GitHub read failed (${response.status})`), { status: 502 });
  const body = await response.json();
  const text = Buffer.from(String(body.content || '').replace(/\s/g, ''), 'base64').toString('utf8');
  let state = null;
  try { state = JSON.parse(text); } catch { state = null; }
  return { state: state && typeof state === 'object' ? Object.assign(emptyState(), state) : emptyState(), sha: body.sha };
}

async function writeState(state, sha, message) {
  state.updatedAt = new Date().toISOString();
  const body = {
    message: message || 'portfolio: update',
    content: Buffer.from(JSON.stringify(state, null, 2) + '\n').toString('base64'),
    branch: BRANCH
  };
  if (sha) body.sha = sha;
  const response = await github(`/repos/${REPO}/contents/${FILE}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
  if (!response.ok) {
    const error = new Error(`GitHub write failed (${response.status})`);
    error.status = response.status === 409 || response.status === 422 ? 409 : 502;
    throw error;
  }
  return response.json();
}

// Read, change, write. If another write landed first the sha no longer matches,
// so retry against the fresh copy instead of clobbering it.
async function mutate(change, message) {
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const { state, sha } = await readState();
    const next = (await change(state)) || state;
    try {
      await writeState(next, sha, message);
      return next;
    } catch (error) {
      lastError = error;
      if (error.status !== 409) throw error;
      await new Promise(done => setTimeout(done, 120 + attempt * 180));
    }
  }
  throw lastError || new Error('The portfolio file kept changing. Try again.');
}

function hashPasscode(passcode) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(passcode).normalize('NFKC'), salt, SCRYPT.keylen, SCRYPT);
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), hash.toString('base64')].join('$');
}

function verifyPasscode(passcode, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  try {
    const expected = Buffer.from(parts[5], 'base64');
    const actual = crypto.scryptSync(String(passcode).normalize('NFKC'), Buffer.from(parts[4], 'base64'), expected.length, {
      N: Number(parts[1]), r: Number(parts[2]), p: Number(parts[3]), maxmem: SCRYPT.maxmem
    });
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch { return false; }
}

// The signing key comes from the stored hash, so no extra secret is set anywhere.
// Changing the passcode signs every device out.
function sessionKey(stored) {
  return crypto.createHmac('sha256', String(stored)).update('nse-portfolio-session-v1').digest();
}

function issueCookie(stored) {
  const expires = Date.now() + MAX_AGE * 1000;
  const mac = crypto.createHmac('sha256', sessionKey(stored)).update(String(expires)).digest('base64url');
  return `${COOKIE}=${expires}.${mac}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${MAX_AGE}`;
}

function clearCookie() {
  return `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

function signedIn(req, stored) {
  if (!stored) return false;
  const raw = String(req.headers?.cookie || '');
  let value = '';
  for (const part of raw.split(';')) {
    const index = part.indexOf('=');
    if (index > 0 && part.slice(0, index).trim() === COOKIE) value = part.slice(index + 1).trim();
  }
  if (!value) return false;
  const [expires, mac] = value.split('.');
  if (!expires || !mac || Number(expires) < Date.now()) return false;
  const expected = crypto.createHmac('sha256', sessionKey(stored)).update(String(expires)).digest('base64url');
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function readBody(req) {
  if (req.body && typeof req.body === 'object') return Promise.resolve(req.body);
  if (typeof req.body === 'string') { try { return Promise.resolve(JSON.parse(req.body)); } catch { return Promise.resolve({}); } }
  return new Promise(resolve => {
    let data = '';
    req.on('data', chunk => { data += chunk; if (data.length > 100000) data = data.slice(0, 100000); });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch { resolve({}); } });
    req.on('error', () => resolve({}));
  });
}

function positive(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function publicState(state) {
  return {
    holdings: (state.holdings || []).map(h => ({ id: h.id, symbol: h.symbol, name: h.name || '', quantity: h.quantity, buyPrice: h.buyPrice, createdAt: h.createdAt })),
    sales: (state.sales || []).slice().sort((a, b) => String(b.sold_at).localeCompare(String(a.sold_at))),
    snapshots: (state.snapshots || []).slice().sort((a, b) => String(a.day).localeCompare(String(b.day)))
  };
}

function bad(message, status) {
  return Object.assign(new Error(message), { status: status || 400 });
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const isConfigured = configured();

    if (req.method === 'GET') {
      const statusOnly = String(req.query?.status || '') === '1';
      if (!isConfigured) return res.status(200).json(statusOnly ? { configured: false, hasPasscode: false, authenticated: false } : { error: 'This app is not connected to its data store yet. Add GITHUB_TOKEN in the Vercel project settings and redeploy.', code: 'NO_TOKEN' });
      const { state } = await readState();
      if (statusOnly) {
        return res.status(200).json({
          configured: true,
          hasPasscode: Boolean(state.passcodeHash),
          authenticated: Boolean(state.passcodeHash) && signedIn(req, state.passcodeHash)
        });
      }
      if (!state.passcodeHash) return res.status(409).json({ error: 'No passcode is set yet. Open the app and set one.', code: 'NO_PASSCODE' });
      if (!signedIn(req, state.passcodeHash)) return res.status(401).json({ error: 'Locked. Enter your passcode again.', code: 'LOCKED' });
      return res.status(200).json(publicState(state));
    }

    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

    const body = await readBody(req);
    const action = String(body.action || '');

    if (action === 'logout') {
      res.setHeader('Set-Cookie', clearCookie());
      return res.status(200).json({ ok: true });
    }
    if (!isConfigured) {
      return res.status(503).json({ error: 'This app is not connected to its data store yet. Add GITHUB_TOKEN in the Vercel project settings and redeploy.', code: 'NO_TOKEN' });
    }

    if (action === 'setup' || action === 'login') {
      const passcode = String(body.passcode || '');
      if (passcode.length < 8) return res.status(400).json({ error: 'Use a passcode of at least 8 characters.' });

      if (action === 'setup') {
        const { state } = await readState();
        if (state.passcodeHash) return res.status(409).json({ error: 'A passcode is already set for this portfolio.' });
        const stored = hashPasscode(passcode);
        await mutate(current => {
          if (current.passcodeHash) throw bad('A passcode is already set for this portfolio.', 409);
          current.passcodeHash = stored;
          current.failedAttempts = 0;
          current.lockedUntil = 0;
          return current;
        }, 'portfolio: set passcode');
        res.setHeader('Set-Cookie', issueCookie(stored));
        return res.status(200).json({ ok: true, action: 'setup' });
      }

      const { state } = await readState();
      if (!state.passcodeHash) return res.status(409).json({ error: 'No passcode is set yet. Set one first.', code: 'NO_PASSCODE' });
      if (Number(state.lockedUntil) > Date.now()) {
        const minutes = Math.ceil((Number(state.lockedUntil) - Date.now()) / 60000);
        return res.status(429).json({ error: `Too many wrong attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.` });
      }
      if (!verifyPasscode(passcode, state.passcodeHash)) {
        await mutate(current => {
          const attempts = Number(current.failedAttempts || 0) + 1;
          current.failedAttempts = attempts;
          if (attempts >= LOCK_AFTER) { current.lockedUntil = Date.now() + LOCK_MINUTES * 60000; current.failedAttempts = 0; }
          return current;
        }, 'portfolio: failed passcode attempt').catch(() => {});
        return res.status(401).json({ error: 'That passcode is not right.' });
      }
      if (Number(state.failedAttempts) || Number(state.lockedUntil)) {
        await mutate(current => { current.failedAttempts = 0; current.lockedUntil = 0; return current; }, 'portfolio: clear attempts').catch(() => {});
      }
      res.setHeader('Set-Cookie', issueCookie(state.passcodeHash));
      return res.status(200).json({ ok: true, action: 'login' });
    }

    // Everything below changes or reads the portfolio and needs the cookie.
    const { state } = await readState();
    if (!state.passcodeHash) return res.status(409).json({ error: 'No passcode is set yet. Open the app and set one.', code: 'NO_PASSCODE' });
    if (!signedIn(req, state.passcodeHash)) return res.status(401).json({ error: 'Locked. Enter your passcode again.', code: 'LOCKED' });

    let message = 'portfolio: update';
    const next = await mutate(current => {
      current.holdings = Array.isArray(current.holdings) ? current.holdings : [];
      current.sales = Array.isArray(current.sales) ? current.sales : [];
      current.snapshots = Array.isArray(current.snapshots) ? current.snapshots : [];

      if (action === 'add') {
        const symbol = String(body.symbol || '').toUpperCase().trim();
        const quantity = positive(body.quantity);
        const buyPrice = positive(body.buyPrice);
        if (!SYMBOL.test(symbol)) throw bad('Enter a valid NSE symbol.');
        if (!quantity || !buyPrice) throw bad('Enter a quantity and a buy price above zero.');
        if (current.holdings.some(h => h.symbol === symbol)) throw bad('That symbol is already in your holdings.', 409);
        current.holdings.push({ id: crypto.randomUUID(), symbol, name: String(body.name || '').slice(0, 80), quantity, buyPrice, createdAt: new Date().toISOString() });
        message = 'portfolio: add ' + symbol;
        return current;
      }

      if (action === 'edit') {
        const holding = current.holdings.find(h => h.id === String(body.id || ''));
        if (!holding) throw bad('That holding is no longer in your portfolio.', 404);
        const quantity = positive(body.quantity);
        const buyPrice = positive(body.buyPrice);
        if (!quantity || !buyPrice) throw bad('Enter a quantity and a buy price above zero.');
        holding.quantity = quantity;
        holding.buyPrice = buyPrice;
        message = 'portfolio: edit ' + holding.symbol;
        return current;
      }

      if (action === 'delete') {
        const index = current.holdings.findIndex(h => h.id === String(body.id || ''));
        if (index < 0) throw bad('That holding is no longer in your portfolio.', 404);
        const removed = current.holdings.splice(index, 1)[0];
        message = 'portfolio: delete ' + removed.symbol;
        return current;
      }

      if (action === 'sell') {
        const holding = current.holdings.find(h => h.id === String(body.id || ''));
        if (!holding) throw bad('That holding is no longer in your portfolio.', 404);
        const quantity = positive(body.quantity);
        const price = positive(body.price);
        if (!quantity || !price) throw bad('Enter a quantity and a sell price above zero.');
        if (quantity > Number(holding.quantity)) throw bad('You cannot sell more than you hold.');
        current.sales.push({ id: crypto.randomUUID(), symbol: holding.symbol, quantity, buy_price: Number(holding.buyPrice), sell_price: price, sold_at: new Date().toISOString() });
        if (quantity === Number(holding.quantity)) current.holdings = current.holdings.filter(h => h.id !== holding.id);
        else holding.quantity = Number(holding.quantity) - quantity;
        message = 'portfolio: sell ' + holding.symbol;
        return current;
      }

      if (action === 'snapshot') {
        const day = String(body.day || '');
        const value = positive(body.value);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !value) throw bad('Invalid snapshot.');
        if (current.snapshots.some(s => s.day === day)) return current;
        current.snapshots.push({ day, value });
        if (current.snapshots.length > 800) current.snapshots = current.snapshots.slice(-800);
        message = 'portfolio: record value for ' + day;
        return current;
      }

      throw bad('Unknown operation.');
    }, message);

    return res.status(200).json(publicState(next));
  } catch (error) {
    return res.status(error.status || 500).json({ error: error.message || 'Something went wrong', code: error.code });
  }
};
