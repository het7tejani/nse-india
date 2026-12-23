// Market-wide movers: the biggest gainers and losers of the day across the
// Nifty 100, not just the stocks this portfolio holds.
//
// One batch quote request covers all 100 symbols. Results are cached for five
// minutes per warm instance so a page refresh does not hammer Yahoo.

const { quoteBatch } = require('../lib/yahoo');
const { UNIVERSE, LABEL, SOURCE } = require('../lib/universe');

const TTL = 5 * 60 * 1000;
let cache = { at: 0, value: null };

function clean(quote, meta) {
  const price = Number.isFinite(quote.regularMarketPrice) ? quote.regularMarketPrice : null;
  const previous = Number.isFinite(quote.regularMarketPreviousClose) ? quote.regularMarketPreviousClose : null;
  const changePct = Number.isFinite(quote.regularMarketChangePercent)
    ? quote.regularMarketChangePercent
    : (price !== null && previous ? (price - previous) / previous * 100 : null);
  if (price === null || changePct === null) return null;
  return {
    symbol: quote.symbol,
    name: String(quote.longName || quote.shortName || meta.name || quote.symbol).replace(/\s+/g, ' ').trim(),
    sector: meta.sector,
    price,
    previousClose: previous,
    change: Number.isFinite(quote.regularMarketChange) ? quote.regularMarketChange : (previous !== null ? price - previous : null),
    changePct,
    asOf: quote.regularMarketTime ? new Date(quote.regularMarketTime * 1000).toISOString() : null
  };
}

async function build() {
  const quotes = await quoteBatch(UNIVERSE.map(stock => stock.symbol));
  const bySymbol = new Map(UNIVERSE.map(stock => [stock.symbol, stock]));
  const rows = quotes.map(quote => clean(quote, bySymbol.get(quote.symbol) || {})).filter(Boolean);
  const up = rows.filter(row => row.changePct > 0).length;
  const down = rows.filter(row => row.changePct < 0).length;
  const sorted = rows.slice().sort((a, b) => b.changePct - a.changePct);
  return {
    asOf: new Date().toISOString(),
    universe: { label: LABEL, source: SOURCE, count: rows.length },
    breadth: { up, down, flat: rows.length - up - down },
    gainers: sorted.slice(0, 5),
    losers: sorted.slice(-5).reverse()
  };
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=600');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  if (cache.value && Date.now() - cache.at < TTL) return res.status(200).json(cache.value);
  try {
    const value = await build();
    if (!value.gainers.length) return res.status(502).json({ error: 'Market movers are unavailable right now.' });
    cache = { at: Date.now(), value };
    return res.status(200).json(value);
  } catch {
    return res.status(502).json({ error: 'Market movers are unavailable right now.' });
  }
};
