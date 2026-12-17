export type Line = { text: string; who: 'user' | 'assistant' | 'step' | 'markdown' };
export function messages(feed: HTMLElement, renderer: URL, save: (line: Line) => void) {
  function append(line: HTMLElement) {
    feed.append(line);
    const top = line.getBoundingClientRect().top - feed.getBoundingClientRect().top;
    feed.scrollTop += top - 12;
  }
  function say(text: string, who: Line['who'] = 'assistant', remember = true) {
    const line = document.createElement('div');
    line.className = who;
    line.textContent = text;
    append(line);
    if (remember) save({ text, who });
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
    save({ text, who: 'markdown' });
  }
  function render(lines: Line[]) {
    feed.replaceChildren();
    if (!lines.length)
      say(
        'Могу объяснить, показать нужные поля или заполнить их по вашей просьбе.',
        'assistant',
        false,
      );
    for (const { text, who } of lines) {
      say(text, who === 'markdown' ? 'assistant' : who, false);
      const line = feed.lastElementChild as HTMLElement;
      if (who === 'markdown')
        void import(renderer.href)
          .then((m: typeof import('./markdown')) => {
            if (!line.isConnected) return;
            line.replaceChildren();
            m.render(line, text);
          })
          .catch(() => {
            line.textContent = text;
          });
    }
  }
  return { say, answer, render };
}
