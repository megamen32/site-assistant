// Landing page. Decisions are pure; DOM, timers and observers live in mount() and page().

type Who = 'said' | 'confirmed' | 'guessed' | 'site' | 'none';
type Note = Readonly<{ label: string; text: string }>;
type Step = Readonly<{
  lead: string;
  body: string;
  quote?: string;
  proof?: readonly (readonly [Who, string])[];
  note?: Note;
}>;
type Story = Readonly<{ steps: readonly Step[] }>;
type State = Readonly<{ story: number; step: number; playing: boolean }>;

const NAMES = ['Маршрут', 'Запрос', 'Смысл', 'Помощь', 'Результат', 'Решение'] as const;
const COUNT = NAMES.length;
const TICK = 6400;
const EMPTY: Step = { lead: '', body: '' };
const WHO: Record<Who, string> = {
  said: 'Сказал человек',
  confirmed: 'Подтвердил человек',
  guessed: 'Модель предположила',
  site: 'Подтвердил сайт',
  none: 'Нет данных',
};
const route = 'Корзина, оплата, выход. Маршрут одинаковый — в отчёте это одинаковые выходы.';
const asked =
  'На необязательный вопрос «Что вы хотели сделать?» человек ответил своей формулировкой. Это не догадка по кликам.';
const pending: Note = {
  label: 'Ещё не результат.',
  text: 'Слова помощника «готово» и закрытый диалог не доказывают, что задача выполнена.',
};
const unproven: Note = {
  label: 'Не доказывает.',
  text: 'Поступление денег: это отдельное событие.',
};

const stories: readonly Story[] = [
  {
    steps: [
      { lead: 'Трое ушли с одной страницы.', body: route },
      { lead: 'Человек ответил сам.', quote: 'Где скачать счёт для бухгалтерии?', body: asked },
      {
        lead: 'Нужен документ, а не способ оплаты.',
        body: 'Слово «счёт» то же, что у второго посетителя, — задача другая. Объединить их по слову значит дать разработчикам неверную задачу.',
        proof: [
          ['said', '«Где скачать счёт для бухгалтерии?»'],
          ['confirmed', '«Заказ уже оплачен, нужен документ для бухгалтерии»'],
          ['guessed', 'Задача «Документы по заказу» — интерпретация модели, не цитата'],
        ],
      },
      {
        lead: 'Помощник показал, где открывается счёт.',
        body: 'Открыл раздел документов и дождался действия посетителя. В отчёт попадает вид помощи: «показал».',
        note: pending,
      },
      {
        lead: 'Скачивание подтвердил сайт.',
        body: 'Задача решена — с помощью. Результатом считается событие сайта, а не закрытый диалог.',
        proof: [['site', '«Счёт скачан» — событие на сайте']],
        note: unproven,
      },
      {
        lead: 'Сделать ссылку на документы заметнее.',
        body: 'Счёт находят только с подсказкой. Сначала проверить более заметную ссылку на странице заказа.',
        note: {
          label: 'Как проверим.',
          text: 'Та же цель на новой версии сайта: сколько раз дошли до скачивания без помощи.',
        },
      },
    ],
  },
  {
    steps: [
      {
        lead: 'Тот же маршрут, тот же выход.',
        body: 'В воронке второй посетитель неотличим от первого и от третьего.',
      },
      {
        lead: 'Тоже ответил сам.',
        quote: 'Можно оплатить от юрлица по счёту?',
        body: 'Тот же добровольный вопрос — другая формулировка.',
      },
      {
        lead: 'Нужен способ оплаты.',
        body: 'Слово «счёт» общее, задача другая: не документ, а оплата от компании.',
        proof: [
          ['said', '«Можно оплатить от юрлица по счёту?»'],
          ['confirmed', '«Компания платит по счёту, картой нельзя»'],
          ['guessed', 'Задача «Способы оплаты» — интерпретация модели, не цитата'],
        ],
        note: {
          label: 'Не доказывает.',
          text: 'Что такой оплаты на сайте нет или что клиент уже готов купить.',
        },
      },
      {
        lead: 'Помощник показал, где выбрать оплату по счёту.',
        body: 'Способ на сайте был, но его не находили. Открыл нужный шаг и дождался действия посетителя.',
        note: pending,
      },
      {
        lead: 'Выставление счёта подтвердил сайт.',
        body: 'Подтверждённый результат именно этой задачи. Отменённая или закрытая заявка таким результатом не считается.',
        proof: [['site', '«Счёт выставлен» — событие на сайте']],
        note: unproven,
      },
      {
        lead: 'Вынести оплату для юрлиц на шаг оплаты.',
        body: 'Способ есть, но находится только с подсказкой. Заметная ссылка снимет часть вопросов.',
        note: { label: 'Как проверим.', text: 'После изменения та же задача решается без помощи.' },
      },
    ],
  },
  {
    steps: [
      { lead: 'И он ушёл оттуда же.', body: 'Тот же маршрут, тот же выход. Сообщения нет.' },
      {
        lead: 'Ответа не было.',
        body: 'На необязательный вопрос посетитель не ответил. Причина ухода не установлена.',
      },
      {
        lead: 'Цель неизвестна.',
        body: 'Клики и маршрут дают контекст, но не заменяют ответ. Долю ответивших нельзя переносить на всех посетителей.',
        proof: [['none', 'Сообщения нет — задача не создаётся']],
      },
      { lead: 'Помощь не запрашивали.', body: 'Помощник не начинает диалог без обращения.' },
      {
        lead: 'Исход неизвестен.',
        body: 'Это не неудача и не потерянная выручка. Просто неизвестно.',
        note: { label: 'Не доказывает.', text: 'Намерение, недовольство или упущенную выручку.' },
      },
      {
        lead: 'Поднять охват добровольного вопроса.',
        body: 'Чем больше людей отвечают, тем меньше молчаливых уходов. Охват и отклик показываем рядом с отчётом.',
        note: {
          label: 'Как проверим.',
          text: 'Доля неизвестных исходов для этой же страницы после изменения.',
        },
      },
    ],
  },
];

