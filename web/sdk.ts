import { maySkipPrompt, mountHost, type HostScript } from './host';
import { continuation, restoreContinuation } from './continuation';
import { dictation } from './voice';
import { meter } from './context-meter';
import {
  actionFor,
  eventSource,
  isMode,
  outcome,
  promptFor,
  type Task,
  type InterruptedCall,
  type Step,
} from './actions';
import { analytics, connect, storage, type Kind } from './api';
import { chats } from './chats';
import { diagnostics } from './diagnostics';
import { messages, type Line } from './feed';
import {
  apply,
  connectPage,
  highlight,
  matches,
  point,
  privateControl,
  recheck,
  type Target,
} from './controls';
import type { Scope } from '../vendor/contract';
import { expandSelection, validateSteps } from './groups';
import { bind, frame } from './catalog';
import template from './widget.html';

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
type Run = {
  task: string;
  controller: AbortController;
  call?: InterruptedCall;
  pending?: Task;
  navigation?: AbortSignal;
};
type Guide = { el: Element; check: (kind: string) => void };

async function install(script: HostScript, project: string) {
  const host = script.siteAssistantHost;
  if (!document.body)
    await new Promise<void>((resolve) =>
      document.addEventListener('DOMContentLoaded', () => resolve(), { once: true }),
    );
  if (host?.signal.aborted || document.querySelector('site-assistant-widget')) return;
  const url = new URL(`/v1/${project}/`, script.src);
  const api = connect(url);
  const key = script.dataset.storage === 'off' ? null : `sa:${url.origin}:${project}`;
  const session = storage(key);
  const mount = document.createElement('site-assistant-widget');
  const root = mount.attachShadow({ mode: 'open' });
  document.body.append(mount);
  const config = await api.config(host?.signal).catch(() => null);
  if (!config || (host && !config.agent) || host?.signal.aborted) {
    mount.remove();
    return;
  }
  const confirmClicks = config.confirm;
  const requestBytes = config.requestBytes;
  const modelId = config.agent;
  const vision = !!config.vision;
  const dev = new URL(script.src).pathname === '/dev.js';
  const agentUrl = new URL(dev ? '/dev-agent.js' : '/agent.js', url);
  let chat: ReturnType<typeof import('./agent').conversation> | undefined;
  const page = host ? null : connectPage(project);
  const limit = config.steps;
  const metrics = analytics(
    mount,
    config.analytics && script.dataset.analytics !== 'off',
    session,
    api.events,
    config.rybbit,
  );
  root.innerHTML = template;
  const trace = diagnostics(root, script, dev);
  function get<T extends HTMLElement>(selector: string, ctor: new () => T): T {
    const el = root.querySelector(selector);
    if (!(el instanceof ctor)) throw Error(`Missing widget element ${selector}`);
    return el;
  }
  const part = (s: string) => get(s, HTMLElement);
  const goal = get('#goal', HTMLTextAreaElement);
  const mode = get('#mode', HTMLSelectElement);
  const approvalButtons = root.querySelectorAll<HTMLButtonElement>('#approve button');
  let approval: string = 'always';
  function chooseApproval(value: string | null) {
    approval = value === 'auto' || value === 'standard' ? value : 'always';
    for (const button of approvalButtons)
      button.setAttribute('aria-pressed', String(button.value === approval));
  }
  chooseApproval(session.get(':approval'));
  for (const button of approvalButtons)
    button.onclick = () => {
      chooseApproval(button.value);
      session.set(':approval', approval);
    };
  const syncTheme = () => {
    mount.style.colorScheme =
      getComputedStyle(document.body).colorScheme === 'normal' ? 'light dark' : 'inherit';
  };
  syncTheme();
  const form = get('form', HTMLFormElement);
  const send = get('#send', HTMLButtonElement);
  const voice = dictation(get('#mic', HTMLButtonElement), goal, url, !!config.voice, status);
  const question = part('#question');
  const contextMeter = meter(part('#context-ring'), part('#context-info'), config);
  let previous: Line[] = [];
  const {
    say,
    answer: reply,
    render,
  } = messages(part('#feed'), new URL(dev ? '/dev-markdown.js' : '/markdown.js', url), (line) =>
    threads.save(line),
  );
  const threads = chats(root, key && key + ':chats', session, (lines) => {
    chat = undefined;
    previous = lines.slice(-12);
    contextMeter.reset();
    render(lines);
    goal.value = '';
    trace.reset();
    part('#usage').textContent = '';
    status('Готов помочь');
  });
  const yes = part('#yes');
  const launcher = part('#launcher');
  let active: Run | null = null;
  let guide: Guide | null = null;
  let issuing: Element | null = null;

  function setOpen(on: boolean, focus = true) {
    if (host && !on && active) stop();
    syncTheme();
    part('#panel').hidden = !on;
    launcher.hidden = !!host || on;
    host?.launcher.setAttribute('aria-expanded', String(on));
    session.set(':open', String(on));
    if (on) part('#feed').scrollTop = part('#feed').scrollHeight;
    if (focus) (on ? goal : (host?.launcher ?? launcher)).focus();
  }
  function status(text: string) {
    part('#status').textContent = text;
  }
  function busy(running: boolean) {
    if (!running) part('#panel').classList.remove('acting', 'above');
    send.disabled = running;
    voice.busy(running);
    mode.disabled = running;
    for (const button of approvalButtons) button.disabled = running;
    threads.busy(running);
    part('#stop').hidden = !running;
  }
  function stop(reason = 'Остановлено', kind: Kind = 'stop') {
    if (!active) return;
    const run = active;
    active = null;
    guide = null;
    run.controller.abort();
    session.remove(':resume');
    question.hidden = true;
    busy(false);
    status(reason);
    trace.add('Итог', { verification: reason });
    metrics.event(kind, 'widget', run.task);
    metrics.flush();
  }
  function human(e: Event) {
    if (
      e.composedPath().includes(mount) ||
      host?.launcher.contains(e.target as Node) ||
      !(e.target instanceof Element)
    )
      return;
    if (e.type === 'wheel') return;
    const el = e.target.closest(
      'button,input,select,textarea,summary,a,[role=button],[role=checkbox],[data-sa-id]',
    );
    // A native checkbox can emit trusted changes inside a scripted click.
    const source = eventSource({
      issued: !!issuing && (issuing === el || issuing.contains(e.target)),
      trusted: e.isTrusted,
    });
    if (!source) return;
    if (e.isTrusted && active && !guide)
      stop('Управление у вас. Уточните задачу, чтобы продолжить.', 'paused');
    if (!el || privateControl(el)) return;
    if (e.type === 'click' || (e.type === 'change' && !el.matches('[type=checkbox],[type=radio]')))
      metrics.event(e.type, source, active?.task, el);
    if (e.isTrusted && guide?.el === el) guide.check(e.type);
  }
  function assertRunning(run: Run) {
    if (active !== run || !mount.isConnected || document.hidden) throw Error('Остановлено');
  }
  function waitHuman(
    run: Run,
    prompt: string,
    guided?: { t: Target; value: Step['value'] },
    preview?: string,
  ) {
    if (maySkipPrompt(!!host, !!guided, approval)) return Promise.resolve();
    run.controller.signal.throwIfAborted();
    assertRunning(run);
    question.hidden = false;
    part('#prompt').textContent = prompt;
    if (preview) {
      const img = new Image();
      img.src = preview;
      img.style.cssText = 'display:block;max-width:100%;max-height:20vh';
      part('#prompt').append(img);
    }
    yes.hidden = !!guided;
    return new Promise<void>((resolve, reject) => {
      const { signal } = run.controller;
      const abort = () => reject(Error('Остановлено'));
      const finish = () => {
        signal.removeEventListener('abort', abort);
        question.hidden = true;
        guide = null;
        resolve();
      };
      if (guided)
        guide = {
          el: guided.t.el,
          check: (kind) => {
            if (guided.value == null ? kind === 'click' : matches(guided.t, guided.value)) finish();
          },
        };
      yes.onclick = () => {
        assertRunning(run);
        finish();
      };
      signal.addEventListener('abort', abort, { once: true });
    });
  }
  async function perform(
    run: Run,
    task: Task,
    t: Target,
    step: Step,
    address: string,
    more: boolean,
    scope: Scope,
    confirmed: boolean,
  ) {
    const { el, node, initial } = t;
    const { value } = step;
    recheck(t, address);
    const submit =
      el.matches('[type=submit],button:not([type])') &&
      el.matches('button,input') &&
      'form' in el &&
      !!el.form;
    const decision = actionFor({
      role: node.role,
      mode: task.mode,
      initial,
      value,
      submit,
      confirm: confirmClicks,
    });
    if (decision === 'skip') return;
    if (el.matches('input[type=radio]') && value === false)
      throw Error('Для смены варианта выберите другой ответ.');
    const navigates = node.role === 'link' || node.role === 'button';
    const click = navigates || node.role === 'check';
    const panel = part('#panel');
    const unavailable = () => {
      say(`«${node.name}»: элемент исчез, движется или перекрыт. Действие отменено.`);
      stop('Остановлено', 'failed');
    };
    status(node.name);
    const arm = () => {
      if (more && navigates) run.pending = { ...task, done: [...task.done, node.name] };
    };
    const settle = async () => {
      await delay(navigates ? 500 : 100);
      assertRunning(run);
      if (run.navigation) {
        const signal = AbortSignal.any([
          run.navigation,
          run.controller.signal,
          AbortSignal.timeout(45000),
        ]);
        if (!signal.aborted)
          await new Promise<void>((resolve) =>
            signal.addEventListener('abort', () => resolve(), { once: true }),
          );
        throw Error('Переход прерван. Проверьте страницу.');
      }
    };
    if (decision === 'guide') {
      const clear = highlight(el, panel, mount, unavailable);
      try {
        await waitHuman(run, promptFor(t.node, value, true), { t, value });
      } finally {
        clear();
      }
      arm();
      if (navigates) await settle();
      return;
    }
    let aim = point(el, panel, mount);
    if (!confirmed && (approval === 'always' || decision === 'confirm' || t.group))
      await waitHuman(run, promptFor(t.node, value, false));
    for (let attempt = 0; ; attempt++) {
      await delay(440);
      assertRunning(run);
      recheck(t, address);
      const next = point(el, panel, mount);
      const moved = next.x !== aim.x || next.y !== aim.y;
      aim = next;
      if (moved || !el.contains(document.elementFromPoint(aim.x, aim.y))) {
        if (attempt < 3) continue;
        return unavailable();
      }
      arm();
      issuing = el;
      try {
        const current = attempt || node.role === 'text' || t.group ? page!.snapshot() : scope;
        const result = await apply(page!, current, `${task.task}:${task.done.length}`, t, value);
        if (result.replayed || result.status === 'unknown') {
          say('Проверьте результат на сайте. Повторять действие не буду.');
          return stop('Требуется проверка', 'unknown');
        }
        if (
          result.status === 'stale' ||
          (result.status === 'blocked' && result.reason === 'Target is obscured')
        ) {
          delete run.pending;
          if (attempt < 3) continue;
          return unavailable();
        }
        if (result.status !== 'verified' && result.status !== 'applied')
          throw Error('Элемент изменился или недоступен. Проверьте страницу.');
        metrics.event(click ? 'click' : 'change', 'agent', run.task, el);
        break;
      } finally {
        issuing = null;
      }
    }
    await settle();
    if (navigates) {
      if (more && address === location.href && el.isConnected && el.matches('a[href]'))
        throw Error('Переход не подтверждён. Проверьте страницу.');
    } else if (!matches(t, value)) throw Error('Не удалось подтвердить изменение. Проверьте поле.');
  }

  async function start(initial: Task, interrupted?: InterruptedCall) {
    if (active || !initial.goal.trim()) return;
    const run: Run = {
      task: initial.task,
      controller: new AbortController(),
    };
    active = run;
    trace.start();
    busy(true);
    part('#usage').textContent = '';
    if (!initial.done.length) say(initial.goal, 'user');
    if (!initial.done.length) metrics.start(run.task, initial.mode);
    let task = initial;
    const edits: { target: Target; step: Step }[] = [];
    let clicked = false;
    try {
      if (task.done.length >= limit || interrupted?.remaining === 0)
        throw Error('Достигнут лимит шагов');
      status('Читаю страницу…');
      const execute = async (
        plan: Step[],
        { targets, groups, scope, address }: ReturnType<typeof frame>,
        more = !!modelId,
      ) => {
        const steps = validateSteps(targets, expandSelection(groups, plan));
        if (task.mode === 'explain' || task.done.length + steps.length > limit)
          throw Error(
            `Запрошено действий: ${steps.length}. Доступно: ${limit - task.done.length}. Сузьте выбор.`,
          );
        const first = targets.get(steps[0]?.id ?? -1);
        const batch =
          first?.group &&
          task.mode === 'do' &&
          steps.every((s) => targets.get(s.id)?.group === first.group);
        if (batch && first && approval !== 'auto') {
          status('Жду подтверждения');
          const label =
            typeof plan[0]?.value !== 'string' && groups.some((g) => g.id === plan[0]?.id)
              ? first.group
              : steps.map((s) => targets.get(s.id)?.node.name).join('; ');
          await waitHuman(run, `${label} — добавить ${steps.length}?`);
        }
        for (const step of steps) {
          assertRunning(run);
          const target = targets.get(step.id);
          if (!target) throw Error('Цель больше не доступна.');
          if (edits.some((e) => e.target.el === target.el))
            throw Error('Повтор изменения остановлен. Проверьте результат.');
          const { role, name } = target.node;
          const navigates = role === 'link' || role === 'button';
          if (navigates && task.done.includes(name))
            throw Error('Повторное нажатие отменено. Проверьте результат.');
          const current = step === steps[0] ? scope : page!.snapshot();
          await perform(run, task, target, step, address, more, current, !!batch);
          assertRunning(run);
          trace.add('Страница', {
            execution: `#${step.id} ${role}`,
            verification: navigates ? 'Нажатие, эффект неизвестен' : 'Состояние совпало',
          });
          if (navigates) clicked = true;
          else edits.push({ target, step });
          task = { ...task, done: [...task.done, name] };
          say(`${navigates ? 'Нажатие' : '✓'} ${name}`, 'step');
        }
        delete run.pending;
        if (batch) return `Verified: ${first?.group}, ${steps.length} selected.`;
        return clicked ? 'Click sent; outcome unknown.' : `Checked ${edits.length} fields.`;
      };
      if (modelId) {
        const agent: typeof import('./agent') = await import(agentUrl.href);
        assertRunning(run);
        chat ??= agent.conversation(
          url,
          modelId,
          limit,
          previous,
          config?.context || 16384,
          contextMeter.update,
          requestBytes,
        );
        let hostActed = false;
        const tools = host
          ?.tools({
            signal: run.controller.signal,
            confirm: (message) => waitHuman(run, message),
          })
          .map((tool) => ({
            ...tool,
            run: async (input: Record<string, unknown>) => {
              const result = await tool.run(input);
              if (!tool.readOnly) hostActed = true;
              return result;
            },
          }));
        const answer = await chat({
          task,
          interrupted,
          checkpoint: (call) => {
            run.call = call;
          },
          signal: run.controller.signal,
          ...(host
            ? {
                tools: () => tools!,
                refresh: () => 'Use the host tools for the desktop and its site windows.',
                takeImage: () => undefined,
              }
            : bind(
                page!,
                task.mode,
                limit,
                vision,
                execute,
                (message, preview) => waitHuman(run, message, undefined, preview),
                () => assertRunning(run),
                (name, verified) => {
                  if (!verified) clicked = true;
                  trace.add('Страница', {
                    execution: name,
                    verification: verified ? 'Прокрутка проверена' : 'Эффект неизвестен',
                  });
                },
              )),
          acted: () => clicked || edits.length > 0 || hostActed,
          observe: trace.observer(modelId, metrics, run.task),
        });
        assertRunning(run);
        const compact = answer.summary;
        if (compact)
          say(
            `Суммаризация: сжато ${compact.replaced} сообщений. «${(compact.text.split('\n')[0] ?? '').slice(0, 160)}…»`,
            'step',
          );
        part('#usage').textContent =
          answer.tokens !== undefined ? `${answer.tokens} токенов за запрос` : '';
        if (host || (!clicked && !edits.length)) {
          await reply(answer.text, run.controller.signal);
          stop('Ответ получен', 'answer');
          return;
        }
      } else {
        while (true) {
          if (task.done.length >= limit) throw Error('Достигнут лимит шагов');
          const current = frame(page!, 120),
            { nodes } = current;
          const plan = await api.plan(task, nodes, run.controller.signal);
          assertRunning(run);
          trace.add('План', {
            tokens: plan.tokens ?? undefined,
            controls: nodes.length,
            execution: `Шагов: ${plan.steps.length}`,
          });
          part('#usage').textContent =
            plan.tokens !== null ? `${plan.tokens} токенов за запрос` : '';
          if (!plan.steps.length) {
            await reply(plan.message, run.controller.signal);
            stop('Ответ получен', 'answer');
            return;
          }
          await execute(plan.steps, current, plan.more);
          if (!plan.more) break;
        }
      }
      const result = outcome({
        clicked,
        checks: edits.map(({ target, step }) => matches(target, step.value)),
      });
      if (result === 'failed') throw Error('Поля изменились. Проверьте результат.');
      if (result === 'unknown') {
        const action = task.mode === 'show' ? 'Вы нажали кнопку' : 'Нажатие отправлено';
        say(`${action}. Проверьте результат на сайте.`);
        stop('Требуется проверка', result);
      } else {
        say(
          edits.some((e) => e.target.group)
            ? `Проверено на странице: ${edits.length} из ${edits.length}.`
            : 'Проверил состояние полей на странице.',
        );
        stop('Проверено', result);
      }
    } catch (e) {
      if (active === run) {
        const message = e instanceof Error ? e.message : 'Ошибка выполнения';
        trace.add('Остановка', { errors: message });
        say(message);
        stop('Остановлено', 'failed');
      }
    }
  }

  mountHost(host, mount, part, setOpen, stop, () => voice.dispose());
  part('strong').textContent = part('#launcher span').textContent = config.name;
  const restorePanel = () => {
    const savedMode = session.get(':mode');
    if (isMode(savedMode)) mode.value = savedMode;
    setOpen(session.get(':open') === 'true', false);
  };
  mode.onchange = () => session.set(':mode', mode.value);
  restorePanel();
  window.addEventListener(
    'pageshow',
    (e) => {
      if (e.persisted) {
        stop();
        threads.restore();
        chooseApproval(session.get(':approval'));
        restorePanel();
      }
    },
    { signal: host?.signal },
  );
  launcher.onclick = () => setOpen(true);
  part('#close').onclick = () => setOpen(false);
  part('#stop').onclick = () => stop();
  form.onsubmit = (e) => {
    e.preventDefault();
    if (active || !isMode(mode.value)) return;
    const text = goal.value;
    goal.value = '';
    void start({ goal: text, mode: mode.value, task: crypto.randomUUID(), done: [] });
  };
  root.addEventListener('keydown', (e) => {
    if (!(e instanceof KeyboardEvent)) return;
    if (e.key === 'Escape') {
      if (active) stop();
      else setOpen(false);
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.target === goal) {
      e.preventDefault();
      form.requestSubmit();
    }
  });
  for (const type of ['pointerdown', 'keydown', 'click', 'input', 'change', 'wheel'])
    document.addEventListener(type, human, { capture: true, signal: host?.signal });
  continuation(
    () => active,
    () => {
      active = null;
      guide = null;
      question.hidden = true;
      busy(false);
    },
    session,
    host?.signal,
  );
  previous = restoreContinuation(session, !!modelId, previous, (initial, call) => {
    setOpen(true, false);
    say(`Переход после «${initial.done.at(-1)}». Проверяю новую страницу.`, 'step');
    void start(initial, call);
  });
}

const script = document.currentScript;
if (script instanceof HTMLScriptElement) {
  const project = script.dataset.project;
  if (project && /^[\w-]{1,64}$/.test(project))
    void install(script, project).then(() =>
      script.dispatchEvent(new Event('site-assistant:installed')),
    );
}
