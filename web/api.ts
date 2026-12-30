import { record, type Control, type Settings, type Step, type Task } from './actions';
import type { CallSummary } from './diagnostics';

const invalid = 'Нет подтверждения от помощника. Проверьте страницу.';

function parseSettings(data: unknown): Settings {
  if (!record(data)) throw Error(invalid);
  const { name, analytics, steps, confirm } = data;
  if (
    typeof name !== 'string' ||
    typeof analytics !== 'boolean' ||
    typeof steps !== 'number' ||
    !Number.isInteger(steps) ||
    steps < 1 ||
    steps > 30 ||
    typeof confirm !== 'boolean'
  )
    throw Error(invalid);
  return {
    name,
    voice: data.voice === true,
    rybbit: typeof data.rybbit === 'string' ? data.rybbit : '',
    analytics,
    steps,
    confirm,
    agent: typeof data.agent === 'string' ? data.agent : undefined,
    requestBytes: typeof data.requestBytes === 'number' ? data.requestBytes : 65536,
    taskBudget: typeof data.taskBudget === 'number' ? data.taskBudget : undefined,
    agentOutput: typeof data.agentOutput === 'number' ? data.agentOutput : undefined,
    vision: Array.isArray(data.inputTypes) && data.inputTypes.includes('image'),
    context: typeof data.context === 'number' && data.context > 0 ? data.context : undefined,
  };
}

function parseStep(raw: unknown): Step {
  if (!record(raw) || typeof raw.id !== 'number' || !Number.isInteger(raw.id)) throw Error(invalid);
  const value = raw.value ?? null;
  if (value !== null && typeof value !== 'string' && typeof value !== 'boolean')
    throw Error(invalid);
  return { id: raw.id, value };
}

function parsePlan(raw: unknown) {
  if (!record(raw) || !record(raw.plan)) throw Error(invalid);
  const { steps, message, more } = raw.plan;
  if (!Array.isArray(steps) || typeof message !== 'string' || typeof more !== 'boolean')
    throw Error(invalid);
  const tokens =
    typeof raw.input === 'number' && typeof raw.output === 'number' ? raw.input + raw.output : null;
  return { steps: steps.map(parseStep), message, more, tokens };
}

export function connect(api: URL) {
  async function send(
    route: 'config' | 'plan' | 'events',
    data: unknown,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const res = await fetch(new URL(route, api), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal,
      keepalive: route === 'events',
    });
    if (res.status === 429) throw Error('Достигнут лимит или модель занята. Попробуйте позже.');
    if (res.status === 403) throw Error('Помощник отключён владельцем.');
    if (!res.ok) throw Error(invalid);
    return res.json();
  }
  return {
    config: async (signal?: AbortSignal) => parseSettings(await send('config', {}, signal)),
    events: (batch: readonly Metric[]) => send('events', batch),
    plan: async (task: Task, nodes: readonly Control[], signal: AbortSignal) =>
      parsePlan(await send('plan', { ...task, nodes, operation: crypto.randomUUID() }, signal)),
  };
}

export type Kind =
  | 'click'
  | 'change'
  | 'start'
  | 'feedback'
  | 'purpose'
  | 'verified'
  | 'stop'
  | 'paused'
  | 'failed'
  | 'answer'
  | 'unknown'
  | 'inference';
export type Metric = Readonly<{
  call?: CallSummary;
  kind: Kind;
  author: 'human' | 'agent' | 'widget' | 'unknown';
  visit: string;
  id: string;
  target: string;
  screen: string;
  task: string;
}>;

export function storage(key: string | null) {
  return {
    get(k: string) {
      if (!key) return null;
      try {
        return sessionStorage.getItem(key + k);
      } catch {
        return null;
      }
    },
    set(k: string, v: string) {
      if (!key) return;
      try {
        sessionStorage.setItem(key + k, v);
      } catch {}
    },
    remove(k: string) {
      if (!key) return;
      try {
        sessionStorage.removeItem(key + k);
      } catch {}
    },
  };
}

const tag = (node: Element, fallback: string) => {
  const id = node.getAttribute('data-sa-id');
  return id && /^[a-z][\w-]{0,47}$/i.test(id) ? id : fallback;
};

function metricId(el?: Element) {
  if (!el) return 'none';
  const path: string[] = [];
  for (let n: Element | null = el; n && path.length < 8; n = n.parentElement)
    path.unshift(
      n.localName + ':' + Array.prototype.indexOf.call(n.parentElement?.children || [], n),
    );
  let hash = 0;
  for (const c of path.join('/')) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619);
  return tag(el, `el_${(hash >>> 0).toString(36)}`);
}

