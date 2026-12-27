// Полные транскрипты проекта: список задач и разворот запросов к модели.
type Row = {
  id: number;
  task: string;
  at: number;
  model: string | null;
  tokens: number | null;
  status: string;
};
type Message = {
  role: string;
  content?: unknown;
  tool_calls?: { id: string; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
};

const text = (value: unknown): string => {
  if (typeof value === 'string') return value;
  if (Array.isArray(value))
    return value
      .map((part) =>
        part?.type === 'text'
          ? part.text
          : part?.type === 'image_url'
            ? '[изображение]'
            : JSON.stringify(part),
      )
      .join('\n');
  return JSON.stringify(value);
};

const block = (label: string, body: string) => {
  const line = document.createElement('div');
  line.textContent = `— ${label} —`;
  const pre = document.createElement('pre');
  pre.textContent = body;
  pre.style.cssText = 'white-space:pre-wrap;word-break:break-word;margin:4px 0';
  line.append(pre);
  return line;
};

const message = (m: Message) => {
  const parts = [block(m.role, text(m.content))];
  for (const call of m.tool_calls ?? [])
    parts.push(block(`вызов ${call.function.name}`, call.function.arguments));
  if (m.tool_call_id) parts.push(block('результат инструмента', text(m.content)));
  return parts;
};

export function transcripts(container: HTMLElement, headers: HeadersInit) {
  const read = async (path: string) => {
    const response = await fetch(`/admin/transcripts/${path}`, { headers, cache: 'no-store' });
    if (!response.ok)
      throw Error(
        response.status === 403
          ? 'Нет доступа к истории. Войдите заново.'
          : 'Не удалось загрузить историю.',
      );
    return response.json();
  };
  const load = async (project: string, id: number, into: HTMLElement) => {
    const full = await read(`${project}/${id}`);
    const { messages } = full.request;
    into.replaceChildren(
      ...messages.flatMap(message),
      block('ответ', JSON.stringify(full.response, null, 1).slice(0, 6000)),
    );
  };
  return {
    show: async (project: string) => {
      const rows: Row[] = await read(project);
      if (document.querySelector<HTMLSelectElement>('#project')?.value !== project) return;
      container.replaceChildren(
        ...rows.map((row) => {
          const details = document.createElement('details');
          const title = document.createElement('summary');
          title.textContent = `${new Date(row.at * 1000).toLocaleString()} · ${row.task} · ${
            row.model ?? ''
          } · ${row.tokens ?? 0} токенов · ${row.status}`;
          details.append(title);
          details.ontoggle = () => {
            if (!details.open || details.dataset.loaded) return;
            details.dataset.loaded = '1';
            void load(project, row.id, details).catch(() => {
              details.dataset.loaded = '';
              title.textContent += ' · не удалось открыть';
            });
          };
          return details;
        }),
      );
      if (!rows.length) {
        const empty = document.createElement('p');
        empty.textContent = 'Пока нет записей.';
        container.append(empty);
      }
    },
  };
}
