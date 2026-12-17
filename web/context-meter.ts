import type { Settings } from './actions';

export function meter(ring: HTMLElement, info: HTMLElement, config: Settings) {
  function draw(bytes?: number) {
    const pct = bytes === undefined ? 0 : Math.min(100, (100 * bytes) / config.requestBytes);
    const kib = (n: number) =>
      new Intl.NumberFormat('ru', { maximumFractionDigits: 1 }).format(n / 1024);
    const size =
      bytes === undefined ? 'Запросов ещё не было' : `Последний запрос: ${kib(bytes)} КиБ`;
    const details =
      `${size}. Лимит проекта: ${kib(config.requestBytes)} КиБ на запрос.` +
      (config.taskBudget
        ? ` Бюджет задачи: ${config.taskBudget.toLocaleString('ru')} токенов.`
        : '') +
      ' Это размер запроса, а не число токенов в окне модели.';
    ring.style.setProperty('--used', `${pct}%`);
    ring.toggleAttribute('data-near', pct >= 80);
    ring.title = details;
    ring.setAttribute('aria-label', `Заполнение контекста. ${details}`);
    info.textContent = details;
  }
  ring.onclick = () => {
    info.hidden = !info.hidden;
    ring.setAttribute('aria-expanded', String(!info.hidden));
  };
  draw();
  return { update: draw, reset: () => draw() };
}
