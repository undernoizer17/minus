// Run after the portfolios are saved: opens one issue listing what was just bought or sold,
// so GitHub notifies the owner. Set TEST=true to send a sample.
const fs = require('fs');

const money = v => `${Number(v).toLocaleString('el-GR', { maximumSignificantDigits: 6 })} €`;
const NAMES = { long: 'Long BTC+ETH', short: 'Short' };

function lines(state) {
  return Object.entries(NAMES).flatMap(([key, name]) => state[key].trades
    .filter(t => t.t === state.updated)
    .map(t => `- **${name}: ${t.side} ${t.coin}** στα ${money(t.price)}`
      + (t.pnl === undefined ? '' : `, ${t.pnl >= 0 ? 'κέρδος' : 'ζημία'} ${money(t.pnl)}`)
      + (t.why ? `\n  Γιατί: ${t.why}` : '')));
}

async function main(file) {
  const state = JSON.parse(fs.readFileSync(file, 'utf8'));
  const list = [...lines(state), ...(state.helpers?.alerts || []).map(a => `- ⚠️ **Προειδοποίηση:** ${a}`)];
  if (process.env.TEST === 'true') list.push('- Δοκιμαστική ειδοποίηση πράξεων: όλα δουλεύουν.');
  if (!list.length) return console.log('nothing new');
  const r = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/issues`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, 'User-Agent': 'paper-trading-bot' },
    body: JSON.stringify({
      title: `${lines(state).length ? 'Πράξεις' : 'Προειδοποίηση'} bot ${new Date(state.updated * 1000).toLocaleString('el-GR', { timeZone: 'Europe/Athens', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' })}`,
      body: `@${process.env.GITHUB_REPOSITORY_OWNER}\n\n${list.join('\n')}\n\nΑξία πορτοφολιών: long ${money(state.long.value)}, short ${money(state.short.value)}. Μόνο εικονικά χρήματα.`,
    }),
  });
  if (!r.ok) throw new Error(`GitHub: HTTP ${r.status}`);
}

if (require.main === module) main(process.argv[2]).catch(e => { console.error(e); process.exit(1); });
module.exports = { lines, main };
