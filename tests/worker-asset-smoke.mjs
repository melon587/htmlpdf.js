import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { build } from 'vite';

// 验证发布产物经过宿主打包后仍包含独立 Worker，不替代浏览器视觉验收。
const directory = await mkdtemp(join(tmpdir(), 'htmlpdf-worker-'));
try {
  const entry = join(directory, 'entry.js');
  const library = fileURLToPath(
    new URL('../dist/htmlpdf.esm.js', import.meta.url),
  ).replaceAll('\\', '/');
  await writeFile(
    entry,
    `import { htmlpdf } from ${JSON.stringify(library)}; globalThis.exportPdf = htmlpdf;`,
  );
  const { output } = await build({
    configFile: false,
    root: directory,
    logLevel: 'error',
    build: { write: false, rollupOptions: { input: entry } },
  });
  const asset = output.find(
    ({ type, fileName }) =>
      type === 'asset' && /htmlpdf\.worker.*\.js$/.test(fileName),
  );
  assert.ok(asset, 'Vite must emit the independent Worker asset');
  assert.ok(
    output.some(
      ({ type, code }) => type === 'chunk' && code.includes(asset.fileName),
    ),
  );

  const source = await readFile(
    new URL('../dist/htmlpdf.js', import.meta.url),
    'utf8',
  );
  const sandbox = { console, URL, Blob, atob, btoa, TextEncoder, TextDecoder };
  sandbox.self = sandbox;
  sandbox.document = {
    currentScript: {
      tagName: 'SCRIPT',
      src: 'https://example.com/assets/htmlpdf.js',
    },
    baseURI: 'https://example.com/pages/report.html',
  };
  // 暴露私有定位函数，仅测试加载后 currentScript 清空时的地址。
  vm.runInNewContext(
    source.replace(
      'function getWorkerUrl() {',
      'globalThis.resolveWorkerAsset = getWorkerUrl; function getWorkerUrl() {',
    ),
    sandbox,
    { timeout: 10000 },
  );
  sandbox.document.currentScript = null;
  assert.equal(
    sandbox.resolveWorkerAsset(),
    'https://example.com/assets/htmlpdf.worker.js',
  );
  console.log(
    'Worker asset smoke: Vite emitted asset; UMD preserved script-relative URL.',
  );
} finally {
  await rm(directory, { recursive: true, force: true });
}