const at = (story: number, step: number, playing = false): State => ({
  story,
  step: Math.min(Math.max(step, 0), COUNT - 1),
  playing,
});
export const pick = (story: number): State => at(story, 1);
export const goTo = (s: State, step: number): State => at(s.story, step);
export const advance = (s: State): State =>
  s.step + 1 < COUNT ? { ...s, step: s.step + 1 } : at(s.story, s.step);
export const toggle = (s: State): State =>
  s.playing
    ? at(s.story, s.step)
    : { ...at(s.story, s.step === COUNT - 1 ? 0 : s.step), playing: true };
const stepOf = (s: State) => stories[s.story]?.steps[s.step] ?? EMPTY;

export function panel(s: State): string {
  const step = stepOf(s);
  return [
    `<p class="kicker">${NAMES[s.step] ?? ''}</p>`,
    `<h3>${step.lead}</h3>`,
    step.quote && `<blockquote class="quote">«${step.quote}»</blockquote>`,
    `<p class="text">${step.body}</p>`,
    step.proof &&
      `<ul class="proof">${step.proof
        .map(([who, text]) => `<li data-who="${who}"><b>${WHO[who]}</b>${text}</li>`)
        .join('')}</ul>`,
    step.note && `<p class="text note"><b>${step.note.label}</b> ${step.note.text}</p>`,
  ]
    .filter(Boolean)
    .join('');
}

// Arrow keys move to the neighbour; anything else stays.
const near = (key: string, i: number) =>
  key.endsWith('Down') || key.endsWith('Right')
    ? i + 1
    : key.endsWith('Up') || key.endsWith('Left')
      ? i - 1
      : i;

