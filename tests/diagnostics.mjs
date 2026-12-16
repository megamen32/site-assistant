import assert from 'node:assert/strict';

export async function checkDev(p) {
  const panel = p.locator('#diagnostics');
  assert.ok(await panel.isVisible(), 'dev widget has diagnostics by default');
  await panel.locator('summary').first().click();
  const trace = p.locator('#trace');
  const text = await trace.textContent();
  assert.match(text, /local\/test/);
  assert.match(text, /Изображения: 0/);
  assert.match(text, /Запрошено: act/);
  assert.match(text, /Доставка/);
  assert.match(text, /Проверка: Проверено/);
  assert.match(text, /120/);
  assert.match(text, /0\.000140/);
  assert.doesNotMatch(text, /test-(private|secret|value)|internal-only/);
  await p.locator('#diag-settings summary').click();
  await p.uncheck('input[name=tools]');
  assert.doesNotMatch(await trace.textContent(), /Предложено:/);
  assert.match(await trace.textContent(), /Запрошено: act/);
  await panel.locator('summary').first().click();
}

export async function checkFlags({ p, ask, finished, owner, token, site, report, posted }) {
  const history = await report('shop-dev');
  const verified = history.trace.find(
    (t) => t.outcome === 'verified' && t.requested.includes('act'),
  );
  assert.equal(verified.images, 0);
  assert.equal(verified.input, 120);
  assert.equal(verified.cost, 140);
  assert.equal(history.trace.find((t) => t.status === 429).input, 0);
  assert.doesNotMatch(JSON.stringify(history.trace), /Казань|test-value|internal-only/);
  assert.ok(!(await report('shop')).trace.some((t) => t.task === verified.task));
  await owner.reload();
  await owner.fill('#key', token);
  await owner.click('#login button');
  await owner.selectOption('#project', 'shop-dev');
  const task = owner.locator('#tasklist .task').filter({ hasText: 'Проверено' }).first();
  await task.waitFor();
  assert.match(await task.innerText(), /2 вызов.*240 → 20/);
  await task.locator('summary').click();
  assert.match(await task.innerText(), /выполнено: act/);
  for (const dev of [false, true]) {
    await p.goto(site.origin + (dev ? '/?sa=dev' : ''));
    await p.click('#launcher');
    const start = posted.length;
    await ask('ты какая модель?');
    await finished();
    await p.locator('#diagnostics > summary').click();
    await p.locator('#diag-settings summary').click();
    assert.deepEqual(
      await p.locator('#diag-settings input').evaluateAll((ns) => ns.map((n) => n.name)),
      ['time'],
    );
    const trace = p.locator('#trace');
    assert.equal((await trace.textContent()).includes('Модель:'), dev);
    assert.equal((await trace.textContent()).includes('Текст:'), dev);
    assert.doesNotMatch(await trace.textContent(), /Изображения:/);
    assert.match(await trace.textContent(), /Время:/);
    await p.uncheck('input[name=time]');
    assert.doesNotMatch(await trace.textContent(), /Время:/);
    assert.ok(posted.slice(start).every((r) => !r.url().endsWith('/events')));
  }
}

export async function checkSelection({ p, ask, finished, calls }) {
  await p.evaluate(() => {
    for (const name of ['Первая', 'Вторая']) {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.saGroup = 'Выбрать';
      b.textContent = name;
      b.ariaPressed = 'false';
      b.onclick = () => (b.ariaPressed = 'true');
      document.body.append(b);
    }
  });
  await ask('Выбери все доступные варианты');
  await p.locator('#yes').waitFor();
  assert.match(await p.innerText('#prompt'), /Выбрать.*2/);
  await p
    .locator('[data-sa-group]')
    .last()
    .evaluate((b) => {
      const n = b.cloneNode(true);
      n.textContent = 'Новая';
      n.onclick = () => (n.ariaPressed = 'true');
      b.after(n);
    });
  await p.click('#yes');
  await finished();
  const states = () =>
    p.locator('[data-sa-group]').evaluateAll((bs) => bs.map((b) => b.ariaPressed));
  assert.deepEqual(await states(), ['true', 'true', 'false']);
  await ask('А теперь?');
  await finished();
  assert.match(await p.innerText('#feed'), /Уточните, какие варианты/);
  assert.match(calls.at(-1).messages[0].content, /Новая/);
  assert.deepEqual(await states(), ['true', 'true', 'false']);
  await ask('Выбери все доступные варианты');
  await p.locator('#yes').waitFor();
  assert.match(await p.innerText('#prompt'), /Выбрать.*1/);
  await p.click('#stop');
  assert.deepEqual(await states(), ['true', 'true', 'false']);
}
