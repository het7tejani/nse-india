// Five shares to own for the future, rebuilt once a day.
//
// This is a transparent screen, not a black box and not a recommendation from a
// broker. It runs over the Nifty 100 (the 100 largest NSE companies) using
// figures Yahoo Finance publishes for every stock: the next-year EPS estimate,
// trailing EPS, forward P/E, the 52-week range and price-to-book. The five that
// survive the screen then get one extra call each for the analyst consensus and
// the quality numbers, which is what the reasoning on screen is built from.
//
// Everything is recomputed once per India trading day and cached until the next
// one, so the list is stable during the day and dated on the page.

const { quoteBatch, quoteSummary, num } = require('../lib/yahoo');
const { UNIVERSE, LABEL, SOURCE } = require('../lib/universe');

const MAX_PICKS = 5;
const SECTOR_CAP = 2;
let cache = { key: '', value: null };

const METHOD = [
  `Universe: the ${LABEL} — the 100 largest companies on the NSE (${SOURCE}).`,
  'Each stock is scored on four things Yahoo Finance publishes: expected EPS growth (next-year estimate against trailing EPS), forward earnings yield (next-year EPS estimate ÷ price), how far the price sits below its 52-week high, and how far it sits above its 200-day average.',
  'Stocks with no positive forward or trailing EPS, a forward P/E outside 4–60, expected growth below 5%, or a price below its own 200-day average are dropped before scoring — that last rule keeps falling knives out. No more than two picks can come from one sector.',
  'The five that rank highest get one extra call each for analyst consensus, revenue growth, return on equity and debt, which is what the reasons below are built from.',
  'Rebuilt once a day, first request after midnight IST. A screen of public numbers, not investment advice, and not a SEBI-registered research report.'
];

