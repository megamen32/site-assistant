import type { analytics } from './api';

const labels = {
  model: 'Модель',
  text: 'Текст',
  controls: 'Элементы',
  history: 'История',
  images: 'Изображения',
  tools: 'Предложено',
  requests: 'Запрошено',
  arguments: 'Аргументы',
  execution: 'Выполнение',
  verification: 'Проверка',
  errors: 'Ошибки',
  time: 'Время',
  input: 'Входные токены',
  output: 'Выходные токены',
  tokens: 'Всего токенов',
  cost: 'Стоимость',
};
type Key = keyof typeof labels;
type Fields = Partial<Record<Key, string | number>>;
export type CallSummary = {
  operation: string;
  status: number;
  ms: number;
  messages: number;
  images: number;
  tools: string[];
  requested: string[];
  completed?: string;
};
type Tool = { function: { name: string; arguments?: string } };
type Message = { role: string; content: string | { type: string; text?: string }[] | null };
type Request = { messages: Message[]; tools?: Tool[] };
type Reply = {
  choices?: { message?: { tool_calls?: Tool[] } }[];
  usage?: { prompt_tokens: number; completion_tokens: number };
  micro_usd?: number | null;
};
const keys = Object.keys(labels) as Key[];
const names = (tools: Tool[]) =>
  tools
    .map((t) => t.function?.name)
    .map((n) => (/^[\w-]{1,64}$/.test(n) ? n : 'unknown'))
    .slice(0, 32);
const list = (values: string[]) => values.join(', ') || '—';

// Argument names, target numbers and value types are sufficient to spot malformed actions.
function argumentsOf(tool: Tool): string {
  try {
    const args = JSON.parse(tool.function.arguments ?? '{}');
    if (!Array.isArray(args.steps)) return Object.keys(args).join(', ');
    return args.steps
      .map(
        (s: { id: number; value?: unknown }) =>
          `#${Number(s.id)}${s.value == null ? '' : ` (${typeof s.value})`}`,
      )
      .join(', ');
  } catch {
    return 'Некорректный формат';
  }
}

export function summarize(
  request: Request,
  reply: Reply,
  status: number,
  operation: string,
  ms: number,
) {
  const raw = reply.choices?.[0]?.message?.tool_calls;
  const calls = Array.isArray(raw) ? raw.filter((t) => t?.function) : [];
  const parts = request.messages.flatMap((m) =>
    typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : (m.content ?? []),
  );
  const call: CallSummary = {
    operation,
    status,
    ms,
    messages: request.messages.length,
    images: parts.filter((p) => p.type === 'image_url').length,
    tools: names(request.tools ?? []),
    requested: names(calls),
  };
  const fields: Fields = {
    text: `${parts.reduce((n, p) => n + (p.text?.length ?? 0), 0)} симв.`,
    history: request.messages.map((m) => m.role).join(' → '),
    images: call.images,
    tools: list(call.tools),
    requests: list(call.requested),
    time: `${ms} мс`,
    arguments: calls.length ? list(calls.map(argumentsOf)) : undefined,
    errors: status >= 400 ? `HTTP ${status}` : status === 0 ? 'Сеть недоступна' : undefined,
    input: reply.usage?.prompt_tokens,
    output: reply.usage?.completion_tokens,
    tokens: reply.usage ? reply.usage.prompt_tokens + reply.usage.completion_tokens : undefined,
    cost: reply.micro_usd == null ? 'Тариф не указан' : `$${(reply.micro_usd / 1e6).toFixed(6)}`,
  };
  return { call, fields };
}

export function diagnostics(root: ShadowRoot, script: HTMLScriptElement, dev: boolean) {
  const element = (id: string) => root.getElementById(id)!;
  const panel = element('diagnostics'),
    settings = element('diag-settings'),
    trace = element('trace');
  const flag = (name: string, fallback: boolean) => {
    const value = script.getAttribute(`data-${name}`);
    return value === 'true' || (value !== 'false' && fallback);
  };
  const visible = new Set(keys.filter((k) => flag(`diag-${k}`, dev)));
  const editable = keys.filter((k) => flag(`settings-${k}`, flag('settings', dev)));
  panel.hidden = !visible.size && !editable.length;
  settings.hidden = !editable.length;
  const tasks: { title: string; steps: { title: string; fields: Fields }[] }[] = [];
  let number = 0;

  function render() {
    element('usage').hidden = !visible.has('tokens');
    trace.replaceChildren();
    for (const [i, task] of tasks.entries()) {
      const section = document.createElement('details');
      section.open = i === 0;
      const heading = document.createElement('summary');
      heading.textContent = task.title;
      section.append(heading);
      for (const { title, fields } of task.steps) {
        const shown = keys.filter((k) => visible.has(k) && fields[k] !== undefined);
        if (!shown.length) continue;
        const article = document.createElement('article');
        const name = document.createElement('strong');
        name.textContent = title;
        article.append(name);
        for (const key of shown) {
          const row = document.createElement('div');
          row.textContent = `${labels[key]}: ${fields[key]}`;
          article.append(row);
        }
        section.append(article);
      }
      if (section.childElementCount > 1) trace.append(section);
    }
  }
  for (const key of editable) {
    const label = document.createElement('label'),
      input = document.createElement('input');
    input.type = 'checkbox';
    input.name = key;
    input.checked = visible.has(key);
    input.onchange = () => {
      if (input.checked) visible.add(key);
      else visible.delete(key);
      render();
    };
    label.append(input, labels[key]);
    settings.append(label);
  }
  render();
  function add(title: string, fields: Fields) {
    if (panel.hidden || !tasks[0]) return;
    tasks[0].steps.push({ title, fields });
    render();
  }
  return {
    add,
    reset() {
      tasks.length = 0;
      number = 0;
      render();
    },
    start() {
      if (panel.hidden) return;
      tasks.unshift({ title: `Задача ${++number}`, steps: [] });
      tasks.length = Math.min(tasks.length, 5);
      render();
    },
    observer(
      model: string,
      metrics: ReturnType<typeof analytics>,
      task: string,
    ): ObserveCall | undefined {
      if (panel.hidden && !metrics.enabled) return;
      return (request, reply, status, operation, ms, description, completed) => {
        const { call, fields } = summarize(request, reply, status, operation, ms);
        if (completed) {
          call.completed = completed;
          fields.execution = `MCP: ${completed}`;
        }
        metrics.event('inference', 'agent', task, undefined, call);
        if (!panel.hidden)
          add('Вызов модели', {
            ...fields,
            model,
            controls: request.messages.some(
              (m) =>
                m.role === 'system' &&
                typeof m.content === 'string' &&
                m.content.includes(description),
            )
              ? description
              : '—',
          });
      };
    },
  };
}

export type ObserveCall = (
  request: Request,
  reply: Reply,
  status: number,
  operation: string,
  ms: number,
  description: string,
  completed?: string,
) => void;
