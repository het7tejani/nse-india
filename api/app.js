// One endpoint for the whole portfolio. Data lives as JSON files in a private
// GitHub repo, so nothing depends on a database that can pause.
//
//   nse-portfolio/config.json      session secret, sign-up gate, legacy-claim marker
//   nse-portfolio/users.json       accounts: name, email, salted password hash
//   nse-portfolio/users/<id>.json  one account's people, holdings, sales, snapshots
//
// Every account sees only its own file. Sign-up also needs the developer code,
// which is stored here as a salted hash and never reaches the browser.
const crypto = require('crypto');

const API = process.env.GITHUB_API_BASE || 'https://api.github.com';
const REPO = process.env.DATA_REPO || 'het7tejani/data';
const BRANCH = process.env.DATA_BRANCH || 'main';
const CONFIG_PATH = process.env.CONFIG_PATH || 'nse-portfolio/config.json';
const USERS_PATH = process.env.USERS_PATH || 'nse-portfolio/users.json';
const USER_DIR = process.env.USER_DIR || 'nse-portfolio/users';
const LEGACY_PATH = process.env.DATA_PATH || 'nse-portfolio/state.json';

const SCRYPT = { N: 32768, r: 8, p: 1, keylen: 32, maxmem: 96 * 1024 * 1024 };
const COOKIE = 'np_session';
const MAX_AGE = 30 * 24 * 3600;
const SYMBOL = /^[A-Z0-9][A-Z0-9&-]{0,19}(\.(NS|BO))?$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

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

// Returns { data, sha }. data is null when the file does not exist yet.
async function readJson(path) {
 const response = await github(`/repos/${REPO}/contents/${path}?ref=${BRANCH}`);
 if (response.status === 401 || response.status === 403) throw tokenProblem(response.status);
 if (response.status === 404) {
 if (await repoReachable()) return { data: null, sha: null };
 throw tokenProblem(404);
 }
 if (!response.ok) throw Object.assign(new Error(`GitHub read failed (${response.status})`), { status: 502 });
 const body = await response.json();
 const text = Buffer.from(String(body.content || '').replace(/\s/g, ''), 'base64').toString('utf8');
 let data = null;
 try { data = JSON.parse(text); } catch { data = null; }
 return { data: data && typeof data === 'object' ? data : null, sha: body.sha };
}

