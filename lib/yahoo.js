// Shared Yahoo Finance access for the market-wide endpoints.
//
// The v7 quote endpoint answers for a whole batch of symbols in one request,
// which is what the movers list and the daily screen need: 100 symbols in one
// call. It needs a cookie and a crumb, so one session is opened per warm
// instance and reused until it ages out.

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

let session = { cookie: '', crumb: '', at: 0 };

async function openSession(force) {
  if (!force && session.crumb && Date.now() - session.at < 30 * 60 * 1000) return session;
  let cookie = '';
  try {
    const response = await fetch('https://fc.yahoo.com', {
      headers: { 'user-agent': UA }, redirect: 'manual', signal: AbortSignal.timeout(8000)
    });
    const raw = response.headers.get('set-cookie') || '';
    cookie = raw.split(',').map(part => part.split(';')[0].trim()).filter(Boolean).join('; ');
  } catch { cookie = ''; }
  let crumb = '';
  try {
    const response = await fetch('https://query1.finance.yahoo.com/v1/test/getcrumb', {
      headers: { 'user-agent': UA, cookie, accept: 'text/plain' }, signal: AbortSignal.timeout(8000)
    });
    if (response.ok) crumb = (await response.text()).trim();
  } catch { crumb = ''; }
  session = { cookie, crumb, at: Date.now() };
  return session;
}

// One request for many symbols. Returns the raw Yahoo quote objects.
async function quoteBatch(symbols) {
  if (!symbols.length) return [];
  const list = symbols.join(',');
  for (let attempt = 0; attempt < 2; attempt++) {
    const current = await openSession(attempt > 0);
    if (!current.crumb) continue;
    try {
      const response = await fetch(
        `https://query1.finance.yahoo.com/v7/finance/quote?symbols=${encodeURIComponent(list)}&crumb=${encodeURIComponent(current.crumb)}`,
        { headers: { 'user-agent': UA, cookie: current.cookie, accept: 'application/json' }, signal: AbortSignal.timeout(12000) }
      );
      if (response.status === 401 || response.status === 403) continue;
      if (!response.ok) return [];
      const body = await response.json();
      const result = body?.quoteResponse?.result;
      if (Array.isArray(result)) return result;
      return [];
    } catch { return []; }
  }
  return [];
}

function num(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'object' && Number.isFinite(value.raw)) return value.raw;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

async function quoteSummary(symbol, modules) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const current = await openSession(attempt > 0);
    if (!current.crumb) continue;
    try {
      const url = `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(symbol)}?modules=${modules}&crumb=${encodeURIComponent(current.crumb)}`;
      const response = await fetch(url, {
        headers: { 'user-agent': UA, cookie: current.cookie, accept: 'application/json' },
        signal: AbortSignal.timeout(10000)
      });
      if (response.status === 401) continue;
      if (!response.ok) return null;
      const body = await response.json();
      return body?.quoteSummary?.result?.[0] || null;
    } catch { return null; }
  }
  return null;
}

module.exports = { quoteBatch, quoteSummary, openSession, num };
