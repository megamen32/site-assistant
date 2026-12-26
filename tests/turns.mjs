import assert from 'node:assert/strict';
import { fresh } from './continuity.mjs';

const save = 'Нажми «Записать»';

export function requestedSteps(messages) {
  const { role, content } = messages.at(-1);
  if (content === 'Нажми кнопку') return { name: 'browser_click', args: { id: 4 } };
  if (content === 'Повтори выбор') return { name: 'browser_click', args: { id: 999 } };
  if (role === 'tool' && messages.at(-3)?.content === 'Повтори выбор')
    return { name: 'browser_click', args: { id: 4 } };
  if (content === 'Сначала доставка, затем район') return [{ id: 3, value: true }];
  if (role === 'tool' && messages.at(-3)?.content === 'Сначала доставка, затем район') {
    const id = messages[0].content.match(/"id":(\d+),"role":"text","name":"Район"/);
    if (id) return { name: 'browser_type', args: { id: Number(id[1]), text: 'Центр' } };
  }
  if (content === 'Цвет рисунка?') return { name: 'browser_image', args: { id: 1 } };
  if (content?.[0]?.image_url) return { name: 'browser_snapshot', args: {} };
  if (content === 'Подсвети город') return { name: 'browser_highlight', args: { id: 2 } };
  if (role === 'tool' && messages.at(-3)?.content === save) return [{ id: 4 }];
  if (content === save) return [{ id: 4, value: {} }];
  if (messages.findLast((m) => m.role === 'user')?.content === 'Некорректный инструмент')
    return [{ id: -1, value: true }];
  if (content === 'Выбери все доступные варианты') return [{ id: 201 }];
  if (content === 'Введи Казань') return [{ id: 2, value: 'Казань' }];
  if (content === 'Включи доставку') return [{ id: 3, value: true }];
}

export async function checkCatalog({ p, ask, finished, calls, site }) {
  await p.goto(site.origin + '/?sa=dev');
  await fresh(p);
  await p.evaluate(() => {
    document.querySelector('[data-sa-id=shipping]').onchange = () =>
      document.body.insertAdjacentHTML('beforeend', '<input aria-label="Район">');
    for (const el of document.querySelectorAll('[data-sa-id]')) el.removeAttribute('data-sa-id');
    const c = document.createElement('canvas');
    c.height = 80;
    const ctx = c.getContext('2d');
    ctx.fillStyle = 'red';
    ctx.fillRect(0, 0, c.width, c.height);
    document.body.prepend(c);
  });
  const n = calls.length;
  await ask('Сначала доставка, затем район');
  await p.locator('#yes:visible').click();
  await p.locator('#yes:visible').click();
  await finished();
  assert.ok(calls[n].tools.some((t) => t.function.name === 'browser_type'));
  assert.equal(calls.length - n, 3, await p.innerText('#feed'));
  assert.equal(await p.inputValue('[aria-label=Район]'), 'Центр');
  assert.doesNotMatch(JSON.stringify(calls.slice(n)), /data:image/);
  await ask('Цвет рисунка?', 'explain');
  await p.locator('#question:visible').waitFor();
  assert.ok(
    calls
      .at(-1)
      .tools.every(
        (t) => !['act', 'browser_type', 'browser_click', 'browser_key'].includes(t.function.name),
      ),
  );
  await p.click('#stop');
  assert.doesNotMatch(JSON.stringify(calls.slice(n)), /data:image/);
  await ask('Цвет рисунка?');
  await p.locator('#question:visible,#send:enabled').first().waitFor();
  assert.ok(await p.isVisible('#question'), await p.innerText('#feed'));
  const preview = await p.locator('#prompt img').getAttribute('src');
  await p.click('#yes');
  await finished();
  const attached = calls.at(-2);
  const url = attached.messages.at(-1).content[0].image_url.url;
  assert.equal(url, preview);
  assert.ok(!attached.tools.some((t) => t.function.name === 'browser_image'));
  assert.ok(attached.tools.some((t) => t.function.name === 'browser_snapshot'));
  assert.equal(JSON.stringify(attached.messages).match(/Цвет рисунка\?/g)?.length, 1);
  assert.doesNotMatch(JSON.stringify(calls.at(-1)), /data:image/);
  assert.ok(
    await p.evaluate(async (url) => {
      const img = new Image();
      img.src = url;
      await img.decode();
      if (img.width !== 300 || img.height !== 300) return false;
      const canvas = document.createElement('canvas');
      canvas.height = img.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const [r, g, b] = ctx.getImageData(150, 150, 1, 1).data;
      return r > 240 && g < 10 && b < 10;
    }, url),
  );
  await ask('А теперь?');
  await finished();
  assert.ok(calls.at(-1).tools.some((t) => t.function.name === 'browser_image'));
  assert.doesNotMatch(JSON.stringify(calls.at(-1)), /data:image/);
  await ask('Подсвети город');
  await finished();
  assert.ok(calls.at(-1).tools.some((t) => t.function.name === 'browser_highlight'));
  assert.ok(await p.locator('[aria-label=Город]').evaluate((el) => el.getAnimations().length > 0));
  await p.click('#full');
  const before = calls.length;
  await ask('Цвет рисунка?', 'explain');
  await finished();
  assert.equal(
    calls.slice(before).filter((c) => JSON.stringify(c).includes('data:image/')).length,
    1,
  );
  await p.click('#approve [value=always]');
}

