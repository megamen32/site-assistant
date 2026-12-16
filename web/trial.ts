import { preview } from './preview';

const editor = document.querySelector<HTMLElement>('#editor')!;
const example = document.querySelector<HTMLElement>('#example')!;
const live = document.querySelector<HTMLButtonElement>('#live')!;
const replay = document.querySelector<HTMLButtonElement>('#replay')!;
const caption = document.querySelector<HTMLElement>('#caption')!;
let reset: (() => void) | undefined;
const play = () => {
  observer.disconnect();
  reset?.();
  reset = preview();
};
const observer = new IntersectionObserver(
  ([entry]) => {
    if (entry && entry.intersectionRatio >= 0.45 && !live.disabled) play();
  },
  { threshold: 0.45 },
);
observer.observe(editor);
replay.onclick = play;

const inlineTheme = `
  :host {position:static; color-scheme:dark;color:#f6f3eb;font:16px/1.4 Arial,sans-serif;min-width:0}
  #panel {width:100%;height:auto;border-radius:16px;background:#141311;border-color:#494134;box-shadow:none}
  header,#close {display:none}
  #feed {flex:none;min-height:0;max-height:140px;padding:12px 16px 0;mask-image:linear-gradient(transparent,black 10px)}
  .assistant,.user {background:none;margin:0;padding:0 0 8px}
  .user,#status,#usage,.step {color:#f0c992}
  #usage {text-align:right}
  footer {border:none;padding:12px 16px 16px}
  textarea,select {background:#090909;border-color:#494134}
  textarea {height:6em;resize:none}
  select {padding:6px;max-width:48%}
  #send {color:#161310;background:#f0c992}
  #question {background:#30271b}
  #stop,#yes {color:#171410;background:#f6f3eb}
  #send:disabled {display:none}
`;

live.onclick = () => {
  observer.disconnect();
  reset?.();
  live.disabled = true;
  replay.hidden = true;
  caption.textContent = 'Подключаю помощника…';
  const script = document.createElement('script');
  script.src = '/v1.js';
  script.dataset.project = 'demo';
  script.dataset.analytics = 'off';
  script.dataset.storage = 'off';
  const unavailable = () => {
    caption.textContent = 'Помощник недоступен. Попробуйте ещё раз.';
    live.disabled = false;
    replay.hidden = false;
  };
  script.onerror = unavailable;
  script.addEventListener(
    'site-assistant:installed',
    () => {
      const root = document.querySelector('site-assistant-widget')?.shadowRoot;
      const goal = root?.querySelector<HTMLTextAreaElement>('#goal');
      if (!root || !goal) return unavailable();
      const theme = document.createElement('style');
      theme.textContent = inlineTheme;
      root.append(theme);
      editor.inert = false;
      example.hidden = true;
      root.querySelector<HTMLElement>('.assistant')!.textContent =
        'Живой запуск · Измените задание или отправьте пример. Используйте вымышленные данные.';
      goal.value = example.querySelector('blockquote')!.textContent.trim().replace(/\s+/g, ' ');
      root.querySelector<HTMLButtonElement>('#launcher')!.click();
    },
    { once: true },
  );
  document.head.append(script);
};
