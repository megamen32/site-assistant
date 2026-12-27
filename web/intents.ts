export type Intent = {
  at: number;
  screen: string;
  mode: string;
  purpose: string | null;
  feedback: string | null;
  result: string | null;
};
const labels = new Map(
  Object.entries({
    show: 'Показать',
    do: 'Сделать',
    explain: 'Объяснить',
    find: 'Найти информацию',
    compare: 'Сравнить варианты',
    apply: 'Оформить заявку',
    buy: 'Купить',
    setup: 'Настроить',
    other: 'Другое',
    solved: 'Задача решена',
    blocked: 'Не нашёл нужное',
    unclear: 'Непонятно, как продолжить',
    error: 'Ошибка на сайте',
    unresolved: 'Не решена · другая причина',
    verified: 'Поля проверены',
    failed: 'Ошибка выполнения',
    answer: 'Ответ дан',
    unknown: 'Нажатие без подтверждения',
    paused: 'Пауза',
    stop: 'Остановлено',
  }),
);
export const intentRows = (items: readonly Intent[]) =>
  [
    '#intents',
    ['Когда', 'Экран', 'Режим', 'Цель', 'Отзыв посетителя', 'Проверка'],
    items.map((i) => [
      new Date(i.at * 1000).toLocaleString('ru'),
      i.screen,
      ...[i.mode, i.purpose, i.feedback, i.result].map((k) => labels.get(k ?? '') ?? 'Нет данных'),
    ]),
  ] as const;
