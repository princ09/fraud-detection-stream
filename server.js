import http from 'node:http';
import { FraudEngine, pretrain, simulate, evaluate } from './docs/engine.js';
let eng = pretrain(new FraudEngine()); let simSeed = 100;
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-allow-headers': 'content-type' };
const send = (res, c, o) => { res.writeHead(c, { 'content-type': 'application/json', ...CORS }); res.end(JSON.stringify(o)); };
export const handler = (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
  const run = fn => { let d = '', n = 0; req.on('data', c => { n += c.length; if (n > 20000) req.destroy(); else d += c; }); req.on('end', () => { try { send(res, 200, fn(JSON.parse(d || '{}'))); } catch (e) { send(res, 400, { error: e.message }); } }); };
  if (u.pathname === '/health') return send(res, 200, { ok: true });
  if (u.pathname === '/score' && req.method === 'POST') return run(b => { const tx = { userId: String(b.userId || '').slice(0, 30), ts: +b.ts || Date.now(), amount: +b.amount, category: String(b.category || 'other'), lat: +b.lat || 0, lon: +b.lon || 0, device: String(b.device || '').slice(0, 30) }; if (!tx.userId || !(tx.amount >= 0)) throw new Error('userId and amount required'); return eng.score(tx); });
  if (u.pathname === '/simulate' && req.method === 'POST') return run(b => { const txs = simulate(simSeed++, Math.min(+b.n || 30, 100), Date.now() - 6 * 3600e3); const recs = txs.map(tx => ({ ...eng.score(tx), truth: tx.fraud ? 'fraud' : 'legit' })); return { results: recs }; });
  if (u.pathname === '/queue') return send(res, 200, { queue: eng.queue.slice(-50) });
  if (u.pathname === '/review' && req.method === 'POST') return run(b => eng.review(+b.id, !!b.fraud));
  if (u.pathname === '/stats') return send(res, 200, { stats: eng.stats, weights: eng.model.w, trained: eng.model.seen });
  if (u.pathname === '/reset' && req.method === 'POST') return run(() => { eng = pretrain(new FraudEngine()); return { ok: true }; });
  send(res, 404, { error: 'not found' });
};
if (process.argv[1] === new URL(import.meta.url).pathname) http.createServer(handler).listen(process.env.PORT || 3000, () => console.log('listening'));
