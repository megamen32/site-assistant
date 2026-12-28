import { exampleReport } from './report-preview';
import { traffic } from './traffic';
// Кабинет. Подсчёты и фигуры — чистые функции; запросы, DOM и наблюдатели — в mount().
import { transcripts } from './trace';
import { agents } from './agents';
import { installation, type Project } from './installation';
import { intentRows, type Intent } from './intents';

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
type Report = Readonly<{
  intents?: readonly Intent[];
  trace: readonly Call[];
  usage: readonly Usage[];
  events: readonly Action[];
}>;
type Catalog = Readonly<{
  readonly?: boolean;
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
export const COLOR: Readonly<Record<string, string>> = {
  human: '#f0c992',
  agent: '#c98f5a',
  widget: '#8fd6ae',
  unknown: '#6f6b66',
  verified: '#8fd6ae',
  failed: '#e0a08a',
  none: '#4a4742',
};
const color = (key: string): string => COLOR[key] ?? COLOR.none ?? '#4a4742';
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
// Что посетитель назвал, чем помогли и что подтвердил сайт — три ступени одной воронки.
export const funnel = (events: readonly Action[]): readonly (readonly [string, number])[] => [
  ['Назвали задачу', events.filter((e) => e.kind === 'start').reduce((n, e) => n + e.count, 0)],
  ['Помощник помог', events.filter((e) => e.author === 'agent').reduce((n, e) => n + e.count, 0)],
  ['Сайт подтвердил', events.filter((e) => e.kind === 'verified').reduce((n, e) => n + e.count, 0)],
];
export const daily = (usage: readonly Usage[]) => {
  const days = new Map<string, { input: number; output: number }>();
  for (const u of usage) {
    const d = days.get(u.day) ?? { input: 0, output: 0 };
    days.set(u.day, { input: d.input + u.input, output: d.output + u.output });
  }
  return [...days.entries()].sort();
};
export const screens = (events: readonly Action[], limit = 6) => {
  const by: Record<string, number> = {};
  for (const e of events) if (e.screen) by[e.screen] = (by[e.screen] ?? 0) + e.count;
  return Object.entries(by)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit);
};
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