export async function checkMobileAction({ p, ask, finished, site }) {
  await p.setViewportSize({ width: 390, height: 844 });
  for (const top of ['43%', '90%']) {
    await p.goto(site.origin + '/?sa=dev');
    await fresh(p);
    await p.click('#full');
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
  await fresh(p);
  await p.click('#approve [value=always]');
  const start = calls.length;
  await ask(save);
  await p.locator('#send:enabled, #question:visible').first().waitFor();
  assert.equal(calls.length - start, 2, await p.innerText('#feed'));
  assert.equal(calls.at(-1).messages.at(-1).role, 'tool');
  assert.match(await p.innerText('#prompt'), /Записать/);
  assert.ok(await p.isDisabled('#full'));
  assert.deepEqual(await p.locator('#approve button').allTextContents(), [
    'Полный доступ',
    'Обычный',
    'С подтверждением',
  ]);
  await p.click('#stop');
  await p.click('#full');
  await p.reload();
  await fresh(p);
  assert.equal(await p.getAttribute('#full', 'aria-pressed'), 'true');
  await p.evaluate(() => {
    document.querySelector('form').onsubmit = (e) => {
      e.preventDefault();
      document.title = 'saved';
    };
  });
  await ask(save);
  await p.locator('#send:enabled, #question:visible').first().waitFor();
  assert.equal(await p.title(), 'saved');
  await p.click('#approve [value=always]');
  await ask('Включи доставку');
  await p.locator('#question:visible').waitFor();
  assert.equal(await p.isChecked('[data-sa-id=shipping]'), false);
  await p.click('#stop');
  await p.click('#approve [value=always]');
  await p.emulateMedia({ colorScheme: 'dark' });
  const background = () =>
    p.locator('#panel').evaluate((el) => getComputedStyle(el).backgroundColor);
  const dark = await background();
  await p.emulateMedia({ colorScheme: 'light' });
  assert.notEqual(await background(), dark);
  await p.evaluate(() => (document.documentElement.style.colorScheme = 'dark'));
  await p.click('#close');
  await p.click('#launcher');
  assert.equal(await background(), dark);
}

export async function checkDisconnect({ p, ask, finished, site, calls }) {
  await p.goto(site.origin + '/?sa=dev');
  await fresh(p);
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
  await p.locator('#yes:visible').click();
  await finished();
  assert.ok(await p.isChecked('[data-sa-id=shipping]'));
  assert.equal(calls.length - start, 2);
  assert.match(await p.innerText('#feed'), /Связь прервалась после действия/);
  assert.match(await p.locator('#trace').textContent(), /Сеть недоступна/);
}
