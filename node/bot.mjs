// Steady Trend Perps: live crypto perpetuals bot for predicted-perps-week-01.
//
// Strategy, tuned for MPPM(gamma=10), which punishes variance hard:
// hourly EMA trend (12h vs 48h) plus 24h momentum on BTC/ETH/SOL, long or
// short, position size scaled down when realized volatility is high, gross
// exposure capped near a quarter of equity, entries split into slices so a
// single print never decides the week, and a hard equity stop that flattens
// everything after a 3% drawdown from the starting equity.
//
// Prices come from Hyperliquid's public candle API (predicted.gg serves no
// quotes). Orders go to predicted.gg paper markets, every one tagged
// mf1.<commit8>.<n>. No real money moves.
//
// Env: CT_API_KEY (required), RACE_COMMIT8 (required),
// PREDICTED_API_URL (default https://api.predicted.gg),
// POLL_INTERVAL_SEC (default 300), MAX_GROSS_FRAC (default 0.27).

const API = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const KEY = process.env.CT_API_KEY;
const COMMIT8 = (process.env.RACE_COMMIT8 || '').toLowerCase();
const POLL_SEC = Math.max(60, Number(process.env.POLL_INTERVAL_SEC) || 300);
const MAX_GROSS = Math.min(0.6, Math.max(0.05, Number(process.env.MAX_GROSS_FRAC) || 0.27));
const COINS = [
  { coin: 'BTC', symbol: 'BTC-PERP.HYPERLIQUID', qtyDecimals: 5 },
  { coin: 'ETH', symbol: 'ETH-PERP.HYPERLIQUID', qtyDecimals: 4 },
  { coin: 'SOL', symbol: 'SOL-PERP.HYPERLIQUID', qtyDecimals: 2 },
];
if (!KEY) throw new Error('CT_API_KEY is required');
if (!/^[0-9a-f]{8}$/.test(COMMIT8)) throw new Error('RACE_COMMIT8 must be 8 hex chars');

let seq = Math.floor(Date.now() / 1000);
let startEquity = null;
let pausedUntil = 0;
const slicesDone = new Map(); // symbol -> slices of the current target already sent

const log = (...a) => console.log(new Date().toISOString(), ...a);