// Фигуры: кольцо долей, мини-таймлайн вызовов задачи.
export const ring = (parts: readonly (readonly [number, string])[], min = 0) => {
  const r = 44,
    c = 2 * Math.PI * r,
    total = parts.reduce((n, [v]) => n + v, 0) || 1;
  let at = 0;
  const arcs = parts.map(([v, color]) => {
    if (!v) return '';
    const len = v === 0 ? 0 : Math.max(min, (v / total) * c);
    const gap = len === c ? 0 : Math.min(1, len / 2);
    const arc = `<circle r="${r}" cx="60" cy="60" fill="none" stroke="${color}" stroke-width="9" stroke-dasharray="${len - gap} ${c - len + gap}" stroke-dashoffset="${-at}" transform="rotate(-90 60 60)"/>`;
    at += len;
    return arc;
  });
  return `<svg viewBox="0 0 120 120" aria-hidden="true"><circle r="44" cx="60" cy="60" fill="none" stroke="#1c1c1c" stroke-width="9"/>${arcs.join('')}</svg>`;
};
export const dots = (calls: readonly Call[]) => {
  const w = 96,
    h = 20,
    step = w / Math.max(1, calls.length);
  return `<svg width="${w}" height="${h}" style="display:block" viewBox="0 0 ${w} ${h}" aria-hidden="true">${calls
    .map((c, i) => {
      const r = (2.5 + Math.min(4.5, Math.log2((c.ms || 1) / 150 + 1))).toFixed(1);
      const fill = c.status && c.status < 400 ? color('verified') : color('failed');
      return `<circle cx="${(w - step / 2 - i * step).toFixed(1)}" cy="${h / 2}" r="${r}" fill="${fill}"/>`;
    })
    .join('')}</svg>`;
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
const legend = (items: readonly (readonly [string, number, string])[]) =>
  `<ul class="legend">${items
    .map(([name, n, color]) => `<li><i style="background:${color}"></i>${name}<b>${n}</b></li>`)
    .join('')}</ul>`;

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
  table(...intentRows(report.intents ?? []));
  const rows = grouped(report.trace);
  const count = (outcome: string) =>
    rows.filter(([, calls]) => calls[0]?.outcome === outcome).length;
  const unknown = rows.length - count('verified') - count('failed');
  text('#k-tasks', String(rows.length));
  text('#k-ok', String(count('verified')));
  text('#k-bad', String(count('failed')));
  text('#k-none', String(unknown));
  text('#k-usd', usd(report.usage.reduce((n, u) => n + u.micro_usd, 0)));
  el('#outcomes').innerHTML =
    ring([
      [count('verified'), color('verified')],
      [count('failed'), color('failed')],
      [unknown, color('none')],
    ]) +
    `<div class="center"><b>${rows.length}</b><small>${plural(rows.length, 'задача', 'задачи', 'задач')}</small></div>` +
    legend([
      ['Проверено', count('verified'), color('verified')],
      ['Ошибка', count('failed'), color('failed')],
      ['Без проверки', unknown, color('none')],
    ]);
  const used = budget(report.usage),
    pct = Math.min(100, (used / Math.max(1, monthly)) * 100);
  text('#total', `${used} из ${monthly} токенов`);
  el('#gauge').innerHTML =
    ring(
      [
        [used, '#f0c992'],
        [Math.max(0, monthly - used), '#2a2620'],
      ],
      used > 0 ? 3 : 0,
    ) +
    `<div class="center"><b>${pct < 1 ? pct.toFixed(2) : pct.toFixed(0)}%</b><small>бюджета</small></div>`;
  const stages = funnel(report.events),
    top = Math.max(1, ...stages.map(([, n]) => n));
  el('#funnel').innerHTML = stages
    .map(
      ([name, n], i) =>
        `<div class="stage"><span>${name}</span><i style="width:${(n / top) * 100}%;opacity:${1 - i * 0.18}"></i><b>${n}</b></div>`,
    )
    .join('');
  const days = daily(report.usage),
    peak = Math.max(1, ...days.map(([, d]) => d.input + d.output));
  el('#chart').innerHTML = days
    .map(([, d]) => {
      const column = `<i style="height:${(d.input / peak) * 100}%"></i><i style="height:${(d.output / peak) * 100}%;opacity:.55"></i>`;
      return `<div class="col" title="вход ${d.input} · выход ${d.output}">${column}</div>`;
    })
    .join('');
  el('#chart').classList.toggle('sparse', days.length < 12);
  text(
    '#axis',
    days.length ? `${days[0]?.[0].slice(5)} — ${days.at(-1)?.[0].slice(5)}` : 'Пока нет данных',
  );
  const total = report.events.reduce((n, e) => n + e.count, 0),
    authors = byAuthor(report.events);
  el('#sources').innerHTML = `<div class="stack">${authors
    .map(
      ([a, n]) => `<i style="width:${(n / Math.max(1, total)) * 100}%;background:${color(a)}"></i>`,
    )
    .join('')}</div>${legend(authors.map(([a, n]) => [LABELS[a] ?? a, n, color(a)]))}`;
  const peakScreen = Math.max(1, ...screens(report.events).map(([, n]) => n));
  el('#screens').innerHTML = screens(report.events)
    .map(
      ([screen, n]) =>
        `<div class="row"><span>${screen}</span><div class="track"><i style="width:${(n / peakScreen) * 100}%"></i></div><b>${n}</b></div>`,
    )
    .join('');
}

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
    const timeline = node('span', 'timeline', '');
    timeline.innerHTML = dots(calls);
    row.append(
      name,
      node('span', `badge ${outcomeKind(first.outcome)}`, outcomeLabel(first.outcome)),
      timeline,
      node('span', 'num', `${callsText(calls.length)} · ${tokens}`),
      node('span', 'num hide-sm', cost),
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
  const login = el<HTMLFormElement>('#login');
  const setup = installation(form, notice);
  const headers = { 'X-Site-Assistant': 'admin', 'Content-Type': 'application/json' };
  const visits = traffic(headers);
  let revision = 0;
  let projects: Record<string, Project> = {};
  let report: Report | null = null;
  const api = async (path = '', data?: Project): Promise<unknown> => {
    const r = await fetch('/admin/projects' + path, {
      cache: 'no-store',
      method: data ? 'POST' : 'GET',
      headers,
      body: data ? JSON.stringify(data) : undefined,
    });
    if (r.status === 403) {
      login.hidden = false;
      if (!el('main').hidden) location.reload();
      throw Error('');
    }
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
  const link = el<HTMLInputElement>('#invite-url');
  const invitation = new URLSearchParams(location.hash.slice(1)).get('invite');
  let readonly = false;
  const access = async (id: string, method = 'GET', suffix = '') => {
    const r = await fetch('/admin/invite/' + id + suffix, { method, headers, cache: 'no-store' });
    if (!r.ok) throw Error(await r.text());
    return r.json();
  };
  const viewers = async (id: string) => {
    const rows: { id: number; name: string | null }[] = await access(id);
    if (id !== project.value) return;
    el('#viewers').replaceChildren(
      ...rows.map((row) => {
        const line = document.createElement('p');
        line.className = 'row';
        line.textContent = row.name ?? 'Ожидает регистрации';
        const revoke = document.createElement('button');
        revoke.className = 'btn sm revoke';
        revoke.textContent = 'Отозвать';
        revoke.onclick = run(async () => {
          await access(id, 'DELETE', '/' + row.id);
          el('#invitation').hidden = true;
          await viewers(id);
        });
        line.append(revoke);
        return line;
      }),
    );
  };
  el('#invite').onclick = run(async () => {
    const id = project.value;
    const { invite } = await access(id, 'POST');
    if (id !== project.value) return;
    link.value = location.origin + '/admin#invite=' + invite;
    el('#invitation').hidden = false;
    await viewers(id);
  });
  el('#copy-link').onclick = run(async () => {
    link.select();
    await navigator.clipboard.writeText(link.value);
    notice.textContent = 'Ссылка скопирована';
  });
  const refresh = async () => {
    const current = ++revision;
    const id = project.value;
    const saved = !!projects[id]?.origin;
    void visits.show(saved ? id : '', readonly);
    let data: Report;
    try {
      data = saved ? ((await api('/' + id)) as Report) : { trace: [], events: [], usage: [] };
    } catch (error) {
      if (current !== revision) return;
      text('#loading', 'Не удалось загрузить отчёты. Нажмите «Обновить».');
      throw error;
    }
    if (current !== revision) return;
    report = data;
    el('#loading').hidden = true;
    el<HTMLButtonElement>('#export').disabled = false;
    overview(report, Number(projects[id]?.monthly ?? 1));
    tasks(report);
    renderEvents(report, el<HTMLSelectElement>('#author').value);
    renderUsage(report);
    navigate();
    if (!readonly && saved) {
      await transcripts(el('#trace-list'), headers).show(id);
      if (project.value === id) await viewers(id);
      if (project.value === id) navigate();
    }
  };
  const select = async () => {
    const id = project.value;
    text('#binding', '');
    el('#invitation').hidden = true;
    el('#viewers').replaceChildren();
    link.value = '';
    el('#trace-list').replaceChildren();
    const p = projects[id];
    if (!p) return;
    text('#context', p.origin || 'Новый сайт');
    for (const heading of document.querySelectorAll<HTMLElement>('section > h2'))
      heading.dataset.domain = p.origin || 'Новый сайт';
    text('#guest-domain', p.origin || 'Сначала сохраните сайт');
    report = null;
    text('#loading', 'Загружаем отчёты…');
    el('#loading').hidden = false;
    el<HTMLButtonElement>('#export').disabled = true;
    el<HTMLButtonElement>('#invite').disabled = !p.origin;
    setup.show(id, p);
    await refresh();
  };
  const open = async () => {
    const d = (await api()) as Catalog;
    projects = d.projects;
    readonly = !!d.readonly;
    for (const selector of ['#setup', '#access', '#trace']) {
      el(selector).hidden = readonly;
      el(`.side a[href="${selector}"]`).hidden = readonly;
    }
    el('#new').hidden = readonly;
    login.reset();
    login.hidden = true;
    el('main').hidden = false;
    for (const [id, p] of Object.entries(projects))
      project.add(new Option(`${p.origin} · ${id}`, id));
    for (const m of d.models) el<HTMLSelectElement>('#models').add(new Option(m.model, m.model));
    if (!readonly) agents(headers, notice);
    await select();
  };
  login.onsubmit = run(async () => {
    const r = await fetch('/admin/session', {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...Object.fromEntries(new FormData(login)), invite: invitation }),
    });
    if (!r.ok) throw Error(await r.text());
    if (invitation) history.replaceState(null, '', '/admin');
    await open();
  });
  if (invitation) {
    login.hidden = false;
    text('#login-title', 'Придумайте логин и пароль');
    text('#login button', 'Принять приглашение');
    el<HTMLInputElement>('#password').autocomplete = 'new-password';
  } else
    void open().catch((err: Error) => {
      login.hidden = !el('main').hidden;
      notice.textContent = err.message;
    });
  el('#new').onclick = run(async () => {
    const base = projects[project.value];
    if (!base) return;
    const id = crypto.randomUUID();
    projects[id] = {
      ...base,
      origin: '',
      instructions: '',
      rybbit: '',
      analytics: false,
      enabled: true,
    };
    project.add(new Option('Новый сайт', id));
    project.value = id;
    await select();
    location.hash = '#setup';
    setup.focus();
  });
  form.onsubmit = run(async (event) => {
    const id = project.value;
    const fields = setup.read();
    if (!fields || readonly) return;
    const old = projects[id];
    const p = { ...fields, rybbit: old?.origin === fields.origin ? (old.rybbit ?? '') : '' };
    await api('/' + id, p);
    projects[id] = p;
    if (project.value !== id) return;
    const result =
      (event as SubmitEvent).submitter?.id === 'enable-traffic' ? await visits.enable(id) : null;
    if (result?.tracker) projects[id] = { ...p, analytics: true, rybbit: result.tracker };
    if (project.value !== id) return;
    if (project.selectedOptions[0]) project.selectedOptions[0].textContent = `${p.origin} · ${id}`;
    await select();
    if (project.value === id) {
      text('#binding', result?.message ?? '');
      notice.textContent = result?.message ?? 'Сохранено';
    }
  });
  project.onchange = run(select);
  el('#refresh').onclick = run(refresh);
  el('#logout').onclick = run(async () => {
    const r = await fetch('/admin/session', { method: 'DELETE', headers });
    if (!r.ok) throw Error(await r.text());
    location.reload();
  });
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
  const navigate = () => {
    if (el('main').hidden) return;
    const requested = links.find((a) => a.hash === location.hash);
    const active = requested && !requested.hidden ? requested : links[0]!;
    if (requested?.hidden) history.replaceState(null, '', active.hash);
    for (const a of links) {
      if (a === active) a.setAttribute('aria-current', 'location');
      else a.removeAttribute('aria-current');
    }
    text('#heading', active.textContent ?? 'Обзор');
    el('#period').hidden = ['#access', '#setup'].includes(active.hash);
    if (requested) {
      if (active.hash === '#access' && !el('#consent').hidden)
        el('#consent').scrollIntoView({ block: 'center' });
      else el(active.hash === '#overview' ? '.bar' : active.hash).scrollIntoView();
    }
  };
  window.addEventListener('hashchange', navigate);
  for (const link of links)
    link.onclick = (event) => {
      if (link.hash === location.hash && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        navigate();
      }
    };
}

// Render the cabinet's own charts without opening an authenticated session.
if (location.pathname === '/landing/report') {
  overview(exampleReport(), 10000);
  document.body.replaceChildren(el('#overview .grid3'));
} else mount();
