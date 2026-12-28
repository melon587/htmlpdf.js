import { afterEach, expect, it, vi } from 'vitest';
import { parseNodes } from '../src/core/node-parser.js';

/**
 * 创建固定坐标的元素或文本替身，不模拟浏览器排版。
 * @param {string} tag - 元素标签或 #text
 * @param {Array} children - 子节点
 * @param {Object} options - 文本、属性及坐标
 * @returns {Object} 测试节点
 */
function createNode(tag, children = [], options = {}) {
  const { text = '', attributes = {}, left = 10, top = 20 } = options;
  const node = {
    tagName: tag,
    nodeType: tag === '#text' ? 3 : 1,
    textContent: text,
    children: children.filter((child) => child.nodeType === 1),
    childNodes: children,
    style: {},
    getAttribute: (name) => attributes[name] ?? null,
    hasAttribute: (name) => Object.hasOwn(attributes, name),
    getBoundingClientRect: vi.fn(() => ({
      left,
      top,
      right: left + 100,
      bottom: top + 20,
      width: 100,
      height: 20,
    })),
    querySelectorAll: (selector) =>
      children.flatMap((child) => [
        ...(selector.split(',').includes(child.tagName.toLowerCase())
          ? [child]
          : []),
        ...child.querySelectorAll(selector),
      ]),
  };
  for (const child of children) child.parentElement = node;

  return node;
}

/**
 * 安装可统计调用次数的样式和 Range 接口。
 * @param {Object} root - 克隆根元素
 * @returns {Object} 测量窗口及 Range 工厂
 */
function installMeasurement(root) {
  vi.stubGlobal('Node', { ELEMENT_NODE: 1, TEXT_NODE: 3 });
  const createRange = vi.fn(() => {
    let textNode;
    let start;
    let end;

    return {
      setStart: (node, offset) => {
        textNode = node;
        start = offset;
      },
      setEnd: (node, offset) => {
        expect(node).toBe(textNode);
        end = offset;
      },
      getClientRects: () => {
        if (textNode.textContent === 'ABCD') {
          if (end - start === 4) {
            return [
              {
                left: 12,
                top: 22,
                right: 32,
                bottom: 32,
                width: 20,
                height: 10,
              },
              {
                left: 12,
                top: 32,
                right: 32,
                bottom: 42,
                width: 20,
                height: 10,
              },
            ];
          }
          const top = start < 2 ? 22 : 32;
          const left = 12 + (start % 2) * 10;

          return [
            {
              left,
              top,
              right: left + 10,
              bottom: top + 10,
              width: 10,
              height: 10,
            },
          ];
        }

        return [
          { left: 12, top: 22, right: 52, bottom: 32, width: 40, height: 10 },
        ];
      },
    };
  });
  const win = {
    document: { createRange },
    getComputedStyle: vi.fn((el) => ({
      display: 'block',
      visibility: 'visible',
      opacity: '1',
      overflow: el.tagName === 'TD' ? 'hidden' : 'visible',
      borderCollapse: 'collapse',
      borderTopWidth: '1px',
      borderLeftWidth: '1px',
      borderRightWidth: '1px',
      borderBottomWidth: '1px',
      color: '#123456',
      fontSize: '12px',
      direction: 'rtl',
    })),
  };
  root.ownerDocument = { defaultView: win };

  return { win, createRange };
}

afterEach(() => vi.unstubAllGlobals());

it('复用单元格矩形和父样式，跨单行、多行文本只创建一个 Range', () => {
  const cell = createNode(
    'TD',
    [
      createNode('#text', [], { text: '  first\u00a0 text  ' }),
      createNode('#text', [], { text: 'ABCD' }),
      createNode('#text', [], { text: 'last' }),
    ],
    { attributes: { 'pdf-font': 'custom' } },
  );
  const row = createNode('TR', [cell]);
  const table = createNode('TABLE', [row]);
  const root = createNode('DIV', [table]);
  const { win, createRange } = installMeasurement(root);
  const nodes = parseNodes(root, root);
  expect(createRange).toHaveBeenCalledTimes(1);
  expect(cell.getBoundingClientRect).toHaveBeenCalledTimes(1);
  expect(row.getBoundingClientRect).toHaveBeenCalledTimes(1);
  for (const el of [root, row]) {
    expect(
      win.getComputedStyle.mock.calls.filter(([node]) => node === el),
    ).toHaveLength(1);
  }
  // 表格和单元格在边框缓存预构建时各有一次额外样式读取。
  expect(
    win.getComputedStyle.mock.calls.filter(([node]) => node === cell),
  ).toHaveLength(2);
  const texts = nodes.filter((node) => node.type === 'text');
  expect(
    texts.map(({ text, x, y, width, height }) => ({
      text,
      x,
      y,
      width,
      height,
    })),
  ).toEqual([
    { text: 'first\u00a0 text', x: 2, y: 2, width: 40, height: 10 },
    { text: 'AB', x: 2, y: 2, width: 20, height: 10 },
    { text: 'CD', x: 2, y: 12, width: 20, height: 10 },
    { text: 'last', x: 2, y: 2, width: 40, height: 10 },
  ]);
  for (const text of texts) {
    expect(text._origEl).toBe(cell);
    expect(text.pdfFont).toBe('custom');
    expect(text.style.direction).toBe('rtl');
    expect(text.overflowClipAncestors).toHaveLength(1);
    expect(text.overflowClipAncestors[0]).toMatchObject({
      x: 0,
      y: 0,
      width: 100,
      height: 20,
    });
  }
  expect(
    nodes.find((node) => node._origEl === cell).overflowClipAncestors,
  ).toEqual([]);
});

it('Range 按解析隔离，空白文本不创建 Range，伪元素仍保持原树对齐', () => {
  const original = createNode('DIV', [
    createNode('SPAN', [createNode('#text', [], { text: 'real' })]),
  ]);
  const pseudo = createNode(
    'SPAN',
    [createNode('#text', [], { text: 'pseudo' })],
    { attributes: { 'data-pseudo': 'before' } },
  );
  const real = createNode('SPAN', [createNode('#text', [], { text: 'real' })]);
  const clone = createNode('DIV', [pseudo, real]);
  const { createRange } = installMeasurement(clone);
  for (let run = 0; run < 2; run += 1) {
    const texts = parseNodes(original, clone).filter(
      (node) => node.type === 'text',
    );
    expect(texts.map((node) => node.text)).toEqual(['pseudo', 'real']);
    expect(texts[0]._origEl).toBeNull();
    expect(texts[1]._origEl).toBe(original.children[0]);
  }
  expect(createRange).toHaveBeenCalledTimes(2);
  const empty = createNode('DIV', [createNode('#text', [], { text: ' \n ' })]);
  const measurement = installMeasurement(empty);
  expect(parseNodes(empty, empty)).toHaveLength(1);
  expect(measurement.createRange).not.toHaveBeenCalled();
});
