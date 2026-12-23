// Research feed for the Action and Target sections.
//
// Everything here comes from Yahoo Finance's public endpoints: the quote chart
// endpoint (price, 52-week range, moving averages), quoteSummary with the
// financialData / defaultKeyStatistics / earningsTrend / recommendationTrend
// modules (analyst consensus targets, growth estimates, key statistics) and the
// search endpoint (recent headlines). Yahoo aggregates broker estimates; this is
// not a SEBI-registered research report and the app labels it that way.
//
// quoteSummary needs a cookie and a crumb, so one session is opened per warm
// instance and reused. Results are cached for six hours: analyst consensus does
// not move faster than that, and it keeps the request count low.

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const TTL = 6 * 60 * 60 * 1000;
const MAX_SYMBOLS = 25;
const SYMBOL = /^[A-Z0-9][A-Z0-9&-]{0,19}\.(NS|BO)$/;
const cache = new Map();
let session = { cookie: '', crumb: '', at: 0 };

function num(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'object' && Number.isFinite(value.raw)) return value.raw;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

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

async function chart(symbol) {
  for (const host of ['query1.finance.yahoo.com', 'query2.finance.yahoo.com']) {
    try {
      const response = await fetch(`https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=1y`, {
        headers: { 'user-agent': UA, accept: 'application/json' }, signal: AbortSignal.timeout(9000)
      });
      if (!response.ok) continue;
      const body = await response.json();
      const result = body?.chart?.result?.[0];
      const meta = result?.meta;
      if (!meta || !Number.isFinite(meta.regularMarketPrice)) continue;
      const closes = (result?.indicators?.quote?.[0]?.close || []).filter(Number.isFinite);
      const average = list => list.length ? list.reduce((sum, value) => sum + value, 0) / list.length : null;
      return {
        price: meta.regularMarketPrice,
        previousClose: Number.isFinite(meta.previousClose) ? meta.previousClose : null,
        currency: meta.currency || 'INR',
        exchange: /\.BO$/.test(symbol) ? 'BSE' : 'NSE',
        name: meta.longName || meta.shortName || '',
        high52: Number.isFinite(meta.fiftyTwoWeekHigh) ? meta.fiftyTwoWeekHigh : null,
        low52: Number.isFinite(meta.fiftyTwoWeekLow) ? meta.fiftyTwoWeekLow : null,
        ma50: average(closes.slice(-50)),
        ma200: average(closes.slice(-200)),
        yearAgo: closes.length > 200 ? closes[closes.length - 200] : closes[0] || null,
        asOf: meta.regularMarketTime ? new Date(meta.regularMarketTime * 1000).toISOString() : new Date().toISOString()
      };
    } catch { /* try the next host */ }
  }
  return null;
}

async function news(symbol) {
  try {
    const response = await fetch(`https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(symbol)}&quotesCount=0&newsCount=6`, {
      headers: { 'user-agent': UA, accept: 'application/json' }, signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) return [];
    const body = await response.json();
    return (body?.news || []).slice(0, 4).map(item => ({
      title: String(item.title || '').slice(0, 200),
      publisher: String(item.publisher || ''),
      at: item.providerPublishTime ? new Date(item.providerPublishTime * 1000).toISOString() : null,
      link: String(item.link || '')
    }));
  } catch { return []; }
}

async function research(symbol) {
  const cached = cache.get(symbol);
  if (cached && Date.now() - cached.at < TTL) return cached.value;

  const [price, summary] = await Promise.all([
    chart(symbol),
    quoteSummary(symbol, 'financialData,defaultKeyStatistics,earningsTrend,recommendationTrend')
  ]);
  if (!price && !summary) return { symbol, ok: false, error: 'No research data for this stock right now.' };

  const financial = summary?.financialData || {};
  const stats = summary?.defaultKeyStatistics || {};
  const trend = summary?.earningsTrend?.trend || [];
  const current = trend.find(row => row.period === '0y') || {};
  const next = trend.find(row => row.period === '+1y') || {};
  const longRun = trend.find(row => row.period === '+5y') || {};
  const recommendations = summary?.recommendationTrend?.trend?.[0] || {};

  const value = {
    symbol,
    ok: true,
    name: price?.name || '',
    exchange: price?.exchange || (/\.BO$/.test(symbol) ? 'BSE' : 'NSE'),
    currency: 'INR',
    price: price?.price ?? num(financial.currentPrice),
    previousClose: price?.previousClose ?? null,
    asOf: price?.asOf || new Date().toISOString(),
    analyst: {
      count: num(financial.numberOfAnalystOpinions),
      mean: num(financial.targetMeanPrice),
      median: num(financial.targetMedianPrice),
      high: num(financial.targetHighPrice),
      low: num(financial.targetLowPrice),
      key: String(financial.recommendationKey || ''),
      score: num(financial.recommendationMean)
    },
    growth: {
      revenue: num(financial.revenueGrowth),
      earnings: num(financial.earningsGrowth),
      currentYear: num(current.growth),
      nextYear: num(next.growth),
      longRun: num(longRun.growth)
    },
    stats: {
      trailingPE: num(stats.trailingPE),
      forwardPE: num(stats.forwardPE),
      priceToBook: num(stats.priceToBook),
      roe: num(financial.returnOnEquity),
      debtToEquity: num(financial.debtToEquity),
      profitMargin: num(financial.profitMargins),
      revenuePerShare: num(financial.revenuePerShare)
    },
    range: {
      high52: price?.high52 ?? num(stats['52WeekHigh']),
      low52: price?.low52 ?? num(stats['52WeekLow']),
      ma50: price?.ma50 ?? null,
      ma200: price?.ma200 ?? null,
      yearAgo: price?.yearAgo ?? null
    },
    trend: {
      strongBuy: num(recommendations.strongBuy),
      buy: num(recommendations.buy),
      hold: num(recommendations.hold),
      sell: num(recommendations.sell),
      strongSell: num(recommendations.strongSell)
    },
    news: await news(symbol),
    fetchedAt: new Date().toISOString()
  };
  cache.set(symbol, { at: Date.now(), value });
  return value;
}

async function markets() {
  const list = [
    ['^NSEI', 'Nifty 50'], ['^BSESN', 'Sensex'], ['^GSPC', 'S&P 500'], ['^IXIC', 'Nasdaq']
  ];
  return Promise.all(list.map(async ([symbol, label]) => {
    const quote = await chart(symbol);
    if (!quote) return { symbol, label, ok: false };
    return {
      symbol, label, ok: true, price: quote.price, previousClose: quote.previousClose,
      changePct: quote.previousClose ? (quote.price - quote.previousClose) / quote.previousClose * 100 : null,
      asOf: quote.asOf
    };
  }));
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'public, s-maxage=1800, stale-while-revalidate=3600');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  const input = typeof req.query?.symbols === 'string' ? req.query.symbols : '';
  const symbols = [...new Set(input.toUpperCase().split(',').map(value => value.trim()).filter(Boolean))];
  if (!symbols.length || symbols.length > MAX_SYMBOLS || symbols.some(symbol => !SYMBOL.test(symbol))) {
    return res.status(400).json({ error: `Enter 1-${MAX_SYMBOLS} valid NSE or BSE symbols` });
  }
  try {
    const [stocks, marketList] = await Promise.all([
      Promise.all(symbols.map(research)),
      symbols.length >= 4 ? markets() : Promise.resolve([])
    ]);
    return res.status(200).json({ stocks, markets: marketList, fetchedAt: new Date().toISOString() });
  } catch (error) {
    return res.status(502).json({ error: 'Research data is unavailable right now.' });
  }
};
