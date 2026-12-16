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
    const x = el === criterion ? rect.left + rect.width / 2 : rect.right - 28;
    pointer.style.transform = `translate(${x - editorRect.left}px, ${rect.top - editorRect.top + rect.height / 2}px)`;
    pointer.hidden = false;
  };

  const reset = () => {
    timers.forEach(clearTimeout);
    title.value = '';
    level.selectedIndex = 0;
    criterion.checked = false;
    pointer.hidden = true;
    caption.textContent = '';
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
    finish();
    return reset;
  }

  const text = 'Продажа CRM';
  movePointer(title);
  caption.textContent = 'Ввожу название сценария';
  for (let i = 1; i <= text.length; i++)
    set(
      () => {
        title.value = text.slice(0, i);
      },
      400 + i * 120,
    );
  set(() => {
    movePointer(level);
    caption.textContent = 'Выбираю среднюю сложность';
  }, 2100);
  set(() => {
    level.value = 'Средняя';
  }, 2600);
  set(() => {
    movePointer(criterion);
    caption.textContent = 'Включаю базовый анализ';
  }, 3300);
  set(() => {
    criterion.checked = true;
  }, 3800);
  set(finish, 4900);
  return reset;
}
