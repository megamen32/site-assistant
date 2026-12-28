import { catalog, observe, privateControl, recheck, type connectPage } from './controls';
import { describePage, selectionGroups } from './groups';
import type { Mode, Step } from './actions';

type Page = ReturnType<typeof connectPage>;
export function frame(page: Page, limit: number) {
  const targets = observe(limit);
  return {
    targets,
    groups: selectionGroups(targets),
    scope: page.snapshot(),
    address: location.href,
    nodes: [...targets.values()].map((t) => t.node),
  };
}
type Frame = ReturnType<typeof frame>;

// Read rendered prose without serializing form values, the widget or private subtrees.
function pageText() {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const lines: string[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const text = n.textContent?.trim();
    const el = n.parentElement;
    if (
      !text ||
      !el ||
      el.isContentEditable ||
      el.closest(
        'script,style,noscript,template,textarea,select,output,[role=textbox],[hidden],[data-bezbrowser-ignore],site-assistant-widget',
      ) ||
      privateControl(el)
    )
      continue;
    // Below the fold, scroll-triggered entrances can leave rendered text transparent.
    if (!el.checkVisibility({ visibilityProperty: true })) continue;
    if (
      el.checkVisibility({ opacityProperty: true }) ||
      el.getBoundingClientRect().top >= innerHeight
    )
      lines.push(text);
  }
  return lines.join(' ').replace(/\s+/g, ' ');
}

function pictures() {
  return [...document.querySelectorAll('img,canvas')]
    .filter((el): el is HTMLImageElement | HTMLCanvasElement => {
      if (
        !(el instanceof HTMLImageElement || el instanceof HTMLCanvasElement) ||
        privateControl(el) ||
        el.closest('[data-bezbrowser-ignore]')
      )
        return false;
      const r = el.getBoundingClientRect();
      return (
        r.width >= 16 &&
        r.height >= 16 &&
        document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === el
      );
    })
    .slice(0, 20);
}

function pixels(el: HTMLImageElement | HTMLCanvasElement) {
  const canvas = document.createElement('canvas'),
    ctx = canvas.getContext('2d');
  const w = el instanceof HTMLImageElement ? el.naturalWidth : el.width,
    h = el instanceof HTMLImageElement ? el.naturalHeight : el.height;
  if (ctx && w && h)
    for (const size of [512, 320, 192, 128, 80]) {
      const scale = Math.min(1, size / Math.max(w, h));
      const width = Math.max(1, Math.round(w * scale));
      const height = Math.max(1, Math.round(h * scale));
      // Pad panoramic inputs before preview; never stretch the approved image.
      const pad = Math.max(w, h) > 2 * Math.min(w, h);
      canvas.width = pad ? Math.max(width, height) : width;
      canvas.height = pad ? canvas.width : height;
      ctx.drawImage(
        el,
        Math.floor((canvas.width - width) / 2),
        Math.floor((canvas.height - height) / 2),
        width,
        height,
      );
      const data = canvas.toDataURL('image/jpeg', 0.76);
      if (data.length <= 10000) return data;
    }
  throw Error('Не удалось подготовить изображение.');
}

export function bind(
  page: Page,
  mode: Mode,
  limit: number,
  vision: boolean,
  execute: (steps: Step[], frame: Frame) => Promise<string>,
  approve: (message: string, preview?: string) => Promise<void>,
  check: () => void,
  record: (name: string, verified: boolean) => void,
) {
  let current: Frame,
    images: ReturnType<typeof pictures> = [],
    pending: string | undefined;
  const refresh = () => {
    check();
    current = frame(page, 200);
    images = vision ? pictures() : [];
    const labels = images.map((el, i) => [
      i + 1,
      el.getAttribute('alt')?.slice(0, 100) ?? el.localName,
    ]);
    return (
      describePage(current.nodes, current.groups) +
      (labels.length ? ` Images [image id,label]: ${JSON.stringify(labels)}` : '')
    );
  };
  const read = (query?: string) => {
    const description = refresh();
    return query
      ? JSON.stringify(
          current.nodes.filter((n) => n.name.toLowerCase().includes(query.toLowerCase())),
        )
      : description;
  };
  const image = async (id: number) => {
    const el = images[id - 1];
    if (!el || !pictures().includes(el)) throw Error('Изображение недоступно.');
    let data: string;
    try {
      data = pixels(el);
    } catch {
      return 'Image unavailable. Use text instead.';
    }
    await approve('Отправить эту картинку модели?', data);
    check();
    pending = data;
    return 'Approved image attached to the next message.';
  };
  let retried = false;
  const act = async (steps: Step[]) => {
    const missing = steps.some(({ id }) => {
      const t = current.targets.get(id);
      return t ? !t.el.isConnected : !current.groups.some((g) => g.id === id);
    });
    if (missing && !retried && current.address === location.href) {
      retried = true;
      return 'No action executed. Target unavailable. Choose again using the refreshed controls.';
    }
    return execute(steps, current);
  };
  const target = (id: number) => {
    check();
    const t = current.targets.get(id);
    if (!t) throw Error('Цель недоступна.');
    recheck(t, current.address);
    return { ...t, label: t.node.name };
  };
  const tools = () =>
    catalog(
      {
        read,
        ...(images.length && !pending ? { attach: image } : {}),
        // Direct highlights expire after three seconds. Guided actions wait for a human.
        ...(mode === 'show' ? {} : { target }),
        ...(mode === 'explain' ? {} : { act }),
        ...(mode === 'do'
          ? {
              input: {
                scope: () => current.scope,
                approve,
                record,
                execute: async (command) => {
                  check();
                  const result = await page.execute(command);
                  check();
                  return result;
                },
              },
            }
          : {}),
      },
      limit,
    );
  return {
    tools,
    refresh,
    pageText,
    takeImage: () => {
      const image = pending;
      pending = undefined;
      return image;
    },
  };
}
