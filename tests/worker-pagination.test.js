import { describe, expect, it } from 'vitest';
import { streamPaginate } from '../src/core/stream-pagination.js';
import {
  getPageBreakLines,
  getPageBreakLinesMap,
} from '../src/core/page-break-lines.js';
import { initRepeatHeader } from '../src/core/repeat-header.js';
import {
  preparePaginationSnapshot,
  paginateWorkerSnapshot,
  restorePaginationPlan,
} from '../src/worker/pagination.js';

/**
 * 创建带祖先关系的测试元素。
 * @param {Object|null} parentElement - 父元素
 * @returns {Object} 模拟元素
 */
function createElement(parentElement = null) {
  return {
    parentElement,
    contains(element) {
      for (
        let ancestor = element;
        ancestor;
        ancestor = ancestor.parentElement
      ) {
        if (ancestor === this) return true;
      }

      return false;
    },
  };
}

describe('Worker pagination parity', () => {
  it('preserves repeated headers, shared element identities, spills and closing lines', () => {
    const tableEl = createElement(createElement());
    tableEl.id = 'table';
    const headerEl = createElement(tableEl);
    headerEl.id = 'header';
    const headerChildEl = createElement(headerEl);
    const bodyEl = createElement(tableEl);
    const rowEl = createElement(bodyEl);
    const cellEl = createElement(rowEl);
    const table = {
      type: 'element',
      tag: 'TABLE',
      y: 0,
      height: 260,
      _origEl: tableEl,
    };
    const header = {
      type: 'element',
      tag: 'THEAD',
      y: 0,
      height: 20,
      _origEl: headerEl,
    };
    const child = { type: 'text', y: 2, height: 10, _origEl: headerChildEl };
    const body = {
      type: 'element',
      tag: 'TBODY',
      y: 20,
      height: 240,
      _origEl: bodyEl,
    };
    const row = {
      type: 'element',
      tag: 'TR',
      y: 20,
      height: 30,
      pageBreak: 'avoid',
      _origEl: rowEl,
    };
    const cell = {
      type: 'element',
      tag: 'TD',
      y: 20,
      height: 220,
      rowSpan: 5,
      _origEl: cellEl,
      _srcCanvas: { getContext: () => {} },
    };
    const text = { type: 'text', y: 125, height: 10, _origEl: cellEl };
    const last = {
      type: 'element',
      tag: 'TR',
      y: 235,
      height: 25,
      pageBreak: 'avoid',
      _origEl: createElement(bodyEl),
    };
    const nodes = [table, header, child, body, row, cell, text, last];
    const tables = [
      {
        selector: '#table',
        repeatHeader: '#header',
        pageBreakBorder: '1px solid #000000',
      },
    ];
    const repeatHeader = initRepeatHeader(nodes, tables);
    const pageBreakBorderMap = getPageBreakLinesMap(nodes, tables);
    const ctx = { contentHeightPx: 100 };
    const input = { nodes, ctx, repeatHeader, pageBreakBorderMap };
    const expected = streamPaginate(input);
    const expectedLines = getPageBreakLines({ ...input, ...expected });
    const snapshot = preparePaginationSnapshot(input);
    const plan = paginateWorkerSnapshot(structuredClone(snapshot));
    const actual = restorePaginationPlan(plan, nodes);
    expect(actual.totalPages).toBe(expected.totalPages);
    expect(actual.allPlacements).toEqual(expected.allPlacements);
    expect(actual.spillClosingLinesByPage).toEqual(expectedLines);
    expect(
      actual.allPlacements.some(({ type }) => type === 'repeat-header'),
    ).toBe(true);
    expect(actual.spillClosingLinesByPage.size).toBeGreaterThan(0);
    expect(
      actual.allPlacements.find(({ node }) => node === cell).node._srcCanvas,
    ).toBe(cell._srcCanvas);
    expect(snapshot.nodes[5]._srcCanvas).toBeUndefined();
    expect(cell.y).toBe(20);
  });

  it('preserves page breaks and row-background spill bounds without table configuration', () => {
    const root = createElement();
    const nodes = [
      {
        type: 'element',
        tag: 'TR',
        y: 0,
        height: 30,
        rowBackgroundRects: [{ y: 0, height: 220 }],
        _origEl: root,
      },
      { type: 'text', y: 95, height: 10, _origEl: createElement(root) },
      {
        type: 'element',
        tag: 'DIV',
        y: 160,
        height: 20,
        pageBreak: 'before',
        _origEl: null,
      },
      { type: 'text', y: 210, height: 10, _origEl: null },
    ];
    const input = {
      nodes,
      ctx: { contentHeightPx: 100 },
      repeatHeader: null,
      pageBreakBorderMap: new WeakMap(),
    };
    const expected = streamPaginate(input);
    const actual = restorePaginationPlan(
      paginateWorkerSnapshot(structuredClone(preparePaginationSnapshot(input))),
      nodes,
    );
    expect(actual.allPlacements).toEqual(expected.allPlacements);
    expect(actual.totalPages).toBe(expected.totalPages);
  });
});
