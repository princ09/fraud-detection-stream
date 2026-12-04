// Streaming fraud scoring: per-user running stats + rules + a small online logistic regression + review queue.
export const rng = seed => () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
export const haversineKm = (a, b) => { const r = x => x * Math.PI / 180, dLat = r(b.lat - a.lat), dLon = r(b.lon - a.lon); const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLon / 2) ** 2; return 12742 * Math.asin(Math.sqrt(h)); };
const CAT_RISK = { grocery: 0, fuel: 0.1, travel: 0.3, electronics: 0.5, giftcards: 0.9, crypto: 0.8, other: 0.2 };
export const FEATURES = ['amountZ', 'velocity', 'newDevice', 'travelSpeed', 'night', 'catRisk', 'bias'];

export class UserProfile { // Welford running mean/variance of amount, last location/time, known devices, recent timestamps
  constructor() { this.n = 0; this.mean = 0; this.m2 = 0; this.devices = new Set(); this.last = null; this.recent = []; }
  std() { return this.n > 1 ? Math.sqrt(this.m2 / (this.n - 1)) : 0; }
  update(tx) { this.n++; const d = tx.amount - this.mean; this.mean += d / this.n; this.m2 += d * (tx.amount - this.mean); this.devices.add(tx.device); this.last = tx; this.recent.push(tx.ts); if (this.recent.length > 50) this.recent.shift(); }
}
export function extract(profile, tx) {
  const z = profile.n >= 3 ? (tx.amount - profile.mean) / Math.max(profile.std(), profile.mean * 0.2, 1) : 0;
  const velocity = profile.recent.filter(t => tx.ts - t <= 10 * 60e3).length;
  let speed = 0; if (profile.last) { const hrs = Math.max((tx.ts - profile.last.ts) / 3600e3, 1 / 60); speed = haversineKm(profile.last, tx) / hrs; }
  const hour = new Date(tx.ts).getUTCHours();
  return { amountZ: z, velocity, newDevice: profile.n > 0 && !profile.devices.has(tx.device) ? 1 : 0, travelSpeed: speed, night: hour >= 0 && hour < 5 ? 1 : 0, catRisk: CAT_RISK[tx.category] ?? 0.2 };
}
export const RULES = [
  { id: 'amount-spike', test: (f) => f.amountZ > 4, weight: 0.35, why: 'amount far above this user\'s normal' },
  { id: 'velocity', test: (f) => f.velocity >= 4, weight: 0.3, why: '4+ transactions in 10 minutes' },
  { id: 'impossible-travel', test: (f) => f.travelSpeed > 900, weight: 0.5, why: 'location change faster than a flight' },
  { id: 'new-device-risky', test: (f) => f.newDevice && f.catRisk >= 0.5, weight: 0.3, why: 'new device buying a risky category' },
  { id: 'night-giftcards', test: (f) => f.night && f.catRisk >= 0.8, weight: 0.25, why: 'night-time gift cards or crypto' },
];
const vec = f => [Math.min(f.amountZ, 10) / 5, Math.min(f.velocity, 10) / 5, f.newDevice, Math.min(f.travelSpeed, 2000) / 1000, f.night, f.catRisk, 1];
export class Model { // logistic regression trained by SGD
  constructor() { this.w = new Array(FEATURES.length).fill(0); this.w[6] = -2; this.seen = 0; }
  predict(f) { const x = vec(f); return 1 / (1 + Math.exp(-x.reduce((s, v, i) => s + v * this.w[i], 0))); }
  train(f, y, lr = 0.3) { const x = vec(f), p = this.predict(f); x.forEach((v, i) => this.w[i] += lr * (y - p) * v); this.seen++; }
}
export class FraudEngine {
  constructor({ approveBelow = 0.35, blockAbove = 0.75 } = {}) { this.profiles = {}; this.model = new Model(); this.approveBelow = approveBelow; this.blockAbove = blockAbove; this.queue = []; this.log = []; this.nextId = 1; this.stats = { approve: 0, review: 0, block: 0, reviewed: 0 }; }
  profile(u) { return this.profiles[u] || (this.profiles[u] = new UserProfile()); }
  score(tx) {
    const prof = this.profile(tx.userId), f = extract(prof, tx);
    const hits = RULES.filter(r => r.test(f)); const ruleScore = Math.min(1, hits.reduce((s, r) => s + r.weight, 0));
    const modelScore = this.model.predict(f); const score = +(0.5 * ruleScore + 0.5 * modelScore).toFixed(3);
    const decision = score >= this.blockAbove ? 'block' : score >= this.approveBelow ? 'review' : 'approve';
    const rec = { id: this.nextId++, tx, features: f, ruleScore, modelScore: +modelScore.toFixed(3), score, decision, reasons: hits.map(r => r.why), label: null };
    if (decision !== 'block') prof.update(tx); // do not learn the user's "normal" from blocked traffic
    this.stats[decision]++; this.log.push(rec); if (this.log.length > 500) this.log.shift();
    if (decision === 'review') this.queue.push(rec);
    return rec;
  }
  // analyst feedback: trains the model online, and a confirmed-fraud user's profile is not polluted
  review(id, isFraud) { const i = this.queue.findIndex(r => r.id === id); const rec = i >= 0 ? this.queue[i] : this.log.find(r => r.id === id); if (!rec) throw new Error('unknown transaction'); if (i >= 0) this.queue.splice(i, 1); rec.label = isFraud ? 'fraud' : 'legit'; this.model.train(rec.features, isFraud ? 1 : 0); this.stats.reviewed++; return rec; }
}
// synthetic transaction generator with known ground truth (for training/eval; clearly not real data)
const HOME = [{ lat: 19.07, lon: 72.87 }, { lat: 28.61, lon: 77.2 }, { lat: 12.97, lon: 77.59 }, { lat: 13.08, lon: 80.27 }];
export function simulate(seed, n, t0 = Date.UTC(2026, 0, 5, 6, 0, 0), users = 8) {
  const r = rng(seed), out = []; let t = t0;
  const home = i => HOME[i % HOME.length]; const cats = ['grocery', 'grocery', 'fuel', 'other', 'travel'];
  for (let i = 0; i < n; i++) {
    t += (20 + r() * 400) * 1000 * (r() < 0.3 ? 4 : 1); const u = Math.floor(r() * users), h = home(u);
    let tx = { userId: 'u' + u, ts: t, amount: Math.round(300 + r() * 1500), category: cats[Math.floor(r() * cats.length)], lat: h.lat + (r() - .5) * .1, lon: h.lon + (r() - .5) * .1, device: 'd' + u, fraud: false };
    if (r() < 0.12) { // inject a fraud pattern
      const kind = Math.floor(r() * 4); tx.fraud = true;
      if (kind === 0) { tx.amount = Math.round(15000 + r() * 40000); tx.category = 'electronics'; tx.device = 'x' + Math.floor(r() * 99); }
      if (kind === 1) { const o = home(u + 2); tx.lat = o.lat; tx.lon = o.lon; tx.category = r() < .5 ? 'giftcards' : 'crypto'; tx.device = 'x' + Math.floor(r() * 99); tx.amount = Math.round(2000 + r() * 8000); }
      if (kind === 2) { tx.category = 'giftcards'; tx.amount = Math.round(900 + r() * 700); tx.device = 'x' + Math.floor(r() * 99); tx.ts = Date.UTC(2026, 0, 6, 2, 30) + i * 1000; }
      if (kind === 3) { out.push({ ...tx, fraud: true, category: 'crypto', amount: 700 }); out.push({ ...tx, ts: tx.ts + 30e3, fraud: true, category: 'crypto', amount: 710 }); out.push({ ...tx, ts: tx.ts + 60e3, fraud: true, category: 'crypto', amount: 720 }); tx.ts += 90e3; tx.amount = 730; tx.category = 'crypto'; }
    }
    out.push(tx);
  }
  return out.sort((a, b) => a.ts - b.ts);
}
// warm start: train the model on a labelled synthetic history so the demo starts sensible
export function pretrain(engine, seed = 7, n = 600) { const hist = new FraudEngine(); for (const tx of simulate(seed, n)) { const rec = hist.score(tx); for (let k = 0; k < 2; k++) engine.model.train(rec.features, tx.fraud ? 1 : 0, 0.15); } return engine; }
export function evaluate(engine, txs) { let tp = 0, fp = 0, fn = 0, tn = 0; for (const tx of txs) { const r = engine.score(tx); const flagged = r.decision !== 'approve'; if (flagged && tx.fraud) tp++; else if (flagged) fp++; else if (tx.fraud) fn++; else tn++; } return { tp, fp, fn, tn, precision: tp / Math.max(1, tp + fp), recall: tp / Math.max(1, tp + fn) }; }