function mount(section: HTMLElement, still: boolean, motion: MediaQueryList) {
  const find = <T extends Element>(selector: string) => [...section.querySelectorAll<T>(selector)];
  const scene = section.querySelector<SVGSVGElement>('.scene');
  const body = section.querySelector<HTMLElement>('.body');
  const list = section.querySelector<HTMLElement>('.steps');
  const play = section.querySelector<HTMLButtonElement>('.play');
  const steps = find<HTMLButtonElement>('.step');
  const tabs = find<HTMLButtonElement>('[role="tab"]');
  const moves = find<HTMLButtonElement>('[data-move]');
  if (!(scene && body && list && play)) return;
  scene.classList.add('live');
  const marks = find<SVGElement>('[data-at]');
  const groups = find<SVGElement>('[data-story]');
  let state: State = at(0, 0);
  let timer = 0;
  let shown = false;

  const draw = () => {
    const letter = 'abc'[state.story] ?? 'a';
    scene.dataset.step = String(state.step);
    for (const el of marks) el.classList.toggle('on', Number(el.dataset.at) <= state.step);
    for (const g of groups) g.classList.toggle('off', g.dataset.story !== letter);
    body.innerHTML = panel(state);
    body.setAttribute('aria-labelledby', `tab-${state.story}`);
    list.toggleAttribute('data-playing', state.playing);
    play.setAttribute('aria-pressed', String(state.playing));
    play.textContent = state.playing ? 'Пауза' : 'Смотреть сценарий';
    moves[0]?.toggleAttribute('disabled', state.step === 0);
    moves[1]?.toggleAttribute('disabled', state.step === COUNT - 1);
    steps.forEach((b, i) =>
      i === state.step ? b.setAttribute('aria-current', 'step') : b.removeAttribute('aria-current'),
    );
    tabs.forEach((t, i) => {
      t.setAttribute('aria-selected', String(i === state.story));
      t.tabIndex = i === state.story ? 0 : -1;
    });
  };
  const update = (next: State) => {
    clearTimeout(timer);
    shown = true;
    state = next;
    draw();
    if (state.playing && !still) timer = window.setTimeout(() => update(advance(state)), TICK);
  };
  const stop = () => {
    if (state.playing) update(at(state.story, state.step));
  };

  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => update(pick(i)));
    tab.addEventListener('keydown', (event) => {
      const j = near(event.key, i);
      if (j === i) return;
      event.preventDefault();
      update(pick(j));
      tabs[j]?.focus();
    });
  });
  steps.forEach((b, i) => {
    b.addEventListener('click', () => update(goTo(state, i)));
    b.addEventListener('keydown', (event) => {
      const j = near(event.key, i);
      if (j === i) return;
      event.preventDefault();
      update(goTo(state, j));
      steps[j]?.focus();
    });
  });
  play.addEventListener('click', () => update(toggle(state)));
  moves.forEach((b) =>
    b.addEventListener('click', () => {
      update(goTo(state, state.step + (b.dataset.move === 'back' ? -1 : 1)));
      steps[state.step]?.focus();
    }),
  );
  // The hero link also works without scripts: it points at the visitor switcher.
  for (const link of section.ownerDocument.querySelectorAll<HTMLElement>('[data-start]'))
    link.addEventListener('click', () => update(still ? at(0, 1) : { ...at(0, 0), playing: true }));
  document.addEventListener('visibilitychange', () => document.hidden && stop());
  motion.addEventListener('change', stop);
  if ('IntersectionObserver' in window) {
    // Draw once the scene is on screen, so its entrance is seen; pause when it leaves.
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) stop();
        else if (!shown) update(state);
      }
    });
    io.observe(scene);
  } else update(state);
}

function page() {
  const root = document.documentElement;
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const still = motion.matches;
  root.classList.add('js');
  const targets = [...document.querySelectorAll<HTMLElement>('[data-reveal]')];
  if (still || !('IntersectionObserver' in window)) {
    for (const el of targets) el.classList.add('in');
  } else {
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries)
          if (e.isIntersecting) {
            e.target.classList.add('in');
            io.unobserve(e.target);
          }
      },
      { threshold: 0.15, rootMargin: '0px 0px -8% 0px' },
    );
    for (const el of targets) io.observe(el);
  }
  const hero = document.querySelector<HTMLElement>('.hero');
  if (hero) mount(hero, still, motion);
}

page();
