import type { Control, Role, Value } from './actions';
import type { Catalog, Command, Outcome, Scope } from '../vendor/contract';

type Page = {
  snapshot(): Scope;
  execute(command: Command): Promise<Outcome>;
  edit(scope: Scope & { operationId: string }, selector: string, value: Value): Promise<Outcome>;
};

// The pinned Embedded bundle runs in the widget's private script scope.
declare const driver: {
  catalog: Catalog;
  snapshot(doc: Document): { nodes: readonly { selector: string; disabled: boolean }[] };
  connect(options: { version: 1; document: Document; sessionId: string; tabId: number }): Page;
  paintCursor(action: 'move', x: number, y: number): boolean;
};
export const catalog = driver.catalog;

export const connectPage = (project: string) =>
  driver.connect({ version: 1, document, sessionId: `site-assistant:${project}`, tabId: 1 });

export type Target = Readonly<{
  node: Control;
  el: HTMLElement;
  selector: string;
  initial: Value;
  group?: string;
}>;

const label = (el: Element) =>
  'labels' in el &&
  (el instanceof HTMLInputElement ||
    el instanceof HTMLSelectElement ||
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLButtonElement)
    ? el.labels?.[0]
    : null;

export function privateControl(el: Element) {
  const excluded = el.closest('[data-sa-private],[inert],[aria-hidden=true],[aria-disabled=true]');
  if (
    excluded ||
    el.matches(
      'input[type=password],input[type=file],input[type=hidden],[autocomplete^="cc-"],[autocomplete*=password],[autocomplete=one-time-code]',
    )
  )
    return true;
  const identity = ['id', 'name', 'placeholder', 'autocomplete', 'aria-label'].map((key) =>
    el.getAttribute(key),
  );
  return /password|passwd|otp|cvc|cvv|credit.?card|card.?number|парол|пин.?код|номер карты|код подтверждения/i.test(
    [...identity, label(el)?.textContent].join(' '),
  );
}

const roles: readonly [Role, string][] = [
  ['check', 'input[type=checkbox],input[type=radio],[role=checkbox],[role=switch]'],
  ['select', 'select'],
  ['link', 'a[href],[role=link]'],
  ['button', 'button,summary,[role=button],input[type=submit],input[type=button]'],
  [
    'text',
    'input:not([type]),input[type=text],input[type=search],input[type=email],input[type=number],input[type=tel],input[type=url],textarea,[contenteditable=true]',
  ],
];

function nameOf(el: HTMLElement, role: Role) {
  const labelled = el
    .getAttribute('aria-labelledby')
    ?.split(/\s+/)
    .map((id) => document.getElementById(id)?.textContent)
    .join(' ');
  const name =
    el.getAttribute('aria-label') ||
    labelled ||
    label(el)?.innerText ||
    el.getAttribute('placeholder') ||
    el.title ||
    (role === 'button' || role === 'link' ? el.innerText : '') ||
    el.getAttribute('name') ||
    '';
  return name.replace(/\s+/g, ' ').trim().slice(0, 100);
}

function stateOf(el: HTMLElement, role: Role): Value {
  switch (role) {
    case 'check':
      return el instanceof HTMLInputElement
        ? el.checked
        : (el.getAttribute('aria-checked') ?? el.getAttribute('aria-pressed')) === 'true';
    case 'select':
      return el instanceof HTMLSelectElement ? (el.selectedOptions[0]?.label ?? null) : null;
    case 'text':
      return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
        ? el.value
        : el.textContent;
    case 'link':
      return el instanceof HTMLAnchorElement ? el.href : null;
    case 'button':
      return el.getAttribute('formaction') ?? el.closest('form')?.action ?? null;
  }
}

