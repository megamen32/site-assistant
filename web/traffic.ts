type Row = { value: string; count: number };
const states: Record<string, string> = {
  disabled: 'Посещаемость отключена.',
  empty: 'Нет данных за этот период.',
  denied: 'Доступ запрещён. Проверьте домен и права доступа.',
  unlinked: 'Код уже установлен. Для отчёта владелец должен подтвердить подключение в настройках.',
  unavailable: 'Посещаемость временно недоступна. Нажмите «Обновить».',
  pending: 'Подключение ожидает подтверждения. Проверьте связь повторно.',
};
const range = (now: number, days: number) => {
  const date = (offset: number) => new Date(now - offset * 86400000).toISOString().slice(0, 10);
  return { from: date(days - 1), to: date(0), timezone: 'UTC' };
};
function list(title: string, rows: Row[]) {
  const box = document.createElement('div');
  box.textContent = title;
  for (const item of rows) {
    const row = document.createElement('p');
    row.className = 'meta';
    row.textContent = `${item.value || 'Без источника'} · ${item.count}`;
    box.append(row);
  }
  if (!rows.length) box.append(' · нет данных');
  return box;
}
export function traffic(headers: Record<string, string>) {
  const days = document.querySelector<HTMLSelectElement>('#days')!;
  const visits = document.querySelector<HTMLElement>('#visits')!;
  let revision = 0;
  const request = async (id: string, query?: string) => {
    try {
      const res = await fetch(`/admin/projects/${encodeURIComponent(id)}/traffic${query ?? ''}`, {
        headers,
        cache: 'no-store',
        method: query ? 'GET' : 'POST',
      });
      if (res.ok) return await res.json();
      if (res.status === 403) return { status: 'denied' };
    } catch {
      /* Keep assistant reports available offline. */
    }
    return { status: 'unavailable' };
  };
  const show = async (id: string, guest: boolean) => {
    const current = ++revision;
    days.onchange = () => void show(id, guest);
    const period = range(Date.now(), Number(days.value));
    document.querySelector('#dates')!.textContent =
      `${period.from} — ${period.to} · UTC · до 10 строк в каждой группе`;
    visits.textContent = id ? 'Загрузка…' : 'Сначала сохраните сайт.';
    const link = document.querySelector<HTMLElement>('#connect-traffic')!;
    link.hidden = true;
    if (!id) return;
    const data = await request(id, '?' + new URLSearchParams(period));
    if (current !== revision) return;
    link.hidden = guest || !['disabled', 'unlinked'].includes(data?.status);
    visits.textContent = states[data?.status] ?? states.unavailable!;
    if (data?.status !== 'ok') return;
    const groups = document.createElement('div');
    groups.className = 'grid2';
    groups.append(
      list('Источники · сеансы', data.sources),
      list('Страницы · просмотры', data.pages),
    );
    visits.replaceChildren(`Посетители: ${data.visitors} · Просмотры: ${data.views}`, groups);
  };
  return {
    show,
    enable: async (id: string) => {
      const data = await request(id);
      return data?.status === 'enabled' && data.rybbit
        ? { tracker: String(data.rybbit), message: 'Посещаемость подключена.' }
        : { tracker: '', message: states[data?.status] ?? states.unavailable! };
    },
  };
}
