// One authored icon set: 16 px grid, 1.6 stroke, round caps. Decorative unless a label is given by the caller.
const svg = (d, extra = '') => `<svg class="ic" viewBox="0 0 16 16" aria-hidden="true" ${extra}>${d}</svg>`;
export const ICON = {
  close: svg('<path d="M4 4l8 8M12 4l-8 8"/>'),
  back: svg('<path d="M10 3.5L5.5 8l4.5 4.5"/>'),
  info: svg('<circle cx="8" cy="8" r="6.2"/><path d="M8 7.2v4"/><circle class="fill" cx="8" cy="4.9" r=".9"/>'),
  check: svg('<path d="M3.5 8.4l3 3 6-6.6"/>'),
  cross: svg('<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>'),
  caution: svg('<path d="M8 2.6l5.8 10.2H2.2z"/><path d="M8 6.6v3"/><circle class="fill" cx="8" cy="11.3" r=".8"/>'),
  copy: svg('<rect x="5.5" y="5.5" width="7.5" height="7.5" rx="1.6"/><path d="M10.5 3.6V3.5A1.5 1.5 0 0 0 9 2H4a1.5 1.5 0 0 0-1.5 1.5V9A1.5 1.5 0 0 0 4 10.5"/>'),
  run: svg('<path d="M5 3.2v9.6l7.6-4.8z"/>'),
  open: svg('<path d="M6.5 3.5h-3v9h9v-3M9 2.8h4.2V7M13 3l-5.5 5.5"/>'),
  chevron: svg('<path d="M4.5 6.2L8 9.8l3.5-3.6"/>'),
  layers: svg('<path d="M8 2.5l5.5 3L8 8.5l-5.5-3z"/><path d="M2.5 8.2L8 11.2l5.5-3"/><path d="M2.5 10.8L8 13.8l5.5-3"/>'),
};
