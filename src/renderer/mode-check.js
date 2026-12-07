import { api } from './ui.js';
export const modeShownNow = (mode) => api('modeShown', mode).then((on) => on !== false, () => true);
