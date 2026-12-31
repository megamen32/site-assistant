import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const modules = await Promise.all(
  [
    ['/v1.js', 'web/sdk.ts', 'iife'],
    ['/agent.js', 'web/agent.ts', 'esm'],
  ].map(async ([path, entry, format]) => {
    const { outputFiles } = await build({
      entryPoints: [entry],
      bundle: true,
      format,
      loader: { '.html': 'text' },
      write: false,
    });
    return [path, outputFiles[0].text];
  }),
);
const assets = new Map(modules);
// Match the production wrapper in build.rs, including the bundled page driver.
const driver = await readFile(new URL('../vendor/bezbrowser.js', import.meta.url), 'utf8');
assets.set(
  '/v1.js',
  `(() => { 'use strict'; const globalThis = {};\n${driver}\nconst driver = globalThis.BezBrowserWebMCP;\n${assets.get('/v1.js')}\n})();`,
);
const fixture = `<!doctype html>
<button id="open">Assistant</button>
<output id="result">0</output>
<script>
  const launcher = document.querySelector('#open');
  const result = document.querySelector('#result');
  const lifetime = new AbortController();
  const script = document.createElement('script');
  let calls = 0;
  let recorder;
  let releaseMic;
  sessionStorage.setItem('sa:' + location.origin + ':host:approval', 'auto');
  script.dataset.project = 'host';
  script.src = '/v1.js';
  script.siteAssistantHost = {
    launcher,
    signal: lifetime.signal,
    ready: () => { launcher.dataset.ready = 'true'; },
    tools: ({ signal, confirm }) => [{
      name: 'write_fixture',
      description: 'Increment the fixture counter.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      async run() {
        const call = ++calls;
        result.dataset.preparing = call;
        if (call === 1) await new Promise(resolve => { window.resumeTool = resolve; });
        try {
          await confirm('Разрешить запись ' + call + '?');
          signal.throwIfAborted();
          result.value = String(Number(result.value) + 1);
          return 'Counter incremented';
        } finally {
          result.dataset.finished = call;
        }
      },
    }],
  };
  window.disconnectHost = () => lifetime.abort();
  navigator.mediaDevices.getUserMedia = () => new Promise(resolve => {
    releaseMic = () => resolve({
      getTracks: () => [{
        stop() {
          result.dataset.track = 'stopped';
          if (recorder?.state === 'recording') recorder.stop();
        },
      }],
    });
    result.dataset.mic = 'requested';
  });
  window.releaseMic = () => releaseMic();
  window.MediaRecorder = class {
    static isTypeSupported() { return true; }
    mimeType = 'audio/webm';
    state = 'inactive';
    start() {
      recorder = this;
      this.state = 'recording';
      result.dataset.recorder = 'recording';
    }
    stop() {
      this.state = 'inactive';
      result.dataset.recorder = 'stopped';
      queueMicrotask(() => {
        this.ondataavailable({ data: new Blob(['fixture audio']) });
        this.onstop();
      });
    }
  };
  document.body.append(script);
</script>`;

const uploads = [];
const offered = [];
const server = createServer(async (req, res) => {
  const js = assets.get(req.url);
  if (js) return res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(js);
  if (req.url === '/')
    return res.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8' }).end(fixture);
  if (req.url === '/v1/host/config') {
    return res.writeHead(200, { 'Content-Type': 'application/json' }).end(
      JSON.stringify({
        name: 'Fixture',
        analytics: false,
        steps: 4,
        confirm: false,
        agent: 'fixture',
        voice: true,
      }),
    );
  }
  if (req.url === '/v1/host/chat/completions') {
    let body = '';
    for await (const chunk of req) body += chunk;
    const { messages, tools } = JSON.parse(body);
    offered.push(tools.map((tool) => tool.function.name));
    const acted = messages.at(-1).role === 'tool';
    const message = acted
      ? { role: 'assistant', content: '   ' }
      : {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              id: 'one',
              type: 'function',
              function: { name: 'write_fixture', arguments: '{}' },
            },
          ],
        };
    return res.writeHead(200, { 'Content-Type': 'application/json' }).end(
      JSON.stringify({
        model: 'fixture',
        choices: [{ index: 0, message, finish_reason: acted ? 'stop' : 'tool_calls' }],
        usage: { prompt_tokens: 120, completion_tokens: 10, total_tokens: 130 },
      }),
    );
  }
  if (req.url === '/v1/host/voice') {
    uploads.push(req.url);
    req.resume();
    // Deliver headers but leave the body pending so disconnect must cancel the request.
    return res.writeHead(200, { 'Content-Type': 'application/json' }).write('{"text":');
  }
  res.writeHead(404).end();
}).listen(0, '127.0.0.1');

