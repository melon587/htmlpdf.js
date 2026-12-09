import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// 仅验证实际 browser-condition Worker 产物可在无 DOM 环境加载和生成 PDF。
// 不模拟浏览器布局，也不替代视觉验收。
const source = readFileSync(
  new URL('../dist/htmlpdf.worker.js', import.meta.url),
  'utf8',
);
const messages = [];
const sandbox = {
  console,
  atob,
  btoa,
  Blob,
  URL,
  TextEncoder,
  TextDecoder,
  setTimeout,
  clearTimeout,
  postMessage: (message, transfer) => messages.push({ message, transfer }),
};
sandbox.self = sandbox;
vm.runInNewContext(source, sandbox, { timeout: 10000 });
assert.equal(typeof sandbox.onmessage, 'function');
const node = {
  type: 'element',
  tag: 'DIV',
  x: 0,
  y: 0,
  width: 200,
  height: 20,
  overflowClipAncestors: [],
  style: { backgroundColor: '#1677ff', backgroundImage: 'none' },
};
const snapshot = {
  rootWidth: 800,
  options: { compress: false },
  fonts: [],
  totalPages: 2,
  nodes: [node],
  resources: [],
  closingLines: [],
  placements: [1, 2].map((page) => ({
    page,
    nodeId: 0,
    offsetYpx: 0,
    rasterResources: { image: null, gradients: [] },
  })),
};
const textNode = {
  type: 'text',
  text: 'Worker vector text',
  x: 0,
  y: 25,
  width: 200,
  height: 20,
  overflowClipAncestors: [],
  style: { fontSize: '14px', color: '#000000' },
};
snapshot.nodes.push(textNode);
snapshot.placements.push({
  page: 2,
  nodeId: 1,
  offsetYpx: 0,
  rasterResources: { image: null, gradients: [] },
});
sandbox.onmessage({ data: { id: 1, snapshot } });
sandbox.onmessage({
  data: { id: 2, snapshot: { ...snapshot, options: { compress: true } } },
});
await new Promise((resolve) => setTimeout(resolve, 100));
const results = messages.filter(({ message }) => message.type === 'result');
assert.equal(results.length, 2, JSON.stringify(messages));
assert.deepEqual(
  results.map(({ message }) => message.id),
  [1, 2],
);
for (const { message, transfer } of results) {
  const pdf = new TextDecoder().decode(message.buffer);
  assert.match(pdf, /%PDF-/);
  assert.match(pdf, /\/Count 2/);
  if (message.id === 1) {
    assert.match(pdf, /Worker vector text/);
  } else {
    assert.match(pdf, /\/Filter \/FlateDecode/);
  }

  assert.equal(transfer[0], message.buffer);
}
console.log('Worker bundle smoke: loaded without DOM; two PDF tasks passed.');
