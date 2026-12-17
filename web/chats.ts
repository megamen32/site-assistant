import type { Line } from './feed';
import type { storage } from './api';

type Thread = { id: string; title: string; lines: Line[] };
const empty = (): Thread => ({ id: crypto.randomUUID(), title: '', lines: [] });
function read(key: string | null): Thread[] {
  if (!key) return [];
  try {
    const data: Thread[] = JSON.parse(localStorage.getItem(key) ?? '[]');
    return data
      .filter(
        (t) =>
          typeof t?.id === 'string' &&
          typeof t.title === 'string' &&
          Array.isArray(t.lines) &&
          t.lines.every(
            (l) =>
              typeof l?.text === 'string' &&
              ['user', 'assistant', 'step', 'markdown'].includes(l.who),
          ),
      )
      .slice(0, 20);
  } catch {
    return [];
  }
}

export function chats(
  root: ShadowRoot,
  key: string | null,
  session: ReturnType<typeof storage>,
  show: (lines: Line[]) => void,
) {
  const menu = root.querySelector<HTMLSelectElement>('#history')!;
  const add = root.querySelector<HTMLButtonElement>('#new-chat')!;
  const remove = root.querySelector<HTMLButtonElement>('#delete-chat')!;
  let threads: Thread[] = [];
  let current = empty();
  const store = () => {
    try {
      if (key) localStorage.setItem(key, JSON.stringify(threads));
    } catch {
      /* In-memory chats still work. */
    }
  };
  function options() {
    menu.replaceChildren(...threads.map((t) => new Option(t.title, t.id)));
    if (!current.lines.length) menu.prepend(new Option('История чатов', current.id));
    menu.value = current.id;
    remove.hidden = !current.lines.length;
  }
  function choose(thread: Thread) {
    current = thread;
    session.set(':thread', thread.id);
    options();
    show(thread.lines);
  }
  function restore() {
    if (key) threads = read(key);
    const id = session.get(':thread');
    choose((id ? threads.find((t) => t.id === id) : threads[0]) ?? empty());
  }
  restore();
  menu.onchange = () => choose(threads.find((t) => t.id === menu.value) ?? empty());
  add.onclick = () => choose(empty());
  remove.onclick = () => {
    threads = (key ? read(key) : threads).filter((t) => t.id !== current.id);
    store();
    choose(threads[0] ?? empty());
  };
  return {
    restore,
    save(line: Line) {
      current.title ||= line.text.trim().slice(0, 60);
      current.lines = [...current.lines, line].slice(-60);
      threads = [current, ...(key ? read(key) : threads).filter((t) => t.id !== current.id)].slice(
        0,
        20,
      );
      store();
      options();
    },
    busy(on: boolean) {
      menu.disabled = add.disabled = remove.disabled = on;
    },
  };
}
