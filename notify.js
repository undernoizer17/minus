// Run once a day by GitHub Actions. Opens an issue (GitHub then notifies the owner)
// when the 20/50 day trend changed at the last daily close. It never trades.
const COINS = { 'BTC-EUR': 'Bitcoin', 'ETH-EUR': 'Ethereum', 'SOL-EUR': 'Solana' };
const SHORT = 20, LONG = 50;

const sma = (p, end, n) => p.slice(end - n, end).reduce((a, b) => a + b, 0) / n;

function signal(prices) {
  const up = end => sma(prices, end, SHORT) > sma(prices, end, LONG);
  const now = up(prices.length);
  return now === up(prices.length - 1) ? null : now ? 'Αγορά' : 'Πώληση';
}

async function main() {
  const today = Math.floor(Date.now() / 86400000) * 86400;
  const lines = [];
  for (const [pair, name] of Object.entries(COINS)) {
    const r = await fetch(`https://api.exchange.coinbase.com/products/${pair}/candles?granularity=86400`,
      { headers: { 'User-Agent': 'paper-trading-bot' } });
    if (!r.ok) throw new Error(`${pair}: HTTP ${r.status}`);
    const prices = (await r.json()).filter(c => c[0] < today).sort((a, b) => a[0] - b[0]).map(c => c[4]);
    const s = signal(prices);
    console.log(name, s || 'no change');
    if (s) lines.push(`- **${name}**: σήμα «${s}» στα ${prices[prices.length - 1]} €`);
  }
  if (process.env.TEST === 'true') lines.push('- Δοκιμαστική ειδοποίηση: όλα δουλεύουν.');
  if (!lines.length) return;
  const repo = process.env.GITHUB_REPOSITORY;
  const r = await fetch(`https://api.github.com/repos/${repo}/issues`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, 'User-Agent': 'paper-trading-bot' },
    body: JSON.stringify({
      title: `Σήμα bot ${new Date().toISOString().slice(0, 10)}`,
      body: `@${process.env.GITHUB_REPOSITORY_OWNER}\n\n${lines.join('\n')}\n\nΜόνο εικονικά χρήματα.`,
    }),
  });
  if (!r.ok) throw new Error(`issue: HTTP ${r.status}`);
}

if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });
module.exports = { signal };
