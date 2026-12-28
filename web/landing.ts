import { focus } from './focus';
import { connect, storage, pageviews } from './api';

void connect(new URL('/v1/demo/', location.origin))
  .config()
  .then(({ analytics, rybbit }) => {
    pageviews(rybbit, analytics && storage(`sa:${location.origin}:demo`).get(':consent') !== 'off');
  })
  .catch(() => {});

const cases = [
  [
    'Где мой счёт за ноябрь?',
    'Помощник показал ссылку. Скачивание ноябрьского счёта завершено.',
    'Вынести ссылку к заказу. Сравнить, сколько клиентов скачает счёт без подсказки.',
  ],
  [
    'Вижу счёт, но скачать не могу.',
    'Сайт отказал в доступе. У сотрудника нет права получать документы компании.',
    'Показать, у кого запросить доступ. Перенос ссылки здесь не поможет.',
  ],
  [
    'Выставьте новый счёт… Хотя нет, пока не надо.',
    'Форма закрыта без отправки. Клиент отменил просьбу. Счёт не выставлен.',
    'Учесть отмену отдельно. Закрытый разговор не прибавляет ни одного выставленного счёта.',
  ],
] as const;

const buttons = [...document.querySelectorAll('.choices button')];
const report = document.querySelector('article')!;
const motion = matchMedia('(prefers-reduced-motion: reduce)');
const show = (index: number, animate = true) => {
  const story = cases[index];
  if (!story) return;
  buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(i === index)));
  report.querySelectorAll('blockquote,p').forEach((el, i) => {
    el.textContent = i === 0 ? `«${story[0]}»` : (story[i] ?? '');
  });
  if (animate && !motion.matches)
    report.animate(
      [
        { opacity: 0.1, transform: 'translateY(12px)' },
        { opacity: 1, transform: 'none' },
      ],
      { duration: 420, easing: 'ease-out' },
    );
};
buttons.forEach((button, i) => button.addEventListener('click', () => show(i)));
show(0, false);

const lens = document.querySelector<HTMLElement>('#lens')!;
lens.innerHTML = focus;
lens.addEventListener('pointermove', ({ clientX, clientY, pointerType }) => {
  if (motion.matches || pointerType === 'touch') return;
  const { left, top, width, height } = lens.getBoundingClientRect();
  lens.style.transform = `rotateY(${18 * ((clientX - left) / width - 0.5)}deg) rotateX(${18 * (0.5 - (clientY - top) / height)}deg)`;
});
lens.addEventListener('pointerleave', () => lens.style.removeProperty('transform'));

for (const trial of document.querySelectorAll<HTMLIFrameElement>('#trial, #report-preview')) {
  const resize = new ResizeObserver(([entry]) => {
    if (entry) trial.style.height = `${entry.target.getBoundingClientRect().height + 1}px`;
  });
  const fitTrial = () => {
    resize.disconnect();
    const body = trial.contentDocument?.body;
    if (body) resize.observe(body);
  };
  trial.addEventListener('load', fitTrial);
  if (
    trial.contentDocument?.readyState === 'complete' &&
    trial.contentDocument.URL !== 'about:blank'
  )
    fitTrial();
}
