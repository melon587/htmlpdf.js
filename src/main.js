/**
 * @file main.js
 * htmlpdf 主入口：HTML → PDF 转换流程编排
 *
 * worker:false 全部主线程；worker:true 在 Worker 分页。
 * 有文档回调时主线程绘制与输出，否则将绘制快照交给 Worker。
 * DOM 克隆、测量及 Canvas 资源准备始终在主线程。
 *
 * htmlpdf(element, options)
 * ├─ 1. initContext()              初始化 jsPDF、计算页面尺寸
 * ├─ 2. cloneDocument()            克隆 DOM 到 iframe，注入字体
 * ├─ 3. parseNodes()                DOM → 节点树（带坐标、样式）
 * │   └─ preloadImages()            预加载图片（iframe 销毁前）
 * ├─ 4. destroyDocument()           释放 iframe
 * ├─ 5. injectFontsToJsPDF()         注册自定义字体
 * ├─ 6. initRepeatHeader()           建立 repeat-header 上下文
 * │   getPageBreakLinesMap()        建立 pageBreakBorder 映射
 * ├─ 7. streamPaginate()            流式分页，生成 allPlacements
 * ├─ 8. getPageBreakLines()          获取跨页表格闭合线
 * ├─ 9. renderNode()                逐 placement 渲染节点
 * ├─ 10. drawSpillClosingLines()    逐页绘制出口闭合线
 * ├─ 11. renderHeaderFooter()       渲染页眉页脚
 * └─ 12. ctx.output()               执行 beforeOutput 并输出 PDF 数据
 */

import {
  initContext,
  createContext,
  cloneDocument,
  parseNodes,
  preloadImages,
  destroyDocument,
  injectFontsToJsPDF,
  renderHeaderFooter,
  initRepeatHeader,
  streamPaginate,
  getPageBreakLines,
  getPageBreakLinesMap,
} from './core';
import { renderDocument } from './render/document';
import {
  prepareWorkerSnapshot,
  validateWorkerOptions,
  renderInWorker,
  convertWorkerOutput,
  preparePaginationSnapshot,
  restorePaginationPlan,
} from './worker';

/** 进度追踪器，返回 tick(stage, progress)，支持 debug 计时和 onProgress 回调 */
function initProgressTracker(options) {
  const { debug = false, onProgress } = options;
  const startTime = performance.now();
  let lastT = startTime;

  function tick(stage, progress, workerDuration) {
    const now = performance.now();
    if (debug) {
      const total = (now - startTime).toFixed(1);
      const delta = (now - lastT).toFixed(1);
      const detail =
        typeof workerDuration === 'number'
          ? ` [worker execution: ${workerDuration.toFixed(1)}ms]`
          : '';
      console.log(`[htmlpdf] ${stage}: ${total}ms (+${delta}ms)${detail}`);
    }

    if (onProgress) onProgress({ stage, progress });

    lastT = now;
  }

  /**
   * 输出耗时明细，不推进阶段进度或重复累计时间。
   * @param {string} label - 测量范围
   * @param {number} duration - 持续时间（ms）
   * @returns {void}
   */
  tick.logTiming = (label, duration) => {
    if (debug)
      console.log(
        `[htmlpdf] ${label}: ${duration.toFixed(1)}ms (detail, included in total)`,
      );
  };

  return tick;
}

/**
 * 共用 DOM 克隆、资源准备及表格配置处理，不执行分页。
 * @param {Object} params - 元素、配置、上下文、进度和可选字体注册函数
 * @returns {Promise<Object>} 共用分页输入及字体配置
 */
async function prepareExport({ element, options, ctx, tick, registerFonts }) {
  const { fonts = [], tables = [] } = options;

  // 克隆目标元素（传入 fonts，注入字体到克隆文档）
  const { iframe, cloneRoot } = await cloneDocument(element, fonts);
  tick('clone', 0.2);

  let nodes;
  try {
    nodes = parseNodes(element, cloneRoot);
    // preloadImages 与 injectFontsToJsPDF 无依赖，并发执行
    // 字体 base64 已在 cloneDocument 内 fetch 并缓存，injectFontsToJsPDF 命中缓存仅做注册
    await Promise.all([preloadImages(nodes), registerFonts?.(fonts)]);
  } finally {
    destroyDocument(iframe);
  }
  tick('images+fonts', 0.5);

  // ── tables 配置预处理（与分页无关，提前建立映射）────────────────────────────
  // 初始化 repeat-header 上下文（无 repeatHeader 配置时返回 null）
  const repeatHeader = initRepeatHeader(nodes, tables);
  // 构建 pageBreakLines 映射（WeakMap，不污染 node）
  const pageBreakBorderMap = getPageBreakLinesMap(nodes, tables);

  return { nodes, ctx, fonts, repeatHeader, pageBreakBorderMap };
}

/**
 * 在 Worker 分页并恢复原节点关联，供完整 Worker 与混合模式共用。
 * @param {Object} input - 共用准备阶段的分页输入
 * @param {Function} tick - 统一进度追踪器
 * @returns {Promise<Object>} 共用绘制输入
 */
async function paginateInWorker(input, tick) {
  const { nodes, ctx, fonts, pageBreakBorderMap } = input;
  const snapshotStarted = performance.now();
  const snapshot = preparePaginationSnapshot(input);
  tick.logTiming(
    'main pagination snapshot',
    performance.now() - snapshotStarted,
  );
  const plan = await renderInWorker(snapshot, tick, 'paginate');
  const restoreStarted = performance.now();
  const paginationInput = restorePaginationPlan(plan, nodes);
  tick.logTiming(
    'main restore pagination plan',
    performance.now() - restoreStarted,
  );
  tick('paginate', 0.7);

  return { ctx, fonts, pageBreakBorderMap, ...paginationInput };
}

