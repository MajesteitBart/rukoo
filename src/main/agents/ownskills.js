'use strict';
// The agent's own skills (as opposed to Rukoo's, skills.js), offered after a $; Claude Code's are read from its folders.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseFrontmatter } = require('./skills');
const SKILLS_MAX = 500; const DESCRIPTION_MAX = 400; const SKILL_MD_MAX = 256 * 1024;
// A skill name has a letter somewhere, so an amount such as $50 or $1.5k is never one.
const MENTION = /(^|\s)\$(?=[a-zA-Z0-9:_-]*[a-zA-Z])([a-zA-Z0-9][a-zA-Z0-9:_-]*)(?=[\s,.;!?)]|$)/g;
const clip = (v, max) => { const s = String(v || '').replace(/\s+/g, ' ').trim(); return s.length > max ? `${s.slice(0, max - 1)}…` : s; };
function mentionsIn(text, names) {
  const known = names instanceof Set ? names : new Set(names || []);
  const out = [];
  for (const m of String(text || '').matchAll(MENTION)) if (known.has(m[2])) out.push({ name: m[2], start: m.index + m[1].length, end: m.index + m[0].length });
  return out;
}
function hasMention(text) { return !String(text || '').matchAll(MENTION).next().done; }
// Claude Code starts one skill per message, from a last text block that begins with /name; earlier mentions read /name.
function claudeDispatch(text, names) {
  const mentions = mentionsIn(text, names);
  const last = mentions[mentions.length - 1];
  if (!last) return null;
  const s = String(text);
  let leading = s.slice(0, last.start);
  for (const m of mentions.slice(0, -1).reverse()) leading = `${leading.slice(0, m.start)}/${m.name}${leading.slice(m.end)}`;
  const rest = s.slice(last.end); // Claude Code reads the command up to a space: "$pdf, then" becomes "/pdf , then"
  return { leading: leading.trimEnd(), command: `/${last.name}${rest && !/^\s/.test(rest) ? ' ' : ''}${rest}`.trimEnd(), name: last.name };
}
function flag(v) {
  const s = String(v == null ? '' : v).trim().toLowerCase();
  if (['true', 'yes', 'on', 'y', '1'].includes(s)) return true;
  if (['false', 'no', 'off', 'n', '0'].includes(s)) return false;
  return undefined;
}
// Claude Code takes comments and trailing commas in its settings; strings are copied as they are.
const STRING = /"(?:[^"\\]|\\.)*"/y;
function outsideStrings(text, step) {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '"') { const skip = step(text, i); if (skip === 0) out += text[i]; else i += skip - 1; continue; }
    STRING.lastIndex = i;
    const m = STRING.exec(text);
    if (!m) return null;
    out += m[0];
    i += m[0].length - 1;
  }
  return out;
}
function lenient(text) {
  const bare = outsideStrings(text, (t, i) => {
    if (t[i] !== '/' || (t[i + 1] !== '/' && t[i + 1] !== '*')) return 0;
    const line = t[i + 1] === '/';
    const end = line ? t.indexOf('\n', i) : t.indexOf('*/', i + 2);
    return (end < 0 ? t.length : line ? end : end + 2) - i;
  });
  const closing = /\s*[}\]]/y;
  const trailing = (t, i) => { if (t[i] !== ',') return 0; closing.lastIndex = i + 1; return closing.test(t) ? 1 : 0; };
  return bare === null ? text : outsideStrings(bare, trailing) || text;
}
function readJson(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8').replace(/^﻿/, ''); } catch (_) { return null; }
  try { return JSON.parse(text); } catch (_) { try { return JSON.parse(lenient(text)); } catch (__) { return null; } }
}
function readSkill(dir) {
  const file = path.join(dir, 'SKILL.md');
  let source;
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > SKILL_MD_MAX) return null;
    source = fs.readFileSync(file, 'utf8');
  } catch (_) { return null; }
  if (!/^﻿?---[ \t]*\r?\n/.test(source)) return { description: '', invocable: true };
  try {
    const { data } = parseFrontmatter(source);
    const description = data.get('description');
    return { description: typeof description === 'string' ? description : '', invocable: flag(data.get('user-invocable')) !== false };
  } catch (_) { return null; }
}
function skillDirs(root) {
  let names = [];
  try { names = fs.readdirSync(root).sort(); } catch (_) { return []; }
  return names.filter((n) => !n.startsWith('.')).map((n) => ({ name: n, dir: path.join(root, n) }));
}
// skillOverrides in Claude Code's order, a later file winning; it drops a file's whole map when one value is unknown.
const OVERRIDES = new Set(['on', 'name-only', 'user-invocable-only', 'off']);
function managedSettings() {
  if (process.platform === 'win32') return process.env.PROGRAMDATA ? path.join(process.env.PROGRAMDATA, 'ClaudeCode', 'managed-settings.json') : null;
  if (process.platform === 'darwin') return '/Library/Application Support/ClaudeCode/managed-settings.json';
  return '/etc/claude-code/managed-settings.json';
}
function overridesIn(configDir, cwd, managed = managedSettings()) {
  const files = [path.join(configDir, 'settings.json'), ...(cwd ? [path.join(cwd, '.claude', 'settings.json'), path.join(cwd, '.claude', 'settings.local.json')] : []), managed].filter(Boolean);
  const out = {};
  for (const file of files) {
    const settings = readJson(file);
    const o = settings && settings.skillOverrides;
    if (o && typeof o === 'object' && !Array.isArray(o) && Object.values(o).every((v) => OVERRIDES.has(v))) Object.assign(out, o);
  }
  return out;
}
function userPlugins(configDir) {
  const settings = readJson(path.join(configDir, 'settings.json')) || {};
  const enabled = settings.enabledPlugins && typeof settings.enabledPlugins === 'object' ? settings.enabledPlugins : {};
  const installed = readJson(path.join(configDir, 'plugins', 'installed_plugins.json'));
  const plugins = installed && installed.plugins && typeof installed.plugins === 'object' ? installed.plugins : {};
  const out = [];
  for (const [id, installs] of Object.entries(plugins)) {
    if (enabled[id] !== true || !Array.isArray(installs)) continue;
    const user = installs.find((i) => i && i.scope === 'user' && typeof i.installPath === 'string');
    if (user) out.push({ name: id.split('@')[0], dir: user.installPath });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
// Named after the folder; a user skill wins over a project skill; user-invocable: false skills are for the model only.
function claudeSkills({ configDir, cwd, managed } = {}) {
  const root = configDir || process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  const overrides = overridesIn(root, cwd, managed === undefined ? managedSettings() : managed);
  const found = new Map();
  const add = (name, dir, scope) => {
    if (found.size >= SKILLS_MAX || found.has(name) || overrides[name] === 'off') return;
    const skill = readSkill(dir);
    if (skill && skill.invocable) found.set(name, { name, description: clip(skill.description, DESCRIPTION_MAX), scope });
  };
  for (const { name, dir } of skillDirs(path.join(root, 'skills'))) add(name, dir, 'user');
  if (cwd) for (const { name, dir } of skillDirs(path.join(cwd, '.claude', 'skills'))) add(name, dir, 'project');
  for (const plugin of userPlugins(root)) for (const { name, dir } of skillDirs(path.join(plugin.dir, 'skills'))) add(`${plugin.name}:${name}`, dir, 'plugin');
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}
function cleanList(list) {
  const out = [];
  const seen = new Set();
  for (const s of Array.isArray(list) ? list : []) {
    if (out.length >= SKILLS_MAX) break;
    const name = s && typeof s.name === 'string' ? s.name.trim() : '';
    if (!/^[a-zA-Z0-9][a-zA-Z0-9:_-]*$/.test(name) || name.length > 120 || !/[a-zA-Z]/.test(name) || seen.has(name)) continue;
    seen.add(name);
    out.push({ name, description: clip(s.description, DESCRIPTION_MAX), ...(s.scope ? { scope: clip(s.scope, 40) } : {}) });
  }
  return out;
}
module.exports = { mentionsIn, hasMention, claudeDispatch, claudeSkills, cleanList, SKILLS_MAX };
