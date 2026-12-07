// Every pill state side by side, each in a real 384x100 pill window. Development only.
//   gallery.html?theme=light|dark&lang=en|nl&edge=bottom|top
import { STATES } from '../mock/pill.js';
const params = new URLSearchParams(location.search);
const theme = params.get('theme') === 'light' ? 'light' : 'dark';
const lang = params.get('lang') === 'nl' ? 'nl' : 'en';
const edge = params.get('edge') === 'top' ? 'top' : 'bottom';
document.documentElement.classList.toggle('light', theme === 'light');
const link = (label, patch, to = '?') => `<a href="${to}${new URLSearchParams({ theme, lang, edge, ...patch })}">${label}</a>`;
const timeline = (mock, extra = '') => `../pill.html?mock=${mock}&backdrop=1${extra}&theme=${theme}&lang=${lang}&`;
document.getElementById('switches').innerHTML = [
  link(theme === 'light' ? 'Dark' : 'Light', { theme: theme === 'light' ? 'dark' : 'light' }),
  link(lang === 'nl' ? 'English' : 'Nederlands', { lang: lang === 'nl' ? 'en' : 'nl' }),
  link('Dictation timeline', {}, timeline('dictation')),
  link('Meeting timeline', {}, timeline('meeting', '&hit=1'))
].join(' · ');
const make = (tag, props) => Object.assign(document.createElement(tag), props);
const grid = document.getElementById('grid');
for (const name of Object.keys(STATES).filter((state) => state !== 'hidden')) {
  const src = `../pill.html?${new URLSearchParams({ mock: name, theme, lang, edge, backdrop: '1' })}`;
  const figure = make('figure');
  figure.append(make('figcaption', { textContent: name }), make('iframe', { title: name, src }));
  grid.append(figure);
}
