/**
 * @file page-break-lines.js
 * 跨页表格闭合线收集模块：在每页表格出口处绘制底部边框，避免内容被截断
 *
 * getPageBreakLines({ nodes, allPlacements, ctx, pageBreakBorderMap })
 *   ├─ 预处理（O(N)）：trNodesByTable（tableEl→trNodes）、placementsByTable（tableNode→placements）
 *   ├─ 遍历每个表格的每个 placement：
 *   │   ├─ 判断是否最后一页（表格底部在页内）→ 跳过
 *   │   └─ findLastTrBottomPx() 找最后完整 TR 底部 → 记录出口线
 *   └─ 返回 Map<pageNum, lines[]>
 */

import { matchesSelector } from '../utils';

/**
 * 按 Map 顺序建立页查询索引，保留重叠区间中最先匹配页的语义。
 * @param {Map<number, Object>} pageStartOffsets - 完整页边界
 * @returns {Function} 全局坐标到页码的查询函数
 */
export function createPageLookup(pageStartOffsets) {
  const pages = [];
  const prefixLimits = [];
  let limit = -Infinity;
  for (const [page, info] of pageStartOffsets) {
    const { pageContentTopPx: top, pageActualBottomPx: bottom } = info;
    // 原匹配条件等价于 y < max(top, bottom)，前缀最大值支持非单调边界。
    if (top >= -Infinity) {
      limit = Math.max(limit, top, bottom > top ? bottom : top);
    }

    pages.push(page);
    prefixLimits.push(limit);
  }

  /**
   * 二分查找第一个前缀上界大于坐标的页，超出范围时返回末页。
   * @param {number} y - 全局纵坐标
   * @returns {number} 页码，空边界表返回 1
   */
  function findPageForY(y) {
    let low = 0;
    let high = pages.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (y < prefixLimits[mid]) {
        high = mid;
      } else {
        low = mid + 1;
      }
    }

    return pages[low] ?? pages[pages.length - 1] ?? 1;
  }

  return findPageForY;
}

/**
 * 在 linesByPage Map 中追加一条出口线记录
 * @param {Map<number, Array>} linesByPage
 * @param {number} page
 * @param {Object} entry - { node, offsetYpx, exitAtPx }
 */
function addLine(linesByPage, page, entry) {
  if (linesByPage.has(page)) {
    linesByPage.get(page).push(entry);
  } else {
    linesByPage.set(page, [entry]);
  }
}

/**
 * 找当前页内最后一个完整放入的 TR 底部位置
 * 完整放入条件：trTop >= pageTopGlobal && trTop < pageBottomGlobal && trBottom <= pageBottomGlobal
 * @param {Array<Object>} trNodes        - 表格内所有 TR 节点（含 y、height）
 * @param {number}        pageTopGlobal  - 当前页内容区顶部全局 px
 * @param {number}        pageBottomGlobal - 当前页内容区底部全局 px
 * @returns {number|null} 最后一个完整 TR 的底部位置（px），找不到时返回 null
 */
export function findLastTrBottomPx(trNodes, pageTopGlobal, pageBottomGlobal) {
  let lastTrBottomPx = null;

  for (const tr of trNodes) {
    const trTop = tr.y;
    const trBottom = tr.y + tr.height;
    const fitsInPage =
      trTop >= pageTopGlobal &&
      trTop < pageBottomGlobal &&
      trBottom <= pageBottomGlobal;

    if (fitsInPage) {
      lastTrBottomPx = Math.max(lastTrBottomPx ?? -Infinity, trBottom);
    }
  }

  return lastTrBottomPx;
}

/**
 * 按行顶部建立查询索引，只检查页内开始的行，不修改原节点顺序。
 * @param {Array<Object>} trNodes - 表格内的行节点
 * @returns {Function} 查询页内完整行最大底部的函数
 */
export function createTrBottomLookup(trNodes) {
  const rows = trNodes
    .filter(({ y }) => y >= -Infinity)
    .map(({ y, height }) => ({ top: y, bottom: y + height }))
    .sort((a, b) => a.top - b.top);

  /**
   * 二分定位页顶部后，检查顶部在页内且底部未越界的候选行。
   * @param {number} pageTopGlobal - 页顶部全局坐标
   * @param {number} pageBottomGlobal - 页底部全局坐标
   * @returns {number|null} 完整行的最大底部，无匹配时返回 null
   */
  function findIndexedTrBottom(pageTopGlobal, pageBottomGlobal) {
    let low = 0;
    let high = rows.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (rows[mid].top < pageTopGlobal) {
        low = mid + 1;
      } else {
        high = mid;
      }
    }

    let lastTrBottomPx = null;
    for (let i = low; i < rows.length; i += 1) {
      const { top, bottom } = rows[i];
      if (top >= pageBottomGlobal) break;

      if (
        top >= pageTopGlobal &&
        top < pageBottomGlobal &&
        bottom <= pageBottomGlobal
      ) {
        lastTrBottomPx = Math.max(lastTrBottomPx ?? -Infinity, bottom);
      }
    }

    return lastTrBottomPx;
  }

  return findIndexedTrBottom;
}

