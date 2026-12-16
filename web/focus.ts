const repeat = (size: number, draw: (n: number) => string) =>
  Array.from({ length: size }, (_, i) => draw(i)).join('');

const strand = (i: number) => {
  const phase = i / 52;
  const start = 280 + 150 * Math.sin(phase * 5.5);
  const bend = 270 * Math.cos(phase * 4.2);
  const exit = 190 + 180 * phase;
  return `<path d="M-20 ${start.toFixed()} C150 ${(240 + bend).toFixed()} 270 ${660 * phase} 460 280 S715 ${exit} 940 ${exit}"/>`;
};

const tick = (i: number) => `<path transform="rotate(${i * 3})" d="M0 -239v${i % 5 ? 4 : 11}"/>`;

export const focus = `<svg viewBox="0 0 920 560" fill="none" aria-hidden="true" class="focus">
  <defs>
    <linearGradient id="beam">
      <stop offset=".08" stop-color="#aaa" stop-opacity="0"/><stop offset=".29" stop-color="#d4d7de"/>
      <stop offset=".49" stop-color="#fff"/><stop offset=".52" stop-color="#fff0c8"/>
      <stop offset=".8" stop-color="#e8b26b"/><stop offset="1" stop-color="#d48d44" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="rim" x2="1" y2=".8">
      <stop stop-color="#fff"/><stop offset=".21" stop-color="#303030"/>
      <stop offset=".38" stop-color="#f9f8f2"/><stop offset=".46" stop-color="#161616"/>
      <stop offset=".73" stop-color="#181717"/><stop offset="1" stop-color="#ffd79b"/>
    </linearGradient>
    <radialGradient id="glass" cx=".72" cy=".36" r=".77">
      <stop stop-color="#382919" stop-opacity=".6"/><stop offset=".54" stop-color="#090909"/>
      <stop offset=".92" stop-color="#1e1f21"/><stop offset="1" stop-color="#7d8086"/>
    </radialGradient>
    <radialGradient id="flare">
      <stop stop-color="white"/><stop offset=".13" stop-color="#ffe4b1" stop-opacity=".68"/>
      <stop offset="1" stop-color="#c07830" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <g transform="translate(460 280)">
    <g stroke="#e1d6c1" opacity=".46" class="dial">${repeat(120, tick)}</g>
    <circle r="218" stroke="url(#rim)" stroke-width="2"/>
    <circle r="213" fill="url(#glass)" stroke="url(#rim)"/>
    <circle r="204" stroke="url(#rim)" stroke-width="9" opacity=".22"/>
    <circle r="196" stroke="url(#rim)" opacity=".7"/>
  </g>
  <g stroke="url(#beam)" stroke-width="1.1" opacity=".8" class="strands">${repeat(53, strand)}</g>
  <ellipse cx="460" cy="280" rx="103" ry="86" fill="url(#flare)" opacity=".36"/>
  <ellipse cx="460" cy="280" rx="6" ry="140" fill="url(#flare)"/>
  <circle cx="460" cy="280" r="5" fill="white"/>
</svg>`;
