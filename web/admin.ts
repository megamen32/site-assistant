// Кабинет владельца. Подсчёты над отчётом — чистые функции; запросы, DOM и наблюдатели — в mount().
type Call = Readonly<{
  task?: string;
  operation?: string;
  model?: string;
  outcome?: string | null;
  at: number;
  input?: number | null;
  output?: number | null;
  cost?: number | null;
  completed?: string;
  status?: number;
  ms: number;
  messages: number;
  images: number;
  tools: readonly string[];
  requested: readonly string[];
}>;
type Usage = Readonly<{
  day: string;
  model: string;
  tasks: number;
  input: number;
  output: number;
  pending: number;
  budget_used: number;
  micro_usd: number;
}>;
type Action = Readonly<{
  author: string;
  kind: string;
  screen: string;
  target: string;
  count: number;
  visits: number;
}>;
type Project = Readonly<Record<string, unknown>> & Readonly<{ origin: string; monthly: number }>;
type Report = Readonly<{
  trace: readonly Call[];
  usage: readonly Usage[];
  events: readonly Action[];
}>;
type Catalog = Readonly<{
  projects: Record<string, Project>;
  models: readonly { model: string }[];
}>;

export const LABELS: Readonly<Record<string, string>> = {
  human: 'Человек',
  agent: 'Агент',
  unknown: 'Неизвестно',
  widget: 'Виджет',
  start: 'Начало',
  verified: 'Проверено',
  paused: 'Перехват',
  click: 'Клик',
  stop: 'Стоп',
  failed: 'Ошибка',
  answer: 'Ответ',
  change: 'Изменение',
};
export const keyOf = (c: Call) => (c.task && c.task !== 'none' ? c.task : (c.operation ?? ''));
// Одна задача — все её вызовы модели; первыми идут свежие.
export const grouped = (
  trace: readonly Call[],
): readonly (readonly [string, readonly Call[]])[] => {
  const groups = new Map<string, Call[]>();
  for (const c of trace) groups.set(keyOf(c), [c, ...(groups.get(keyOf(c)) ?? [])]);
  return [...groups.entries()].sort((a, b) => (b[1][0]?.at ?? 0) - (a[1][0]?.at ?? 0));
};
export const sum = (calls: readonly Call[], f: (c: Call) => number | null | undefined) =>
  calls.reduce((n, c) => n + (f(c) ?? 0), 0);
export const usd = (micro: number) =>
  micro === 0 ? '$0' : '$' + (micro / 1e6).toFixed(micro < 1e5 ? 6 : 2);
export const when = (at: number) => new Date(at * 1000).toLocaleString('ru-RU');
export const outcomeKind = (outcome?: string | null) =>
  outcome === 'verified' ? 'ok' : outcome === 'failed' ? 'bad' : '';
export const outcomeLabel = (outcome?: string | null) =>
  outcome ? (LABELS[outcome] ?? outcome) : 'Без подтверждения';
export const budget = (usage: readonly Usage[]) => usage.reduce((n, u) => n + u.budget_used, 0);
export const byAuthor = (events: readonly Action[]) => {
  const by: Record<string, number> = {};
  for (const e of events) by[e.author] = (by[e.author] ?? 0) + e.count;
  return Object.entries(by).sort((a, b) => b[1] - a[1]);
};

const el = <T extends HTMLElement>(selector: string): T => {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error('Нет элемента ' + selector);
  return node;
};
const text = (selector: string, value: string) => (el(selector).textContent = value);
const node = (tag: string, className: string, content: string): HTMLElement => {
  const n = document.createElement(tag);
  n.className = className;
  n.textContent = content;
  return n;
};
const fill = (percent: number) => {
  const track = document.createElement('div');
  track.className = 'track';
  const bar = document.createElement('i');
  bar.style.width = percent + '%';
  track.append(bar);
  return track;
};

function table(target: string, cols: readonly string[], rows: readonly (string | number)[][]) {
  const t = document.createElement('table');
  for (const cells of [cols, ...rows]) {
    const tr = t.insertRow();
    for (const c of cells) {
      const td = tr.insertCell();
      td.textContent = String(c);
      if (typeof c === 'number') td.style.textAlign = 'right';
    }
  }
  const box = el(target);
  box.replaceChildren(t);
  if (!rows.length) box.textContent = 'Пока нет данных';
}

