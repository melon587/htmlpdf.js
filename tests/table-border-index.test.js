import { afterEach, expect, it, vi } from 'vitest';
import { parseNodes } from '../src/core/node-parser.js';

/**
 * 创建固定坐标的解析测试节点，不模拟浏览器布局。
 * @param {string} tagName - 标签
 * @param {object} rect - 坐标
 * @param {Array} children - 子元素
 * @returns {object} 测试节点
 */
function createElement(tagName, rect, children = []) {
  const node = {
    tagName,
    nodeType: 1,
    children,
    childNodes: children,
    style: {},
    rowSpan: 1,
    getBoundingClientRect: () => rect,
    getAttribute: () => null,
    hasAttribute: () => false,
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

afterEach(() => vi.unstubAllGlobals());

it('保持 rowspan、colspan、跨坐标桶容差和零边框的去重规则', () => {
  vi.stubGlobal('Node', { ELEMENT_NODE: 1, TEXT_NODE: 3 });
  const a = createElement('TD', {
    left: 0,
    right: 100,
    top: 0,
    bottom: 60,
    width: 100,
    height: 60,
  });
  a.rowSpan = 3;
  const b = createElement('TD', {
    left: 100,
    right: 200,
    top: 0,
    bottom: 20.9,
    width: 100,
    height: 20.9,
  });
  const c = createElement('TD', {
    left: 100,
    right: 200,
    top: 21.1,
    bottom: 40,
    width: 100,
    height: 18.9,
  });
  const d = createElement('TD', {
    left: 100,
    right: 200,
    top: 40,
    bottom: 60,
    width: 100,
    height: 20,
  });
  const e = createElement('TD', {
    left: 0,
    right: 200,
    top: 60,
    bottom: 80,
    width: 200,
    height: 20,
  });
  const table = createElement('TABLE', {}, [
    createElement('TR', { left: 0, top: 0, width: 200, height: 20.9 }, [a, b]),
    createElement('TR', { left: 0, top: 21.1, width: 200, height: 18.9 }, [c]),
    createElement('TR', { left: 0, top: 40, width: 200, height: 20 }, [d]),
    createElement('TR', { left: 0, top: 60, width: 200, height: 20 }, [e]),
  ]);
  const root = createElement('DIV', { left: 0, top: 0 }, [table]);
  const win = {
    getComputedStyle: (el) => ({
      display: 'block',
      visibility: 'visible',
      opacity: '1',
      borderCollapse: 'collapse',
      borderRightWidth: '1px',
      borderBottomWidth: el === c ? '0px' : '1px',
      borderTopWidth: '1px',
      borderLeftWidth: '1px',
    }),
  };
  root.ownerDocument = { defaultView: win };
  const nodes = parseNodes(root, root);
  const getStyle = (el) => nodes.find((node) => node._origEl === el).style;
  expect(getStyle(a).borderTopWidth).toBe('1px');
  expect(getStyle(a).borderLeftWidth).toBe('1px');
  expect(getStyle(c).borderTopWidth).toBe('0px');
  expect(getStyle(c).borderLeftWidth).toBe('0px');
  expect(getStyle(d).borderTopWidth).toBe('1px');
  expect(getStyle(d).borderLeftWidth).toBe('0px');
  expect(getStyle(e).borderTopWidth).toBe('0px');
  const rows = nodes.filter((node) => node.tag === 'TR');
  expect(rows.map((node) => node.rowBackgroundRects.length)).toEqual([
    2, 1, 1, 1,
  ]);
  expect(rows[0].rowBackgroundRects[0]).toEqual({
    x: 0,
    y: 0,
    width: 100,
    height: 60,
  });
  expect(rows[1].rowBackgroundRects[0]).toEqual({
    x: 100,
    y: 0,
    width: 100,
    height: 18.9,
  });
});
