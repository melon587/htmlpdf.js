import { GState } from 'jspdf';
import { parseColor, parseBgSizeVal, parseBgPosVal, parsePx } from '../utils';
import {
  parseLinearGradient,
  renderGradientSlice,
  parseRadialGradient,
  renderRadialGradientSlice,
  parseRepeatingLinearGradient,
  parseRepeatingRadialGradient,
  splitTopLevelCommas,
} from './gradient';
import {
  parseRadius,
  hasRadius,
  addRoundedRectPath,
  addFirstPagePath,
  addLastPagePath,
} from './radius';

/**
 * 渐变类型匹配表，按优先级排列（repeating 变体必须在非 repeating 之前）。
 * test 为 null 表示兜底（linear-gradient）。
 */
const GRADIENT_PARSERS = [
  {
    test: 'repeating-linear-gradient',
    parse: parseRepeatingLinearGradient,
    renderSlice: renderGradientSlice,
  },
  {
    test: 'repeating-radial-gradient',
    parse: parseRepeatingRadialGradient,
    renderSlice: renderRadialGradientSlice,
  },
  {
    test: 'radial-gradient',
    parse: parseRadialGradient,
    renderSlice: renderRadialGradientSlice,
  },
  { test: null, parse: parseLinearGradient, renderSlice: renderGradientSlice },
];

// ─── 背景图尺寸/位置计算 ─────────────────────────────────────────────────────

/**
 * 根据 backgroundSize / 元素尺寸 / 图片原始尺寸，计算实际渲染的 imgW/imgH（mm）
 * 支持 cover / contain / auto / 固定值
 *
 * @param {object} params
 * @param {string} params.bgSize - CSS backgroundSize 值
 * @param {number} params.elW   - 元素宽度（mm）
 * @param {number} params.elH   - 元素高度（mm）
 * @param {number} params.natW  - 图片原始宽度（mm）
 * @param {number} params.natH  - 图片原始高度（mm）
 * @returns {{ imgW: number, imgH: number }} 实际渲染尺寸（mm）
 */
function calcBgImageSize({ bgSize, elW, elH, natW, natH }) {
  const parts = (bgSize || 'auto').trim().split(/\s+/);
  const sx = parts[0];
  const sy = parts[1] ?? sx;

  if (sx === 'cover') {
    const scale = Math.max(elW / natW, elH / natH);

    return { imgW: natW * scale, imgH: natH * scale };
  }

  if (sx === 'contain') {
    const scale = Math.min(elW / natW, elH / natH);

    return { imgW: natW * scale, imgH: natH * scale };
  }

  // 先解析非 auto 的固定值
  const fixedW = sx !== 'auto' ? parseBgSizeVal(sx, elW) : null;
  const fixedH = sy !== 'auto' ? parseBgSizeVal(sy, elH) : null;

  // auto：保持原始尺寸；若另一维有固定值则按比例等比
  const imgW = fixedW ?? (fixedH !== null ? natW * (fixedH / natH) : natW);
  const imgH = fixedH ?? (fixedW !== null ? natH * (fixedW / natW) : natH);

  return { imgW, imgH };
}

/**
 * 根据 backgroundPosition 计算图片左上角偏移（单位 mm）
 *
 * @param {object} params
 * @param {string} params.bgPos - CSS backgroundPosition 值
 * @param {number} params.elW   - 元素宽度（mm）
 * @param {number} params.elH   - 元素高度（mm）
 * @param {number} params.imgW  - 图片渲染宽度（mm）
 * @param {number} params.imgH  - 图片渲染高度（mm）
 * @returns {{ offX: number, offY: number }} 图片左上角相对元素左上角的偏移（mm）
 */
function calcBgImagePos({ bgPos, elW, elH, imgW, imgH }) {
  const parts = (bgPos || '50% 50%').trim().split(/\s+/);
  const px = parts[0];
  const py = parts[1] ?? px;

  return {
    offX: parseBgPosVal(px, elW, imgW),
    offY: parseBgPosVal(py, elH, imgH),
  };
}

// ─── 圆角裁剪路径 ────────────────────────────────────────────────────────────

/**
 * 根据节点在本页的位置选择合适的圆角路径并建立裁剪区域。
 * 调用方需自行 saveGraphicsState / restoreGraphicsState。
 */
