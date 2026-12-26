// Two virtual portfolios, run every hour by GitHub Actions. They never place a real order.
//   long:  BTC and ETH, held while the 20 day average is above the 50 day average.
//   short: up to 5 weak coins that the bot picks itself, only while BTC is in a downtrend.
// Trends come from closed daily candles; stops are checked against the current price.
const fs = require('fs');
const DAY = 86400;

const RULES = {
  cash: 1000, fee: 0.006,
  borrow: 0.0003,        // assumed daily cost of a short
  longCoins: ['BTC', 'ETH'], fast: 20, slow: 50,
  regime: 100,           // shorts only while BTC is under this daily average
  slots: 5,
  momentum: 30,          // days of fall used to rank the weakest coins
  maxFall: 0.60,         // a coin that already fell this much can bounce violently
  stop: 0.15,            // close a short 15% above the entry
  cooldownDays: 7,
  minVolume: 100000,     // euros traded in 24 hours
};
const STABLE = ['USDT', 'USDC', 'DAI', 'PYUSD', 'USDS', 'RLUSD', 'USDG', 'USD1', 'USDE', 'EURC'];

const average = (a, n) => a.slice(-n).reduce((s, v) => s + v, 0) / n;
const percent = v => `${v >= 0 ? '+' : ''}${(v * 100).toFixed(0)}%`;

// What the daily closes of one coin say. `closes` is oldest first.
function read(closes) {
  if (closes.length <= RULES.slow) return null;
  const last = closes[closes.length - 1], fast = average(closes, RULES.fast), slow = average(closes, RULES.slow);
  return {
    last, fast, slow,
    change: last / closes[closes.length - 1 - RULES.momentum] - 1,
    bearRegime: closes.length >= RULES.regime ? last < average(closes, RULES.regime) : null,
  };
}

const value = (p, price, now) => p.side === 'long' ? p.units * price
  : Math.max(0, p.paid * (1 - RULES.fee) * (2 - price / p.entry) - p.paid * RULES.borrow * (now - p.since) / DAY);
const proceeds = (p, price, now) => Math.max(0, value(p, price, now) - (p.side === 'long' ? p.units * price : p.paid * (1 - RULES.fee) * price / p.entry) * RULES.fee);

function empty(now) { return { cash: RULES.cash, started: now, positions: [], trades: [], value: RULES.cash }; }

function close(book, p, price, now, why) {
  const got = proceeds(p, price, now);
  book.cash += got;
  book.trades.push({ t: now, coin: p.coin, side: p.side === 'long' ? 'Πώληση' : 'Κλείσιμο short', price, pnl: got - p.paid, why, stopped: why.startsWith('stop') });
}

function open(book, coin, side, paid, price, now, why) {
  book.cash -= paid;
  book.positions.push({ coin, side, paid, entry: price, price, units: paid * (1 - RULES.fee) / price, since: now, why });
  book.trades.push({ t: now, coin, side: side === 'long' ? 'Αγορά' : 'Άνοιγμα short', price, why });
}

function total(book, now) {
  book.value = book.cash + book.positions.reduce((s, p) => s + value(p, p.price, now), 0);
  book.trades = book.trades.slice(-100);
}