/**
 * 获取每页的 pageBreakBorder 出口闭合线
 *
 * 对每个 pageBreakBorderMap 中的表格：找其所有 placements，
 * 对非最后页找最后完整 TR 底部位置，记录出口线。
 *
 * @param {Object}  options
 * @param {Array}   options.nodes            - 所有解析后的节点
 * @param {Array}   options.allPlacements    - 所有渲染计划（normal + spill + repeat-header）
 * @param {Object}  options.ctx              - 渲染上下文（scale、contentHeight 等）
 * @param {WeakMap} options.pageBreakBorderMap - 表格节点 → 边框样式（由 main.js 构建）
 * @returns {Map<number, Array<{node, offsetYpx, exitAtPx}>>} 页码 → 出口线数组
 */
export function getPageBreakLines({
  nodes,
  allPlacements,
  ctx,
  pageBreakBorderMap,
}) {
  const { contentHeightPx } = ctx;

  // ── 预处理：O(N) 建立两个 Map ──────────────────────────────────────────────

  // tableEl → trNodes[]：该表格内所有 TR 节点
  const trNodesByTable = new Map();
  // tableNode → placements[]：该表格节点的所有 placement
  const placementsByTable = new Map();

  for (const node of nodes) {
    if (pageBreakBorderMap.has(node)) {
      // 这是表格容器节点，初始化 Map 条目
      // _origEl 为 null 时跳过，避免 undefined 成为 Map key 导致所有表共享列表
      if (node._origEl && !trNodesByTable.has(node._origEl)) {
        trNodesByTable.set(node._origEl, []);
      }

      if (!placementsByTable.has(node)) {
        placementsByTable.set(node, []);
      }
    }

    // 如果是 TR，从其 _origEl 向上查找第一个在 trNodesByTable 中的祖先容器
    // O(深度) 替代原来的 O(M) 遍历所有容器并调用 contains()
    if (node.tag === 'TR' && node._origEl) {
      let ancestor = node._origEl.parentElement;
      while (ancestor) {
        if (trNodesByTable.has(ancestor)) {
          trNodesByTable.get(ancestor).push(node);
          break;
        }

        ancestor = ancestor.parentElement;
      }
    }
  }

  for (const placement of allPlacements) {
    const list = placementsByTable.get(placement.node);
    if (list) list.push(placement);
  }

  // ── 按表格、按 placement 收集出口线 ────────────────────────────────────────

  const linesByPage = new Map();

  for (const [tableNode, placements] of placementsByTable) {
    const trNodes = trNodesByTable.get(tableNode._origEl) || [];
    const findTrBottom = createTrBottomLookup(trNodes);
    const nodeBottomPx = tableNode.y + tableNode.height;

    for (const placement of placements) {
      const { page: pageNum, offsetYpx } = placement;
      const clipTopPx = placement.clipTopPx ?? 0;

      // 当前页内容区的全局 px 范围
      // pageActualBottomPx 存在时（avoid/before 推页）用实际底部，否则回退到整页底部
      const pageTopGlobal = offsetYpx + clipTopPx;
      const pageBottomGlobal =
        placement.pageActualBottomPx || offsetYpx + contentHeightPx;

      // 最后一页：表格底部在当前页内 → 不需要出口线
      const tableExceedsPage = nodeBottomPx > pageBottomGlobal;

      if (tableExceedsPage) {
        // 找最后一个完整 TR 的底部，作为出口线位置
        const lastTrBottomPx = findTrBottom(pageTopGlobal, pageBottomGlobal);
        const exitAtPx =
          lastTrBottomPx !== null ? lastTrBottomPx : pageBottomGlobal;

        addLine(linesByPage, pageNum, { node: tableNode, offsetYpx, exitAtPx });
      }
    }
  }

  return linesByPage;
}

/**
 * 构建 pageBreakBorder 映射（表格容器 → 边框样式）
 * @param {Array} nodes  - 所有解析后的节点
 * @param {Array} tables - 表格配置数组，每项含 { selector, pageBreakBorder }
 * @returns {WeakMap<object, object>} 节点 → 边框样式的映射
 */
export function getPageBreakLinesMap(nodes, tables) {
  const borderMap = new WeakMap();

  for (const tableConf of tables) {
    if (tableConf.pageBreakBorder) {
      // 找所有匹配的容器节点（同一 selector 可能匹配多个表格实例）
      for (const node of nodes) {
        if (matchesSelector(node._origEl, tableConf.selector)) {
          borderMap.set(node, tableConf.pageBreakBorder);
        }
      }
    }
  }

  return borderMap;
}