function track(site: string | undefined, consent: boolean, kind?: Kind) {
  if (
    !consent ||
    window !== window.top ||
    !site ||
    !/^[a-f0-9]{12}$/i.test(site) ||
    'rybbit' in window ||
    document.querySelector('script[data-site-id]')
  )
    return;
  const body = {
    site_id: site,
    hostname: location.hostname,
    pathname: location.pathname.replace(/\/[^/]*[0-9@%][^/]*/g, '/_'),
    referrer: document.referrer ? new URL(document.referrer).origin : '',
    language: navigator.language,
    screenWidth: screen.width,
    screenHeight: screen.height,
    type: kind ? 'custom_event' : 'pageview',
    event_name: kind ? `assistant_${kind}` : '',
  };
  void fetch('https://rybbit.bezrabotnyi.com/api/track', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    keepalive: true,
  }).catch(() => {});
}

// Landing and SDK are separate bundles. The widget owns consent once installed.
type Views = { site?: string; consent: boolean; widget: boolean; path: string; counted: boolean };
const viewsKey = Symbol.for('site-assistant.pageviews');
export function pageviews(site: string | undefined, consent: boolean, widget = false) {
  if (window !== window.top) return;
  const host = window as Window & { [viewsKey]?: Views };
  const previous = host[viewsKey];
  if (previous?.widget && !widget) return;
  const state = previous ?? { path: location.pathname, counted: false, site, consent, widget };
  Object.assign(state, { site, consent, widget });
  function view() {
    if (location.pathname !== state.path) {
      state.path = location.pathname;
      state.counted = false;
    }
    if (!state.counted && state.consent && state.site) {
      state.counted = true;
      track(state.site, true);
    }
  }
  if (!previous) {
    host[viewsKey] = state;
    if (window.navigation) window.navigation.addEventListener('currententrychange', view);
    else {
      window.addEventListener('popstate', view);
      for (const key of ['pushState', 'replaceState'] as const) {
        const original = history[key];
        history[key] = function (...args) {
          original.apply(this, args);
          view();
        };
      }
    }
  }
  view();
}
export function analytics(
  mount: HTMLElement,
  enabled: boolean,
  session: ReturnType<typeof storage>,
  send: ReturnType<typeof connect>['events'],
  site?: string,
) {
  let timer: number | undefined;
  let consent = enabled && session.get(':consent') !== 'off';
  const queue: Metric[] = [];
  const visit = session.get(':visit') || crypto.randomUUID();
  pageviews(site, consent, true);
  function survey(task?: string) {
    const box = mount.shadowRoot?.querySelector<HTMLElement>('#survey');
    if (!box) return;
    box.hidden = !task || !consent;
    for (const kind of ['purpose', 'feedback'] as const) {
      const input = box.querySelector<HTMLSelectElement>('#' + kind);
      if (!input) continue;
      input.value = '';
      input.onchange = () => {
        if (task && input.value) {
          event(kind, 'widget', task, undefined, undefined, input.value);
          flush();
        }
      };
    }
  }
  function flush() {
    clearTimeout(timer);
    if (!queue.length || !consent) return;
    send(queue.splice(0, 40)).catch(() => {});
    if (queue.length) timer = window.setTimeout(flush, 250);
  }
  function event(
    kind: Kind,
    author: Metric['author'],
    task?: string,
    el?: Element,
    call?: CallSummary,
    label?: string,
  ) {
    if (!consent) return;
    if (author === 'widget' && kind !== 'purpose' && kind !== 'feedback')
      survey(kind === 'start' || kind === 'paused' ? undefined : task);
    session.set(':visit', visit);
    const item = {
      call,
      kind,
      author,
      visit,
      id: crypto.randomUUID(),
      target: label ?? metricId(el),
      screen: tag(document.body, 'page'),
      task: task || 'none',
    };
    queue.push(item);
    if (author === 'widget' && kind !== 'feedback' && kind !== 'purpose')
      track(site, consent, kind);
    if (queue.length === 1) timer = window.setTimeout(flush, 300);
    if (queue.length >= 40) flush();
    mount.dispatchEvent(new CustomEvent('site-assistant:event', { detail: { ...item } }));
  }
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) flush();
  });
  mount.addEventListener('site-assistant:consent', (e) => {
    consent = enabled && e instanceof CustomEvent && e.detail === true;
    session.set(':consent', consent ? 'on' : 'off');
    pageviews(site, consent, true);
    if (!consent) {
      queue.length = 0;
      survey();
    }
  });
  return {
    event,
    start: (task: string, mode: Task['mode']) =>
      event('start', 'widget', task, undefined, undefined, mode),
    flush,
    get enabled() {
      return consent;
    },
  };
}