function applyRadiusClip({
  doc,
  x,
  y,
  w,
  h,
  r,
  useRadius,
  isFirstPage,
  isLastPage,
}) {
  if (useRadius && isFirstPage && isLastPage) {
    addRoundedRectPath({ doc, x, y, w, h, r });
  } else if (useRadius && isFirstPage) {
    addFirstPagePath({ doc, x, y, w, segH: h, r });
  } else if (useRadius && isLastPage) {
    addLastPagePath({ doc, x, y, w, segH: h, r });
  } else {
    doc.rect(x, y, w, h, null);
  }

  doc.clip();
  doc.discardPath();
}

// ─── 渐变类型解析 ─────────────────────────────────────────────────────────────

/**
 * 根据 backgroundImage 字符串解析渐变对象并选择对应的渲染函数。
 * 优先判断 repeating 变体，避免 repeating-radial-gradient 被
 * parseRadialGradient 误匹配（后者的 guard 用 includes('radial-gradient')）。
 *
 * @param {string} bgImage
 * @returns {{ gradient: object|null, renderSlice: Function }}
 */
function resolveGradient(bgImage) {
  const entry = GRADIENT_PARSERS.find(
    ({ test }) => !test || bgImage?.includes(test),
  );
  const gradient = entry.parse(bgImage);

  return { gradient, renderSlice: entry.renderSlice };
}

// ─── 多层背景解析 ─────────────────────────────────────────────────────────────

/**
 * 将 backgroundImage 字符串拆分为多个渐变层（CSS 多层 background 语法）。
 * 顺序与 CSS 声明一致（第一个在最上层）。
 * 空值或 "none" 返回空数组。
 *
 * @param {string|null} bgImage
 * @returns {Array<{gradient: object, renderSlice: Function}>}
 */
function resolveBgLayers(bgImage) {
  if (bgImage && bgImage !== 'none') {
    return splitTopLevelCommas(bgImage)
      .map((part) => part.trim())
      .filter((part) => part && part !== 'none')
      .map((part) => resolveGradient(part))
      .filter(({ gradient }) => gradient !== null);
  }

  return [];
}

/**
 * 根据与绘制相同的页内裁剪范围生成渐变片段
 * @param {Object} params - 页内节点、上下文及裁剪范围
 * @returns {Array<Object>} 从底层到顶层的渐变图片
 */
export function prepareBackgroundGradients({
  node,
  ctx,
  clipTop = 0,
  clipBottom,
  isLastSpill = true,
}) {
  const { toMM } = ctx;
  const nodeTop = toMM(node.y);
  const nodeBottom = toMM(node.y + getBackgroundHeight(node));
  const drawTop = Math.max(nodeTop, clipTop);
  const drawBottom = Math.min(
    node.rowBackgroundRects || isLastSpill ? nodeBottom : Infinity,
    clipBottom,
  );
  const layers = [];

  if (drawBottom > drawTop) {
    const natW = Math.round(node.width);
    const natH = Math.round(node.height);
    const nodeHeightMM = toMM(node.y + node.height) - nodeTop;
    const ratioTop = (drawTop - nodeTop) / nodeHeightMM;
    const ratioBottom = (drawBottom - nodeTop) / nodeHeightMM;
    const srcY = Math.round(ratioTop * natH);
    const srcH = Math.round((ratioBottom - ratioTop) * natH);
    if (natW > 0 && natH > 0 && nodeHeightMM > 0 && srcH > 0) {
      const bgLayers = resolveBgLayers(node.style.backgroundImage);
      for (let i = bgLayers.length - 1; i >= 0; i -= 1) {
        const { gradient, renderSlice } = bgLayers[i];
        layers.push(renderSlice({ gradient, natW, natH, srcY, srcH }));
      }
    }
  }

  return layers;
}

// ─── 主函数 ───────────────────────────────────────────────────────────────────

/**
 * 计算背景覆盖高度，行背景包含从该行开始的跨行单元格。
 * @param {Object} node - 页内节点
 * @returns {number} 背景覆盖高度（px）
 */
export function getBackgroundHeight(node) {
  const { height, rowBackgroundRects } = node;

  return rowBackgroundRects
    ? rowBackgroundRects.reduce(
        (bottom, rect) => Math.max(bottom, rect.y + rect.height),
        height,
      )
    : height;
}

/**
 * 将行背景裁剪为直属单元格的并集，普通节点仍使用原圆角裁剪。
 * @param {Object} params - 节点、坐标转换与背景裁剪路径
 * @returns {void}
 */
