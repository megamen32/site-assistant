import assert from 'node:assert/strict';
import { fresh } from './continuity.mjs';

const question = 'Покажи **пример**';
const answer = `Я — помощник сайта.

**Вот что я умею:**

* **Отвечать на вопросы:** помогу с выбором.
* Объяснять [на примерах](https://example.org/).

| Что | Как |
| --- | --- |
| Поле | \`Поиск\` |

\`\`\`text
${'длинная строка '.repeat(20)}
\`\`\`

<button>Только текст</button>`;

export const markdownAnswer = (goal) => (goal === question ? answer : 'local/test');

export async function checkMarkdown({ p, ask, finished, site }) {
  await p.setViewportSize({ width: 360, height: 740 });
  for (const path of ['/', '/?sa=dev']) {
    await p.goto(site.origin + path);
    await fresh(p);
    await ask(question, 'explain');
    await finished();
    assert.equal(await p.locator('#feed .user').last().innerText(), question);
    const bubble = p.locator('#feed .assistant').last();
    assert.equal(await bubble.locator('ul > li').count(), 2, 'Markdown list on phone');
    assert.equal(await bubble.locator('p strong').first().innerText(), 'Вот что я умею:');
    assert.equal(await bubble.locator('li strong').innerText(), 'Отвечать на вопросы:');
    assert.equal(await bubble.locator('a').getAttribute('href'), 'https://example.org/');
    assert.equal(await bubble.locator('table code').innerText(), 'Поиск');
    assert.equal(await bubble.locator('button').count(), 0);
    assert.ok(await bubble.locator('pre').evaluate((el) => el.scrollWidth > el.clientWidth));
    assert.ok(await p.locator('#feed').evaluate((el) => el.scrollWidth <= el.clientWidth));
  }
}
