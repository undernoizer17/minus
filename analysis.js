// Hourly candle analysis, used by the web page and by the hourly bot.
// A candle is {t, o, h, l, c, v}, oldest first.
(function (root) {
  // Coinbase rows are [time, low, high, open, close, volume], newest first.
  // The running candle is dropped: it can still change. `size` is its length in seconds.
  function candles(rows, now, size = 3600) {
    return rows.map(r => ({ t: r[0], l: r[1], h: r[2], o: r[3], c: r[4], v: r[5] }))
      .filter(k => k.t + size <= now).sort((a, b) => a.t - b.t);
  }

  function ema(values, n) {
    let e = values[0];
    return values.map(v => (e += (v - e) * 2 / (n + 1)));
  }

  function rsi(values, n = 14) {
    if (values.length <= n) return null;
    let up = 0, down = 0;
    for (let i = 1; i < values.length; i++) {
      const d = values[i] - values[i - 1], k = i <= n ? i : n;
      up += (Math.max(d, 0) - up) / k;
      down += (Math.max(-d, 0) - down) / k;
    }
    return down === 0 ? 100 : 100 - 100 / (1 + up / down);
  }

  function analyze(list) {
    if (list.length < 30) return null;
    const closes = list.map(k => k.c), fast = ema(closes, 9), slow = ema(closes, 21);
    const last = list[list.length - 1], f = fast[fast.length - 1], s = slow[slow.length - 1], r = rsi(closes);
    const red = last.c < last.o;
    let signal = 'wait';
    // Short: the hourly trend is down and confirmed by the last candle, but not yet oversold.
    if (f < s && last.c < s && red && r >= 30 && r <= 65) signal = 'short';
    else if (f > s && last.c > s && !red && r >= 35 && r <= 70) signal = 'long';
    return { signal, down: f < s, red, rsi: r, fast, slow, last };
  }

  const api = { candles, ema, rsi, analyze };
  if (typeof module !== 'undefined') module.exports = api; else root.TA = api;
})(this);