function applyBackgroundClip({ node, ctx, clipTop, clipBottom, clipArgs }) {
  const { rowBackgroundRects } = node;
  if (rowBackgroundRects) {
    const { doc, toMM, toPdfX, toPdfYmm } = ctx;
    for (const { x, y, width, height } of rowBackgroundRects) {
      const top = Math.max(toMM(node.y + y), clipTop);
      const bottom = Math.min(toMM(node.y + y + height), clipBottom);
      if (bottom > top) {
        doc.rect(
          toPdfX(node.x + x),
          toPdfYmm(top),
          toMM(width),
          bottom - top,
          null,
        );
      }
    }
    doc.clip();
    doc.discardPath();
  } else {
    applyRadiusClip(clipArgs);
  }
}

/**
 * 绘制背景色、渐变背景和背景图
 * clipTop/clipBottom（mm）：当前页可见范围，用于跨页裁剪，只绘制节点与当前页交叉的区域
 *
 * 绘制顺序：
 *   1. 纯色背景（backgroundColor）
 *   2. 渐变背景（linear-gradient，覆盖纯色）
 *   3. backgroundImage URL（bgSrc，叠加在渐变上）
 *
 * @param {number}  clipTop     - 当前页内容起点（mm）。repeat-header 存在时等于 header 高度，
 *                                避免 spill 背景画进 header 区域。默认 0。
 * @param {boolean} isLastSpill - 是否是该节点的最后一个 spill placement
 *   - true（默认）：背景色只画到节点实际底部
 *   - false（中间 spill 页）：背景色延伸到整页高度（clipBottom），后续内容会覆盖在上面
 */
export function drawBackground({
  node,
  ctx,
  clipTop = 0,
  clipBottom,
  isLastSpill = true,
}) {
  const { doc, toMM, toPdfX, toPdfYmm } = ctx;
  const { style } = node;

  if (node.rowBackgroundRects?.length === 0) return;

  const nodeTop = toMM(node.y);
  const nodeBottom = toMM(node.y + getBackgroundHeight(node));

  // drawTop：节点顶部与 clipTop（repeat-header 底部）取较大值，避免画进 header 区域
  const drawTop = Math.max(nodeTop, clipTop);
  // 中间 spill 页：背景延伸到整页高度；最后一页：到节点实际底部
  // 两者都需要与 clipBottom 取较小值，防止节点底部早于页底部时多画一段空白
  const drawBottom = Math.min(
    node.rowBackgroundRects || isLastSpill ? nodeBottom : Infinity,
    clipBottom,
  );
  if (drawBottom <= drawTop) return;

  const x = toPdfX(node.x);
  const y = toPdfYmm(drawTop);
  const w = toMM(node.width);
  const h = drawBottom - drawTop;

  // 圆角：根据节点在本页所处位置决定用哪段路径
  // isFirstPage：节点顶部在本页可见（本页是首页）
  // isLastPage ：节点底部在本页可见（本页是末页）
  const isFirstPage = nodeTop >= clipTop;
  const isLastPage = isLastSpill && nodeBottom <= clipBottom;
  // 完整节点高度（用于 parseRadius 的 clamp 基准）
  const fullH = toMM(node.height);
  const radius = parseRadius({ style, toMM, w, h: fullH });
  const useRadius = hasRadius(radius);
  const clipArgs = {
    doc,
    x,
    y,
    w,
    h,
    r: radius,
    useRadius,
    isFirstPage,
    isLastPage,
  };
  const backgroundClipArgs = { node, ctx, clipTop, clipBottom, clipArgs };

  // 1. 先画背景色
  const color = parseColor(style.backgroundColor);
  if (color) {
    doc.setFillColor(color[0], color[1], color[2]);
    doc.saveGraphicsState();
    if (color[3] < 1) {
      doc.setGState(new GState({ opacity: color[3] }));
    }

    applyBackgroundClip(backgroundClipArgs);
    doc.rect(x, y, w, h, 'F');
    doc.restoreGraphicsState();
  }

  // 2. 渐变背景层（支持多层，从底层到顶层渲染）
  const bgLayers = ctx.rasterResources
    ? ctx.rasterResources.gradients
    : prepareBackgroundGradients({
        node,
        ctx,
        clipTop,
        clipBottom,
        isLastSpill,
      });

  if (bgLayers.length > 0) {
    for (const { dataUrl, format } of bgLayers) {
      try {
        doc.saveGraphicsState();
        applyBackgroundClip(backgroundClipArgs);
        doc.addImage(dataUrl, format, x, y, w, h);
        doc.restoreGraphicsState();
      } catch (e) {
        console.warn('[htmlpdf] gradient addImage failed:', e);
      }
    }
  }

  // 3. 再画背景图（叠加在背景色/渐变上）
  if (node.bgSrc) {
    const natW = node.bgNaturalWidth;
    const natH = node.bgNaturalHeight;

    if (natW > 0 && natH > 0) {
      const { imgW, imgH } = calcBgImageSize({
        bgSize: style.backgroundSize,
        elW: w,
        elH: fullH,
        natW,
        natH,
      });
      const { offX, offY } = calcBgImagePos({
        bgPos: style.backgroundPosition,
        elW: w,
        elH: fullH,
        imgW,
        imgH,
      });

      // 背景图左上角：基于节点原始顶部（nodeTop），跨页时可能在当前页之上
      const imgX = toPdfX(node.x) + offX;
      const imgY = toPdfYmm(nodeTop + offY);

      try {
        doc.saveGraphicsState();
        applyBackgroundClip(backgroundClipArgs);
        doc.addImage(
          node.bgSrc,
          node.bgFormat || 'JPEG',
          imgX,
          imgY,
          imgW,
          imgH,
        );
        doc.restoreGraphicsState();
      } catch (e) {
        console.warn('[htmlpdf] bgImage addImage failed:', e);
      }
    }
  }
}

