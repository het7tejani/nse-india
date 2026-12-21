// Opens a spreadsheet that may be password protected. The password is used once,
// for this request only: it is never logged, stored, or echoed back.
let officecrypto = null;
try { officecrypto = require('officecrypto-tool'); } catch { officecrypto = null; }

const MAX_BYTES = 6 * 1024 * 1024;
const OLE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

module.exports = async (req, res) => {
 res.setHeader('Cache-Control', 'no-store');
 if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
 try {
 const body = req.body && typeof req.body === 'object' ? req.body : JSON.parse(req.body || '{}');
 const data = String(body.data || '');
 const password = String(body.password || '');
 if (!data) return res.status(400).json({ error: 'No file was sent.' });
 const buffer = Buffer.from(data, 'base64');
 if (!buffer.length) return res.status(400).json({ error: 'The file could not be read.' });
 if (buffer.length > MAX_BYTES) return res.status(413).json({ error: 'That file is larger than 6 MB.' });

 let encrypted = false;
 if (officecrypto) {
 try { encrypted = await officecrypto.isEncrypted(buffer); } catch { encrypted = false; }
 } else if (buffer.subarray(0, 8).equals(OLE) && !buffer.subarray(0, 4).equals(ZIP)) {
 encrypted = true;
 }
 if (!encrypted) return res.status(200).json({ encrypted: false });
 if (!officecrypto) return res.status(503).json({ error: 'Password-protected files are not supported on this deployment yet.', code: 'NO_CRYPTO' });

 if (!password) return res.status(200).json({ encrypted: true, needsPassword: true });

 let decrypted;
 try {
 decrypted = await officecrypto.decrypt(buffer, { password });
 } catch (error) {
 const message = String(error && error.message || '');
 if (/password|incorrect|invalid/i.test(message)) {
 return res.status(400).json({ error: 'Wrong password. Try again.', code: 'BAD_PASSWORD' });
 }
 return res.status(400).json({ error: 'This file could not be opened with that password.', code: 'BAD_PASSWORD' });
 }
 return res.status(200).json({ encrypted: true, data: Buffer.from(decrypted).toString('base64') });
 } catch (error) {
 return res.status(500).json({ error: 'Could not read this file. Save it again from your broker and retry.' });
 }
};
