// Demo of filling the trial form: types, selects, checks, then shows the
// final state. Strict DOM types; no network, no clicks, no import side effects.

export function preview(): () => void {
  const editor = document.querySelector<HTMLElement>('#editor')!;
  const pointer = document.querySelector<HTMLElement>('#pointer')!;
  const caption = document.querySelector<HTMLElement>('#caption')!;
  const title = document.querySelector<HTMLInputElement>('#title')!;
  const level = document.querySelector<HTMLSelectElement>('#level')!;
  const criterion = document.querySelector<HTMLInputElement>('#criterion')!;

  const timers: number[] = [];
  const set = (fn: () => void, ms: number) => timers.push(window.setTimeout(fn, ms));

  const movePointer = (el: HTMLElement) => {
    const editorRect = editor.getBoundingClientRect();
    const rect = el.getBoundingClientRect();
    if (el === criterion) {
      // center of the checkbox
      pointer.style.transform = `translate(${rect.left - editorRect.left + rect.width / 2}px, ${rect.top - editorRect.top + rect.height / 2}px)`;
    } else {
      // near right edge of input/select
      pointer.style.transform = `translate(${rect.right - editorRect.left - 8}px, ${rect.top - editorRect.top + rect.height / 2}px)`;
    }
  };

  const finish = () => {
    pointer.hidden = true;
    caption.textContent = 'Готово · заполнены три поля';
  };

  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduced) {
    title.value = 'Продажа CRM';
    level.value = 'Средняя';
    criterion.checked = true;
    pointer.hidden = true;
    caption.textContent = 'Готово · заполнены три поля';
    return () => {};
  }

  const text = 'Продажа CRM';
  set(() => {
    movePointer(title);
    pointer.hidden = false;
  }, 0);
  let t = 800;
  for (let i = 1; i <= text.length; i++) {
    set(() => {
      movePointer(title);
      title.value = text.slice(0, i);
      caption.textContent = 'Вводим название: Продажа CRM';
    }, t);
    t += 320;
  }
  set(() => {
    movePointer(level);
    level.value = 'Средняя';
    caption.textContent = 'Выбираем приоритет: Средняя';
  }, t + 400);
  t += 1200;
  set(() => {
    movePointer(criterion);
    criterion.checked = true;
    caption.textContent = 'Отмечаем критерий';
  }, t + 400);
  t += 800;
  set(finish, t + 400);

  return () => {
    timers.forEach(clearTimeout);
    title.value = '';
    level.value = '';
    criterion.checked = false;
    pointer.hidden = true;
    caption.textContent = '';
  };
}
