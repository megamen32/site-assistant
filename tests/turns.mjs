import assert from 'node:assert/strict';

const save = 'Нажми «Записать»';

export function requestedSteps(messages) {
  const { role, content } = messages.at(-1);
  if (role === 'tool' && messages.at(-3)?.content === save) return [{ id: 4 }];
  if (content === save) return [{ id: 4, value: {} }];
  if (messages.findLast((m) => m.role === 'user')?.content === 'Некорректный инструмент')
    return [{ id: -1, value: true }];
  if (content === 'Выбери все доступные варианты') return [{ id: 201 }];
  if (content === 'Введи Казань') return [{ id: 2, value: 'Казань' }];
  if (content === 'Включи доставку') return [{ id: 3, value: true }];
}

export async function checkMobileAction({ p, ask, finished, site }) {
  await p.setViewportSize({ width: 390, height: 844 });
  for (const top of ['43%', '90%']) {
    await p.goto(site.origin + '/?sa=dev');
    await p.click('#launcher');
    const city = p.locator('input[aria-label="Город"]');
    const covered = await city.evaluate((el, top) => {
      el.value = '';
      el.style.cssText = `position:fixed;left:100px;top:${top}`;
      const box = el.getBoundingClientRect();
      return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.localName;
    }, top);
    assert.equal(covered, 'site-assistant-widget');
    await ask('Введи Казань');
    await finished();
    assert.equal(await city.inputValue(), 'Казань', await p.innerText('#feed'));
    assert.equal(await p.innerText('#status'), 'Проверено');
    assert.ok(await p.isVisible('#diagnostics'));
  }
}

export async function checkCorrection({ p, ask, site, calls }) {
  await p.goto(site.origin + '/?sa=dev');
  await p.click('#launcher');
  const start = calls.length;
  await ask(save);
  await p.locator('#send:enabled, #question:visible').first().waitFor();
  assert.equal(calls.length - start, 2, await p.innerText('#feed'));
  assert.equal(calls.at(-1).messages.at(-1).role, 'tool');
  assert.match(await p.innerText('#prompt'), /Записать/);
  await p.click('#stop');
}

export async function checkDisconnect({ p, ask, finished, site, calls }) {
  await p.goto(site.origin + '/?sa=dev');
  await p.click('#launcher');
  const start = calls.length;
  await p.route(
    '**/chat/completions',
    async (route) => {
      if (route.request().postDataJSON().messages.at(-1).role !== 'tool') return route.continue();
      await route.fetch();
      await route.abort('connectionreset');
    },
    { times: 2 },
  );
  await ask('Включи доставку');
  await finished();
  assert.ok(await p.isChecked('[data-sa-id=shipping]'));
  assert.equal(calls.length - start, 2);
  assert.match(await p.innerText('#feed'), /Связь прервалась после действия/);
  assert.match(await p.locator('#trace').textContent(), /Сеть недоступна/);
}
