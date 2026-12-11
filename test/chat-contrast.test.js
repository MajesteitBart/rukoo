'use strict';

// Contrast of the caption grey, team chat's text, the answer pills on an invitation and the filled danger button,
// measured from the tokens in styles.css. Text people read needs 4.5:1 (WCAG AA) in both themes. Android draws the
// same pairs (RukooColors.kt, TypeAndTokensTest).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const stripped = (file) => fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const css = stripped('styles.css');

// The declarations of every block whose selector list is exactly `selector` (whitespace ignored), merged in order.
function rule(selector) {
  const want = selector.replace(/\s+/g, ' ').trim();
  const out = new Map();
  for (const [, sel, body] of css.matchAll(/(?<=^|[{}])\s*([^{}]+?)\s*\{([^{}]*)\}/g)) {
    if (sel.replace(/\s+/g, ' ').trim() !== want) continue;
    for (const [, name, value] of body.matchAll(/([\w-]+)\s*:\s*([^;]+);/g)) out.set(name, value.trim());
  }
  assert.ok(out.size, `No ${selector} rule`);
  return out;
}

const dark = rule(':root');
const light = rule(':root.light');
const themes = { dark, light: new Map([...dark, ...light]) };

// A color value with var() references resolved against a theme.
function resolve(value, theme) {
  const m = /^var\((--[\w-]+)\)$/.exec(value);
  return m ? resolve(theme.get(m[1]), theme) : value;
}

function luminance(hex) {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a, b) {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

function atLeast(fg, bg, min, label) {
  const r = ratio(fg, bg);
  assert.ok(r >= min, `${label}: ${fg} on ${bg} is ${r.toFixed(2)}:1, under ${min}:1`);
}

const channels = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
};

// color-mix(in srgb, A P%, B) as the color it draws. B 'transparent' leaves A at P% opacity, so what shows is A over
// the surface under it: over.
function mixed(value, theme, over) {
  const m = /^color-mix\(in srgb,\s*(.+?)\s+(\d+(?:\.\d+)?)%,\s*(.+)\)$/.exec(value);
  assert.ok(m, `Not a color-mix in srgb: ${value}`);
  const p = Number(m[2]) / 100;
  const a = channels(resolve(m[1], theme));
  const b = channels(m[3] === 'transparent' ? over : resolve(m[3], theme));
  return `#${a.map((v, i) => Math.round(v * p + b[i] * (1 - p)).toString(16).padStart(2, '0')).join('')}`;
}

test('the filled danger confirm keeps its label above 4.5:1 in both themes', () => {
  const button = rule('.dialog .buttons button.danger:last-child');
  for (const [name, theme] of Object.entries(themes)) {
    const fill = resolve(button.get('background'), theme);
    const label = resolve(button.get('color'), theme);
    atLeast(label, fill, 4.5, `${name} danger button`);
  }
  // Dark draws the dark ink on its lighter red; light keeps white.
  assert.equal(resolve(button.get('color'), themes.dark), '#15171c');
  assert.equal(resolve(button.get('color'), themes.light), '#ffffff');
});

test('the caption grey passes 4.5:1 on the panel, the window, a selected row and menus in both themes', () => {
  assert.equal(themes.dark.get('--text-3'), '#9197a5');
  assert.equal(themes.light.get('--text-3'), '#666b7a');
  for (const [name, theme] of Object.entries(themes)) {
    const grey = resolve(theme.get('--text-3'), theme);
    for (const surface of ['--panel', '--bg', '--sel', '--raised', '--panel-2', '--hover']) atLeast(grey, theme.get(surface), 4.5, `${name} --text-3 on ${surface}`);
  }
  // Team chat's own grey is an alias of --text-3 for one release. No surface swaps --text-3 for it any more: with the
  // alias that swap would be a cycle, which drops both properties.
  assert.equal(themes.dark.get('--ch-text-3'), 'var(--text-3)');
  assert.equal(resolve(themes.light.get('--ch-text-3'), themes.light), '#666b7a');
  for (const file of ['styles.css', 'web.css']) assert.doesNotMatch(stripped(file), /--text-3\s*:\s*var\(--ch-text-3\)/, file);
});

test('information in chat is set in the supporting ink, not the caption grey', () => {
  const lines = {
    '.ch-meta': 'the header line with the DM host disclosure',
    '.ch-removed': '"Message removed"',
    '.ch-group': 'the role headings in Members',
    '.ch-row-quiet': 'Browse channels and the other sidebar actions',
    '.ch-form .field-help': '"You can\'t change this later." and the invitation line',
    '.ch-state': 'the unsent states, "Waits for a connection"',
    '.ch-intro-line': 'the host disclosure at the start of a DM',
  };
  for (const [selector, what] of Object.entries(lines)) assert.equal(rule(selector).get('color'), 'var(--text-2)', `${what} (${selector})`);
  for (const [name, theme] of Object.entries(themes)) {
    for (const surface of ['--panel', '--bg', '--raised', '--chip']) atLeast(theme.get('--text-2'), theme.get(surface), 4.5, `${name} text-2 on ${surface}`);
  }
});

