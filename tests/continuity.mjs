import assert from 'node:assert/strict';

export async function fresh(p) {
  await p.locator('#launcher:visible,#panel:visible').first().waitFor();
  if (await p.isVisible('#launcher')) await p.click('#launcher');
  await p.click('#new-chat');
}

export async function checkHistory({ p, ask, finished, site, calls }) {
  await p.goto(site.origin + '/?sa=dev');
  await fresh(p);
  await p.getByRole('button', { name: 'Полный доступ', exact: true }).click();
  await ask('Первый вопрос про поездку', 'explain');
  await finished();
  const n = calls.length;
  await p.locator('a[data-sa-id=next]').evaluate((el) => el.click());
  await p.waitForURL(site.origin + '/address');
  await p.locator('#panel:visible').waitFor();
  assert.match(await p.innerText('#feed'), /Первый вопрос про поездку/);
  assert.equal(await p.getAttribute('#full', 'aria-pressed'), 'true');
  assert.equal(calls.length, n);
  await ask('Уточнение', 'explain');
  await finished();
  assert.ok(calls.at(-1).messages.some((m) => m.content === 'Первый вопрос про поездку'));
  await p.click('#new-chat');
  await ask('Второй чат', 'explain');
  await finished();
  assert.doesNotMatch(JSON.stringify(calls.at(-1)), /Первый вопрос/);
  await p.selectOption('#history', { label: 'Первый вопрос про поездку' });
  assert.match(await p.innerText('#feed'), /Уточнение/);
  await p.click('#delete-chat');
  await p.reload();
  assert.doesNotMatch(await p.locator('#history').textContent(), /Первый вопрос/);
  assert.match(await p.locator('#history').textContent(), /Второй чат/);
  await p.click('#close');
  await p.reload();
  await p.locator('#launcher:visible').waitFor();
}

export async function checkSharing({ owner, browser, base }) {
  await owner.selectOption('#project', 'shop');
  await owner.click('#invite');
  await owner.locator('#invite-url:visible').waitFor();
  const url = await owner.inputValue('#invite-url');
  const guest = await browser.newPage();
  guest.setDefaultTimeout(5000);
  await guest.goto(url);
  await guest.fill('#username', 'guest');
  await guest.fill('#password', 'test guest');
  await guest.click('#login button');
  await guest.locator('#logout').waitFor();
  assert.deepEqual(
    await guest.locator('#project option').evaluateAll((es) => es.map((e) => e.value)),
    ['shop'],
  );
  assert.ok(await guest.isHidden('#setup'));
  const request = (path, data) =>
    guest.evaluate(
      async ({ path, data }) =>
        (
          await fetch(path, {
            headers: { 'X-Site-Assistant': 'admin', 'Content-Type': 'application/json' },
            method: data ? 'POST' : 'GET',
            body: JSON.stringify(data),
          })
        ).status,
      { path: base + path, data },
    );
  assert.equal(await request('/admin/projects/shop'), 200);
  assert.equal(await request('/admin/projects/shop-dev'), 403);
  assert.equal(await request('/admin/invite/shop', {}), 403);
  assert.equal(
    await request('/admin/session', {
      username: 'other',
      password: 'test guest',
      invite: url.split('=')[1],
    }),
    400,
  );
  await guest.click('#logout');
  await guest.locator('#login:visible').waitFor();
  await guest.fill('#username', 'guest');
  await guest.fill('#password', 'test guest');
  await guest.click('#login button');
  await guest.locator('#logout').waitFor();
  await owner.click('.revoke');
  await owner.locator('.revoke').waitFor({ state: 'detached' });
  assert.equal(await request('/admin/projects/shop'), 403);
  await guest.close();
}
