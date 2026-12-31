import type { CatalogTool } from '../vendor/contract';

export type HostTool = Omit<CatalogTool, 'readOnly'> & { readOnly?: boolean };

export type AssistantHost = {
  launcher: HTMLButtonElement;
  signal: AbortSignal;
  ready: () => void;
  tools(context: {
    signal: AbortSignal;
    confirm: (message: string) => Promise<void>;
  }): HostTool[];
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

export function hostTools(host: AssistantHost | undefined, signal: AbortSignal, confirm: (message: string) => Promise<void>, acted: () => void) {
  return trackHostTools(host?.tools({ signal, confirm }), acted);
}
