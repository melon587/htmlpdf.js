import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  drawBackground,
  prepareBackgroundGradients,
} from '../src/render/background.js';
import { renderNode } from '../src/render/node.js';
import { expandSpillPlacements } from '../src/core/stream-pagination.js';
import { generateRepeatHeaderPlacements } from '../src/core/repeat-header.js';
import { createContext } from '../src/core/context.js';
import { prepareWorkerSnapshot } from '../src/worker/snapshot.js';
import { renderWorkerSnapshot } from '../src/worker/render.js';

/**
 * 创建行背景回归测试输入。
 * @param {number} y - 行起点
 * @returns {Object} 含完整跨行格子的节点
 */
function createRow(y = 0) {
  return {
    type: 'element',
    tag: 'TR',
    x: 0,
    y,
    width: 100,
    height: 20,
    overflowClipAncestors: [],
    rowBackgroundRects: [
      { x: 0, y: 0, width: 40, height: 60 },
      { x: 40, y: 0, width: 60, height: 20 },
    ],
    style: {
      backgroundColor: 'rgba(238,243,250,0.5)',
      backgroundImage: 'none',
    },
  };
}

/**
 * 创建记录背景绘制调用的上下文。
 * @returns {Object} 固定比例上下文
 */
function createDrawContext() {
  return {
    doc: Object.fromEntries(
      [
        'rect',
        'clip',
        'discardPath',
        'setFillColor',
        'saveGraphicsState',
        'restoreGraphicsState',
        'setGState',
      ].map((key) => [key, vi.fn()]),
    ),
    toMM: (value) => value,
    toPdfX: (value) => value,
    toPdfYmm: (value) => value,
    contentHeight: 100,
    contentHeightPx: 100,
  };
}

describe('表格行背景', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('背景图定位仍基于行尺寸，而非跨行覆盖高度', () => {
    const ctx = createDrawContext();
    ctx.doc.addImage = vi.fn();
    const node = createRow();
    Object.assign(node, {
      bgSrc: 'image',
      bgNaturalWidth: 10,
      bgNaturalHeight: 10,
    });
    Object.assign(node.style, {
      backgroundSize: '100% 100%',
      backgroundPosition: '0% 0%',
    });
    drawBackground({ node, ctx, clipBottom: 100 });
    expect(ctx.doc.addImage).toHaveBeenCalledWith(
      'image',
      'JPEG',
      0,
      0,
      100,
      20,
    );
  });

  it('渐变保留行高作为基准，同时生成完整背景覆盖片段', () => {
    const context2d = {
      translate: vi.fn(),
      fillRect: vi.fn(),
      createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    };
    vi.stubGlobal('document', {
      createElement: () => ({
        getContext: () => context2d,
        toDataURL: () => 'data:image/png;base64,AA==',
      }),
    });
    const node = createRow();
    node.style.backgroundImage = 'linear-gradient(to bottom, red, blue)';
    const layers = prepareBackgroundGradients({
      node,
      ctx: createDrawContext(),
      clipBottom: 100,
    });
    expect(layers).toHaveLength(1);
    const coordinates = context2d.createLinearGradient.mock.calls[0];
    [50, 0, 50, 20].forEach((value, index) => {
      expect(coordinates[index]).toBeCloseTo(value);
    });
    expect(context2d.fillRect).toHaveBeenCalledWith(0, 0, 100, 60);
  });
  it('用单元格并集裁剪一次填色，不按格子重复叠加透明度', () => {
    const ctx = createDrawContext();
    drawBackground({ node: createRow(), ctx, clipBottom: 100 });
    expect(ctx.doc.rect.mock.calls).toEqual([
      [0, 0, 40, 60, null],
      [40, 0, 60, 20, null],
      [0, 0, 100, 60, 'F'],
    ]);
    expect(ctx.doc.clip).toHaveBeenCalledTimes(1);
    expect(ctx.doc.setGState).toHaveBeenCalledTimes(1);
  });

  it('后续行只覆盖自己起始的单元格，不画进此前的 rowspan', () => {
    const node = createRow(20);
    node.rowBackgroundRects = [{ x: 40, y: 0, width: 60, height: 20 }];
    const ctx = createDrawContext();
    drawBackground({ node, ctx, clipBottom: 100 });
    expect(ctx.doc.rect.mock.calls[0]).toEqual([40, 20, 60, 20, null]);
  });

  it('行本体已在页外时仍渲染跨行背景，并裁掉表头区域', () => {
    const ctx = createDrawContext();
    renderNode({
      node: createRow(0),
      ctx,
      offsetYpx: 30,
      clipTopPx: 10,
      pageActualBottomPx: 60,
    });
    expect(ctx.doc.rect.mock.calls[0]).toEqual([0, 10, 40, 20, null]);
  });

  it('行高度未跨页但背景跨页时生成 spill', () => {
    const node = createRow();
    const pages = new Map([
      [1, { pageContentTopPx: 0, pageActualBottomPx: 40 }],
      [2, { pageContentTopPx: 30, pageActualBottomPx: 70, headerHeightPx: 10 }],
    ]);
    const spills = expandSpillPlacements(
      [{ node, page: 1, dfsIndex: 0 }],
      pages,
      40,
      2,
    );
    expect(spills).toHaveLength(1);
    expect(spills[0].clipTopPx).toBe(10);
  });

  it('重复表头平移行原点时保持局部单元格坐标', () => {
    const row = createRow(100);
    const result = generateRepeatHeaderPlacements(
      { headerNode: { y: 100, height: 20 }, headerChildren: [row] },
      2,
      500,
    );
    expect(result.placements[1].node.y).toBe(500);
    expect(result.placements[1].node.rowBackgroundRects).toEqual(
      row.rowBackgroundRects,
    );
  });

  it('单元格区域可进入 Worker 快照并在无 DOM 环境绘制', async () => {
    const node = createRow();
    const snapshot = await prepareWorkerSnapshot({
      ctx: createContext(100, {}, false),
      allPlacements: [{ node, page: 1, offsetYpx: 0 }],
      totalPages: 1,
      spillClosingLinesByPage: new Map(),
      pageBreakBorderMap: new Map(),
      fonts: [],
      rootWidth: 100,
      options: {},
    });
    expect(snapshot.nodes[0].rowBackgroundRects).toEqual(
      node.rowBackgroundRects,
    );
    const bytes = await renderWorkerSnapshot(
      structuredClone(snapshot),
      vi.fn(),
    );
    expect(new TextDecoder().decode(bytes)).toContain('%PDF-');
  });
});
