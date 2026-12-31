import type { CatalogTool } from '../vendor/contract';
import type { InterruptedCall, Task } from './actions';

export type Run = {
  task: string;
  controller: AbortController;
  call?: InterruptedCall;
  pending?: Task;
  navigation?: AbortSignal;
};
export type Guide = { el: Element; check: (kind: string) => void };

export type HostTool = Omit<CatalogTool, 'readOnly'> & { readOnly?: boolean };

export type AssistantHost = {
  launcher: HTMLButtonElement;
  signal: AbortSignal;
  ready: () => void;
  tools(context: { signal: AbortSignal; confirm: (message: string) => Promise<void> }): HostTool[];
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

export function trackHostTools(tools: HostTool[] | undefined, acted: () => void) {
  return tools?.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
    run: async (input: Record<string, unknown>) => {
      const result = await tool.run(input);
      if (!tool.readOnly) acted();
      return result;
    },
  }));
}

export function hostTools(
  host: AssistantHost | undefined,
  signal: AbortSignal,
  confirm: (message: string) => Promise<void>,
  acted: () => void,
) {
  return trackHostTools(host?.tools({ signal, confirm }), acted);
}

export function runHostTools<R extends { controller: { signal: AbortSignal } }>(
  host: AssistantHost | undefined,
  run: R,
  confirm: (run: R, message: string) => Promise<void>,
  acted: () => void,
) {
  return hostTools(host, run.controller.signal, (message) => confirm(run, message), acted);
}
