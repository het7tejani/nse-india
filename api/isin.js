// Maps ISIN codes to NSE trading symbols using NSE's own equity list.
// The list is small (about 190 KB) and cached in memory for a few hours.
const SOURCE = 'https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv';
const TTL = 6 * 60 * 60 * 1000;

let cache = { at: 0, map: null };

async function loadMap() {
 if (cache.map && Date.now() - cache.at < TTL) return cache.map;
 const response = await fetch(SOURCE, {
 headers: { 'user-agent': 'Mozilla/5.0 (compatible; NSEPortfolio/1.0)', accept: 'text/csv' },
 signal: AbortSignal.timeout(12000)
 });
 if (!response.ok) throw new Error('NSE list unavailable');
 const text = await response.text();
 const map = {};
 const lines = text.split(/\r?\n/);
 const header = lines[0].split(',');
 const symbolAt = header.findIndex(cell => /symbol/i.test(cell));
 const isinAt = header.findIndex(cell => /isin/i.test(cell));
 if (symbolAt < 0 || isinAt < 0) throw new Error('NSE list format changed');
 for (const line of lines.slice(1)) {
 const cells = line.split(',');
 const symbol = (cells[symbolAt] || '').trim();
 const isin = (cells[isinAt] || '').trim().toUpperCase();
 if (symbol && isin) map[isin] = symbol;
 }
 cache = { at: Date.now(), map };
 return map;
}

module.exports = async (req, res) => {
 res.setHeader('Cache-Control', 'no-store');
 if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
 try {
 const wanted = String(req.query?.isins || '').toUpperCase().split(',').map(value => value.trim()).filter(Boolean).slice(0, 60);
 if (!wanted.length) return res.status(400).json({ error: 'No ISIN codes were sent.' });
 const map = await loadMap();
 const symbols = {};
 for (const isin of wanted) {
 const symbol = map[isin];
 if (symbol) symbols[isin] = symbol + '.NS';
 }
 return res.status(200).json({ symbols });
 } catch (error) {
 return res.status(502).json({ error: 'The NSE symbol list could not be read right now.' });
 }
};