// `prices`: coin -> {price, euros}. `daily`: coin -> closed daily closes. `now` in seconds.
function step(state, prices, daily, now) {
  const s = state || { long: empty(now), short: empty(now) };
  const info = Object.fromEntries(Object.entries(daily).map(([c, k]) => [c, read(k)]));
  for (const book of [s.long, s.short]) for (const p of book.positions) if (prices[p.coin]) p.price = prices[p.coin].price;

  // Long portfolio
  s.long.positions = s.long.positions.filter(p => {
    const i = info[p.coin];
    if (!i || i.fast > i.slow) return true;
    close(s.long, p, p.price, now, 'ο μέσος 20 ημερών πέρασε κάτω από τον 50');
    return false;
  });
  for (const coin of RULES.longCoins) {
    const i = info[coin], held = s.long.positions.map(p => p.coin);
    if (!i || !prices[coin] || held.includes(coin) || i.fast <= i.slow) continue;
    open(s.long, coin, 'long', s.long.cash / (RULES.longCoins.length - held.length), prices[coin].price, now, 'ανοδική τάση: μέσος 20 ημερών πάνω από τον 50');
  }

  // Short portfolio
  const bear = info.BTC?.bearRegime;
  s.short.positions = s.short.positions.filter(p => {
    const i = info[p.coin];
    const why = p.price >= p.entry * (1 + RULES.stop) ? 'stop-loss 15%'
      : bear === false ? 'το Bitcoin γύρισε σε ανοδική αγορά'
      : i && i.last > i.fast ? 'η τιμή ξαναπέρασε πάνω από τον μέσο 20 ημερών' : null;
    if (!why) return true;
    close(s.short, p, p.price, now, why);
    return false;
  });
  const candidates = Object.entries(info).filter(([coin, i]) => i && prices[coin] && prices[coin].euros >= RULES.minVolume
    && i.fast < i.slow && i.last < i.fast && prices[coin].price < i.fast && i.change < 0 && i.change > -RULES.maxFall)
    .sort((a, b) => a[1].change - b[1].change);
  s.candidates = candidates.slice(0, 8).map(([coin, i]) => ({ coin, change: i.change }));
  s.bear = bear ?? null;
  if (bear) {
    const busy = new Set([
      ...s.short.positions.map(p => p.coin),
      // No new short right after closing one in the same coin.
      ...s.short.trades.filter(t => t.pnl !== undefined && now - t.t < (t.stopped ? RULES.cooldownDays : 1) * DAY).map(t => t.coin),
    ]);
    for (const [coin, i] of candidates) {
      if (s.short.positions.length >= RULES.slots) break;
      const paid = s.short.cash / (RULES.slots - s.short.positions.length);
      if (paid < 10) break;
      if (busy.has(coin)) continue;
      open(s.short, coin, 'short', paid, prices[coin].price, now, `από τα πιο αδύναμα: ${percent(i.change)} σε 30 ημέρες, κάτω από τους μέσους 20 και 50`);
    }
  }
  total(s.long, now);
  total(s.short, now);
  s.updated = now;
  return s;
}

async function getJson(url) {
  const r = await fetch(url, { headers: { 'User-Agent': 'paper-trading-bot' } });
  if (!r.ok) throw new Error(`Coinbase: HTTP ${r.status}`);
  return r.json();
}

async function main(file) {
  // A damaged state file must fail the run, not restart the portfolios.
  const old = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
  const stats = await getJson('https://api.exchange.coinbase.com/products/stats');
  const prices = {};
  for (const [pair, v] of Object.entries(stats)) {
    const [coin, quote] = pair.split('-'), price = Number(v.stats_24hour?.last);
    if (quote === 'EUR' && !STABLE.includes(coin) && price > 0) prices[coin] = { price, euros: price * Number(v.stats_24hour.volume) };
  }
  const coins = new Set([...RULES.longCoins,
    ...Object.entries(prices).sort((a, b) => b[1].euros - a[1].euros).filter(([, v]) => v.euros >= RULES.minVolume).slice(0, 40).map(([c]) => c),
    ...(old?.short.positions || []).map(p => p.coin)]);
  const daily = {}, now = Math.floor(Date.now() / 1000);
  for (const coin of coins) {
    try {
      const rows = (await getJson(`https://api.exchange.coinbase.com/products/${coin}-EUR/candles?granularity=86400`))
        .filter(r => r[0] + DAY <= now).sort((a, b) => a[0] - b[0]);
      // A market without yesterday's candle is stale and gives no signal.
      if (rows.length && now - rows[rows.length - 1][0] < 3 * DAY) daily[coin] = rows.map(r => r[4]);
    } catch (e) { console.error(coin, e.message); }
    await new Promise(done => setTimeout(done, 200));
  }
  // Without BTC and ETH the decisions would be wrong, so fail instead.
  for (const coin of RULES.longCoins) if (!daily[coin] || !prices[coin]) throw new Error(`no data for ${coin}`);
  const state = step(old, prices, daily, now);
  fs.writeFileSync(file, JSON.stringify(state, null, 1));
  for (const k of ['long', 'short']) console.log(k, state[k].value.toFixed(2), state[k].positions.map(p => p.coin).join(', ') || 'cash');
}

if (require.main === module) main(process.argv[2]).catch(e => { console.error(e); process.exit(1); });
module.exports = { RULES, step };