/**
 * 在主线程分页并计算跨页闭合线，保留既有阶段计时边界。
 * @param {Object} input - 共用准备阶段的分页输入
 * @param {Function} tick - 统一进度追踪器
 * @returns {Object} 共用绘制输入
 */
function paginateOnMain(input, tick) {
  const { nodes, ctx, fonts, repeatHeader, pageBreakBorderMap } = input;

  // 使用流式分页计算渲染方案
  const { totalPages, allPlacements } = streamPaginate({
    nodes,
    ctx,
    repeatHeader,
  });

  tick('paginate', 0.7);

  // 获取 spill 闭合线（按页分组）
  const spillClosingLinesByPage = getPageBreakLines({
    nodes,
    allPlacements,
    ctx,
    pageBreakBorderMap,
  });

  return {
    ctx,
    allPlacements,
    fonts,
    totalPages,
    spillClosingLinesByPage,
    pageBreakBorderMap,
  };
}

/**
 * 全部在主线程分页、绘制和输出。
 * @param {Element} element - 导出目标元素
 * @param {Object} options - 导出配置
 * @param {Function} tick - 统一进度追踪器
 * @returns {Promise<Blob|string|ArrayBuffer>} PDF 数据
 */
function htmlpdfMain(element, options, tick) {
  return renderOnMain({ element, options, tick, paginate: paginateOnMain });
}

/**
 * 混合模式：Worker 分页，主线程使用真实文档绘制、执行回调和输出。
 * @param {Element} element - 导出目标元素
 * @param {Object} options - 导出配置
 * @param {Function} tick - 统一进度追踪器
 * @returns {Promise<Blob|string|ArrayBuffer>} PDF 数据
 */
function htmlpdfHybrid(element, options, tick) {
  return renderOnMain({ element, options, tick, paginate: paginateInWorker });
}

/**
 * 共用主线程文档生命周期，由调用方指定分页执行位置。
 * @param {Object} params - 元素、配置、追踪器及分页函数
 * @returns {Promise<Blob|string|ArrayBuffer>} PDF 数据
 */
async function renderOnMain({ element, options, tick, paginate }) {
  const { output = 'blob', header, footer } = options;

  const ctx = initContext(element, options);

  const { doc } = ctx;

  const paginationInput = await prepareExport({
    element,
    options,
    ctx,
    tick,
    registerFonts: (fonts) => injectFontsToJsPDF(ctx, fonts),
  });
  const renderInput = await paginate(paginationInput, tick);
  const { totalPages } = renderInput;

  renderDocument(renderInput);

  // 逐页调用 header/footer render 回调
  if (header || footer) {
    renderHeaderFooter(doc, { totalPages, ctx, header, footer });
  }

  tick('render', 0.9);

  const result = await ctx.output(output, totalPages);

  tick('output', 1.0);

  return result;
}

/**
 * 准备纯数据快照，交给 Worker 注册字体、绘制和输出 PDF。
 * @param {Element} element - 导出目标元素
 * @param {Object} options - 导出配置
 * @param {Function} tick - 统一进度追踪器
 * @returns {Promise<Blob|string|ArrayBuffer>} PDF 数据
 */
async function htmlpdfWorker(element, options, tick) {
  const { output = 'blob' } = options;

  const rootWidth = element.getBoundingClientRect().width;

  const ctx = createContext(rootWidth, options, false);

  const paginationInput = await prepareExport({ element, options, ctx, tick });
  const renderInput = await paginateInWorker(paginationInput, tick);

  const snapshotStarted = performance.now();
  const snapshot = await prepareWorkerSnapshot({
    ...renderInput,
    rootWidth,
    options,
  });
  tick.logTiming(
    'main render snapshot (includes raster preparation)',
    performance.now() - snapshotStarted,
  );

  const buffer = await renderInWorker(snapshot, tick);

  return convertWorkerOutput(buffer, output);
}

/**
 * 将 HTML 元素转换为 PDF
 *
 * @param {Element} element - 要转换的 DOM 元素
 * @param {Object} [options]
 * @param {string} [options.output='blob'] - 'blob' | 'dataurl' | 'arraybuffer'
 * @param {string} [options.format='a4'] - 页面格式
 * @param {string} [options.orientation='portrait'] - 'portrait' | 'landscape'
 * @param {number} [options.margin=0] - 页边距（px）
 * @param {boolean} [options.compress=true] - 是否压缩
 * @param {Object} [options.header] - { height: mm, render: (doc, info) => void }
 * @param {Object} [options.footer] - { height: mm, render: (doc, info) => void }
 * @param {Array}  [options.fonts] - 字体配置数组
 * @param {Array}  [options.tables] - 表格配置数组 [{ selector, repeatHeader, pageBreakBorder }]
 * @param {boolean} [options.debug=false] - 输出分段计时日志
 * @param {boolean} [options.worker=false] - Worker 分页；无文档回调时同时在 Worker 绘制与输出
 * @param {Function} [options.onProgress] - ({ stage, progress: 0~1 }) => void
 * @param {Function} [options.beforeOutput] - (doc, { totalPages, ctx }) => void | Promise<void>
 * @returns {Promise<Blob|string|ArrayBuffer>}
 */
export async function htmlpdf(element, options = {}) {
  const tick = initProgressTracker(options);
  const { worker = false, header, footer, beforeOutput } = options;

  if (worker) {
    validateWorkerOptions();
    if (
      typeof header?.render === 'function' ||
      typeof footer?.render === 'function' ||
      typeof beforeOutput === 'function'
    ) {
      return htmlpdfHybrid(element, options, tick);
    }

    return htmlpdfWorker(element, options, tick);
  }

  return htmlpdfMain(element, options, tick);
}
