type Access = { keys: [number, string][]; log: string[] };
const element = (id: string) => document.getElementById(id)!;
const input = (id: string) => element(id) as HTMLInputElement;
const line = (text: string) => {
  const p = document.createElement('p');
  p.textContent = text;
  return p;
};

export function agents(headers: HeadersInit, notice: HTMLElement) {
  const api = async (path: string, method = 'GET', body?: unknown) => {
    const response = await fetch('/admin/' + path, {
      method,
      headers,
      cache: 'no-store',
      body: JSON.stringify(body),
    });
    if (!response.ok) throw Error(await response.text());
    return response.json();
  };
  const run = (task: () => Promise<void>) => async () => {
    notice.textContent = '';
    try {
      await task();
    } catch (e) {
      notice.textContent = (e as Error).message;
    }
  };
  input('agent-url').value = location.origin + '/mcp';
  const clear = () => {
    input('agent-token').value = '';
    element('secret').hidden = true;
  };
  window.addEventListener('pagehide', clear);
  const refresh = async () => {
    const data: Access = await api('agents');
    element('agent-log').replaceChildren(...data.log.map(line));
    if (!data.log.length) element('agent-log').textContent = 'Изменений пока нет.';
    element('agents').replaceChildren(
      ...data.keys.map(([id, name]) => {
        const p = line(`${name} · ${id} `);
        const revoke = document.createElement('button');
        revoke.className = 'btn sm';
        revoke.textContent = 'Отозвать';
        revoke.onclick = run(async () => {
          await api('agents/' + id, 'DELETE');
          clear();
          await refresh();
          notice.textContent = 'Доступ отозван';
        });
        p.append(revoke);
        return p;
      }),
    );
  };
  element('issue-token').onclick = run(async () => {
    const name = input('agent-name').value.trim();
    if (!name) throw Error('Укажите название агента');
    const { token } = await api('agents', 'POST', { name });
    input('agent-token').value = token;
    element('secret').hidden = false;
    await refresh();
  });
  element('copy-token').onclick = run(async () => {
    input('agent-token').select();
    await navigator.clipboard.writeText(input('agent-token').value);
    clear();
    notice.textContent = 'Токен скопирован';
  });
  const params = Object.fromEntries(new URLSearchParams(location.search));
  if (params.client_id && params.redirect_uri) {
    element('destination').textContent =
      'Приложение получит доступ через ' + new URL(params.redirect_uri).href;
    element('consent').hidden = false;
    element('consent').scrollIntoView({ block: 'center' });
    element('allow-agent').onclick = run(async () => {
      const result = await api('approve', 'POST', params);
      location.replace(result.redirect);
    });
  }
  void run(refresh)();
}