/**
 * 为单个 overflow clip 祖先建立 clip 路径并调用 doc.clip()。
 * 调用方已 saveGraphicsState；此函数内置 discardPath。
 * clip 区域是祖先的 padding-box，支持圆角，与当前页取交集。
 *
 * @returns {boolean} false 表示祖先在本页不可见，调用方应还原状态
 */
function applyOneAncestorClip({
  doc,
  ancestor,
  toMM,
  toPdfX,
  toPdfYmm,
  offsetYpx,
  pageHeightPx,
}) {
  const bTop = parsePx(ancestor.borderTopWidth);
  const bRight = parsePx(ancestor.borderRightWidth);
  const bBottom = parsePx(ancestor.borderBottomWidth);
  const bLeft = parsePx(ancestor.borderLeftWidth);

  // padding-box（px，全局坐标）
  const pbX = ancestor.x + bLeft;
  const pbY = ancestor.y + bTop;
  const pbW = ancestor.width - bLeft - bRight;
  const pbH = ancestor.height - bTop - bBottom;

  // 转为页内坐标（px）
  const relTop = pbY - offsetYpx;
  const relBottom = relTop + pbH;

  // 与本页取交集
  const visTop = Math.max(relTop, 0);
  const visBottom = Math.min(relBottom, pageHeightPx);
  if (visBottom <= visTop) return false;

  // 转 mm
  const ax = toPdfX(pbX);
  const ay = toPdfYmm(toMM(visTop));
  const aw = toMM(pbW);
  const ah = toMM(visBottom - visTop);

  // 圆角
  const radiusStyle = {
    borderTopLeftRadius: ancestor.borderTopLeftRadius,
    borderTopRightRadius: ancestor.borderTopRightRadius,
    borderBottomRightRadius: ancestor.borderBottomRightRadius,
    borderBottomLeftRadius: ancestor.borderBottomLeftRadius,
  };
  const fullH = toMM(pbH);
  const radius = parseRadius({ style: radiusStyle, toMM, w: aw, h: fullH });
  const useRadius = hasRadius(radius);
  const isFirstPage = relTop >= 0;
  const isLastPage = relBottom <= pageHeightPx;

  applyRadiusClip({
    doc,
    x: ax,
    y: ay,
    w: aw,
    h: ah,
    r: radius,
    useRadius,
    isFirstPage,
    isLastPage,
  });

  return true;
}

/**
 * 为节点的所有 overflow clip 祖先依次建立 clip 上下文。
 * 返回实际 push 的 saveGraphicsState 层数，渲染完后用
 * popAncestorClips(doc, count) 释放。
 */
export function pushAncestorClips({
  doc,
  ancestors,
  toMM,
  toPdfX,
  toPdfYmm,
  offsetYpx,
  pageHeightPx,
}) {
  if (ancestors.length === 0) return 0;

  let count = 0;
  for (const ancestor of ancestors) {
    doc.saveGraphicsState();
    const visible = applyOneAncestorClip({
      doc,
      ancestor,
      toMM,
      toPdfX,
      toPdfYmm,
      offsetYpx,
      pageHeightPx,
    });
    if (visible) {
      count += 1;
    } else {
      doc.restoreGraphicsState();
    }
  }

  return count;
}

/**
 * 释放由 pushAncestorClips 建立的 clip 上下文。
 */
export function popAncestorClips(doc, count) {
  for (let i = 0; i < count; i += 1) {
    doc.restoreGraphicsState();
  }
}
