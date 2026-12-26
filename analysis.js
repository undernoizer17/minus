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

  // Wilder smoothing, as used by ATR and ADX.
  function smooth(values, n) {
    let a = values[0];
    return values.map((v, i) => (a += (v - a) / Math.min(i + 1, n)));
  }

  // ATR: how far the price usually moves in one candle. ADX: how strong the trend is (20+ is a trend).
  function atrAdx(list, n = 14) {
    const tr = [], plus = [], minus = [];
    for (let i = 1; i < list.length; i++) {
      const k = list[i], p = list[i - 1], up = k.h - p.h, down = p.l - k.l;
      tr.push(Math.max(k.h - k.l, Math.abs(k.h - p.c), Math.abs(k.l - p.c)));
      plus.push(up > down && up > 0 ? up : 0);
      minus.push(down > up && down > 0 ? down : 0);
    }
    const a = smooth(tr, n), P = smooth(plus, n), M = smooth(minus, n);
    const dx = a.map((v, i) => (P[i] + M[i] ? 100 * Math.abs(P[i] - M[i]) / (P[i] + M[i]) : 0));
    return { atr: a[a.length - 1], adx: smooth(dx, n)[dx.length - 1] };
  }

  // Joins candles into ones `factor` times longer, for the bigger picture.
  function join(list, factor) {
    if (list.length < 2) return list;
    let size = Infinity;
    for (let i = 1; i < list.length; i++) size = Math.min(size, list[i].t - list[i - 1].t);
    const out = [];
    for (const k of list) {
      const t = Math.floor(k.t / (size * factor)) * size * factor, last = out[out.length - 1];
      if (!last || last.t !== t) out.push({ ...k, t });
      else { last.h = Math.max(last.h, k.h); last.l = Math.min(last.l, k.l); last.c = k.c; last.v += k.v; }
    }
    return out;
  }

  function analyze(list) {
    if (list.length < 100) return null;
    const closes = list.map(k => k.c), fast = ema(closes, 9), slow = ema(closes, 21);
    const last = list[list.length - 1], f = fast[fast.length - 1], s = slow[slow.length - 1], r = rsi(closes);
    const slower = ema(closes, 26), macd = ema(closes, 12).map((v, i) => v - slower[i]), line = ema(macd, 9);
    const hist = macd[macd.length - 1] - line[line.length - 1];
    const { atr, adx } = atrAdx(list);
    const big = join(list, 4).map(k => k.c), bigUp = ema(big, 9).pop() > ema(big, 21).pop();
    const down = f < s;
    // Every check has to agree with the direction.
    const checks = [
      { name: 'Τάση EMA 9/21', up: !down },
      { name: 'Τιμή ως προς EMA 21', up: last.c > s },
      { name: 'MACD', up: hist > 0 },
      { name: 'Μεγαλύτερο διάστημα (×4)', up: bigUp },
    ];
    let signal = 'wait';
    // Not after the move is already stretched (RSI), and only when there is a trend (ADX).
    if (adx >= 20 && checks.every(c => !c.up) && r >= 32 && r <= 60) signal = 'short';
    else if (adx >= 20 && checks.every(c => c.up) && r >= 45 && r <= 70) signal = 'long';
    return { signal, down, checks, rsi: r, adx, atr: atr / last.c, fast, slow, last };
  }

  const api = { candles, ema, rsi, join, analyze };
  if (typeof module !== 'undefined') module.exports = api; else root.TA = api;
})(this);