function dayIST(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

function stats(values) {
  const clean = values.filter(Number.isFinite);
  if (!clean.length) return { mean: 0, sd: 1 };
  const mean = clean.reduce((sum, value) => sum + value, 0) / clean.length;
  const variance = clean.reduce((sum, value) => sum + (value - mean) ** 2, 0) / clean.length;
  return { mean, sd: Math.sqrt(variance) || 1 };
}

function screen(quotes, meta) {
  const rows = [];
  for (const quote of quotes) {
    const info = meta.get(quote.symbol) || {};
    const price = num(quote.regularMarketPrice);
    const forward = num(quote.epsForward);
    const trailing = num(quote.epsTrailingTwelveMonths);
    const forwardPE = num(quote.forwardPE);
    const high52 = num(quote.fiftyTwoWeekHigh);
    const low52 = num(quote.fiftyTwoWeekLow);
    const ma200 = num(quote.twoHundredDayAverage);
    if (!(price > 0) || !(forward > 0) || !(trailing > 0)) continue;
    if (!(forwardPE >= 4 && forwardPE <= 60)) continue;
    if (!(ma200 > 0) || price < ma200) continue;
    const growth = Math.max(0, Math.min(0.6, forward / trailing - 1));
    if (growth < 0.05) continue;
    const earningsYield = forward / price;
    const discount = high52 && price < high52 ? (high52 - price) / high52 : 0;
    const momentum = Math.max(0, Math.min(0.6, price / ma200 - 1));
    rows.push({
      symbol: quote.symbol,
      name: String(quote.longName || quote.shortName || info.name || quote.symbol).replace(/\s+/g, ' ').trim(),
      sector: info.sector || 'Unclassified',
      price,
      changePct: num(quote.regularMarketChangePercent),
      forwardPE,
      trailingPE: num(quote.trailingPE),
      priceToBook: num(quote.priceToBook),
      high52,
      low52,
      ma200,
      growth,
      earningsYield,
      discount,
      momentum
    });
  }
  if (rows.length < MAX_PICKS) return [];
  const growthStats = stats(rows.map(row => row.growth));
  const yieldStats = stats(rows.map(row => row.earningsYield));
  const discountStats = stats(rows.map(row => row.discount));
  const momentumStats = stats(rows.map(row => row.momentum));
  for (const row of rows) {
    row.score =
      0.40 * ((row.growth - growthStats.mean) / growthStats.sd) +
      0.30 * ((row.earningsYield - yieldStats.mean) / yieldStats.sd) +
      0.15 * ((row.discount - discountStats.mean) / discountStats.sd) +
      0.15 * ((row.momentum - momentumStats.mean) / momentumStats.sd);
  }
  rows.sort((a, b) => b.score - a.score);
  const picked = [];
  const perSector = new Map();
  for (const row of rows) {
    if (picked.length >= MAX_PICKS) break;
    const used = perSector.get(row.sector) || 0;
    if (used >= SECTOR_CAP) continue;
    perSector.set(row.sector, used + 1);
    picked.push(row);
  }
  return picked;
}

async function enrich(row) {
  const summary = await quoteSummary(row.symbol, 'financialData,defaultKeyStatistics');
  const financial = summary?.financialData || {};
  const analystCount = num(financial.numberOfAnalystOpinions);
  const mean = num(financial.targetMeanPrice);
  const roe = num(financial.returnOnEquity);
  const revenueGrowth = num(financial.revenueGrowth);
  const debtToEquity = num(financial.debtToEquity);
  const profitMargin = num(financial.profitMargins);
  const reasons = [
    `Expected EPS growth of ${(row.growth * 100).toFixed(1)}% over the next year (next-year estimate ₹${(row.earningsYield * row.price).toFixed(0)} against ₹${(row.earningsYield * row.price / (1 + row.growth)).toFixed(0)} trailing).`,
    `Forward earnings yield ${(row.earningsYield * 100).toFixed(1)}% — a forward P/E of ${row.forwardPE.toFixed(1)}.`,
    row.discount > 0.02
      ? `Price is ${(row.discount * 100).toFixed(0)}% below its 52-week high of ₹${row.high52.toFixed(0)}.`
      : 'Price is at or near its 52-week high.',
    `Trading ${(row.momentum * 100).toFixed(1)}% above its 200-day average of ₹${row.ma200.toFixed(0)}.`
  ];
  if (Number.isFinite(roe)) reasons.push(`Return on equity ${(roe * 100).toFixed(1)}%${Number.isFinite(debtToEquity) ? `, debt/equity ${debtToEquity.toFixed(0)}%` : ''}${Number.isFinite(revenueGrowth) ? `, revenue growth ${(revenueGrowth * 100).toFixed(1)}%` : ''}.`);
  if (analystCount >= 2 && mean > 0) {
    const upside = (mean - row.price) / row.price * 100;
    reasons.push(`Analyst consensus ₹${mean.toFixed(0)} from ${analystCount} analysts — ${upside >= 0 ? '+' : ''}${upside.toFixed(1)}% against today's price.`);
  } else {
    reasons.push('No usable analyst consensus on Yahoo Finance, so the pick rests on the screen numbers alone.');
  }
  return {
    rank: 0,
    symbol: row.symbol,
    name: row.name,
    sector: row.sector,
    price: row.price,
    changePct: row.changePct,
    factors: {
      growthPct: row.growth * 100,
      forwardPE: row.forwardPE,
      earningsYieldPct: row.earningsYield * 100,
      discountPct: row.discount * 100,
      high52: row.high52,
      low52: row.low52,
      ma200: row.ma200,
      momentumPct: row.momentum * 100,
      priceToBook: row.priceToBook,
      roePct: Number.isFinite(roe) ? roe * 100 : null,
      revenueGrowthPct: Number.isFinite(revenueGrowth) ? revenueGrowth * 100 : null,
      debtToEquity: Number.isFinite(debtToEquity) ? debtToEquity : null,
      profitMarginPct: Number.isFinite(profitMargin) ? profitMargin * 100 : null
    },
    analyst: analystCount >= 2 && mean > 0 ? {
      count: analystCount,
      mean,
      high: num(financial.targetHighPrice),
      low: num(financial.targetLowPrice),
      upsidePct: (mean - row.price) / row.price * 100,
      key: String(financial.recommendationKey || '')
    } : null,
    score: Number(row.score.toFixed(3)),
    why: reasons
  };
}

async function build() {
  const meta = new Map(UNIVERSE.map(stock => [stock.symbol, stock]));
  const quotes = await quoteBatch(UNIVERSE.map(stock => stock.symbol));
  if (!quotes.length) return null;
  const picked = screen(quotes, meta);
  if (!picked.length) return null;
  const enriched = await Promise.all(picked.map(enrich));
  enriched.forEach((pick, index) => { pick.rank = index + 1; });
  return {
    day: dayIST(),
    asOf: new Date().toISOString(),
    universe: { label: LABEL, count: UNIVERSE.length, screened: quotes.length },
    method: METHOD,
    picks: enriched,
    note: 'A screen of public numbers, refreshed once a day. Read the reasons, not just the names.'
  };
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=21600');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  const key = dayIST();
  if (cache.value && cache.key === key) return res.status(200).json(cache.value);
  try {
    const value = await build();
    if (!value) return res.status(502).json({ error: 'The daily screen could not be built right now.' });
    cache = { key, value };
    return res.status(200).json(value);
  } catch {
    return res.status(502).json({ error: 'The daily screen could not be built right now.' });
  }
};
