// Virtual trading of trending coins, run every hour by GitHub Actions. It never places a real order.
const fs = require('fs');
const TA = require('./analysis.js');

const RULES = {
  cash: 1000, slots: 5, fee: 0.006,
  minVolume: 100000,        // euros traded in 24 hours
  minChange: 0.05,          // buy only between +5% ...
  maxChange: 0.30,          // ... and +30% in 24 hours
  minSurge: 1.5,            // volume against the 30 day daily average
  trail: 0.08,              // sell 8% under the highest price seen
  maxHours: 7 * 24,
  cooldownHours: 24,        // wait before trading the same coin again
  maxShorts: 3,             // of the 5 slots
  // Exits follow how much each coin usually moves (ATR), within these limits.
  stopAtr: 2.5, minStop: 0.03, maxStop: 0.10,
  trailAtr: 3.5, minTrail: 0.04, maxTrail: 0.12,
  shortHours: 48,
  borrow: 0.0003,           // assumed daily cost of a short
  hot: 10,                  // the coins with the largest turnover count as "hot"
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

// What closing a position would bring in now, after costs.
function proceeds(p, price, now) {
  if (p.side !== 'short') return p.units * price * (1 - RULES.fee);
  const put = p.paid * (1 - RULES.fee);
  const borrow = p.paid * RULES.borrow * (now - p.since) / 86400;
  return Math.max(0, put * (2 - price / p.entry) - borrow - put * price / p.entry * RULES.fee);
}

// Why a short has to be closed, and at what price. Candles since the entry catch moves between two checks.
function shortExit(p, price, ta, list, now) {
  const stop = p.entry * (1 + (p.stop || 0.05));
  const crossed = (list || []).find(k => k.t >= (p.checked || p.since) - 3600 && k.t >= p.since && k.h >= stop);
  if (crossed) return { why: 'stop-loss', price: Math.max(stop, crossed.o) };
  if (price >= stop) return { why: 'stop-loss', price };
  if (price >= p.low * (1 + (p.trail || 0.05))) return { why: 'ανάκαμψη από το χαμηλό', price };
  if (ta && !ta.down) return { why: 'η ωριαία τάση γύρισε ανοδική', price };
  if (now - p.since >= RULES.shortHours * 3600) return { why: 'έληξαν 48 ώρες', price };
  return null;
}

// A coin whose 24 hour move makes it a candidate to buy, before its candles are checked.
const rising = c => c.change >= RULES.minChange && c.change <= RULES.maxChange && c.surge >= RULES.minSurge;
const within = (v, min, max) => Math.min(max, Math.max(min, v));

// One hourly step: close what has to be closed, then fill the free slots. `now` is in seconds.
// `hourly` holds the candles of the coins that are analysed.
function step(state, list, now, hourly = {}) {
  const s = state || { cash: RULES.cash, started: now, positions: [], trades: [] };
  const by = Object.fromEntries(list.map(c => [c.coin, c]));
  const ta = Object.fromEntries(Object.entries(hourly).map(([coin, k]) => [coin, TA.analyze(k)]));
  s.positions = s.positions.filter(p => {
    const price = by[p.coin]?.price;
    if (!price) return true;
    let exit = null;
    p.price = price;
    if (p.side === 'short') {
      p.low = Math.min(p.low, price);
      exit = shortExit(p, price, ta[p.coin], hourly[p.coin], now);
    } else {
      p.peak = Math.max(p.peak, price);
      const why = p.stop && price <= p.entry * (1 - p.stop) ? 'stop-loss'
        : price <= p.peak * (1 - (p.trail || 0.08)) ? 'πτώση από την κορυφή'
        : now - p.since >= RULES.maxHours * 3600 ? 'έληξαν 7 ημέρες' : null;
      if (why) exit = { why, price };
    }
    p.checked = now;
    if (!exit) return true;
    const got = proceeds(p, exit.price, now);
    s.cash += got;
    s.trades.push({ t: now, coin: p.coin, side: p.side === 'short' ? 'Κλείσιμο short' : 'Πώληση', price: exit.price, pnl: got - p.paid, why: exit.why });
    return false;
  });

  const open = side => {
    const held = new Set(s.positions.map(p => p.coin));
    const recent = new Set(s.trades.filter(t => t.pnl !== undefined && now - t.t < RULES.cooldownHours * 3600).map(t => t.coin));
    const free = list.filter(c => !held.has(c.coin) && !recent.has(c.coin) && c.euros >= RULES.minVolume);
    return side === 'short'
      // The weakest first.
      ? free.filter(c => ta[c.coin]?.signal === 'short').sort((a, b) => a.change - b.change)
      : free.filter(c => rising(c) && ta[c.coin]?.signal === 'long')
        .sort((a, b) => b.change - a.change);
  };
  for (const side of ['short', 'long']) {
    for (const c of open(side)) {
      if (s.positions.length >= RULES.slots) break;
      if (side === 'short' && s.positions.filter(p => p.side === 'short').length >= RULES.maxShorts) break;
      // An equal share of the money still free.
      const paid = s.cash / (RULES.slots - s.positions.length);
      if (paid < 10) break;
      s.cash -= paid;
      const atr = ta[c.coin].atr;
      const stop = within(atr * RULES.stopAtr, RULES.minStop, RULES.maxStop), trail = within(atr * RULES.trailAtr, RULES.minTrail, RULES.maxTrail);
      s.positions.push({ coin: c.coin, side, stop, trail, units: paid * (1 - RULES.fee) / c.price, paid, entry: c.price, price: c.price, peak: c.price, low: c.price, since: now, checked: now });
      s.trades.push({ t: now, coin: c.coin, side: side === 'short' ? 'Άνοιγμα short' : 'Αγορά', price: c.price });
    }
  }

  // What the page shows about the analysed coins.
  s.watch = Object.entries(ta).filter(([coin, a]) => a && by[coin]).map(([coin, a]) => ({
    coin, signal: a.signal, down: a.down, rsi: Math.round(a.rsi), adx: Math.round(a.adx), change: by[coin].change, tags: by[coin].tags || [],
  }));
  s.trades = s.trades.slice(-200);
  // Open positions count at their value before closing costs.
  s.value = s.cash + s.positions.reduce((n, p) => {
    if (p.side !== 'short') return n + p.units * p.price;
    return n + Math.max(0, p.paid * (1 - RULES.fee) * (2 - p.price / p.entry) - p.paid * RULES.borrow * (now - p.since) / 86400);
  }, 0);
  s.updated = now;
  return s;
}

async function getJson(url) {
  const r = await fetch(url, { headers: { 'User-Agent': 'paper-trading-bot' } });
  if (!r.ok) throw new Error(`${new URL(url).host}: HTTP ${r.status}`);
  return r.json();
}

async function main(file) {
  const list = market(await getJson('https://api.exchange.coinbase.com/products/stats'));
  // A damaged state file must fail the run, not restart the portfolio.
  const old = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;

  // "Trending" is CoinGecko's most searched list, "hot" the largest turnover on Coinbase.
  let trending = [];
  try {
    trending = (await getJson('https://api.coingecko.com/api/v3/search/trending')).coins.map(c => c.item.symbol.toUpperCase());
  } catch (e) { console.error('trending list:', e.message); }
  const hot = [...list].sort((a, b) => b.euros - a.euros).slice(0, RULES.hot).map(c => c.coin);
  for (const c of list) c.tags = [hot.includes(c.coin) && 'hot', trending.includes(c.coin) && 'trending'].filter(Boolean);

  const coins = new Set([
    ...list.filter(c => (c.tags.length || rising(c)) && c.euros >= RULES.minVolume).map(c => c.coin),
    ...(old?.positions || []).map(p => p.coin),
  ]);
  const hourly = {};
  for (const coin of coins) {
    try {
      const rows = await getJson(`https://api.exchange.coinbase.com/products/${coin}-EUR/candles?granularity=3600`);
      const k = TA.candles(rows, Date.now() / 1000);
      // A stale market gives no signal.
      if (k.length && Date.now() / 1000 - k[k.length - 1].t < 3 * 3600) hourly[coin] = k;
    } catch (e) { console.error(coin, e.message); }
    await new Promise(done => setTimeout(done, 200));
  }

  const state = step(old, list, Math.floor(Date.now() / 1000), hourly);
  fs.writeFileSync(file, JSON.stringify(state, null, 1));
  console.log('value', state.value.toFixed(2), 'holds', state.positions.map(p => `${p.coin} ${p.side}`).join(', ') || 'nothing',
    '| analysed', state.watch.map(w => `${w.coin}:${w.signal}`).join(' '));
}

if (require.main === module) main(process.argv[2]).catch(e => { console.error(e); process.exit(1); });
module.exports = { RULES, market, step, proceeds, rising };