test('text in a message bubble, a reaction chip and a file card reads at 4.5:1 in both themes', () => {
  for (const [name, theme] of Object.entries(themes)) {
    const bubble = theme.get('--ch-bubble');
    assert.ok(bubble, `${name} has --ch-bubble`);
    atLeast(theme.get('--text'), bubble, 4.5, `${name} message text in its bubble`);
    atLeast(theme.get('--text-2'), bubble, 4.5, `${name} quote and reaction count in a bubble`);
    atLeast(resolve(theme.get('--text-3'), theme), bubble, 4.5, `${name} file size on a file card`);
    atLeast(theme.get('--link'), bubble, 4.5, `${name} link in a bubble`);
    // The bubble shows on the panel and on the row under the pointer.
    assert.notEqual(bubble, theme.get('--ch-row-hover'));
    assert.notEqual(bubble, theme.get('--panel'));
  }
});

test('the answer pills on an invitation read at 4.5:1 on their tint, on the card, the event card and the dialog, in both themes', () => {
  for (const [answer, status] of [['accepted', '--ok'], ['tentative', '--warn']]) {
    const pill = rule(`.rsvp-pill.${answer}`);
    assert.match(pill.get('background'), new RegExp(`var\\(${status}\\)`), `${answer} pill takes its tint from ${status}`);
    for (const [name, theme] of Object.entries(themes)) {
      // The reader's card is --panel-2; the event card and the dialog are --raised.
      for (const surface of ['--panel-2', '--raised']) {
        const over = theme.get(surface);
        atLeast(mixed(pill.get('color'), theme, over), mixed(pill.get('background'), theme, over), 4.5, `${name} ${answer} pill on ${surface}`);
      }
    }
  }
  const declined = rule('.rsvp-pill');
  for (const [name, theme] of Object.entries(themes)) {
    atLeast(resolve(declined.get('color'), theme), resolve(declined.get('background'), theme), 4.5, `${name} Not going pill`);
  }
});

test("the count pill draws its digits in the panel color, readable on the accent in both themes", () => {
  const badge = rule('.ch-badge');
  assert.equal(badge.get('color'), 'var(--panel)');
  for (const [name, theme] of Object.entries(themes)) atLeast(theme.get('--panel'), theme.get('--accent'), 4.5, `${name} count pill`);
});

// A token's color: a plain value, a var() or a color-mix over the window background.
const solid = (value, theme) => (/^color-mix\(/.test(value) ? mixed(value, theme, resolve(theme.get('--bg'), theme)) : resolve(value, theme));

test('the chosen section on the rail is a neutral tile with its icon in the ink, and the others read on the rail, in both themes', () => {
  assert.equal(rule('.mode-rail .mode-thumb').get('background'), 'var(--rail-tile)');
  assert.equal(rule(".mode-rail .mode-tabs button[aria-selected='true']").get('color'), 'var(--rail-ink)');
  assert.equal(rule('.mode-rail').get('background'), 'var(--rail-bg)');
  for (const [name, theme] of Object.entries(themes)) {
    const rail = solid(theme.get('--rail-bg'), theme);
    const tile = solid(theme.get('--rail-tile'), theme);
    assert.notEqual(tile, rail, `${name} tile shows on the rail`);
    assert.notEqual(solid(theme.get('--nav-hover'), theme), rail, `${name} hover shows on the rail`);
    atLeast(solid(theme.get('--rail-ink'), theme), tile, 4.5, `${name} chosen section icon on its tile`);
    atLeast(resolve(theme.get('--text-3'), theme), rail, 4.5, `${name} other sections on the rail`);
  }
});

test('the nav card stands off the canvas, and its rail, rows, primary action and keys keep text readable in both themes', () => {
  assert.equal(rule('body.has-mode-rail .nav-shell').get('background'), 'var(--sidebar-bg)');
  assert.equal(rule('body.has-mode-rail .shell > .workspace').get('box-shadow'), 'var(--surface-ring)');
  for (const [name, theme] of Object.entries(themes)) {
    const canvas = solid(theme.get('--bg'), theme);
    assert.notEqual(solid(theme.get('--sidebar-bg'), theme), canvas, `${name} nav card shows on the canvas`);
    assert.notEqual(solid(theme.get('--panel'), theme), canvas, `${name} workspace card shows on the canvas`);
    for (const surface of ['--sidebar-bg', '--rail-bg', '--nav-active', '--nav-hover', '--side-btn', '--search-field', '--pill-btn', '--kbd-pill']) {
      const bg = solid(theme.get(surface), theme);
      atLeast(theme.get('--text'), bg, 4.5, `${name} --text on ${surface}`);
      atLeast(theme.get('--text-2'), bg, 4.5, `${name} --text-2 on ${surface}`);
      atLeast(resolve(theme.get('--text-3'), theme), bg, 4.5, `${name} --text-3 on ${surface}`);
    }
    assert.notEqual(solid(theme.get('--nav-active'), theme), solid(theme.get('--nav-hover'), theme), `${name} chosen row differs from a hovered one`);
  }
});

test('the counts on the section rail read at 4.5:1 on their orange and accent pills in both themes', () => {
  for (const [selector, fill, ink] of [['.mode-rail .mode-badge', '--warn', '--on-warn'], ['.mode-rail .mode-badge.is-mention', '--accent', '--on-accent']]) {
    const badge = rule(selector);
    assert.equal(badge.get('background'), `var(${fill})`, selector);
    assert.equal(badge.get('color'), `var(${ink})`, selector);
    for (const [name, theme] of Object.entries(themes)) atLeast(resolve(theme.get(ink), theme), resolve(theme.get(fill), theme), 4.5, `${name} ${selector}`);
  }
});
