// Helpers that watch and report. None of them opens or closes a position.
const RUG_MOVE = 0.10;       // a day's move against an open position that is worth a warning
const JUMP = 0.15;           // a daily jump that marks a coin as jumpy
const THIN = 300000;         // euros per day under which a market is thin
const SPIKE = 3;             // today's volume against the 30 day average

const books = state => [state.long, state.short];

// `prices`: coin -> {pair, euros}; `stats`: Coinbase 24 hour and 30 day numbers; `daily`: closes per coin.
function help(state, prices, stats, daily, now) {
  const old = state.helpers || {};
  // Journal: every closed position is counted once. The first run counts what is already on file.
  const journal = old.journal || { wins: 0, losses: 0, result: 0 };
  for (const book of books(state)) for (const t of book.trades) {
    if (t.pnl === undefined || (old.journal && t.t !== now)) continue;
    journal[t.pnl >= 0 ? 'wins' : 'losses']++;
    journal.result += t.pnl;
  }

  const warned = Object.fromEntries(Object.entries(old.warned || {}).filter(([, t]) => now - t < 86400));
  const alerts = [], risk = [];
  for (const book of books(state)) for (const p of book.positions) {
    const pair = p.pair || `${p.coin}-EUR`, day = stats[pair]?.stats_24hour;
    const move = Number(day?.open) > 0 ? day.last / day.open - 1 : 0;
    // A rise hurts a short, a fall hurts a long.
    if ((p.side === 'short' ? move : -move) >= RUG_MOVE && !warned[pair]) {
      warned[pair] = now;
      alerts.push(`${p.coin} ${move > 0 ? 'ανέβηκε' : 'έπεσε'} ${Math.abs(move * 100).toFixed(0)}% σε 24 ώρες, κόντρα στην ${p.side === 'short' ? 'θέση short' : 'αγορά'}`);
    }
    const flags = [];
    const closes = (daily[p.coin] || []).slice(-8), jump = Math.max(0, ...closes.slice(1).map((v, i) => v / closes[i] - 1));
    if (jump > JUMP) flags.push(`απότομο άλμα ${(jump * 100).toFixed(0)}% μέσα στην εβδομάδα`);
    if (prices[p.coin] && prices[p.coin].euros < THIN) flags.push('μικρός τζίρος');
    if (flags.length) risk.push({ coin: p.coin, flags });
  }

  const volume = Object.entries(prices).flatMap(([coin, m]) => {
    const s = stats[m.pair], month = Number(s?.stats_30day?.volume) / 30;
    const times = month > 0 ? Number(s.stats_24hour.volume) / month : 0;
    const change = Number(s?.stats_24hour?.open) > 0 ? s.stats_24hour.last / s.stats_24hour.open - 1 : null;
    return times >= SPIKE && m.euros >= 100000 ? [{ coin, pair: m.pair, times, change }] : [];
  }).sort((a, b) => b.times - a.times).slice(0, 6);

  // Scout: coins that appeared on Coinbase since the helpers started watching.
  const known = new Set(old.known || Object.keys(prices));
  const fresh = (old.fresh || []).filter(f => now - f.t < 7 * 86400);
  for (const [coin, m] of Object.entries(prices)) if (!known.has(coin)) { known.add(coin); fresh.push({ coin, pair: m.pair, t: now }); }

  return { journal, warned, alerts, risk, volume, fresh, known: [...known] };
}

module.exports = { help };