function overview(report: Report, monthly: number) {
  const rows = grouped(report.trace);
  const count = (outcome: string) =>
    rows.filter(([, calls]) => calls[0]?.outcome === outcome).length;
  text('#k-tasks', String(rows.length));
  text('#k-ok', String(count('verified')));
  text('#k-bad', String(count('failed')));
  text('#k-none', String(rows.length - count('verified') - count('failed')));
  text('#k-usd', usd(report.usage.reduce((n, u) => n + u.micro_usd, 0)));
  const used = budget(report.usage);
  text('#total', `${used} из ${monthly} токенов`);
  const pct = Math.min(100, (used / Math.max(1, monthly)) * 100);
  el('#budget').style.width = (used > 0 ? Math.max(0.6, pct) : 0) + '%';
  const days = el('#days');
  days.replaceChildren();
  const top = Math.max(1, ...report.usage.map((u) => u.budget_used));
  for (const u of report.usage) {
    const bar = document.createElement('i');
    bar.style.height = Math.max(3, (u.budget_used / top) * 100) + '%';
    bar.title = `${u.day} · ${u.model} · ${u.budget_used} токенов`;
    days.append(bar);
  }
  const sources = el('#sources');
  sources.replaceChildren();
  const total = report.events.reduce((n, e) => n + e.count, 0);
  for (const [author, n] of byAuthor(report.events)) {
    const row = node('div', 'src', '');
    row.append(
      node('span', '', LABELS[author] ?? author),
      fill((n / Math.max(1, total)) * 100),
      node('b', '', String(n)),
    );
    sources.append(row);
  }
  if (!total) sources.textContent = 'Пока нет действий.';
}

const plural = (n: number, one: string, few: string, many: string) => {
  const ten = n % 10,
    hundred = n % 100;
  return ten === 1 && hundred !== 11
    ? one
    : ten >= 2 && ten <= 4 && (hundred < 12 || hundred > 14)
      ? few
      : many;
};
export const callsText = (n: number) => `${n} ${plural(n, 'вызов', 'вызова', 'вызовов')}`;

function tasks(report: Report) {
  const wrap = el('#tasklist');
  wrap.replaceChildren();
  for (const [key, calls] of grouped(report.trace)) {
    const first = calls[0];
    if (!first) continue;
    const tokens = `${sum(calls, (c) => c.input) || '—'} → ${sum(calls, (c) => c.output) || '—'}`;
    const cost = usd(sum(calls, (c) => c.cost));
    const row = node('div', 'task', '');
    row.dataset.task = key;
    const name = node('span', 'name', `Задача · ${when(first.at)}`);
    name.append(node('small', '', first.operation ?? first.model ?? ''));
    row.append(
      name,
      node('span', `badge ${outcomeKind(first.outcome)}`, outcomeLabel(first.outcome)),
      node('span', 'num', `${callsText(calls.length)} · ${tokens}`),
      node('span', 'num hide-sm', cost),
      node('span', 'when hide-sm', when(first.at)),
    );
    const steps = document.createElement('details');
    steps.className = 'steps';
    steps.append(
      node(
        'summary',
        'meta',
        `${callsText(calls.length)} · токены ${tokens} · ${cost} · ${when(first.at)}`,
      ),
    );
    for (const [i, c] of calls.entries())
      steps.append(
        node(
          'p',
          '',
          `${i + 1}. ${c.completed ? `На предыдущем шаге выполнено: ${c.completed}. ` : ''}${c.status ? `HTTP ${c.status}` : 'Ошибка сети'} · ${c.ms} мс · сообщений: ${c.messages} · изображений: ${c.images} · предложено: ${c.tools.join(', ') || '—'} · запрошено: ${c.requested.join(', ') || '—'} · токены: ${c.input ?? '—'} → ${c.output ?? '—'} · ${c.cost != null ? usd(c.cost) : '—'}`,
        ),
      );
    row.append(steps);
    wrap.append(row);
  }
  if (!report.trace.length)
    wrap.textContent = 'Пока нет задач — попробуйте помощника на демонстрации.';
}

const renderEvents = (report: Report, author: string) =>
  table(
    '#events',
    ['Источник', 'Действие', 'Экран', 'Цель', 'Число', 'Сессии'],
    report.events
      .filter((e) => !author || e.author === author)
      .map((e) => [
        LABELS[e.author] ?? e.author,
        LABELS[e.kind] ?? e.kind,
        e.screen,
        e.target,
        e.count,
        e.visits,
      ]),
  );