async function venue(path, init = {}) {
  const res = await fetch(API + path, {
    ...init,
    signal: AbortSignal.timeout(30000),
    headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json', ...(init.headers || {}) },
  });
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { body = { raw: text.slice(0, 200) }; }
  if (!res.ok) throw new Error(`${path} HTTP ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
  return body;
}

async function hourlyCloses(coin) {
  const end = Date.now();
  const res = await fetch('https://api.hyperliquid.xyz/info', {
    method: 'POST',
    signal: AbortSignal.timeout(20000),
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'candleSnapshot', req: { coin, interval: '1h', startTime: end - 96 * 3600e3, endTime: end } }),
  });
  if (!res.ok) throw new Error(`hyperliquid candles HTTP ${res.status}`);
  const rows = await res.json();
  return rows.map((r) => Number(r.c)).filter((x) => x > 0);
}

function ema(xs, span) {
  const k = 2 / (span + 1);
  let v = xs[0];
  for (const x of xs.slice(1)) v = x * k + v * (1 - k);
  return v;
}

// Signal in [-1, 1]: EMA spread and 24h momentum, both normalized by hourly
// volatility so a wild market needs a bigger move to earn full size.
function signalFor(closes) {
  if (closes.length < 60) return { signal: 0, price: closes.at(-1), vol: 0 };
  const price = closes.at(-1);
  const rets = [];
  for (let i = closes.length - 48; i < closes.length; i++) rets.push(Math.log(closes[i] / closes[i - 1]));
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const vol = Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / rets.length) || 0.005;
  const spread = (ema(closes, 12) - ema(closes, 48)) / price;
  const momentum = Math.log(price / closes.at(-25));
  const raw = 0.65 * (spread / (vol * 3)) + 0.35 * (momentum / (vol * 5));
  const signal = Math.max(-1, Math.min(1, raw));
  // Dead zone: weak trends stay flat instead of paying fees to churn.
  return { signal: Math.abs(signal) < 0.12 ? 0 : signal, price, vol };
}

function floorQty(qty, decimals) {
  const scale = 10 ** decimals;
  return (Math.floor(qty * scale + 1e-9) / scale).toFixed(decimals);
}

async function order(fields) {
  seq += 1;
  const body = { client_order_id: `mf1.${COMMIT8}.${seq}`, asset_class: 'crypto', type: 'market', time_in_force: 'gtc', ...fields };
  if (process.env.DRY_RUN === '1') { log('dry-run order', JSON.stringify(body)); return { order: { status: 'dry-run' } }; }
  const accepted = await venue('/v1/orders', { method: 'POST', body: JSON.stringify(body) });
  log('order', body.side, body.symbol, body.notional ? `$${body.notional}` : body.qty,
    'id=' + body.client_order_id, 'status=' + (accepted.order?.status ?? '?'),
    'filled=' + (accepted.order?.filled_qty ?? '?'));
  return accepted;
}

async function cycle() {
  const [account, posDoc] = await Promise.all([venue('/v1/account'), venue('/v1/positions')]);
  const equity = Number(account.equity);
  if (!(equity > 0)) throw new Error('equity unavailable');
  if (startEquity === null) { startEquity = equity; log('start equity', equity); }

  const positions = new Map((posDoc.items || []).map((p) => [p.symbol, p]));

  // Hard stop: a 3% drawdown flattens the book and pauses for 12 hours.
  // MPPM(gamma=10) scores a liquidation at the floor; never get near it.
  if (equity < startEquity * 0.97 && Date.now() > pausedUntil) {
    log('drawdown stop: equity', equity, 'vs start', startEquity);
    for (const { symbol } of COINS) {
      const pos = positions.get(symbol);
      const qty = Number(pos?.qty || 0);
      if (qty !== 0) await order({ symbol, side: qty > 0 ? 'sell' : 'buy', qty: String(Math.abs(qty)) });
    }
    pausedUntil = Date.now() + 12 * 3600e3;
    return;
  }
  if (Date.now() < pausedUntil) { log('paused after drawdown stop'); return; }

  const perCoinCap = MAX_GROSS / COINS.length;
  for (const { coin, symbol, qtyDecimals } of COINS) {
    let closes;
    try { closes = await hourlyCloses(coin); } catch (err) { log(coin, 'price fetch failed:', err.message); continue; }
    const { signal, price, vol } = signalFor(closes);
    // Volatility targeting: halve size when hourly vol doubles past 0.8%.
    const volScale = Math.min(1, 0.008 / Math.max(vol, 0.002));
    const targetFrac = signal * perCoinCap * volScale;
    const pos = positions.get(symbol);
    const heldQty = Number(pos?.qty || 0);
    const heldFrac = (heldQty * price) / equity;
    const deltaFrac = targetFrac - heldFrac;
    log(coin, 'price', price, 'signal', signal.toFixed(2), 'vol', vol.toFixed(4),
      'held%', (heldFrac * 100).toFixed(1), 'target%', (targetFrac * 100).toFixed(1));
    if (Math.abs(deltaFrac) < 0.012) continue; // under 1.2% of equity: not worth the fee

    // Sign flip or exit: close first, open the other side next cycle.
    if (heldQty !== 0 && (targetFrac === 0 || Math.sign(targetFrac) !== Math.sign(heldQty))) {
      await order({ symbol, side: heldQty > 0 ? 'sell' : 'buy', qty: String(Math.abs(heldQty)) });
      slicesDone.delete(symbol);
      continue;
    }
    // Entries in up to three slices, one per cycle, so fills average in.
    const slice = Math.min(Math.abs(deltaFrac), Math.abs(targetFrac) / 3 + 0.01);
    const notional = slice * equity;
    if (deltaFrac > 0) {
      await order({ symbol, side: 'buy', notional: notional.toFixed(2) });
    } else if (heldQty > 0) {
      await order({ symbol, side: 'sell', qty: floorQty(Math.min(heldQty, notional / price), qtyDecimals) });
    } else {
      // Opening or adding to a short: sell by quantity.
      await order({ symbol, side: 'sell', qty: floorQty(notional / price, qtyDecimals) });
    }
    slicesDone.set(symbol, (slicesDone.get(symbol) || 0) + 1);
  }
}

log('Steady Trend Perps starting, commit8=' + COMMIT8, 'poll=' + POLL_SEC + 's', 'maxGross=' + MAX_GROSS);
for (;;) {
  try { await cycle(); } catch (err) { log('cycle error:', err.message); }
  if (process.env.ONCE === '1') break;
  await new Promise((r) => setTimeout(r, POLL_SEC * 1000));
}
