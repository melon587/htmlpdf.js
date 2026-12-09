/**
 * @file main.js
 * htmlpdf 主入口：HTML → PDF 转换流程编排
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
} from './worker';

/** 进度追踪器，返回 tick(stage, progress)，支持 debug 计时和 onProgress 回调 */
function initProgressTracker(options) {
  const { debug = false, onProgress } = options;
  const startTime = performance.now();
  let lastT = startTime;

  return function tick(stage, progress) {
    const now = performance.now();
    if (debug) {
      const total = (now - startTime).toFixed(1);
      const delta = (now - lastT).toFixed(1);
      console.log(`[htmlpdf] ${stage}: ${total}ms (+${delta}ms)`);
    }

    if (onProgress) onProgress({ stage, progress });

    lastT = now;
  };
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
 * @param {boolean} [options.worker=false] - 将 PDF 绘制与输出放入 Worker
 * @param {Function} [options.onProgress] - ({ stage, progress: 0~1 }) => void
 * @param {Function} [options.beforeOutput] - (doc, { totalPages, ctx }) => void | Promise<void>
 * @returns {Promise<Blob|string|ArrayBuffer>}
 */
export async function htmlpdf(element, options = {}) {
  const tick = initProgressTracker(options);
  const { worker = false } = options;

  if (worker) {
    return htmlpdfWorker(element, options, tick);
  }

  return htmlpdfMain(element, options, tick);
}

/**
 * 共用 DOM 克隆、资源准备和分页流程，不判断执行模式。
 * @param {Object} params - 元素、配置、上下文、进度和可选字体注册函数
 * @returns {Promise<Object>} 共用绘制输入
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
 * 在主线程注册字体、绘制 PDF 并执行输出回调。
 * @param {Element} element - 导出目标元素
 * @param {Object} options - 导出配置
 * @param {Function} tick - 统一进度追踪器
 * @returns {Promise<Blob|string|ArrayBuffer>} PDF 数据
 */
async function htmlpdfMain(element, options, tick) {
  const { output = 'blob', header, footer } = options;

  const ctx = initContext(element, options);

  const { doc } = ctx;

  const renderInput = await prepareExport({
    element,
    options,
    ctx,
    tick,
    registerFonts: (fonts) => injectFontsToJsPDF(ctx, fonts),
  });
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
  validateWorkerOptions(options);

  const { output = 'blob' } = options;

  const rootWidth = element.getBoundingClientRect().width;

  const ctx = createContext(rootWidth, options, false);

  const renderInput = await prepareExport({ element, options, ctx, tick });

  const snapshot = await prepareWorkerSnapshot({
    ...renderInput,
    rootWidth,
    options,
  });

  const buffer = await renderInWorker(snapshot, tick);

  return convertWorkerOutput(buffer, output);
}