async function writeJson(path, data, sha, message) {
 data.updatedAt = new Date().toISOString();
 const body = {
 message: message || 'portfolio: update',
 content: Buffer.from(JSON.stringify(data, null, 2) + '\n').toString('base64'),
 branch: BRANCH
 };
 if (sha) body.sha = sha;
 const response = await github(`/repos/${REPO}/contents/${path}`, {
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
async function mutateJson(path, change, message) {
 let lastError = null;
 for (let attempt = 0; attempt < 4; attempt++) {
 const { data, sha } = await readJson(path);
 const next = (await change(data)) || data;
 try {
 await writeJson(path, next, sha, message);
 return next;
 } catch (error) {
 lastError = error;
 if (error.status !== 409) throw error;
 await new Promise(done => setTimeout(done, 120 + attempt * 180));
 }
 }
 throw lastError || new Error('The portfolio file kept changing. Try again.');
}

function hashSecret(value) {
 const salt = crypto.randomBytes(16);
 const hash = crypto.scryptSync(String(value).normalize('NFKC'), salt, SCRYPT.keylen, SCRYPT);
 return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), hash.toString('base64')].join('$');
}

function verifySecret(value, stored) {
 const parts = String(stored || '').split('$');
 if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
 try {
 const expected = Buffer.from(parts[5], 'base64');
 const actual = crypto.scryptSync(String(value).normalize('NFKC'), Buffer.from(parts[4], 'base64'), expected.length, {
 N: Number(parts[1]), r: Number(parts[2]), p: Number(parts[3]), maxmem: SCRYPT.maxmem
 });
 return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
 } catch { return false; }
}

function configShape(data) {
 const config = data && typeof data === 'object' ? data : {};
 if (!config.version) config.version = 1;
 if (!Array.isArray(config.legacyOwnerEmails)) config.legacyOwnerEmails = [];
 if (config.legacy === undefined) config.legacy = null;
 return config;
}

// The session secret is created on first use and kept in the private data repo,
// so no extra environment variable has to be set on Vercel.
async function loadConfig(create) {
 const { data } = await readJson(CONFIG_PATH);
 if (data) {
 const config = configShape(data);
 if (config.sessionSecret) return config;
 }
 if (!create) {
 const config = configShape(data);
 config.sessionSecret = process.env.SESSION_SECRET || '';
 return config;
 }
 const next = await mutateJson(CONFIG_PATH, current => {
 const config = configShape(current);
 if (!config.sessionSecret) config.sessionSecret = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('base64');
 return config;
 }, 'portfolio: initialise config');
 return next;
}

function usersShape(data) {
 const users = data && Array.isArray(data.users) ? data.users : [];
 return { version: 2, users: users.filter(u => u && u.id && u.email) };
}

async function loadUsers() {
 const { data } = await readJson(USERS_PATH);
 return usersShape(data);
}

function portfolioShape(data) {
 const state = data && typeof data === 'object' ? data : {};
 const members = Array.isArray(state.members) ? state.members.filter(m => m && m.id) : [];
 const groups = Array.isArray(state.groups) ? state.groups.filter(g => g && g.id) : [];
 const holdings = (Array.isArray(state.holdings) ? state.holdings : []).map(h => Object.assign({}, h, {
 memberId: members.some(m => m.id === h.memberId) ? h.memberId : ''
 }));
 const sales = (Array.isArray(state.sales) ? state.sales : []).map(s => Object.assign({}, s, {
 memberId: members.some(m => m.id === s.memberId) ? s.memberId : ''
 }));
 // Groups arrived after the first portfolios were saved: every existing person
 // belongs to one default group, so nothing is lost and nothing has to be moved.
 if (!groups.length && members.length) {
 groups.push({ id: 'group-personal', name: 'Personal', createdAt: new Date().toISOString() });
 }
 const groupIds = groups.map(g => g.id);
 for (const member of members) {
 if (!groupIds.includes(member.groupId)) member.groupId = groups.length ? groups[0].id : '';
 }
 return {
 version: 4,
 groups,
 members,
 holdings,
 sales,
 snapshots: (Array.isArray(state.snapshots) ? state.snapshots : []).map(s => Object.assign({}, s, {
 groupId: groupIds.includes(s.groupId) ? s.groupId : (groups[0] ? groups[0].id : '')
 }))
 };
}

// A new account starts completely empty: no people, no holdings, no history.
function emptyPortfolio() {
 return { version: 4, groups: [], members: [], holdings: [], sales: [], snapshots: [] };
}

function userPath(id) {
 return `${USER_DIR}/${id}.json`;
}

function sessionKey(config) {
 const secret = config.sessionSecret || process.env.SESSION_SECRET;
 if (!secret) {
 const error = new Error('The portfolio store is missing its session secret. Redeploy or set SESSION_SECRET in Vercel.');
 error.status = 503;
 throw error;
 }
 return crypto.createHmac('sha256', String(secret)).update('nse-portfolio-session-v2').digest();
}

function issueCookie(config, userId) {
 const expires = Date.now() + MAX_AGE * 1000;
 const mac = crypto.createHmac('sha256', sessionKey(config)).update(`${userId}.${expires}`).digest('base64url');
 return `${COOKIE}=${userId}.${expires}.${mac}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${MAX_AGE}`;
}

function clearCookie() {
 return `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

function readCookie(req) {
 const raw = String(req.headers?.cookie || '');
 for (const part of raw.split(';')) {
 const index = part.indexOf('=');
 if (index > 0 && part.slice(0, index).trim() === COOKIE) return part.slice(index + 1).trim();
 }
 return '';
}

// Returns the signed-in user id, or '' when the cookie is missing, expired or forged.
function sessionUser(req, config) {
 const value = readCookie(req);
 if (!value) return '';
 const [userId, expires, mac] = value.split('.');
 if (!userId || !expires || !mac || Number(expires) < Date.now()) return '';
 const expected = crypto.createHmac('sha256', sessionKey(config)).update(`${userId}.${expires}`).digest('base64url');
 const a = Buffer.from(mac);
 const b = Buffer.from(expected);
 if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return '';
 return userId;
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

function bad(message, status) {
 return Object.assign(new Error(message), { status: status || 400 });
}

function publicUser(user) {
 return { name: user.name || '', email: user.email || '' };
}

function publicState(portfolio) {
 return {
 groups: portfolio.groups.map(g => ({ id: g.id, name: g.name, createdAt: g.createdAt })),
 members: portfolio.members.map(m => ({ id: m.id, name: m.name, groupId: m.groupId || '', createdAt: m.createdAt })),
 holdings: portfolio.holdings.map(h => ({ id: h.id, memberId: h.memberId, symbol: h.symbol, name: h.name || '', exchange: /\.BO$/i.test(String(h.symbol)) ? 'BSE' : 'NSE', quantity: h.quantity, buyPrice: h.buyPrice, createdAt: h.createdAt })),
 sales: portfolio.sales.slice().sort((a, b) => String(b.sold_at).localeCompare(String(a.sold_at))),
 snapshots: portfolio.snapshots.slice().sort((a, b) => String(a.day).localeCompare(String(b.day)))
 };
}

// Sign-in throttling stays in memory: a warm serverless instance remembers it,
// and it never writes a commit for a wrong password.
const attempts = new Map();
function tooMany(key, limit, windowMs) {
 const now = Date.now();
 const entry = attempts.get(key);
 if (!entry || now - entry.first > windowMs) { attempts.set(key, { first: now, count: 0 }); return false; }
 return entry.count >= limit;
}
function noteFailure(key) {
 const entry = attempts.get(key);
 if (entry) entry.count += 1;
 else attempts.set(key, { first: Date.now(), count: 1 });
}
function clearFailures(key) { attempts.delete(key); }

function clientKey(req) {
 const forwarded = String(req.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
 return forwarded || String(req.socket?.remoteAddress || 'unknown');
}

function cleanName(value) {
 return String(value || '').trim().replace(/\s+/g, ' ').slice(0, 60);
}

async function signup(req, res, body) {
 const name = cleanName(body.name);
 const email = String(body.email || '').trim().toLowerCase();
 const password = String(body.password || '');
 const devCode = String(body.devCode || '').trim();

 if (name.length < 1) return res.status(400).json({ error: 'Enter your name.' });
 if (!EMAIL.test(email)) return res.status(400).json({ error: 'Enter a valid email address.' });
 if (password.length < 8) return res.status(400).json({ error: 'Use a password of at least 8 characters.' });

 const gateKey = 'signup:' + clientKey(req);
 if (tooMany(gateKey, 12, 60 * 60 * 1000)) return res.status(429).json({ error: 'Too many sign-up attempts. Try again later.' });

 const config = await loadConfig(false);
 const expected = process.env.SIGNUP_CODE ? null : config.signupCodeHash;
 if (!process.env.SIGNUP_CODE && !expected) {
 return res.status(503).json({ error: 'Sign-up is not open yet. Ask the owner for the developer code.', code: 'NO_SIGNUP_CODE' });
 }
 const codeOk = process.env.SIGNUP_CODE ? devCode === String(process.env.SIGNUP_CODE) : verifySecret(devCode, expected);
 if (!codeOk) {
 noteFailure(gateKey);
 return res.status(403).json({ error: 'That developer code is not right.' });
 }

 const users = await loadUsers();
 if (users.users.some(u => String(u.email).toLowerCase() === email)) {
 return res.status(409).json({ error: 'An account with this email already exists. Sign in instead.' });
 }

 const user = {
 id: crypto.randomUUID(),
 name,
 email,
 passwordHash: hashSecret(password),
 createdAt: new Date().toISOString()
 };

 // A new account starts empty and nothing is ever attached to it on the strength
 // of a typed email address: an email in a form is not proof that the person owns
 // it. The old single-user portfolio is moved into an account deliberately, by the
 // owner, once ownership of the address has been confirmed out of band.
 const portfolio = emptyPortfolio();

 await writeJson(userPath(user.id), portfolio, null, 'portfolio: create account');
 await mutateJson(USERS_PATH, current => {
 const next = usersShape(current);
 if (next.users.some(u => String(u.email).toLowerCase() === email)) {
 throw bad('An account with this email already exists. Sign in instead.', 409);
 }
 next.users.push(user);
 return next;
 }, 'portfolio: add account ' + email);

 res.setHeader('Set-Cookie', issueCookie(config, user.id));
 return res.status(200).json({ ok: true, user: publicUser(user) });
}

async function login(req, res, body) {
 const email = String(body.email || '').trim().toLowerCase();
 const password = String(body.password || '');
 if (!email || !password) return res.status(400).json({ error: 'Enter your email and password.' });

 const key = 'login:' + email + ':' + clientKey(req);
 if (tooMany(key, 8, 15 * 60 * 1000)) {
 return res.status(429).json({ error: 'Too many wrong attempts. Try again in 15 minutes.' });
 }

 const users = await loadUsers();
 const user = users.users.find(u => String(u.email).toLowerCase() === email);
 if (!user || !verifySecret(password, user.passwordHash)) {
 noteFailure(key);
 return res.status(401).json({ error: 'That email and password do not match an account.' });
 }
 clearFailures(key);
 const config = await loadConfig(false);
 res.setHeader('Set-Cookie', issueCookie(config, user.id));
 return res.status(200).json({ ok: true, user: publicUser(user) });
}

module.exports = async (req, res) => {
 res.setHeader('Cache-Control', 'no-store');
 try {
 const isConfigured = configured();

 if (req.method === 'GET') {
 const statusOnly = String(req.query?.status || '') === '1';
 if (!isConfigured) {
 return res.status(200).json(statusOnly ? { configured: false, signedIn: false, user: null } : { error: 'This app is not connected to its data store yet. Add GITHUB_TOKEN in the Vercel project settings and redeploy.', code: 'NO_TOKEN' });
 }
 if (statusOnly) {
 const config = await loadConfig(false);
 const userId = sessionUser(req, config);
 if (!userId) return res.status(200).json({ configured: true, signedIn: false, user: null });
 const users = await loadUsers();
 const user = users.users.find(u => u.id === userId);
 if (!user) return res.status(200).json({ configured: true, signedIn: false, user: null });
 return res.status(200).json({ configured: true, signedIn: true, user: publicUser(user) });
 }

 const config = await loadConfig(false);
 const userId = sessionUser(req, config);
 if (!userId) return res.status(401).json({ error: 'Sign in to see your portfolio.', code: 'SIGNED_OUT' });
 const { data } = await readJson(userPath(userId));
 if (!data) return res.status(401).json({ error: 'Sign in again.', code: 'SIGNED_OUT' });
 return res.status(200).json(publicState(portfolioShape(data)));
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

 if (action === 'signup') return await signup(req, res, body);
 if (action === 'login') return await login(req, res, body);

 const config = await loadConfig(false);
 const userId = sessionUser(req, config);
 if (!userId) return res.status(401).json({ error: 'Sign in to change your portfolio.', code: 'SIGNED_OUT' });

 let message = 'portfolio: update';
 const next = await mutateJson(userPath(userId), current => {
 const portfolio = portfolioShape(current);
 const members = portfolio.members;
 const memberById = id => members.find(m => m.id === String(id || ''));

 if (action === 'addGroup') {
 const name = cleanName(body.name);
 if (!name) throw bad('Enter a name for this group.');
 if (portfolio.groups.some(g => g.name.toLowerCase() === name.toLowerCase())) throw bad('That group already exists.', 409);
 const group = { id: crypto.randomUUID(), name, createdAt: new Date().toISOString() };
 portfolio.groups.push(group);
 message = 'portfolio: add group ' + name;
 portfolio.createdGroupId = group.id;
 return portfolio;
 }

 if (action === 'renameGroup') {
 const group = portfolio.groups.find(g => g.id === String(body.groupId || ''));
 if (!group) throw bad('That group no longer exists.', 404);
 const name = cleanName(body.name);
 if (!name) throw bad('Enter a name for this group.');
 group.name = name;
 message = 'portfolio: rename group ' + name;
 return portfolio;
 }

 if (action === 'deleteGroup') {
 const group = portfolio.groups.find(g => g.id === String(body.groupId || ''));
 if (!group) throw bad('That group no longer exists.', 404);
 if (portfolio.groups.length < 2) throw bad('Keep at least one group.');
 if (portfolio.members.some(m => m.groupId === group.id)) throw bad('Move or delete the people in this group first.');
 portfolio.groups = portfolio.groups.filter(g => g.id !== group.id);
 message = 'portfolio: delete group ' + group.name;
 return portfolio;
 }

 if (action === 'addMember') {
 const name = cleanName(body.name);
 if (!name) throw bad('Enter a name for this person.');
 const groupId = String(body.groupId || '');
 if (!portfolio.groups.some(g => g.id === groupId)) throw bad('Choose which group this person belongs to.');
 if (members.some(m => m.name.toLowerCase() === name.toLowerCase())) throw bad('That person is already in your portfolio.', 409);
 members.push({ id: crypto.randomUUID(), name, groupId, createdAt: new Date().toISOString() });
 message = 'portfolio: add person ' + name;
 return portfolio;
 }

 if (action === 'renameMember') {
 const member = memberById(body.memberId);
 if (!member) throw bad('That person is no longer in your portfolio.', 404);
 const name = cleanName(body.name);
 if (!name) throw bad('Enter a name for this person.');
 member.name = name;
 message = 'portfolio: rename person ' + name;
 return portfolio;
 }

 if (action === 'deleteMember') {
 const member = memberById(body.memberId);
 if (!member) throw bad('That person is no longer in your portfolio.', 404);
 if (members.length < 2) throw bad('Keep at least one person in the portfolio.');
 portfolio.holdings = portfolio.holdings.filter(h => h.memberId !== member.id);
 portfolio.sales = portfolio.sales.filter(s => s.memberId !== member.id);
 portfolio.members = members.filter(m => m.id !== member.id);
 message = 'portfolio: delete person ' + member.name;
 return portfolio;
 }

 if (action === 'add') {
 const member = memberById(body.memberId);
 if (!member) throw bad('Choose which person this holding belongs to.');
 let symbol = String(body.symbol || '').toUpperCase().trim();
 const exchange = String(body.exchange || '').toUpperCase().trim();
 if (exchange === 'BSE' && /\.NS$/.test(symbol)) symbol = symbol.replace(/\.NS$/, '.BO');
 if (exchange === 'NSE' && /\.BO$/.test(symbol)) symbol = symbol.replace(/\.BO$/, '.NS');
 const quantity = positive(body.quantity);
 const buyPrice = positive(body.buyPrice);
 if (!SYMBOL.test(symbol)) throw bad('Enter a valid NSE or BSE symbol.');
 if (!quantity || !buyPrice) throw bad('Enter a quantity and a buy price above zero.');
 if (portfolio.holdings.some(h => h.symbol === symbol && h.memberId === member.id)) throw bad('That stock is already in ' + member.name + "'s holdings.", 409);
 portfolio.holdings.push({ id: crypto.randomUUID(), memberId: member.id, symbol, name: String(body.name || '').slice(0, 80), quantity, buyPrice, createdAt: new Date().toISOString() });
 message = 'portfolio: add ' + symbol + ' for ' + member.name;
 return portfolio;
 }

 if (action === 'edit') {
 const holding = portfolio.holdings.find(h => h.id === String(body.id || ''));
 if (!holding) throw bad('That holding is no longer in your portfolio.', 404);
 const quantity = positive(body.quantity);
 const buyPrice = positive(body.buyPrice);
 if (!quantity || !buyPrice) throw bad('Enter a quantity and a buy price above zero.');
 holding.quantity = quantity;
 holding.buyPrice = buyPrice;
 message = 'portfolio: edit ' + holding.symbol;
 return portfolio;
 }

 if (action === 'delete') {
 const index = portfolio.holdings.findIndex(h => h.id === String(body.id || ''));
 if (index < 0) throw bad('That holding is no longer in your portfolio.', 404);
 const removed = portfolio.holdings.splice(index, 1)[0];
 message = 'portfolio: delete ' + removed.symbol;
 return portfolio;
 }

 if (action === 'sell') {
 const holding = portfolio.holdings.find(h => h.id === String(body.id || ''));
 if (!holding) throw bad('That holding is no longer in your portfolio.', 404);
 const quantity = positive(body.quantity);
 const price = positive(body.price);
 if (!quantity || !price) throw bad('Enter a quantity and a sell price above zero.');
 if (quantity > Number(holding.quantity)) throw bad('You cannot sell more than you hold.');
 portfolio.sales.push({ id: crypto.randomUUID(), memberId: holding.memberId, symbol: holding.symbol, quantity, buy_price: Number(holding.buyPrice), sell_price: price, sold_at: new Date().toISOString() });
 if (quantity === Number(holding.quantity)) portfolio.holdings = portfolio.holdings.filter(h => h.id !== holding.id);
 else holding.quantity = Number(holding.quantity) - quantity;
 message = 'portfolio: sell ' + holding.symbol;
 return portfolio;
 }

 if (action === 'import') {
 const member = memberById(body.memberId);
 if (!member) throw bad('Choose which person these holdings belong to.');
 const rows = Array.isArray(body.rows) ? body.rows : [];
 if (!rows.length) throw bad('There are no rows to import.');
 if (rows.length > 500) throw bad('Import at most 500 holdings at a time.');
 let added = 0, updated = 0;
 for (const row of rows) {
 let symbol = String(row.symbol || '').toUpperCase().trim();
 const rowExchange = String(row.exchange || '').toUpperCase().trim();
 if (/BSE|BOMBAY/.test(rowExchange) && !/NSE|NATIONAL|BOTH/.test(rowExchange) && /\.NS$/.test(symbol)) symbol = symbol.replace(/\.NS$/, '.BO');
 if (/NSE|NATIONAL/.test(rowExchange) && /\.BO$/.test(symbol)) symbol = symbol.replace(/\.BO$/, '.NS');
 const quantity = positive(row.quantity);
 const buyPrice = positive(row.buyPrice);
 if (!SYMBOL.test(symbol)) throw bad('One row has an invalid symbol: ' + symbol);
 if (!quantity || !buyPrice) throw bad('One row is missing a quantity or average price: ' + symbol);
 const existing = portfolio.holdings.find(h => h.memberId === member.id && h.symbol === symbol);
 if (existing) {
 existing.quantity = quantity;
 existing.buyPrice = buyPrice;
 if (row.name) existing.name = String(row.name).slice(0, 80);
 updated += 1;
 } else {
 portfolio.holdings.push({ id: crypto.randomUUID(), memberId: member.id, symbol, name: String(row.name || '').slice(0, 80), quantity, buyPrice, createdAt: new Date().toISOString() });
 added += 1;
 }
 }
 message = 'portfolio: import ' + added + ' added, ' + updated + ' updated for ' + member.name;
 portfolio.imported = { added, updated };
 return portfolio;
 }

 if (action === 'snapshot') {
 const day = String(body.day || '');
 const value = positive(body.value);
 const invested = positive(body.invested);
 const groupId = String(body.groupId || '');
 if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !value) throw bad('Invalid snapshot.');
 if (portfolio.snapshots.some(s => s.day === day && (s.groupId || '') === groupId)) return portfolio;
 portfolio.snapshots.push(invested ? { day, value, invested, groupId } : { day, value, groupId });
 if (portfolio.snapshots.length > 800) portfolio.snapshots = portfolio.snapshots.slice(-800);
 message = 'portfolio: record value for ' + day;
 return portfolio;
 }

 throw bad('Unknown operation.');
 }, message);

 const response = publicState(next);
 if (next && next.imported) { response.imported = next.imported; delete next.imported; }
 if (next && next.createdGroupId) { response.createdGroupId = next.createdGroupId; delete next.createdGroupId; }
 return res.status(200).json(response);
 } catch (error) {
 return res.status(error.status || 500).json({ error: error.message || 'Something went wrong', code: error.code });
 }
};
