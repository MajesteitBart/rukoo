'use strict';
const fs = require('fs');
const { t } = require('../i18n');
// Executable files and launchers on supported desktops are never opened directly from mail.
const RISKY = /\.(dmg|pkg|mpkg|command|tool|terminal|scpt|scptd|applescript|workflow|app|prefpane|fileloc|inetloc|webloc|exe|bat|cmd|com|scr|pif|lnk|url|hta|js|jse|vbs|vbe|wsf|wsh|ps1|psm1|psd1|msi|msp|mst|reg|cpl|jar|appref-ms|application|gadget|inf|scf|sct|chm|iso|img|vhd|vhdx|msc|xll|library-ms|settingcontent-ms|sh|bash|zsh|fish|ksh|csh|desktop|appimage|run)$/i;
function safeName(name) {
  const flat = String(name || '').replace(/[\\/]/g, '_').replace(/[<>:"|?*\u0000-\u001f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '_').replace(/^[.\s]+|[.\s]+$/g, '');
  return flat || t('native.attachments.defaultName');
}
// So SmartScreen and Office Protected View apply.
function markOfTheWeb(file) {
  if (process.platform !== 'win32') return;
  try { fs.writeFileSync(`${file}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n'); } catch (_) { /* Not NTFS. */ }
}
async function markOfTheWebAsync(file) {
  if (process.platform !== 'win32') return;
  try { await fs.promises.writeFile(`${file}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n'); } catch (_) { /* Not NTFS. */ }
}
module.exports = { RISKY, safeName, markOfTheWeb, markOfTheWebAsync };
