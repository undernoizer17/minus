// Run once a day by GitHub Actions. Opens an issue (GitHub then notifies the owner)
// when the 20/50 day trend changed at the last daily close. It never trades.
// The owner picks coins on the web page, which opens an issue titled "Νομίσματα: BTC, ETH".
// The newest such issue by the owner wins. Issues by anyone else are ignored.
const PREFIX = 'Νομίσματα:';
const DEFAULT = ['BTC', 'ETH', 'SOL'];

function parse(title) {
  return title.slice(PREFIX.length).split(',').map(x => x.trim()).filter(x => /^[A-Z0-9]{1,10}$/.test(x));
}

async function github(path, method = 'GET', body) {
  const r = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}${path}`, {
    method,
    headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, 'User-Agent': 'paper-trading-bot' },
    body: body && JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`GitHub ${path}: HTTP ${r.status}`);
  return r.json();
}

async function chosen() {
  const list = await github(`/issues?creator=${process.env.GITHUB_REPOSITORY_OWNER}&state=all&sort=created&direction=desc&per_page=100`);
  const issue = list.find(i => i.title.startsWith(PREFIX));
  return issue ? parse(issue.title) : DEFAULT;
}

const SHORT = 20, LONG = 50;

const sma = (p, end, n) => p.slice(end - n, end).reduce((a, b) => a + b, 0) / n;

function signal(prices) {
  const up = end => sma(prices, end, SHORT) > sma(prices, end, LONG);
  const now = up(prices.length);
  return now === up(prices.length - 1) ? null : now ? 'Αγορά' : 'Πώληση';
}

async function main() {
  // Run for a newly opened choice: confirm it and close the issue.
  const saved = process.env.SAVED_ISSUE;
  if (saved) {
    const coins = parse(process.env.SAVED_TITLE);
    await github(`/issues/${saved}/comments`, 'POST', { body: `Αποθηκεύτηκε. Ειδοποιήσεις για: ${coins.join(', ') || 'κανένα νόμισμα'}.` });
    await github(`/issues/${saved}`, 'PATCH', { state: 'closed' });
    return;
  }
  const today = Math.floor(Date.now() / 86400000) * 86400;
  const lines = [], failed = [];
  for (const coin of await chosen()) {
    try {
      const r = await fetch(`https://api.exchange.coinbase.com/products/${coin}-EUR/candles?granularity=86400`,
        { headers: { 'User-Agent': 'paper-trading-bot' } });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const prices = (await r.json()).filter(c => c[0] < today).sort((a, b) => a[0] - b[0]).map(c => c[4]);
      const s = prices.length > LONG ? signal(prices) : null;
      console.log(coin, s || 'no change');
      if (s) lines.push(`- **${coin}**: σήμα «${s}» στα ${prices[prices.length - 1]} €`);
    } catch (e) {
      console.error(coin, e.message);
      failed.push(coin);
    }
  }
  if (process.env.TEST === 'true') lines.push('- Δοκιμαστική ειδοποίηση: όλα δουλεύουν.');
  if (lines.length) {
    await github('/issues', 'POST', {
      title: `Σήμα bot ${new Date().toISOString().slice(0, 10)}`,
      body: `@${process.env.GITHUB_REPOSITORY_OWNER}\n\n${lines.join('\n')}\n\nΜόνο εικονικά χρήματα.`,
    });
  }
  // The other coins were still checked; fail the run so GitHub reports it.
  if (failed.length) throw new Error(`no prices for ${failed.join(', ')}`);
}

if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });
module.exports = { signal, parse, main };
