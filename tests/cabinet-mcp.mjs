import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';

export async function checkCabinet(owner, base, id) {
  const post = (path, body, headers = {}) =>
    fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
  const call = (key, name, args) =>
    post(
      '/mcp',
      { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name, arguments: args } },
      {
        Authorization: `Bearer ${key}`,
        Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': '2025-11-25',
      },
    );
  assert.equal((await call('wrong', 'projects_list', {})).status, 401);
  await owner.fill('#agent-name', 'Test agent');
  await owner.click('#issue-token');
  await owner.locator('#agent-token:visible').waitFor();
  const key = await owner.inputValue('#agent-token');
  const version = '2026-07-28';
  const method = 'subscriptions/listen';
  const stream = await fetch(base + '/mcp', {
    method: 'POST',
    signal: AbortSignal.timeout(10000),
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${key}`,
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': version,
      'Mcp-Method': method,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 9,
      method,
      params: {
        _meta: {
          'io.modelcontextprotocol/protocolVersion': version,
          'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' },
          'io.modelcontextprotocol/clientCapabilities': {},
        },
        notifications: { resourceSubscriptions: ['site-assistant://cabinet/changes'] },
      },
    }),
  });
  assert.equal(stream.status, 200);
  const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
  const until = async (pattern) => {
    let text = '';
    while (!text.includes(pattern)) {
      const part = await reader.read();
      assert.ok(!part.done, text);
      text += part.value;
    }
  };
  await until('notifications/subscriptions/acknowledged');
  const update = async (settings) =>
    (await (await call(key, 'project_update', { project: id, settings })).json()).result;
  assert.ok((await update({ unknown: true })).isError);
  const changed = (await update({ instructions: 'Проверка' })).structuredContent;
  assert.equal(changed.settings.instructions, 'Проверка');
  assert.equal(changed.settings.model, 'second');
  await until('notifications/resources/updated');
  await reader.cancel();
  await owner.reload();
  await owner.selectOption('#project', id);
  assert.equal(await owner.inputValue('[name=instructions]'), 'Проверка');
  const redirect_uri = 'http://127.0.0.1:8123/callback';
  const client = await (
    await post('/oauth/register', { redirect_uris: [redirect_uri], client_name: 'Test' })
  ).json();
  const verifier = randomBytes(32).toString('base64url');
  const params = {
    client_id: client.client_id,
    redirect_uri,
    response_type: 'code',
    state: 'test',
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  };
  const consent = await owner
    .context()
    .browser()
    .newPage({ storageState: await owner.context().storageState() });
  await consent.route(redirect_uri + '*', (r) => r.fulfill({ body: 'ok' }));
  await consent.goto(base + '/oauth/authorize?' + new URLSearchParams(params));
  await consent.click('#allow-agent');
  await consent.waitForURL(redirect_uri + '*');
  const code = new URL(consent.url()).searchParams.get('code');
  await consent.close();
  const exchange = (v) =>
    fetch(base + '/oauth/token', {
      method: 'POST',
      body: new URLSearchParams({
        client_id: client.client_id,
        redirect_uri,
        grant_type: 'authorization_code',
        code,
        code_verifier: v,
      }),
    });
  assert.equal((await exchange('a'.repeat(43))).status, 400);
  const grant = await (await exchange(verifier)).json();
  assert.equal((await exchange(verifier)).status, 400);
  assert.equal((await call(grant.access_token, 'projects_list', {})).status, 200);
  const renew = () =>
    fetch(base + '/oauth/token', {
      method: 'POST',
      body: new URLSearchParams({
        client_id: client.client_id,
        grant_type: 'refresh_token',
        refresh_token: grant.refresh_token,
      }),
    });
  const next = await (await renew()).json();
  assert.equal((await renew()).status, 400);
  assert.equal((await call(grant.access_token, 'projects_list', {})).status, 401);
  const invoke = async (name, args) =>
    (await (await call(next.access_token, name, args)).json()).result;
  const created = (await invoke('project_create', { settings: { origin: 'shop.invalid' } }))
    .structuredContent;
  const project = created.project;
  assert.equal(created.settings.origin, 'https://shop.invalid');
  assert.ok(created.tag.includes(project));
  for (const name of ['guest_invite', 'project_delete'])
    assert.equal((await invoke(name, { project })).isError, true);
  for (const name of ['project_report', 'transcripts_list', 'project_get'])
    assert.ok((await invoke(name, { project })).structuredContent);
  assert.ok(
    (await invoke('guest_invite', { project, confirm: true })).structuredContent.link.includes(
      '#invite=',
    ),
  );
  const guest = (await invoke('guests_list', { project })).structuredContent.guests[0];
  assert.ok(
    (await invoke('guest_revoke', { project, id: guest.id, confirm: true })).structuredContent
      .revoked,
  );
  assert.equal(
    (await invoke('project_delete', { project, confirm: true })).structuredContent.deleted,
    project,
  );
  const log = (await invoke('changes_list', {})).structuredContent.changes;
  assert.ok(
    log.some(
      (e) =>
        e.actor.startsWith('Test agent #') &&
        e.project === id &&
        e.fields.join() === 'instructions',
    ),
  );
  await owner.locator('#agents button').first().click();
  await owner.getByText('Доступ отозван', { exact: true }).waitFor();
  assert.equal((await call(key, 'projects_list', {})).status, 401);
}
