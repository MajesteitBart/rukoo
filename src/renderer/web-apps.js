// Browser app only (web-shell.js): the notice pointing at the Rukoo apps, in the order to get them. Download links are
// rukoo.io's own redirects (website/site/_redirects). No imports, so website/tools/web-apps.test.mjs can load it alone.
export const DISMISSED_KEY = 'rukoo.web.apps';
const SITE = 'https://rukoo.io';
export const LINKS = {
  installer: `${SITE}/download/installer`, macArm: `${SITE}/download/mac-arm64`, macIntel: `${SITE}/download/mac-x64`, deb: `${SITE}/download/deb`,
  appImage: `${SITE}/download/appimage`, android: `${SITE}/download/android`, all: `${SITE}/#download`, voice: `${SITE}/download/voice`
};
export function platformOf(nav = {}) {
  const ua = String(nav.userAgent || '').toLowerCase();
  const platform = String((nav.userAgentData && nav.userAgentData.platform) || nav.platform || '').toLowerCase();
  if (platform === 'android' || ua.includes('android')) return 'android';
  if (/iphone|ipad|ipod/.test(ua) || /^(iphone|ipad|ipod|ios)/.test(platform)) return 'ios';
  if ((platform.startsWith('mac') || ua.includes('mac os x')) && Number(nav.maxTouchPoints) > 1) return 'ios';
  if (platform.includes('cros') || platform.includes('chrome os') || ua.includes('cros')) return 'other';
  if (platform.startsWith('win') || ua.includes('windows')) return 'windows';
  if (platform.startsWith('mac') || ua.includes('mac os x') || ua.includes('macintosh')) return 'mac';
  if (platform.includes('linux') || ua.includes('linux') || ua.includes('x11')) return 'linux';
  return 'other';
}
export function desktopLinks(platform) {
  const files = {
    windows: [{ key: 'chat.web.apps.downloadWindows', href: LINKS.installer }],
    mac: [{ key: 'chat.web.apps.downloadMacArm', href: LINKS.macArm }, { key: 'chat.web.apps.downloadMacIntel', href: LINKS.macIntel }],
    linux: [{ key: 'chat.web.apps.downloadDeb', href: LINKS.deb }, { key: 'chat.web.apps.downloadAppImage', href: LINKS.appImage }]
  }[platform];
  return files ? [...files, { key: 'chat.web.apps.otherSystems', href: LINKS.all, quiet: true }] : [{ key: 'chat.web.apps.allDownloads', href: LINKS.all }];
}
export const steps = (platform) => [
  { id: 'desktop', icon: 'monitor', name: 'chat.web.apps.desktopName', desc: platform === 'android' || platform === 'ios' ? 'chat.web.apps.desktopDescPhone' : 'chat.web.apps.desktopDesc', links: desktopLinks(platform) },
  { id: 'phone', icon: 'phone', name: 'chat.web.apps.phoneName', desc: 'chat.web.apps.phoneDesc', links: [{ key: 'chat.web.apps.downloadAndroid', href: LINKS.android }] },
  { id: 'voice', icon: 'mic', name: 'chat.web.apps.voiceName', desc: 'chat.web.apps.voiceDesc', links: [{ key: 'chat.web.apps.downloadVoice', href: LINKS.voice }] }
];
export function dismissed(storage) { try { return storage.getItem(DISMISSED_KEY) === 'dismissed'; } catch (_) { return false; } }
export function dismiss(storage) {
  try { storage.setItem(DISMISSED_KEY, 'dismissed'); } catch (_) { /* blocked storage: gone for this page only */ }
}
export function noticeHtml({ t, esc, icons, platform }) { // Links open in a new tab, so a download never takes the page and its unsent messages with it.
  const link = (l) => `<a class="link-btn web-apps-link${l.quiet ? ' quiet' : ''}" href="${esc(l.href)}" target="_blank" rel="noopener" data-web-apps-link="${esc(l.key)}">${l.quiet ? '' : icons.download}<span>${esc(t(l.key))}</span></a>`;
  const items = steps(platform).map((s, i) => `<li class="web-apps-step" data-step="${s.id}"> <span class="web-apps-n" aria-hidden="true">${i + 1}</span> <div class="web-apps-step-text">
          <div class="web-apps-name"><span class="web-apps-ic" aria-hidden="true">${icons[s.icon] || ''}</span>${esc(t(s.name))}</div> <div class="web-apps-desc">${esc(t(s.desc))}</div>
          <div class="web-apps-links">${s.links.map(link).join('')}</div> </div> </li>`).join('');
  return `<section class="web-apps" aria-labelledby="web-apps-title" data-platform-guess="${esc(platform)}"> <div class="web-apps-head"> <div class="web-apps-text">
          <h2 class="web-apps-title" id="web-apps-title">${esc(t('chat.web.apps.title'))}</h2> <p class="web-apps-intro">${esc(t('chat.web.apps.intro'))}</p> </div>
        <button type="button" class="icon-btn web-apps-close" data-web-apps="dismiss" title="${esc(t('chat.web.apps.dismiss'))}" aria-label="${esc(t('chat.web.apps.dismiss'))}">${icons.close}</button>
      </div> <ol class="web-apps-steps">${items}</ol> </section>`;
}
