import { describe, expect, it, vi } from 'vitest';
import { createPageLookup } from '../src/core/page-break-lines.js';
import { streamPaginate } from '../src/core/stream-pagination.js';
import { initRepeatHeader } from '../src/core/repeat-header.js';

/**
 * 保留旧线性扫描作为独立结果基准。
 * @param {number} y - 全局坐标
 * @param {Map} offsets - 页边界
 * @returns {number} 原逻辑页码
 */
function findPageLinear(y, offsets) {
  let fallback = 1;
  for (const [page, info] of offsets) {
    if (y >= info.pageContentTopPx && y < info.pageActualBottomPx) {
      return page;
    }

    if (y < info.pageContentTopPx) return page;

    fallback = page;
  }

  return fallback;
}

describe('createPageLookup', () => {
  it('完整分页计划与旧页扫描一致，覆盖重复表头、rowspan、强制分页及坐标回退', async () => {
    const tableEl = {
      id: 'table',
      contains: () => true,
    };
    const headerEl = {
      id: 'header',
      parentElement: tableEl,
      contains: (el) => el === headerEl,
    };
    const nodes = [
      { type: 'element', tag: 'TABLE', y: 0, height: 1000, _origEl: tableEl },
      { type: 'element', tag: 'THEAD', y: 0, height: 20, _origEl: headerEl },
      ...Array.from({ length: 30 }, (_, index) => {
        const rowEl = { parentElement: tableEl };

        return [
          {
            type: 'element',
            tag: 'TR',
            y: 20 + index * 30,
            height: 30,
            pageBreak: index === 7 ? 'before' : 'avoid',
            _origEl: rowEl,
            rowBackgroundRects: [{ y: 0, height: index === 2 ? 150 : 30 }],
          },
          {
            type: 'element',
            tag: 'TD',
            y: 20 + index * 30,
            height: index === 2 ? 150 : 30,
            rowSpan: index === 2 ? 5 : 1,
            _origEl: { parentElement: rowEl },
          },
          { type: 'text', y: 25 + index * 30, height: 10, _origEl: rowEl },
        ];
      }).flat(),
      { type: 'text', y: 85, height: 10, _origEl: null },
    ];
    const input = {
      nodes,
      ctx: { contentHeightPx: 100 },
      repeatHeader: initRepeatHeader(nodes, [
        { selector: '#table', repeatHeader: '#header' },
      ]),
    };
    const actual = streamPaginate(input);
    vi.resetModules();
    vi.doMock('../src/core/page-break-lines.js', () => ({
      createPageLookup: (offsets) => (y) => findPageLinear(y, offsets),
    }));
    try {
      const { streamPaginate: paginateLinear } =
        await import('../src/core/stream-pagination.js');
      expect(actual).toEqual(paginateLinear(input));
      expect(actual.totalPages).toBeGreaterThan(5);
      expect(
        actual.allPlacements.some(({ type }) => type === 'repeat-header'),
      ).toBe(true);
      expect(actual.allPlacements.some(({ type }) => type === 'spill')).toBe(
        true,
      );
    } finally {
      vi.doUnmock('../src/core/page-break-lines.js');
      vi.resetModules();
    }
  });

  it('保留空表、重叠、gap、零高度、非单调边界及异常坐标的旧结果', () => {
    const offsets = new Map([
      [1, { pageContentTopPx: 0, pageActualBottomPx: 100 }],
      [2, { pageContentTopPx: 80, pageActualBottomPx: 170 }],
      [3, { pageContentTopPx: 200, pageActualBottomPx: 200 }],
      [4, { pageContentTopPx: 150, pageActualBottomPx: 140 }],
      [5, { pageContentTopPx: NaN, pageActualBottomPx: Infinity }],
      [6, { pageContentTopPx: 250 }],
      [7, { pageContentTopPx: -Infinity, pageActualBottomPx: Infinity }],
    ]);
    const lookup = createPageLookup(offsets);
    const queries = [
      -Infinity,
      -1,
      0,
      79,
      80,
      99.999,
      100,
      169.999,
      170,
      199.999,
      200,
      250,
      1000,
      Infinity,
      NaN,
    ];
    for (const y of queries.reverse()) {
      expect(lookup(y)).toBe(findPageLinear(y, offsets));
    }

    expect(createPageLookup(new Map())(0)).toBe(1);
  });

  it('确定性乱序边界及查询与旧扫描逐项一致', () => {
    for (let seed = 1; seed <= 30; seed += 1) {
      const offsets = new Map();
      for (let page = 1; page <= 100; page += 1) {
        const top = ((page * 137 + seed * 73) % 1000) - 100;
        offsets.set(page, {
          pageContentTopPx: top,
          pageActualBottomPx: top + ((page * 31) % 200) - 50,
        });
      }

      const lookup = createPageLookup(offsets);
      for (let query = 0; query < 500; query += 1) {
        const y = ((query * 97 + seed * 13) % 1400) - 200;
        expect(lookup(y)).toBe(findPageLinear(y, offsets));
      }
    }
  });

  it('千页索引只读一次边界，三万次查询不重新扫描 Map', () => {
    let reads = 0;
    const offsets = new Map();
    for (let page = 1; page <= 1000; page += 1) {
      offsets.set(page, {
        get pageContentTopPx() {
          reads += 1;

          return (page - 1) * 100;
        },
        get pageActualBottomPx() {
          reads += 1;

          return page * 100;
        },
      });
    }

    const lookup = createPageLookup(offsets);
    for (let query = 0; query < 30000; query += 1) {
      const y = (query * 71) % 100000;
      expect(lookup(y)).toBe(Math.floor(y / 100) + 1);
    }

    expect(reads).toBe(2000);
  });
});
