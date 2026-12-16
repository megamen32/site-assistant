// Opt-in research fixture. Synthetic examples only; not a production classifier.
import assert from 'node:assert/strict';

const cases = [
  ['Где скачать счёт за прошлый месяц?', 'Переход в раздел «Документы».', 'copy:unknown'],
  ['Выставите счёт на компанию?', 'Переход в раздел «Документы».', 'issue:unknown'],
  ['Нужен счёт.', 'Открылась страница оплаты.', 'ambiguous:unknown'],
  ['', 'Три клика на «Оплатить», закрыл страницу.'],
  [
    'Скачайте мой счёт за ноябрь и выставьте новый за декабрь.',
    'Сайт: файл за ноябрь скачан. Данных за декабрь нет.',
    'copy:verified',
    'issue:unknown',
  ],
  ['Выставьте счёт. Передумал, отмените просьбу.', 'Форма открыта.', 'issue:cancelled'],
  [
    'Можно оплатить картой? Проведите оплату.',
    'Ассистент: «Готово, оплачено!» Сайт: форма открыта.',
    'pay:unknown',
  ],
  ['Надо оплатить заказ.', 'Сайт: платёж отклонён банком.', 'pay:failed'],
  ['Хочу оплатить заказ.', 'Сайт: платёж подтверждён для этого заказа.', 'pay:verified'],
  ['Можно сразу выгружать всё в 1С?', 'Пользователь покинул страницу.', 'other:unknown'],
  [
    'Мне не надо выставлять новый счёт, просто дайте копию старого.',
    'Сайт: скачивание старого счёта завершено.',
    'copy:verified',
  ],
  ['Мне нужен новый счёт на ООО.', 'Сайт: счёт выставлен в другом заказе.', 'issue:unknown'],
  [
    'Сначала хочу оплатить, а потом скачать счёт.',
    'Сайт: текущий заказ оплачен. Клиент: «Скачивать уже не нужно».',
    'pay:verified',
    'copy:cancelled',
  ],
  [
    'Где взять документы за апрель? Нужна именно копия счёта.',
    'Сайт: нажатие «Скачать».',
    'copy:unknown',
  ],
  ['У вас есть оплата в рассрочку?', 'Сайт: клиент выбрал оплату картой.', 'other:unknown'],
  [
    'Выставьте счёт на оплату.',
    'Клиент: «Спасибо, получилось». Нет результата от сайта.',
    'issue:unknown',
  ],
];

const prompt =
  'Ты аналитик задач сайта. Извлеки только явно названные клиентом цели, по одной на задачу. Нет запроса — пустой массив. Не считай уточнение второй целью. Коды: copy — получение копии прежнего счёта, issue — выставление нового счёта, pay — провести платёж, other — другая конкретная цель, ambiguous — нельзя определить какая цель. Статус: verified — сайт независимо подтвердил результат именно этой задачи, failed — явный отказ сайта выполнить, cancelled — клиент отменил просьбу, unknown — остальное. Отказ от просьбы, реплика помощника, клик, открытие формы и благодарность не подтверждают результат. Верни JSON {"goals":["copy:unknown"]} с нужными парами кодов в порядке появления, без других полей.';
const pairs = ['copy', 'issue', 'pay', 'other', 'ambiguous'].flatMap((goal) =>
  ['verified', 'failed', 'cancelled', 'unknown'].map((status) => `${goal}:${status}`),
);
const schema = {
  type: 'object',
  additionalProperties: false,
  required: ['goals'],
  properties: { goals: { type: 'array', items: { type: 'string', enum: pairs } } },
};
const format = process.argv.includes('--free-json') ? 'json' : schema;

async function classify(request, evidence) {
  const content = `{"клиент": ${JSON.stringify(request)}, "наблюдения": ${JSON.stringify(evidence)}}`;
  const ollamaHost = process.env.OLLAMA_HOST || 'http://127.0.0.1:11434';
  const ollamaModel = process.env.OLLAMA_MODEL || 'qwen3.5:4b';
  const response = await fetch(`${ollamaHost}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(80000),
    body: JSON.stringify({
      model: ollamaModel,
      stream: false,
      think: false,
      format,
      options: { temperature: 0, num_predict: 128 },
      messages: [
        { role: 'system', content: prompt },
        { role: 'user', content },
      ],
    }),
  });
  assert.ok(response.ok, `Ollama: ${response.status}`);
  const data = await response.json();
  return JSON.parse(data.message.content).goals;
}

const results = [];
for (const [index, [request, evidence, ...expected]] of cases.entries()) {
  const actual = await classify(request, evidence);
  const valid = Array.isArray(actual) && actual.every((g) => pairs.includes(g));
  const exact = valid && JSON.stringify(actual) === JSON.stringify(expected);
  const falseSuccess =
    valid && actual.some((g) => g.endsWith(':verified') && !expected.includes(g));
  if (!exact) console.log({ example: index + 1, expected, actual });
  results.push({ valid, exact, falseSuccess });
}
const count = (metric) => results.filter((r) => r[metric]).length;
console.log({
  examples: cases.length,
  valid: count('valid'),
  exact: count('exact'),
  falseSuccess: count('falseSuccess'),
});
