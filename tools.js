// Chart tools for the candle box. A candle is {t, o, h, l, c, v}, oldest first.
(function (root) {
  const sma = (v, n) => v.map((_, i) => (i < n - 1 ? null : v.slice(i - n + 1, i + 1).reduce((a, b) => a + b, 0) / n));
  const ema = (v, n) => { let e = v[0]; return v.map(x => (e += (x - e) * 2 / (n + 1))); };

  function bollinger(v, n = 20, k = 2) {
    const mid = sma(v, n);
    const dev = mid.map((m, i) => m === null ? null : Math.sqrt(v.slice(i - n + 1, i + 1).reduce((a, x) => a + (x - m) ** 2, 0) / n));
    return { mid, up: mid.map((m, i) => m === null ? null : m + k * dev[i]), low: mid.map((m, i) => m === null ? null : m - k * dev[i]) };
  }

  function rsi(v, n = 14) {
    let up = 0, down = 0;
    return v.map((x, i) => {
      if (!i) return null;
      const d = x - v[i - 1], k = Math.min(i, n);
      up += (Math.max(d, 0) - up) / k;
      down += (Math.max(-d, 0) - down) / k;
      return i < n ? null : down === 0 ? 100 : 100 - 100 / (1 + up / down);
    });
  }

  function macd(v) {
    const fast = ema(v, 12), slow = ema(v, 26), line = fast.map((x, i) => x - slow[i]), signal = ema(line, 9);
    return { line, signal, hist: line.map((x, i) => x - signal[i]) };
  }

  // The swing that spans the shown candles: from its low to its high, or the other way round.
  function retracement(list) {
    let hi = 0, lo = 0;
    list.forEach((k, i) => { if (k.h > list[hi].h) hi = i; if (k.l < list[lo].l) lo = i; });
    const rising = lo < hi, top = list[hi].h, bottom = list[lo].l;
    return { rising, levels: [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1].map(r => ({ r, price: rising ? top - r * (top - bottom) : bottom + r * (top - bottom) })) };
  }

  // Turning points: a move counts once price comes back by `min` (a fraction) from the extreme.
  function swings(list, min) {
    const out = [];
    let dir = 0, hi = 0, lo = 0;
    list.forEach((k, i) => {
      if (k.h > list[hi].h) hi = i;
      if (k.l < list[lo].l) lo = i;
      if (dir >= 0 && i > hi && k.l < list[hi].h * (1 - min)) {
        out.push({ i: hi, price: list[hi].h, high: true });
        dir = -1; lo = i;
      } else if (dir <= 0 && i > lo && k.h > list[lo].l * (1 + min)) {
        out.push({ i: lo, price: list[lo].l, high: false });
        dir = 1; hi = i;
      }
    });
    // The swing still being formed.
    if (dir) { const i = dir > 0 ? hi : lo; out.push({ i, price: dir > 0 ? list[i].h : list[i].l, high: dir > 0, open: true }); }
    return out;
  }

  // Targets from the last three turning points A, B, C: the move A→B repeated from C.
  function extension(points) {
    if (points.length < 3) return null;
    const [a, b, c] = points.slice(-3);
    return [0.618, 1, 1.618, 2.618].map(r => ({ r, price: c.price + r * (b.price - a.price) })).filter(l => l.price > 0);
  }

  // Elliott's three rules for a five wave move, on the latest six turning points that pass them.
  function elliott(points) {
    for (let end = points.length; end >= 6 && end >= points.length - 2; end--) {
      const p = points.slice(end - 6, end), up = p[1].price > p[0].price ? 1 : -1, x = p.map(q => q.price * up);
      const w1 = x[1] - x[0], w3 = x[3] - x[2], w5 = x[5] - x[4];
      const ok = w1 > 0 && w3 > 0 && w5 > 0
        && x[2] > x[0]                      // wave 2 does not undo wave 1
        && x[3] > x[1]
        && !(w3 < w1 && w3 < w5)            // wave 3 is not the shortest
        && x[4] > x[1];                     // wave 4 stays out of wave 1
      if (ok) return { up: up > 0, points: p };
    }
    return null;
  }

  // Classic pivot points from the previous full day (or week, for daily candles).
  function pivots(list, size) {
    const week = size >= 86400, key = t => week ? Math.floor((t / 86400 + 3) / 7) : Math.floor(t / 86400);
    const last = key(list[list.length - 1].t), before = list.filter(k => key(k.t) < last);
    if (!before.length) return null;
    const period = before.filter(k => key(k.t) === key(before[before.length - 1].t));
    const h = Math.max(...period.map(k => k.h)), l = Math.min(...period.map(k => k.l)), c = period[period.length - 1].c, p = (h + l + c) / 3;
    return { week, levels: [['R2', p + (h - l)], ['R1', 2 * p - l], ['P', p], ['S1', 2 * p - h], ['S2', p - (h - l)]].map(([name, price]) => ({ name, price })) };
  }

  // How much was traded at each price. A candle's volume is spread over its range.
  function volumeProfile(list, count = 24) {
    const min = Math.min(...list.map(k => k.l)), max = Math.max(...list.map(k => k.h)), step = (max - min) / count || 1;
    const bins = Array.from({ length: count }, (_, i) => ({ low: min + i * step, high: min + (i + 1) * step, volume: 0 }));
    for (const k of list) {
      const range = k.h - k.l;
      for (const b of bins) {
        const share = range > 0 ? Math.max(0, Math.min(k.h, b.high) - Math.max(k.l, b.low)) / range
          : (k.c >= b.low && (k.c < b.high || b === bins[count - 1]) ? 1 : 0);
        b.volume += k.v * share;
      }
    }
    return bins;
  }

  const api = { sma, ema, bollinger, rsi, macd, retracement, swings, extension, elliott, pivots, volumeProfile };
  if (typeof module !== 'undefined') module.exports = api; else root.TOOLS = api;
})(this);
