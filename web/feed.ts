export function messages(feed: HTMLElement, renderer: URL) {
  function append(line: HTMLElement) {
    feed.append(line);
    const top = line.getBoundingClientRect().top - feed.getBoundingClientRect().top;
    feed.scrollTop += top - 12;
  }
  function say(text: string, who = 'assistant') {
    const line = document.createElement('div');
    line.className = who;
    line.textContent = text;
    append(line);
  }
  async function answer(text: string, signal: AbortSignal) {
    const module: typeof import('./markdown') | undefined = await import(renderer.href).catch(
      () => undefined,
    );
    signal.throwIfAborted();
    if (!module) return say(text);
    const line = document.createElement('div');
    line.className = 'assistant';
    module.render(line, text);
    append(line);
  }
  return { say, answer };
}
