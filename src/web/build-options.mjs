// The esbuild options of the browser build: src/main/workspaces with stand-ins for Node (src/web/engine). Bare imports resolve from
// website/node_modules only, where package.json pins them, so CI needs no npm ci at the root; anything else Node-only fails the build.
import path from 'node:path';
export const SQL_WASM_FILE = 'sql-wasm.wasm';
const TARGET = 'es2022';
// Windows paths from esbuild and from the caller may differ in case and separators.
const same = (a, b) => path.normalize(a).toLowerCase() === path.normalize(b).toLowerCase();
export function webEnginePlugin({ root }) {
  const engine = path.join(root, 'src', 'web', 'engine');
  const shim = (name) => path.join(engine, 'shims', name);
  const builtins = { 'fs/promises': shim('fs-promises.js'), https: shim('http.js'), sqlite: path.join(engine, 'sqlite.js') };
  for (const name of ['fs', 'os', 'stream', 'path', 'events', 'crypto', 'http', 'buffer']) builtins[name] = shim(`${name}.js`);
  const redirects = [[path.join(root, 'src', 'i18n', 'index.js'), shim('i18n.js')],
    [path.join(root, 'src', 'main', 'account', 'client.js'), shim('account-client.js')]];
  const catalogs = ['en.js', 'nl.js'].map((f) => path.join(root, 'src', 'i18n', f));
  return {
    name: 'rukoo-web-engine',
    setup(build) {
      // node:sqlite exists only with its prefix; the others with or without it.
      const filter = /^(node:)?(fs|fs\/promises|os|stream|path|events|crypto|http|https|buffer)$|^node:sqlite$/;
      build.onResolve({ filter }, (args) => ({ path: builtins[args.path.replace(/^node:/, '')] }));
      build.onResolve({ filter: /^\.\.?(\/|$)/ }, (args) => {
        // The files a relative request may name, as Node tries them: as written, with .js, and as a folder's index.js.
        const base = path.resolve(args.resolveDir, args.path);
        const candidates = [base, `${base}.js`, path.join(base, 'index.js')];
        for (const [from, to] of redirects) if (candidates.some((c) => same(c, from))) return { path: to };
        if (!candidates.some((c) => catalogs.some((f) => same(c, f)))) return undefined;
        return { errors: [{ text: `${args.path} is a translation catalog: the page loads it as a classic script, read it through globalThis.RukooI18n` }] };
      });
    }
  };
}
const FROM_WEBSITE = Symbol('resolved from website/node_modules');
// esbuild would otherwise look beside and above the importing file first: the root's node_modules, or a main checkout's above a worktree.
export function websiteModulesPlugin({ websiteDir }) {
  return {
    name: 'rukoo-website-modules',
    setup(build) {
      build.onResolve({ filter: /^[^./]/ }, async (args) => {
        if (args.pluginData === FROM_WEBSITE || path.isAbsolute(args.path)) return undefined;
        const result = await build.resolve(args.path, { kind: args.kind, resolveDir: websiteDir, pluginData: FROM_WEBSITE });
        if (result.errors.length) return { errors: result.errors };
        return { path: result.path, external: result.external, namespace: result.namespace, sideEffects: result.sideEffects };
      });
    }
  };
}
// The stand-ins' plugin goes first: their names would otherwise be looked up as packages. legalComments keeps the MIT notices.
export function webEngineOptions({ root, websiteDir }) {
  return { bundle: true, platform: 'browser', target: TARGET, plugins: [webEnginePlugin({ root }), websiteModulesPlugin({ websiteDir })],
    inject: [path.join(root, 'src', 'web', 'engine', 'shims', 'buffer.js')],
    define: { 'process.env.SEM_TRACE': 'undefined', 'process.platform': '"browser"' }, nodePaths: [path.join(websiteDir, 'node_modules')],
    legalComments: 'eof' };
}
// The bridge (window.mail with the chat engine and the account service) and the Argon2id worker. outdir: website/site/app.
export function webBuildOptions({ root, websiteDir, outdir, minify = false, sourcemap = false }) {
  const web = path.join(outdir, 'web');
  return [
    { ...webEngineOptions({ root, websiteDir }), entryPoints: [path.join(root, 'src', 'web', 'bridge.js')], outfile: path.join(web, 'bridge.js'),
      format: 'iife', minify, sourcemap },
    { bundle: true, platform: 'browser', target: TARGET, entryPoints: [path.join(root, 'src', 'web', 'account', 'argon2-worker.js')],
      outfile: path.join(web, 'argon2-worker.js'), format: 'iife', plugins: [websiteModulesPlugin({ websiteDir })],
      nodePaths: [path.join(websiteDir, 'node_modules')], legalComments: 'eof', minify, sourcemap }
  ];
}
// The files to copy next to the bundles: the wasm of the sql.js browser build esbuild bundles, and the licenses the banners only name.
export function webAssets({ websiteDir }) {
  const dist = path.join(websiteDir, 'node_modules', 'sql.js');
  return [{ from: path.join(dist, 'dist', 'sql-wasm-browser.wasm'), to: `web/${SQL_WASM_FILE}` },
    { from: path.join(dist, 'LICENSE'), to: 'web/sql-wasm.LICENSE.txt' },
    { from: path.join(websiteDir, 'node_modules', 'hash-wasm', 'LICENSE'), to: 'web/hash-wasm.LICENSE.txt' }];
}
export function sqlWasm({ websiteDir }) { return webAssets({ websiteDir })[0]; }
