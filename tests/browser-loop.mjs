// Opt-in Chrome experiment. See docs/browser-agent.md for isolated dependencies.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const provider = process.env.PROBE_URL;
assert.ok(provider, 'Set PROBE_URL to the test Ollama /v1 endpoint');
const {
  outputFiles: [bundle],
} = await build({
  entryPoints: ['tests/browser-loop.ts'],
  bundle: true,
  platform: 'browser',
  write: false,
  minify: true,
});
console.log(
  'Agent bundle (bytes, gzip):',
  bundle.contents.length,
  gzipSync(bundle.contents).length,
);
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome',
  chromiumSandbox: true,
});
try {
  const page = await browser.newPage();
  const origin = 'http://127.0.0.1:41413';
  await page.context().grantPermissions(['local-network-access'], { origin });
  await page.route(origin + '/', (route) =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: `<label><input type="checkbox">Доставка</label>
      <script>window.changes=0;document.onchange=()=>window.changes++;</script>`,
    }),
  );
  const requests = [];
  page.on('request', (request) => {
    if (request.method() === 'POST') requests.push(request);
  });
  await page.goto(origin);
  await page.addScriptTag({
    content:
      readFileSync('vendor/bezbrowser.js', 'utf8') + '\nconst driver=globalThis.BezBrowserWebMCP;',
  });
  await page.addScriptTag({ content: bundle.text });
  const replies = await page.evaluate((base) => window.runProbe(base), provider);
  const state = await page.evaluate(() => [
    document.querySelector('input').checked,
    window.changes,
  ]);
  console.log({ replies, state, posts: requests.length });
  assert.deepEqual(state, [true, 1]);
  assert.equal(requests.length, 3);
  assert.ok(requests.every((req) => req.url() === provider + '/chat/completions'));
  assert.deepEqual(
    requests[0].postDataJSON().tools.map((t) => t.function.name),
    ['enable_delivery'],
  );
  assert.equal(requests[1].postDataJSON().messages.at(-1).role, 'tool');
  assert.equal(requests[2].postDataJSON().messages.at(-1).content, 'ты какая модель?');
  assert.ok(replies[0].trim());
  assert.match(replies[1], /gemma\s*4/i);
} finally {
  await browser.close();
}
