// The page with the repository box, and the few lines of script that start a scan, show its progress and
// open the result. The script puts text into the page with textContent only; the result page is server-rendered.

import { html, htmlText } from '../html/escape.ts';
import { STYLE } from '../html/style.ts';
import type { ScanOptions } from '../scan/scan.ts';

export function renderFormPage(options: { token: boolean; defaults: ScanOptions; maxDays: number }): string {
  const { defaults } = options;
  return htmlText(html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>flake-warden scan</title>
${STYLE}
<style>
form { display: grid; grid-template-columns: minmax(0, 1fr) 7rem auto; gap: 10px 14px; align-items: end; margin: 22px 0 0; max-width: 820px; }
label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; color: var(--muted); }
input[type=text], input[type=number] { font: inherit; color: var(--fg); background: var(--bg); border: 1px solid var(--line); border-radius: 6px; padding: 8px 10px; }
.check { flex-direction: row; align-items: center; gap: 6px; grid-column: 1 / -1; }
button { font: inherit; padding: 8px 18px; border-radius: 6px; border: 1px solid var(--fg); background: var(--fg); color: var(--bg); cursor: pointer; }
button:disabled { opacity: 0.5; cursor: default; }
#status { min-height: 1.5em; margin: 18px 0 0; }
.warn { margin: 18px 0 0; padding: 10px 14px; border: 1px solid var(--fail); border-radius: 6px; max-width: 80ch; }
main > p { max-width: 80ch; }
@media (max-width: 760px) { form { grid-template-columns: minmax(0, 1fr) 6rem; } button { grid-column: 1 / -1; } }
</style>
</head>
<body>
<main>
<p class="eyebrow">flake-warden scan preview</p>
<h1>Which CI jobs pass on a re-run?</h1>
<p class="muted">Reads a public repository's GitHub Actions history, read-only, and shows the jobs that failed and then passed when the same run was re-run, the hours those re-runs cost, and the tests behind them where JUnit artifacts or job logs name them.</p>
${options.token ? null : html`<p class="warn">No GITHUB_TOKEN in the environment: only job flips are found, because GitHub refuses artifact and log downloads without a token, and it allows 60 requests an hour. Start the server with GITHUB_TOKEN set to read test names.</p>`}
<form id="scan">
  <label>Repository<input type="text" name="repo" required placeholder="owner/repo or https://github.com/owner/repo" autocomplete="off" spellcheck="false"></label>
  <label>Days<input type="number" name="days" min="1" max="${options.maxDays}" value="${defaults.days}"></label>
  <button type="submit">Scan</button>
  <label class="check"><input type="checkbox" name="refresh"> refresh (ignore cache)</label>
</form>
<p id="status" class="muted num" role="status"></p>
<footer class="muted">
  <p class="num">A preview reads at most ${defaults.maxCalls} requests, ${defaults.maxRuns} runs, ${defaults.maxReruns} re-run runs, ${defaults.maxDownloads} artifacts and ${defaults.maxLogs} logs, over at most ${options.maxDays} days. The CLI's <code>flake-warden scan</code> reads more.</p>
</footer>
</main>
<script src="/app.js"></script>
</body>
</html>
`);
}

export const APP_JS = `const form = document.getElementById('scan');
const status = document.getElementById('status');
const button = form.querySelector('button');

function describe(p) {
  return p ? p.phase + ': ' + p.runsListed + ' runs listed, ' + p.apiCalls + ' requests, ' + p.cacheHits + ' from cache' : 'starting';
}

async function poll(id) {
  for (;;) {
    const response = await fetch('/api/scan/' + encodeURIComponent(id));
    const scan = await response.json();
    if (!response.ok) throw new Error(scan.error);
    if (scan.state === 'done') return location.assign('/scan/' + encodeURIComponent(id));
    if (scan.state === 'failed') throw new Error(scan.error);
    status.textContent = 'Scanning ' + scan.repo + ', ' + describe(scan.progress);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  button.disabled = true;
  status.textContent = 'Starting';
  try {
    const response = await fetch('/api/scan', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ repo: form.repo.value, days: Number(form.days.value), refresh: form.refresh.checked }),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error);
    await poll(body.id);
  } catch (error) {
    status.textContent = error.message;
    button.disabled = false;
  }
});
`;
