export type Project = Readonly<Record<string, unknown>> &
  Readonly<{ origin: string; monthly: number }>;

function normalize(input: HTMLInputElement) {
  const raw = input.value.trim();
  if (!raw) return;
  try {
    const url = new URL(raw.includes('://') ? raw : `https://${raw}`);
    const local = ['127.0.0.1', 'localhost'].includes(url.hostname);
    if (
      url.username ||
      url.password ||
      (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))
    )
      throw Error();
    input.value = url.origin;
    input.setCustomValidity('');
  } catch {
    input.setCustomValidity(
      'Укажите домен сайта, например example.com, или полный адрес с https://',
    );
  }
}

export function installation(form: HTMLFormElement, notice: HTMLElement) {
  const origin = form.elements.namedItem('origin') as HTMLInputElement;
  const code = form.querySelector<HTMLElement>('#snippet')!;
  const copy = form.querySelector<HTMLButtonElement>('#copy-code')!;
  origin.oninput = () => origin.setCustomValidity('');
  origin.onblur = () => normalize(origin);
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(code.innerText);
      notice.textContent = 'Код скопирован';
    } catch {
      window.getSelection()?.selectAllChildren(code);
      notice.textContent = 'Код выделен. Скопируйте его вручную.';
    }
  };
  return {
    show(id: string, p: Project) {
      form.reset();
      for (const [k, v] of Object.entries(p)) {
        const input = form.elements.namedItem(k) as HTMLInputElement | null;
        if (!input) continue;
        if (input.type === 'checkbox') input.checked = Boolean(v);
        else input.value = String(v);
      }
      origin.setCustomValidity('');
      copy.hidden = !p.origin;
      code.textContent = p.origin
        ? `<script async src="${location.origin}/v1.js" data-project="${id}"></script>`
        : 'Сохраните проект, чтобы получить код.';
    },
    read() {
      normalize(origin);
      if (!form.reportValidity()) return;
      return Object.fromEntries(
        [...form.elements]
          .map((e) => e as HTMLInputElement)
          .filter((e) => e.name)
          .map((e) => [
            e.name,
            e.type === 'checkbox' ? e.checked : e.type === 'number' ? e.valueAsNumber : e.value,
          ]),
      ) as Project;
    },
    focus: () => origin.focus(),
  };
}
