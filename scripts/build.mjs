// 打包成一个可以直接双击打开的 HTML 文件：dist/OpenSpool.html
import { build } from 'esbuild';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
const root = new URL('../', import.meta.url), at = p => new URL(p, root), text = p => readFile(at(p), 'utf8');
const bundle = async entry => (await build({ entryPoints: [at(entry).pathname], bundle: true, minify: true, write: false, format: 'iife', target: 'es2022', legalComments: 'none',
  define: { 'import.meta.url': '"file:///"' }, external: ['module', 'node:*', 'fs', 'path', 'url', 'crypto', 'worker_threads'], logOverride: { 'empty-import-meta': 'silent' } })).outputFiles[0].text.replaceAll('</script', '<\\/script').replaceAll('<!--', '<\\!--');
const notices = (await text('THIRD_PARTY_NOTICES.md')).replaceAll('*/', '* /').replaceAll('</script', '<\\/script').replaceAll('<!--', '<\\!--');
const [main, worker, wasm] = await Promise.all([bundle('src/view/main.js'), bundle('src/view/worker.js'), readFile(at('node_modules/replicad-opencascadejs/dist/replicad_single.wasm'))]);
const parts = { CSS: await text('src/style.css'), WORKER: worker, WASM: gzipSync(wasm, { level: 9 }).toString('base64'), JS: `/*! OpenSpool，MIT 许可证\n${await text('LICENSE')}\n${notices}*/\n${main}` };
let html = await text('src/index.html');
for (const k in parts) html = html.replace(`/*${k}*/`, () => parts[k]);
await mkdir(at('dist/'), { recursive: true });
await writeFile(at('dist/OpenSpool.html'), html);
console.log('dist/OpenSpool.html', (html.length / 1e6).toFixed(1), 'MB');
