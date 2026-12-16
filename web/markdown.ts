import MarkdownIt from 'markdown-it/browser';

const markdown = new MarkdownIt({ html: false, breaks: true }).disable('image');

export function render(line: HTMLElement, text: string) {
  line.innerHTML = markdown.render(text);
  line.classList.add('markdown');
  for (const link of line.querySelectorAll('a')) {
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
  }
}
