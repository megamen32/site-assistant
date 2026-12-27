import assert from 'node:assert/strict';
import { fresh } from './continuity.mjs';

export async function checkAim({ p, ask, finished, site, calls }) {
  const button = p.locator('form button').first();
  const results = [];
  for (const scenario of ['move', 'overlay', 'revision', 'show', 'stop']) {
    const guided = scenario === 'show' || scenario === 'stop';
    await p.goto(site.origin + '/?sa=dev');
    await fresh(p);
    await p.click('#approve [value=always]');
    await button.evaluate((el, scenario) => {
      el.type = 'button';
      el.style.cssText = `position:fixed;right:65px;bottom:${scenario === 'move' ? '92%' : '90px'}`;
      window.hits = [];
      el.onclick = (e) => window.hits.push(e.isTrusted);
    }, scenario);
    await ask('Нажми кнопку', guided ? 'show' : 'do');
    await p.locator('#question').waitFor();
    if (guided) {
      const offered = calls.at(-1).tools.map((t) => t.function.name);
      assert.ok(offered.includes('browser_click'));
      assert.ok(!offered.includes('browser_highlight'), 'Show must wait for the user');
      results.push(await button.evaluate((el) => getComputedStyle(el).outlineStyle));
      if (scenario === 'stop') await p.click('#stop');
      else await button.click();
    } else {
      await p.locator('#yes').evaluate((yes, scenario) => {
        yes.addEventListener('click', () => {
          if (scenario === 'move') document.querySelector('form button').style.bottom = '90px';
          else if (scenario === 'revision')
            document.querySelector('a').textContent = 'Другая ссылка';
          else {
            const cover = document.body.appendChild(document.createElement('div'));
            cover.style.cssText = 'position:fixed;inset:0;z-index:1000';
            setTimeout(() => cover.remove(), 620);
          }
        });
      }, scenario);
      await p.click('#yes');
    }
    await finished();
    if (guided) assert.equal(await button.evaluate((el) => el.getAnimations().length), 0);
    results.push(await p.evaluate(() => window.hits));
  }
  assert.deepEqual(results, [[false], [false], [false], 'solid', [true], 'solid', []]);
  await p.click('#full');
  await ask('Повтори выбор');
  await finished();
  assert.deepEqual(await p.evaluate(() => window.hits), [false], await p.innerText('#feed'));
}