function target(selector: string, id: number): Target | null {
  const el = document.querySelector(selector);
  if (
    !(el instanceof HTMLElement) ||
    privateControl(el) ||
    el.matches(':disabled,[readonly],[aria-readonly=true]')
  )
    return null;
  const group = el.matches('button[type=button][aria-pressed=false]:not([aria-checked])')
    ? el.dataset.saGroup?.trim()
    : undefined;
  const role = group ? 'check' : roles.find(([, s]) => el.matches(s))?.[0];
  if (!role) return null;
  const name = nameOf(el, group ? 'button' : role);
  if (!name) return null;
  const initial = stateOf(el, role);
  const options =
    el instanceof HTMLSelectElement
      ? [...el.options]
          .filter((o) => !o.matches(':disabled'))
          .slice(0, 40)
          .map((o) => o.label.slice(0, 100))
      : undefined;
  const node = {
    id,
    role,
    name,
    checked: typeof initial === 'boolean' ? initial : undefined,
    options,
  };
  return { node, el, selector, initial, group };
}

export function observe(limit = 120): ReadonlyMap<number, Target> {
  const result = new Map<number, Target>();
  for (const entry of driver.snapshot(document).nodes) {
    if (entry.disabled) continue;
    const item = target(entry.selector, result.size + 1);
    if (item) result.set(item.node.id, item);
    if (result.size === limit) break;
  }
  return result;
}

export function matches({ el, node }: Target, value: Value) {
  return el.isConnected && value !== null && stateOf(el, node.role) === value;
}

export function recheck(t: Target, address: string) {
  const next = target(t.selector, t.node.id);
  if (
    location.href !== address ||
    !next ||
    next.el !== t.el ||
    next.initial !== t.initial ||
    next.group !== t.group ||
    next.node.name !== t.node.name ||
    next.node.role !== t.node.role ||
    !t.el.getClientRects().length
  )
    throw Error('Выбранный элемент изменился. Проверьте страницу.');
  const { el } = t;
  if (
    el instanceof HTMLAnchorElement &&
    (el.origin !== location.origin ||
      (el.target && el.target !== '_self') ||
      el.hasAttribute('download'))
  )
    throw Error('Переход за пределы этой вкладки доступен вручную.');
}

export function point(
  el: HTMLElement,
  panel: HTMLElement,
  mount: HTMLElement,
  previous?: { x: number; y: number },
) {
  if (!previous)
    el.scrollIntoView({ block: el.dataset.saGroup ? 'center' : 'nearest', behavior: 'instant' });
  const box = el.getBoundingClientRect();
  const x = (Math.max(0, box.left) + Math.min(innerWidth, box.right)) / 2;
  const y = (Math.max(0, box.top) + Math.min(innerHeight, box.bottom)) / 2;
  if (el.dataset.saGroup || document.elementFromPoint(x, y) === mount)
    panel.classList.add('acting');
  panel.classList.toggle('above', y > innerHeight / 2);
  if (previous?.x !== x || previous.y !== y) driver.paintCursor('move', x, y);
  return { x, y };
}

export function highlight(
  el: HTMLElement,
  panel: HTMLElement,
  mount: HTMLElement,
  removed: () => void,
) {
  const outline = el.animate(
    { outline: ['3px solid #a855f7', '3px solid #a855f7'], outlineOffset: ['3px', '3px'] },
    { duration: 1000, iterations: Infinity },
  );
  let aim = point(el, panel, mount);
  const follow = () => {
    if (!el.isConnected) return removed();
    aim = point(el, panel, mount, aim);
    frameId = requestAnimationFrame(follow);
  };
  let frameId = requestAnimationFrame(follow);
  return () => {
    cancelAnimationFrame(frameId);
    outline.cancel();
  };
}

function optionValue(el: HTMLSelectElement, label: string) {
  const enabled = [...el.options].filter((o) => !o.matches(':disabled'));
  const choices = enabled.filter((o) => o.label === label);
  const choice = choices[0];
  if (
    !choice ||
    choices.length !== 1 ||
    enabled.some((o) => o !== choice && o.value === choice.value)
  )
    throw Error('Вариант не найден однозначно.');
  return choice.value;
}

export function apply(
  page: Page,
  { tabId, documentId, revision }: Scope,
  operationId: string,
  { el, selector }: Target,
  value: Value,
) {
  const scope = { tabId, documentId, revision, operationId };
  return page.edit(
    scope,
    selector,
    el instanceof HTMLSelectElement && typeof value === 'string' ? optionValue(el, value) : value,
  );
}
