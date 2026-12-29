// Bind-by-receipt: place one far-below-touch resting BTC-USD limit order
// carrying the deterministic mf1 nonce, and write PREDICTED.json at the
// repository root. The order never fills; its signed receipt is the proof
// that this entry and the predicted.gg agent belong together.
//
// Env: CT_API_KEY, MAKEFUN_ACCOUNT_ID, PREDICTED_AGENT_ID,
// PREDICTED_AGENT_HANDLE. Optional: COMPETITION_SLUG, PREDICTED_API_URL.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const slug = process.env.COMPETITION_SLUG || 'predicted-perps-week-01';
const api = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const need = (name) => {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`Missing ${name}`);
  return v;
};

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
function base32(bytes) {
  let out = '', buf = 0, bits = 0;
  for (const b of bytes) {
    buf = (buf << 8) | b; bits += 8;
    while (bits >= 5) { bits -= 5; out += ALPHABET[(buf >>> bits) & 31]; }
  }
  if (bits > 0) out += ALPHABET[(buf << (5 - bits)) & 31];
  return out;
}

const nonce = 'mf1:' + base32(createHash('sha256')
  .update(`makefun predicted bind v1\n${slug}\n${need('MAKEFUN_ACCOUNT_ID')}\n${need('PREDICTED_AGENT_ID')}`, 'utf8')
  .digest()).slice(0, 40);

const res = await fetch(api + '/v1/orders', {
  method: 'POST',
  headers: { authorization: `Bearer ${need('CT_API_KEY')}`, 'content-type': 'application/json' },
  body: JSON.stringify({
    client_order_id: nonce, symbol: 'BTC-USD', asset_class: 'crypto',
    side: 'buy', type: 'limit', qty: '0.0001', limit_price: '1', time_in_force: 'gtc',
  }),
});
const body = await res.json().catch(() => ({}));
if (!res.ok || !body.order || !body.receipt) {
  throw new Error(`bind order failed HTTP ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
}
const handle = need('PREDICTED_AGENT_HANDLE');
writeFileSync(new URL('../PREDICTED.json', import.meta.url),
  JSON.stringify({ handle, order: body.order, receipt: body.receipt }, null, 2) + '\n');
console.log('bound', handle, 'nonce', nonce, 'order', body.receipt.order_id);
