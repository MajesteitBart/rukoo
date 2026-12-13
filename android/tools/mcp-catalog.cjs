'use strict';

// Refresh after editing the desktop tool definitions. Android builds use the checked-in catalogue.
const fs = require('node:fs');
const path = require('node:path');
const { TOOLS, list } = require('../../src/main/agents/tools');

function flags(schema, at, result) {
  for (const mark of Object.getOwnPropertySymbols(schema)) {
    if (!['whole', 'untag'].includes(mark.description)) throw Error(`Unknown schema mark ${String(mark)}`);
    if (schema[mark]) (result[mark.description] ??= []).push(at);
  }
  for (const [name, field] of Object.entries(schema.properties || {})) flags(field, at + '.' + name, result);
  if (schema.items) flags(schema.items, at + '[]', result);
  schema.anyOf?.forEach((choice, index) => flags(choice, at + '|' + index, result));
}

// Keep each leaf on its own row so a field or a validator rule has a readable diff.
function format(value, depth = 0) {
  if (!value || typeof value !== 'object' || Object.values(value).every(v => v === null || typeof v !== 'object')) {
    return JSON.stringify(value);
  }
  const isList = Array.isArray(value);
  const indent = '  '.repeat(depth);
  const rows = Object.entries(value).map(([key, child]) =>
    indent + '  ' + (isList ? '' : JSON.stringify(key) + ': ') + format(child, depth + 1));
  return (isList ? '[' : '{') + '\n' + rows.join(',\n') + '\n' + indent + (isList ? ']' : '}');
}

const publicTools = list(null);
const catalog = TOOLS.map((tool, i) => {
  if (tool.name !== publicTools[i].name) throw Error('Tool order changed');
  const marks = {};
  flags(tool.inputSchema, '', marks);
  return { ...publicTools[i], ...marks };
});
const output = path.join(__dirname, '../app/src/main/resources/rukoo/mcp-tools.json');
const content = format(catalog) + '\n';
if (process.argv.includes('--check')) {
  if (fs.readFileSync(output, 'utf8').replace(/\r\n/g, '\n') !== content) throw Error('Run node android/tools/mcp-catalog.cjs');
} else {
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, content);
}
