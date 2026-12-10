import { afterEach, expect, it, vi } from 'vitest';
import {
  parseNodes,
  buildRightEdgeIndex,
  getCoveringLeftCell,
} from '../src/core/node-parser.js';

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

/**
 * 创建区间查询使用的固定坐标候选。
 * @param {number} index - 原始文档序
 * @param {object} overrides - 坐标及边框覆盖值
 * @returns {object} 候选单元格
 */
function createCandidate(index, overrides = {}) {
  const {
    top = index * 20,
    bottom = top + 20,
    right = 100,
    brw = '1px',
  } = overrides;

  return { el: {}, rect: { top, bottom, right }, brw, index };
}

/**
 * 按原坐标桶查询规则线性扫描，作为优化算法的对照。
 * @param {Array<object>} cells - 原始文档顺序的候选
 * @param {object} target - 目标单元格及坐标
 * @returns {object|null} 原规则选择的左邻
 */
function findOriginalLeftCell(cells, { cellEl, cellRect }) {
  let neighbor = null;
  const firstKey = Math.floor(cellRect.left - 1);
  const lastKey = Math.floor(cellRect.left + 1);
  for (const cell of cells) {
    const { el, rect, brw, index } = cell;
    const key = Math.floor(rect.right);
    if (
      key >= firstKey &&
      key <= lastKey &&
      el !== cellEl &&
      Math.abs(rect.right - cellRect.left) <= 1 &&
      rect.top <= cellRect.top + 1 &&
      rect.bottom >= cellRect.bottom - 1 &&
      brw !== '0px' &&
      (neighbor === null || index < neighbor.index)
    ) {
      neighbor = cell;
    }
  }

  return neighbor;
}

/**
 * 建立与解析器相同的右边缘坐标桶。
 * @param {Array<object>} cells - 候选单元格
 * @returns {Map} 每个坐标桶的纵向区间树
 */
function buildTestEdges(cells) {
  const edges = new Map();
  for (const cell of cells) {
    const key = Math.floor(cell.rect.right);
    const bucket = edges.get(key) ?? [];
    bucket.push(cell);
    edges.set(key, bucket);
  }
  for (const [key, bucket] of edges) {
    edges.set(key, buildRightEdgeIndex(bucket));
  }

  return edges;
}

/**
 * 在容差覆盖的坐标桶中查询左邻。
 * @param {Map} edges - 右边缘区间索引
 * @param {object} target - 目标单元格及坐标
 * @returns {object|null} 最早的有效候选
 */
function findIndexedLeftCell(edges, target) {
  let neighbor = null;
  for (
    let key = Math.floor(target.cellRect.left - 1);
    key <= Math.floor(target.cellRect.left + 1);
    key += 1
  ) {
    neighbor = getCoveringLeftCell(edges.get(key), target, neighbor);
  }

  return neighbor;
}

it('区间查询保留长跨度、完整覆盖、容差、零边框、自身排除及文档序', () => {
  const cells = [
    createCandidate(0, { top: 0, bottom: 60000, right: 99.1 }),
    createCandidate(1, { top: 40000, bottom: 60000, right: 100.8 }),
    createCandidate(2, { top: 49999, bottom: 50019, brw: '0px' }),
    createCandidate(3, { top: 49999, bottom: 50019 }),
    createCandidate(4, { top: 50000, bottom: 50018.9 }),
    createCandidate(5, { top: 50001.1, bottom: 50020 }),
    createCandidate(6, { top: 0, bottom: 60000, right: 101.01 }),
    createCandidate(7, { top: 0, bottom: 60000, right: 99 }),
  ];
  const edges = buildTestEdges(cells);
  for (const left of [100, 100.1, 100.8, 101, -10]) {
    for (const cellEl of [{}, cells[0].el, cells[1].el]) {
      const target = { cellEl, cellRect: { left, top: 50000, bottom: 50020 } };
      expect(findIndexedLeftCell(edges, target)).toBe(
        findOriginalLeftCell(cells, target),
      );
    }
  }
  expect(cells.map((cell) => cell.index)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  expect(buildRightEdgeIndex([])).toBeNull();
});

it('不同文档序和重叠区间的查询结果与旧算法一致', () => {
  const cells = Array.from({ length: 600 }, (_, index) => {
    const top = ((index * 137) % 600) * 10 - 100;

    return createCandidate(index, {
      top,
      bottom: top + ((index * 73) % 200) * 10,
      right: 98.5 + (index % 7) * 0.5,
      brw: index % 5 === 0 ? '0px' : '2px',
    });
  });
  const edges = buildTestEdges(cells);
  for (let index = 0; index < 500; index += 1) {
    const top = ((index * 97) % 700) * 10 - 200;
    const target = {
      cellEl: cells[index % cells.length].el,
      cellRect: { left: 99 + (index % 9) * 0.25, top, bottom: top + 30 },
    };
    expect(findIndexedLeftCell(edges, target)).toBe(
      findOriginalLeftCell(cells, target),
    );
  }
});

it('3000 行的 rowspan 桶查询只检查少量候选，而非复制扫描整桶', () => {
  const cells = Array.from({ length: 1000 }, (_, index) =>
    createCandidate(index, { top: index * 60, bottom: index * 60 + 60 }),
  );
  const tree = buildRightEdgeIndex(cells);
  let checked = 0;
  for (const cell of cells) {
    Object.defineProperty(cell, 'brw', {
      get: () => {
        checked += 1;

        return '1px';
      },
    });
  }
  for (let row = 0; row < 3000; row += 1) {
    const target = {
      cellEl: {},
      cellRect: { left: 100, top: row * 20, bottom: row * 20 + 20 },
    };
    expect(getCoveringLeftCell(tree, target)).toBe(cells[Math.floor(row / 3)]);
  }
  expect(checked).toBeLessThan(3000 * 20);
});

it('同 TR 的零右边框优先返回，不被跨行的非零候选替代', () => {
  vi.stubGlobal('Node', { ELEMENT_NODE: 1, TEXT_NODE: 3 });
  const spanning = createElement('TD', {
    left: 0,
    right: 100,
    top: 0,
    bottom: 100,
    width: 100,
    height: 100,
  });
  const sibling = createElement('TD', {
    left: 0,
    right: 100,
    top: 20,
    bottom: 40,
    width: 100,
    height: 20,
  });
  const target = createElement('TD', {
    left: 100,
    right: 200,
    top: 20,
    bottom: 40,
    width: 100,
    height: 20,
  });
  const table = createElement('TABLE', {}, [
    createElement('TR', { left: 0, top: 0 }, [spanning]),
    createElement('TR', { left: 0, top: 20 }, [sibling, target]),
  ]);
  const root = createElement('DIV', { left: 0, top: 0 }, [table]);
  root.ownerDocument = {
    defaultView: {
      getComputedStyle: (el) => ({
        display: 'block',
        visibility: 'visible',
        opacity: '1',
        borderCollapse: 'collapse',
        borderRightWidth: el === sibling ? '0px' : '1px',
        borderBottomWidth: '1px',
        borderTopWidth: '1px',
        borderLeftWidth: '1px',
      }),
    },
  };
  const nodes = parseNodes(root, root);
  expect(
    nodes.find((node) => node._origEl === target).style.borderLeftWidth,
  ).toBe('1px');
});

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
