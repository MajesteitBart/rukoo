'use strict';
const { t } = require('../i18n');
const PROVIDERS = {
  google: { label: 'Google', imap: { host: 'imap.gmail.com', port: 993, secure: true }, smtp: { host: 'smtp.gmail.com', port: 465, secure: true },
    appPasswordUrl: 'https://myaccount.google.com/apppasswords', get note() { return t('setup.providers.google.note'); } },
  yahoo: { label: 'Yahoo', imap: { host: 'imap.mail.yahoo.com', port: 993, secure: true }, smtp: { host: 'smtp.mail.yahoo.com', port: 465, secure: true },
    appPasswordUrl: 'https://login.yahoo.com/account/security', get note() { return t('setup.providers.yahoo.note'); } },
  outlook: { label: 'Outlook.com', imap: { host: 'outlook.office365.com', port: 993, secure: true }, smtp: { host: 'smtp-mail.outlook.com', port: 587, secure: false },
    get note() { return t('setup.providers.outlook.note'); } },
  exchange: { label: 'Exchange', imap: { host: '', port: 993, secure: true }, smtp: { host: '', port: 587, secure: false }, manual: true,
    get note() { return t('setup.providers.exchange.note'); } },
  office365: { label: 'Microsoft 365', imap: { host: 'outlook.office365.com', port: 993, secure: true }, smtp: { host: 'smtp.office365.com', port: 587, secure: false },
    get note() { return t('setup.providers.office365.note'); } },
  other: { get label() { return t('setup.providers.other.label'); }, imap: { host: '', port: 993, secure: true }, smtp: { host: '', port: 465, secure: true },
    get note() { return t('setup.providers.other.note'); } }
};
// Domains of known providers, so an account added under Other server still gets the right servers.
const DOMAIN_HINTS = { 'gmail.com': 'google', 'googlemail.com': 'google', 'yahoo.com': 'yahoo', 'ymail.com': 'yahoo', 'outlook.com': 'outlook',
  'hotmail.com': 'outlook', 'live.com': 'outlook', 'live.nl': 'outlook', 'hotmail.nl': 'outlook', 'msn.com': 'outlook' };
function serverDefaults(providerId, email) {
  const domain = String(email || '').split('@')[1] || '';
  const hinted = DOMAIN_HINTS[domain.toLowerCase()];
  const preset = PROVIDERS[providerId === 'other' && hinted ? hinted : providerId] || PROVIDERS.other;
  const imap = { ...preset.imap };
  const smtp = { ...preset.smtp };
  if (!imap.host && domain) imap.host = `imap.${domain}`;
  if (!smtp.host && domain) smtp.host = `smtp.${domain}`;
  return { imap, smtp };
}
const APP_PASSWORD_HOSTS = { google: /(^|\.)(gmail|googlemail)\.com$/i, yahoo: /(^|\.)yahoo\.com$/i };
function appPasswordProvider(account) {
  if (!account || account.type !== 'imap' || account.auth === 'oauth2') return null;
  const preset = PROVIDERS[account.provider];
  if (preset && preset.appPasswordUrl) return account.provider;
  const host = String((account.imap && account.imap.host) || '');
  return Object.keys(APP_PASSWORD_HOSTS).find((id) => APP_PASSWORD_HOSTS[id].test(host)) || null;
}
function publicProviders() {
  return Object.entries(PROVIDERS).map(([id, p]) => ({ id, label: p.label, note: p.note, manual: Boolean(p.manual), appPasswordUrl: p.appPasswordUrl || null,
    imap: p.imap, smtp: p.smtp }));
}
module.exports = { PROVIDERS, serverDefaults, publicProviders, appPasswordProvider };