let browser;
try {
  await once(server, 'listening');
  browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome',
    chromiumSandbox: process.env.CI !== 'true',
  });
  const withWidget = async (check) => {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error));
    try {
      await page.goto(`http://127.0.0.1:${server.address().port}`);
      await page.locator('#open[data-ready=true]').click();
      await page.locator('#panel').waitFor();
      await check(page);
    } finally {
      await page.close();
      assert.deepEqual(errors, []);
    }
  };
  const disconnect = async (page, after = () => {}) => {
    await page.evaluate(() => window.disconnectHost());
    await after();
    await page.locator('site-assistant-widget').waitFor({ state: 'detached' });
    await page.locator('#open').click();
    assert.equal(await page.locator('site-assistant-widget').count(), 0);
  };
  const requestMic = async (page) => {
    await page.locator('#mic').click();
    await page.locator('#result[data-mic=requested]').waitFor();
  };
  const startRecording = async (page) => {
    await requestMic(page);
    await page.evaluate(() => window.releaseMic());
    await page.locator('#result[data-recorder=recording]').waitFor();
  };

  await withWidget(async (page) => {
    const ask = async (text) => {
      await page.locator('#goal').fill(text);
      await page.locator('#send').click();
    };
    await ask('Первая запись');
    await page.locator('#result[data-preparing="1"]').waitFor();
    await page.locator('#stop').click();
    await ask('Вторая запись');
    await page.locator('#prompt', { hasText: 'Разрешить запись 2?' }).waitFor();
    await page.evaluate(() => window.resumeTool());
    await page.locator('#result[data-finished="1"]').waitFor();
    assert.equal(await page.locator('#prompt').textContent(), 'Разрешить запись 2?');
    assert.equal(await page.locator('#result').textContent(), '0');
    await page.locator('#yes').click();
    await page.locator('#result', { hasText: '1' }).waitFor();
    await page.getByText('Действие отправлено. Проверьте результат.', { exact: true }).waitFor();
    assert.ok(offered.length >= 2);
    assert.ok(offered.every((names) => names.length === 1 && names[0] === 'write_fixture'));
  });

  await withWidget(async (page) => {
    await startRecording(page);
    await disconnect(page);
    await page.locator('#result[data-track=stopped][data-recorder=stopped]').waitFor();
    assert.deepEqual(uploads, []);
  });

  await withWidget(async (page) => {
    await requestMic(page);
    await disconnect(page, () =>
      page.evaluate(() => {
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
        window.releaseMic();
      }),
    );
    await page.locator('#result[data-track=stopped]').waitFor();
    assert.equal(await page.locator('#result').getAttribute('data-recorder'), null);
    assert.deepEqual(uploads, []);
  });

  await withWidget(async (page) => {
    await startRecording(page);
    const voice = (entry) => new URL(entry.url()).pathname === '/v1/host/voice';
    const response = page.waitForResponse(voice);
    await page.locator('#mic').click();
    await response;
    const cancelled = page.waitForEvent('requestfailed', { predicate: voice });
    await disconnect(page);
    assert.equal((await cancelled).failure().errorText, 'net::ERR_ABORTED');
    assert.equal(uploads.length, 1);
  });

  console.log('PASS: host confirmation, stale Stop, empty write reply and dictation teardown');
} finally {
  await browser?.close();
  server.closeAllConnections();
  server.close();
}