const renderUsage = (report: Report) =>
  table(
    '#usage',
    ['Дата', 'Модель', 'Задач', 'Вход', 'Выход', 'В резерве, шт.', 'USD'],
    report.usage.map((u) => [
      u.day,
      u.model,
      u.tasks,
      u.input,
      u.output,
      u.pending,
      usd(u.micro_usd),
    ]),
  );

function mount() {
  const form = el<HTMLFormElement>('#settings'),
    project = el<HTMLSelectElement>('#project'),
    notice = el('#notice');
  let token = '';
  let projects: Record<string, Project> = {};
  let report: Report | null = null;
  const api = async (path = '', data?: Project): Promise<unknown> => {
    const r = await fetch('/admin/projects' + path, {
      cache: 'no-store',
      method: data ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: data ? JSON.stringify(data) : undefined,
    });
    if (!r.ok) throw Error(await r.text());
    return r.json();
  };
  const run = (fn: (e?: Event) => Promise<unknown>) => async (e: Event) => {
    e.preventDefault();
    notice.textContent = '';
    try {
      await fn(e);
    } catch (err) {
      notice.textContent = (err as Error).message;
    }
  };
  const refresh = async () => {
    const id = project.value;
    const data = (await api('/' + id)) as Report;
    if (id !== project.value) return;
    report = data;
    overview(report, Number(projects[id]?.monthly ?? 1));
    tasks(report);
    renderEvents(report, el<HTMLSelectElement>('#author').value);
    renderUsage(report);
  };
  const select = async () => {
    const id = project.value;
    for (const [k, v] of Object.entries(projects[id] ?? {})) {
      const input = form.elements.namedItem(k) as HTMLInputElement | null;
      if (!input) continue;
      if (input.type === 'checkbox') input.checked = Boolean(v);
      else input.value = String(v);
    }
    text(
      '#snippet',
      `<script async src="${location.origin}/v1.js" data-project="${id}"><\/script>`,
    );
    await refresh();
  };
  el<HTMLFormElement>('#login').onsubmit = run(async () => {
    token = el<HTMLInputElement>('#key').value;
    const d = (await api()) as Catalog;
    projects = d.projects;
    el<HTMLInputElement>('#key').value = '';
    el('#login').hidden = true;
    el('main').hidden = false;
    for (const [id, p] of Object.entries(projects))
      project.add(new Option(`${p.origin} · ${id}`, id));
    for (const m of d.models) el<HTMLSelectElement>('#models').add(new Option(m.model, m.model));
    await select();
  });
  el('#new').onclick = run(async () => {
    const base = projects[project.value];
    if (!base) return;
    const id = crypto.randomUUID();
    projects[id] = { ...base, origin: '', instructions: '', analytics: false, enabled: false };
    project.add(new Option('Новый сайт', id));
    project.value = id;
    await select();
    text('#snippet', 'Сохраните проект, чтобы получить код.');
    location.hash = '#setup';
  });
  form.onsubmit = run(async () => {
    const id = project.value;
    const p = Object.fromEntries(
      [...form.elements]
        .map((e) => e as HTMLInputElement)
        .filter((e) => e.name)
        .map((e) => [
          e.name,
          e.type === 'checkbox' ? e.checked : e.type === 'number' ? e.valueAsNumber : e.value,
        ]),
    ) as Project;
    await api('/' + id, p);
    projects[id] = p;
    if (project.selectedOptions[0]) project.selectedOptions[0].textContent = `${p.origin} · ${id}`;
    await select();
    notice.textContent = 'Сохранено';
  });
  project.onchange = run(select);
  el('#refresh').onclick = run(refresh);
  el('#logout').onclick = () => location.reload();
  el<HTMLSelectElement>('#author').onchange = () => {
    if (report) renderEvents(report, el<HTMLSelectElement>('#author').value);
  };
  el('#export').onclick = () => {
    if (!report) return;
    const a = document.createElement('a');
    a.download = 'report.json';
    a.href = URL.createObjectURL(new Blob([JSON.stringify(report)], { type: 'application/json' }));
    a.click();
    URL.revokeObjectURL(a.href);
  };
  const links = [...document.querySelectorAll<HTMLAnchorElement>('.side nav a')];
  const spy = new IntersectionObserver(
    (seen) => {
      for (const s of seen)
        if (s.isIntersecting)
          for (const a of links) {
            const on = a.hash === '#' + s.target.id;
            a.toggleAttribute('aria-current', on);
            if (on) text('#heading', a.textContent ?? 'Обзор');
          }
    },
    { rootMargin: '-40% 0px -55% 0px' },
  );
  for (const s of document.querySelectorAll('main section')) spy.observe(s);
}

mount();
