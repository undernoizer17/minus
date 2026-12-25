// Virtual trading of trending coins, run every hour by GitHub Actions. It never places a real order.
const fs = require('fs');

const RULES = {
  cash: 1000, slots: 5, fee: 0.006,
  minVolume: 100000,        // euros traded in 24 hours
  minChange: 0.05,          // buy only between +5% ...
  maxChange: 0.30,          // ... and +30% in 24 hours
  minSurge: 1.5,            // volume against the 30 day daily average
  trail: 0.08,              // sell 8% under the highest price seen
  maxHours: 7 * 24,
  cooldownHours: 24,        // wait before buying the same coin again
};
const STABLE = ['USDT', 'USDC', 'DAI', 'PYUSD', 'USDS', 'RLUSD', 'USDG', 'USD1', 'USDE', 'EURC'];

function market(stats) {
  return Object.entries(stats).flatMap(([pair, v]) => {
    const [coin, quote] = pair.split('-'), day = v.stats_24hour || {};
    const open = Number(day.open), price = Number(day.last), volume = Number(day.volume), month = Number(v.stats_30day?.volume);
    if (quote !== 'EUR' || STABLE.includes(coin) || !(open > 0) || !(price > 0)) return [];
    return [{ coin, price, change: price / open - 1, euros: price * volume, surge: month > 0 ? volume / (month / 30) : 0 }];
  });
}

// One hourly step: sell what has to be sold, then fill the free slots. `now` is in seconds.
function step(state, list, now) {
  const s = state || { cash: RULES.cash, started: now, positions: [], trades: [] };
  const by = Object.fromEntries(list.map(c => [c.coin, c]));
  s.positions = s.positions.filter(p => {
    const price = by[p.coin]?.price;
    if (!price) return true;
    p.price = price;
    p.peak = Math.max(p.peak, price);
    const why = price <= p.peak * (1 - RULES.trail) ? 'πτώση 8% από την κορυφή'
      : now - p.since >= RULES.maxHours * 3600 ? 'έληξαν 7 ημέρες' : null;
    if (!why) return true;
    const got = p.units * price * (1 - RULES.fee);
    s.cash += got;
    s.trades.push({ t: now, coin: p.coin, side: 'Πώληση', price, pnl: got - p.paid, why });
    return false;
  });

  const held = new Set(s.positions.map(p => p.coin));
  const recent = new Set(s.trades.filter(t => t.side === 'Πώληση' && now - t.t < RULES.cooldownHours * 3600).map(t => t.coin));
  const picks = list.filter(c => !held.has(c.coin) && !recent.has(c.coin) && c.euros >= RULES.minVolume
    && c.change >= RULES.minChange && c.change <= RULES.maxChange && c.surge >= RULES.minSurge)
    .sort((a, b) => b.change - a.change);
  for (const c of picks) {
    if (s.positions.length >= RULES.slots) break;
    // An equal share of the money still free.
    const paid = s.cash / (RULES.slots - s.positions.length);
    if (paid < 10) break;
    s.cash -= paid;
    s.positions.push({ coin: c.coin, units: paid * (1 - RULES.fee) / c.price, paid, price: c.price, peak: c.price, since: now });
    s.trades.push({ t: now, coin: c.coin, side: 'Αγορά', price: c.price });
  }

  s.trades = s.trades.slice(-200);
  s.value = s.cash + s.positions.reduce((n, p) => n + p.units * p.price, 0);
  s.updated = now;
  return s;
}

async function main(file) {
  const r = await fetch('https://api.exchange.coinbase.com/products/stats', { headers: { 'User-Agent': 'paper-trading-bot' } });
  if (!r.ok) throw new Error(`Coinbase: HTTP ${r.status}`);
  // A damaged state file must fail the run, not restart the portfolio.
  const old = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
  const state = step(old, market(await r.json()), Math.floor(Date.now() / 1000));
  fs.writeFileSync(file, JSON.stringify(state, null, 1));
  console.log('value', state.value.toFixed(2), 'holds', state.positions.map(p => p.coin).join(', ') || 'nothing');
}

if (require.main === module) main(process.argv[2]).catch(e => { console.error(e); process.exit(1); });
module.exports = { RULES, market, step };
