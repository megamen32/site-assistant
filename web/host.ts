import type { CatalogTool } from '../vendor/contract';

export type AssistantHost = {
  launcher: HTMLButtonElement;
  signal: AbortSignal;
  ready: () => void;
  tools(context: {
    signal: AbortSignal;
    confirm: (message: string) => Promise<void>;
  }): CatalogTool[];
};

export type HostScript = HTMLScriptElement & { siteAssistantHost?: AssistantHost };

export const maySkipPrompt = (host: boolean, guided: boolean, approval: string) =>
  !host && !guided && approval === 'auto';

export function mountHost(
  host: AssistantHost | undefined,
  mount: HTMLElement,
  part: (selector: string) => HTMLElement,
  setOpen: (on: boolean) => void,
  stop: () => void,
  dispose: () => void,
) {
  if (!host) return;
  mount.dataset.host = '';
  part('#panel').setAttribute('aria-label', 'Помощник');
  part('#approve').hidden = part('#mode').hidden = true;
  part('#stop').textContent = 'Остановить';
  host.launcher.addEventListener('click', () => setOpen(part('#panel').hasAttribute('hidden')), {
    signal: host.signal,
  });
  host.signal.addEventListener(
    'abort',
    () => {
      dispose();
      stop();
      mount.remove();
    },
    { once: true },
  );
  host.ready();
}
