/**
 * @file node-parser.js
 * DOM → 扁平节点列表解析模块
 *
 * ## 核心流程
 *
 * parseNodes(element, cloneRoot)
 *   ├─ initTraversal()                       初始化遍历上下文
 *   └─ traverseNode(origEl, measEl, ctx)    协同遍历原始树与克隆树
 *      ├─ parseElement()      元素 → {type, x, y, width, height, style, ...}
 *      └─ parseTextNode()     文本 → [{type, text, x, y, pdfFont, ...}]
 *         ├─ 规范化文本       移除 HTML 源码中的换行和多余空格
 *         └─ 多行处理         rects.length > 1 时逐字符分析，按行分组（top 容差 2px）
 *
 * ## 关键设计：协同遍历（Clone-primary dual-walk）
 *
 * 遍历以克隆树（measEl）为主线，原始树（origEl）作为语义来源同步推进：
 *
 *   克隆树（measEl）负责：
 *     - 坐标测量（getBoundingClientRect）
 *     - 样式读取（getComputedStyle，包含自定义字体注入后的结果）
 *     - 文字行测量（createRange / getClientRects）
 *     - 伪元素 span（document-cloner.js 注入，仅存在于克隆树）
 *
 *   原始树（origEl）负责：
 *     - 语义标签（tagName）
 *     - page-break 属性（break-before / break-inside）
 *     - CANVAS 元素引用（克隆的 canvas 像素数据为空，必须取原始元素）
 *     - _origEl 引用（用于 contains() / matchesSelector() 包含关系判断）
 *
 * ## 约束：克隆树与原始树子节点顺序必须一致
 *
 * traverseNode() 用 origIndex 同步推进 origChildren。
 * document-cloner.js 注入的伪元素 span 带有 data-pseudo 属性，traverseNode() 遇到时
 * 不推进 origIndex。
 * 克隆阶段移除 htmlpdf-ignore 子树，advanceOrig() 同步跳过原始树的忽略元素。
 * 若将来在 document-cloner.js 中新增其他注入操作，必须同样用 data-* 属性标记，
 * 否则会导致 origIndex 错位，产生 silent bug。
 *
 * ## 坐标系
 *
 * 所有坐标相对于克隆根元素左上角，单位 px。
 * 文本规范化：`raw.replace(/\s+/g, ' ').trim()` 确保 PDF 渲染和浏览器显示一致。
 */

import { isVisible, getPageBreak } from '../utils';

const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD']);

/** 表格单元格标签集合 */
const CELL_TAGS = new Set(['TD', 'TH']);

/**
 * 表格结构标签集合。
 * 供外部（render 层等）统一判断一个节点是否属于表格结构，
 * 避免各处散落 tag === 'TD' || tag === 'TH' 的重复条件。
 */
export const TABLE_TAGS = new Set([
  'TABLE',
  'THEAD',
  'TBODY',
  'TFOOT',
  'TR',
  'TD',
  'TH',
]);

/**
 * 预构建表格结构缓存，供 resolveCellBorderOverrides 使用。
 *
 * 一次遍历完成四件事：
 *   1. tableCollapseMap: table → isCollapse（boolean）
 *   2. tableAllCells:    table → { bottom, right } 边缘坐标索引
 *      bottom 桶内按文档序，right 桶内使用纵向区间树
 *      brw = borderRightWidth，bbw = borderBottomWidth（字符串，如 "1px"）
 *   3. cellRectMap:      cell  → DOMRect（O(1) 坐标查询）
 *   4. cellStyleMap:     cell  → { brw, bbw }（O(1) border 查询，无需再调
 *                                 getComputedStyle）
 *
 * 所有 getBoundingClientRect / getComputedStyle 调用集中在此，之后查找函数
 * 全部走缓存，无额外 layout 触发。
 *
 * @param {Element} cloneRoot - iframe 内的克隆根元素
 * @param {Window}  win       - 测量窗口
 * @returns {{ tableCollapseMap, tableAllCells, cellRectMap, cellStyleMap, cellTableMap }}
 */
function buildTableCache(cloneRoot, win) {
  const tableCollapseMap = new WeakMap();
  const tableAllCells = new WeakMap();
  const cellRectMap = new WeakMap();
  const cellStyleMap = new WeakMap();
  const cellTableMap = new WeakMap();

  const tables = cloneRoot.querySelectorAll('table');
  for (const table of tables) {
    const isCollapse =
      win.getComputedStyle(table).borderCollapse === 'collapse';
    tableCollapseMap.set(table, isCollapse);

    const edges = { bottom: new Map(), right: new Map() };
    [...table.querySelectorAll('td,th')].forEach((el, index) => {
      const { left, top, right, bottom, width, height } =
        el.getBoundingClientRect();
      const rect = { left, top, right, bottom, width, height };
      const cs = win.getComputedStyle(el);
      const brw = cs.borderRightWidth;
      const bbw = cs.borderBottomWidth;
      cellRectMap.set(el, rect);
      cellStyleMap.set(el, { brw, bbw });
      cellTableMap.set(el, table);

      const cell = { el, rect, brw, bbw, index };
      for (const edge of ['bottom', 'right']) {
        const key = Math.floor(rect[edge]);
        const bucket = edges[edge].get(key);
        if (bucket) {
          bucket.push(cell);
        } else {
          edges[edge].set(key, [cell]);
        }
      }
    });
    for (const [key, bucket] of edges.right) {
      edges.right.set(key, buildRightEdgeIndex(bucket));
    }

    tableAllCells.set(table, edges);
  }

  return {
    tableCollapseMap,
    tableAllCells,
    cellRectMap,
    cellStyleMap,
    cellTableMap,
  };
}

/**
 * 检测 td/th 是否处于 border-collapse 表格中（O(1) WeakMap 查询）。
 *
 * @param {Element} cellEl     - td 或 th 元素（克隆树）
 * @param {object}  tableCache - buildTableCache() 返回的缓存
 * @returns {boolean} 是否处于 border-collapse 表格中
 */
function isCollapseTable(cellEl, tableCache) {
  const tableEl = tableCache.cellTableMap.get(cellEl);

  if (tableEl) {
    return tableCache.tableCollapseMap.get(tableEl) === true;
  }

  return false;
}

/** 坐标容差（px）：处理亚像素对齐误差 */
const COORD_EPS = 1;

/**
 * 构建按顶部坐标排序的平衡区间树，缓存子树最大底部坐标。
 * @param {Array<Object>} cells - 已按顶部坐标排序的单元格
 * @param {number} start - 子区间起点（含）
 * @param {number} end - 子区间终点（不含）
 * @returns {Object|null} 区间树节点
 */
function buildIntervalTree(cells, start, end) {
  if (start < end) {
    const middle = Math.floor((start + end) / 2);
    const cell = cells[middle];
    const left = buildIntervalTree(cells, start, middle);
    const right = buildIntervalTree(cells, middle + 1, end);

    return {
      cell,
      left,
      right,
      minTop: cells[start].rect.top,
      maxBottom: Math.max(
        cell.rect.bottom,
        left?.maxBottom ?? -Infinity,
        right?.maxBottom ?? -Infinity,
      ),
    };
  }

  return null;
}

/**
 * 为一个右边缘坐标桶建立纵向区间索引，不改变原桶的文档顺序。
 * @param {Array<Object>} cells - 同一右边缘坐标桶的单元格
 * @returns {Object|null} 区间索引根节点
 */
export function buildRightEdgeIndex(cells) {
  const sorted = [...cells].sort((a, b) => a.rect.top - b.rect.top);

  return buildIntervalTree(sorted, 0, sorted.length);
}

/**
 * 剪枝查找完整覆盖目标高度的左邻，多个候选仍取最小文档序。
 * @param {Object|null} tree - 右边缘桶的纵向区间索引
 * @param {Object} target - 目标单元格及测量矩形 { cellEl, cellRect }
 * @param {Object|null} neighbor - 已找到的最早候选
 * @returns {Object|null} 有非零右边框的最早左邻
 */
export function getCoveringLeftCell(tree, target, neighbor = null) {
  const { cellEl, cellRect } = target;
  if (
    tree &&
    tree.minTop <= cellRect.top + COORD_EPS &&
    tree.maxBottom >= cellRect.bottom - COORD_EPS
  ) {
    const { cell, left, right } = tree;
    const { el, rect, brw, index } = cell;
    let earliest = neighbor;
    if (
      el !== cellEl &&
      Math.abs(rect.right - cellRect.left) <= COORD_EPS &&
      rect.top <= cellRect.top + COORD_EPS &&
      rect.bottom >= cellRect.bottom - COORD_EPS &&
      brw !== '0px' &&
      (earliest === null || index < earliest.index)
    ) {
      earliest = cell;
    }

    earliest = getCoveringLeftCell(left, target, earliest);

    return getCoveringLeftCell(right, target, earliest);
  }

  return neighbor;
}

/**
 * 收集容差范围内边缘坐标桶的候选单元格，精确匹配仍由调用方判断。
 * @param {Map} edgeMap - 按边缘坐标向下取整建立的索引
 * @param {number} coordinate - 当前单元格的目标边缘坐标
 * @returns {Array} 候选单元格（跨桶不保证文档序）
 */
function getEdgeCandidates(edgeMap, coordinate) {
  const candidates = [];
  for (
    let key = Math.floor(coordinate - COORD_EPS);
    key <= Math.floor(coordinate + COORD_EPS);
    key += 1
  ) {
    const bucket = edgeMap.get(key);
    if (bucket) candidates.push(...bucket);
  }

  return candidates;
}

/**
 * 返回"左边紧贴当前格子"的单元格的 borderRightWidth。
 *
 * 先在同一 TR 的兄弟中查找（普通情况，O(cols)）；
 * 找不到时在右边缘桶的纵向区间索引中查找 rowspan 跨行格子：
 *   - rect.right ≈ cellRect.left（横向紧贴）
 *   - 该格子纵向覆盖 cellEl（rowspan 跨越当前行）
 *
 * 所有坐标与 border 均来自缓存，无额外 layout / getComputedStyle 触发。
 * @param {Object} options - 单元格、测量矩形及表格缓存
 * @returns {string} 左邻的右边框宽度，未找到时为 0px
 */
function getPrevCellBorderRight({
  cellEl,
  cellRect,
  tableAllCells,
  cellRectMap,
  cellStyleMap,
  cellTableMap,
}) {
  // 1. 先查同 TR 兄弟（最常见路径）
  // TR 是 td/th 的直接父节点，parentElement 比 closest('tr') 快
  const tr = cellEl.parentElement;
  if (tr) {
    for (const sib of tr.children) {
      if (!CELL_TAGS.has(sib.tagName) || sib === cellEl) continue;

      const sibRect = cellRectMap.get(sib);
      if (!sibRect) continue;

      if (Math.abs(sibRect.right - cellRect.left) <= COORD_EPS) {
        return cellStyleMap.get(sib)?.brw ?? '0px';
      }
    }
  }

  // 2. 同 TR 未找到时，剪掉不可能纵向覆盖目标的整段候选
  const table = cellTableMap.get(cellEl);

  if (table) {
    const { right } = tableAllCells.get(table);
    const target = { cellEl, cellRect };
    let neighbor = null;
    for (
      let key = Math.floor(cellRect.left - COORD_EPS);
      key <= Math.floor(cellRect.left + COORD_EPS);
      key += 1
    ) {
      neighbor = getCoveringLeftCell(right.get(key), target, neighbor);
    }

    if (neighbor) return neighbor.brw;
  }

  return '0px';
}

/**
 * 返回"上边紧贴当前格子"的单元格的 borderBottomWidth。
 *
 * 在整张 table 的缓存格子列表中，找满足以下条件的格子：
 *   - rect.bottom ≈ cellRect.top（纵向紧贴）
 *   - 与 cellEl 横向有重叠
 *
 * colspan 场景：上方可能有多个窄格子，取第一个 borderBottom ≠ 0px 的值。
 * 所有坐标与 border 均来自缓存，无额外 layout / getComputedStyle 触发。
 */
function getPrevRowCellBorderBottom({
  cellEl,
  cellRect,
  tableAllCells,
  cellTableMap,
}) {
  const table = cellTableMap.get(cellEl);

  if (table) {
    let neighbor = null;
    for (const cell of getEdgeCandidates(
      tableAllCells.get(table).bottom,
      cellRect.top,
    )) {
      const { el, rect, bbw, index } = cell;
      if (el === cellEl) continue;

      const vMatch = Math.abs(rect.bottom - cellRect.top) <= COORD_EPS;
      const hOverlap =
        rect.left < cellRect.right - COORD_EPS &&
        rect.right > cellRect.left + COORD_EPS;

      if (
        vMatch &&
        hOverlap &&
        bbw !== '0px' &&
        (neighbor === null || index < neighbor.index)
      ) {
        neighbor = cell;
      }
    }
    if (neighbor) return neighbor.bbw;
  }

  return '0px';
}

/**
 * 针对 border-collapse 表格中的 td/th，计算需要覆盖的 border 值。
 * 非 collapse 单元格时返回 null（不覆盖）。
 *
 * 去重策略（避免相邻单元格把共享边画两次导致线变粗）：
 *
 *   横向（上下共享边）：
 *     - 上邻单元格有 borderBottom → 抑制自身 top（上邻已画）
 *     - 上邻单元格无 borderBottom → 不抑制 top（自身 top 是唯一来源）
 *
 *   纵向（左右共享边）：
 *     - 左邻单元格有 borderRight → 抑制自身 left（左邻已画）
 *     - 左邻单元格无 borderRight → 不抑制 left（自身 left 是唯一来源）
 *
 * 两个方向均用坐标匹配，正确处理 colspan/rowspan。
 * 跨页安全：每行/每列保留一侧，分割线不丢失。
 *
 * @returns {{ top, left } | null}
 *   各方向为 { width, color, style } 覆盖对象，或 null（不抑制该方向）
 */
function resolveCellBorderOverrides({
  isCollapse,
  measEl,
  cellRect,
  tableCache,
}) {
  if (isCollapse) {
    const { tableAllCells, cellRectMap, cellStyleMap, cellTableMap } =
      tableCache;

    const zero = { width: '0px', color: 'transparent', style: 'none' };
    const shared = { cellRect, tableAllCells, cellTableMap };

    // 横向：上邻有 bottom → 抑制自身 top
    const prevBottom = getPrevRowCellBorderBottom({
      cellEl: measEl,
      ...shared,
    });
    const suppressTop = prevBottom !== '0px';

    // 纵向：左邻有 right → 抑制自身 left
    const prevRight = getPrevCellBorderRight({
      cellEl: measEl,
      cellRectMap,
      cellStyleMap,
      ...shared,
    });
    const suppressLeft = prevRight !== '0px';

    if (suppressTop || suppressLeft) {
      return {
        top: suppressTop ? zero : null,
        left: suppressLeft ? zero : null,
      };
    }
  }

  return null;
}

/**
 * 根据 border-collapse 覆盖结果和 computedStyle，计算四条边的 border 属性。
 *
 * @param {CSSStyleDeclaration} style          - 元素的 getComputedStyle 结果
 * @param {{ top, left } | null} borderOverrides - resolveCellBorderOverrides() 返回值
 * @returns {{ borderTopWidth, borderTopColor, borderTopStyle,
 *             borderRightWidth, borderRightColor, borderRightStyle,
 *             borderBottomWidth, borderBottomColor, borderBottomStyle,
 *             borderLeftWidth, borderLeftColor, borderLeftStyle }}
 */
function resolveBorderStyle(style, borderOverrides) {
  const bTop = borderOverrides?.top;
  const bLeft = borderOverrides?.left;

  return {
    borderTopWidth: bTop ? bTop.width : style.borderTopWidth,
    borderTopColor: bTop ? bTop.color : style.borderTopColor,
    borderTopStyle: bTop ? bTop.style : style.borderTopStyle,
    borderRightWidth: style.borderRightWidth,
    borderRightColor: style.borderRightColor,
    borderRightStyle: style.borderRightStyle,
    borderBottomWidth: style.borderBottomWidth,
    borderBottomColor: style.borderBottomColor,
    borderBottomStyle: style.borderBottomStyle,
    borderLeftWidth: bLeft ? bLeft.width : style.borderLeftWidth,
    borderLeftColor: bLeft ? bLeft.color : style.borderLeftColor,
    borderLeftStyle: bLeft ? bLeft.style : style.borderLeftStyle,
  };
}

/**
 * 计算 TR 节点的 rowSpanChildMaxHeight：
 * TR 内含 rowspan>1 的 TD/TH 时，取这些格子高度的最大值；
 * 非 TR 或伪元素时返回 0。
 * 高度来自 cellRectMap 缓存，无额外 layout 触发。
 *
 * @param {string}      tag        - 标签名
 * @param {boolean}     isPseudo   - 是否为物化伪元素
 * @param {Element}     measEl     - 测量树中的 TR 元素
 * @param {Map}         cellRectMap - TD/TH → DOMRect 的缓存映射
 * @returns {number} rowspan>1 子格的最大高度（px），非 TR 时为 0
 */
function calcRowSpanChildMaxHeight(tag, isPseudo, measEl, cellRectMap) {
  if (tag === 'TR' && !isPseudo) {
    let max = 0;
    for (const c of measEl.children) {
      const isSpanCell = CELL_TAGS.has(c.tagName) && (c.rowSpan || 1) > 1;
      if (isSpanCell) {
        const r = cellRectMap.get(c);
        if (r && r.height > max) max = r.height;
      }
    }

    return max;
  }

  return 0;
}

/**
 * 读取 TD/TH 的 rowSpan 属性并缓存，避免 iframe 销毁后依赖活 DOM 引用。
 * 非 TD/TH 或伪元素时返回 1。
 *
 * @param {string}       tag      - 标签名
 * @param {boolean}      isPseudo - 是否为物化伪元素
 * @param {Element|null} origEl   - 原始 DOM 元素
 * @returns {number} rowSpan 值（最小为 1）
 */
function getCellRowSpan(tag, isPseudo, origEl) {
  if (CELL_TAGS.has(tag) && !isPseudo) {
    return origEl?.rowSpan || 1;
  }

  return 1;
}

/**
 * 读取行内直属单元格的完整背景区域，坐标相对于行原点。
 * @param {Element} measEl - 克隆行元素
 * @param {Object} rect - 行测量矩形
 * @param {WeakMap} cellRectMap - 已测量的单元格矩形
 * @returns {Array<Object>} 不包含嵌套表格的单元格区域
 */
function getRowBackgroundRects(measEl, rect, cellRectMap) {
  const rects = [];
  for (const child of measEl.children) {
    if (CELL_TAGS.has(child.tagName)) {
      const cell = cellRectMap.get(child) ?? child.getBoundingClientRect();
      const { left, top, width, height } = cell;
      rects.push({
        x: left - rect.left,
        y: top - rect.top,
        width,
        height,
      });
    }
  }

  return rects;
}

/**
 * 判断元素是否应作为 overflow clip 祖先被收集。
 *
 * 普通元素：computed overflow 为 hidden/scroll/auto 时收集。
 * TABLE 特殊情况：border-collapse:collapse 使 Chrome 强制把
 * computed overflow 重置为 visible，但用户若通过 inline style
 * 声明了 overflow:hidden（el.style.overflow），仍应视为 clip 祖先。
 * inline style 不受 Chrome 该行为影响，可正确读取。
 */
function shouldCollectAsClipAncestor(el, computedStyle) {
  const ov = computedStyle.overflow;
  if (ov === 'hidden' || ov === 'scroll' || ov === 'auto') return true;

  if (el.tagName === 'TABLE' && el.style.overflow === 'hidden') {
    return true;
  }

  return false;
}

/**
 * 从当前节点的 style 和坐标构造 clip 祖先 entry。
 * 供 traverseNode() 在遍历时增量维护 clipAncestorCache 使用。
 *
 * @param {CSSStyleDeclaration} s       - 该元素的 getComputedStyle 结果
 * @param {DOMRect}            r        - 该元素的 getBoundingClientRect 结果
 * @param {DOMRect}            rootRect - 根元素 bounding rect（坐标原点）
 * @returns {{ x, y, width, height, borderTopWidth, borderRightWidth, borderBottomWidth,
 *             borderLeftWidth, borderTopLeftRadius, borderTopRightRadius,
 *             borderBottomRightRadius, borderBottomLeftRadius }} clip 祖先 entry
 */
function makeClipEntry(s, r, rootRect) {
  return {
    x: r.left - rootRect.left,
    y: r.top - rootRect.top,
    width: r.width,
    height: r.height,
    borderTopWidth: s.borderTopWidth,
    borderRightWidth: s.borderRightWidth,
    borderBottomWidth: s.borderBottomWidth,
    borderLeftWidth: s.borderLeftWidth,
    borderTopLeftRadius: s.borderTopLeftRadius,
    borderTopRightRadius: s.borderTopRightRadius,
    borderBottomRightRadius: s.borderBottomRightRadius,
    borderBottomLeftRadius: s.borderBottomLeftRadius,
  };
}

/**
 * 解析节点对应的媒体元素引用（_el）：
 * - IMG  → 取克隆树的 measEl（含 src 预加载结果）
 * - CANVAS → 取原始树的 origEl（克隆 canvas 像素为空）
 * - 其他  → null
 */
function getMediaEl(origEl, measEl) {
  if (origEl?.tagName === 'IMG') return measEl;

  if (origEl?.tagName === 'CANVAS') return origEl;

  return null;
}

/**
 * 读取 INPUT / SELECT / TEXTAREA 表单元数据，供渲染层绘制当前填写状态。
 * 必须从 origEl 读取 value/checked，克隆的 INPUT 在 clone 时 value 属性已冻结为初始值，
 * 不反映用户运行时修改（实测：document-cloner 用 cloneNode(true)，checked/value attribute
 * 与 property 在 clone 后可能不一致，统一从原始元素取最新 property）。
 * 非表单标签或 origEl 为 null（伪元素）时返回 null。
 *
 * 返回值统一形状（tag 不同字段不同）：
 *   INPUT  → { tag:'INPUT', type, value, placeholder, checked }
 *   SELECT → { tag:'SELECT', value }
 *   TEXTAREA → { tag:'TEXTAREA', value, placeholder }
 *
 * @param {string}       tag      - 元素 tagName
 * @param {boolean}      isPseudo - 是否为物化伪元素
 * @param {Element|null} origEl   - 原始 DOM 元素
 * @returns {{ tag: string, type?: string, value: string, placeholder?: string, checked?: boolean } | null}
 */
function getFormMeta(tag, isPseudo, origEl) {
  if (isPseudo || origEl === null) return null;

  if (tag === 'INPUT') {
    return {
      tag: 'INPUT',
      type: (origEl.type || 'text').toLowerCase(),
      value: origEl.value ?? '',
      placeholder: origEl.placeholder ?? '',
      checked: origEl.checked ?? false,
    };
  } else if (tag === 'SELECT') {
    const idx = origEl.selectedIndex;
    const selectedText =
      idx >= 0 && origEl.options[idx] ? origEl.options[idx].text : '';

    return {
      tag: 'SELECT',
      value: selectedText,
    };
  } else if (tag === 'TEXTAREA') {
    return {
      tag: 'TEXTAREA',
      value: origEl.value ?? '',
      placeholder: origEl.placeholder ?? '',
      scrollTop: origEl.scrollTop ?? 0,
      scrollbarWidth: origEl.offsetWidth - origEl.clientWidth,
    };
  }

  return null;
}

/**
 * 解析元素节点，提取坐标、尺寸和样式。
 *
 * overflowClipAncestors 由调用方（traverseNode）传入——traverseNode 遍历时通过
 * clipAncestorCache 增量推导，避免每个节点向上重复遍历祖先链。
 *
 * @param {Element|null} origEl              - 原始 DOM 元素；伪元素传 null
 * @param {Element}      measEl              - iframe 内的克隆元素（用于测量）
 * @param {DOMRect}      rootRect            - 根元素边界（坐标原点）
 * @param {CSSStyleDeclaration} style        - 当前遍历已读取的样式
 * @param {DOMRect}      rect                - 当前遍历已测量的矩形
 * @param {Object}       tableCache          - buildTableCache() 返回的缓存
 * @param {Array}        overflowClipAncestors - 已推导好的 clip 祖先数组
 * @returns {Object} 元素节点 {type, x, y, width, height, style, ...}
 */
function parseElement({
  origEl,
  measEl,
  rootRect,
  style,
  rect,
  tableCache,
  overflowClipAncestors,
}) {
  // 检测是否是物化的伪元素
  const isPseudo = measEl.hasAttribute('data-pseudo');

  // 复用测量位置（伪元素的位置仍由浏览器自然布局决定）
  const x = rect.left - rootRect.left;
  const y = rect.top - rootRect.top;

  // origEl 对伪元素为 null（原始 DOM 中不存在对应节点），回退到 measEl.tagName
  const tag = origEl ? origEl.tagName : measEl.tagName;

  // collapse 检测：只算一次，同时供 borderOverrides 和 collapseCell 使用
  const collapseCell =
    CELL_TAGS.has(tag) && !isPseudo && isCollapseTable(measEl, tableCache);

  // border-collapse 去重：上邻有 bottom 则抑制自身 top；左邻有 right 则抑制自身 left。
  // 两个方向均用坐标匹配，正确处理 colspan/rowspan。跨页安全。
  // cellRect 直接复用上方已测量的 rect，避免重复触发 layout。
  const borderOverrides = resolveCellBorderOverrides({
    isCollapse: collapseCell,
    measEl,
    cellRect: rect,
    tableCache,
  });
  const borderStyle = resolveBorderStyle(style, borderOverrides);

  const { cellRectMap } = tableCache;

  const rs = getCellRowSpan(tag, isPseudo, origEl);
  const formMeta = getFormMeta(tag, isPseudo, origEl);
  const pdfFont = measEl.getAttribute('pdf-font') ?? null;

  return {
    type: isPseudo ? 'pseudo-element' : 'element',
    pseudoType: isPseudo ? measEl.getAttribute('data-pseudo') : undefined,
    tag,
    x,
    y,
    width: rect.width,
    height: rect.height,
    ...(tag === 'TR' && isPseudo === false
      ? { rowBackgroundRects: getRowBackgroundRects(measEl, rect, cellRectMap) }
      : {}),
    rowSpanChildMaxHeight: calcRowSpanChildMaxHeight(
      tag,
      isPseudo,
      measEl,
      cellRectMap,
    ),
    rowSpan: rs,
    pageBreak: origEl ? getPageBreak(origEl) : null,
    _el: getMediaEl(origEl, measEl),
    _origEl: origEl,
    collapseCell,
    overflowClipAncestors,
    formMeta,
    pdfFont,
    style: {
      backgroundColor: style.backgroundColor,
      backgroundImage: style.backgroundImage,
      backgroundSize: style.backgroundSize,
      backgroundPosition: style.backgroundPosition,
      backgroundRepeat: style.backgroundRepeat,
      color: style.color,
      fontSize: style.fontSize,
      fontFamily: style.fontFamily,
      fontWeight: style.fontWeight,
      fontStyle: style.fontStyle,
      textAlign: style.textAlign,
      lineHeight: style.lineHeight,
      textDecoration: style.textDecoration,
      ...borderStyle,
      borderTopLeftRadius: style.borderTopLeftRadius,
      borderTopRightRadius: style.borderTopRightRadius,
      borderBottomLeftRadius: style.borderBottomLeftRadius,
      borderBottomRightRadius: style.borderBottomRightRadius,
      display: style.display,
      overflow: style.overflow,
      paddingTop: style.paddingTop,
      paddingLeft: style.paddingLeft,
      opacity: style.opacity,
    },
  };
}

/**
 * 处理跨行文本：逐字符分析，按 Y 轴重叠分组
 *
 * 关键：Range 的 setStart/setEnd 下标必须对应 textNode 的原始文本（raw），
 * 而不是规范化后的文本，否则下标错位导致坐标测量偏差。
 * 每行字符收集后再做一次 white-space 规范化，与浏览器渲染行为一致。
 *
 * @param {object} opts
 * @param {Text}   opts.textNode              - 原始 DOM 文本节点（用于 Range 定位）
 * @param {string} opts.raw                   - 文本节点原始内容（与 textNode offset 一一对应）
 * @param {Range}  opts.docRange              - 复用的 Range 对象
 * @param {DOMRect} opts.rootRect             - 克隆根元素 getBoundingClientRect()
 * @param {object} opts.nodeStyle             - 父元素 computedStyle 快照
 * @param {string|null} opts.pdfFont          - pdf-font 属性值
 * @param {Element} opts.origParent           - 原始树父元素（用于 _origEl）
 * @param {Array}  opts.overflowClipAncestors - overflow:hidden 祖先链
 * @returns {Array} 文本节点列表
 */
function processMultilineText({
  textNode,
  raw,
  docRange,
  rootRect,
  nodeStyle,
  pdfFont,
  origParent,
  overflowClipAncestors,
}) {
  const nodes = [];
  // ponytail: O(chars×lines) 线性扫描行分组；段落通常 2-5 行，无感。
  // 若遇到超长代码块需优化，改用 roundedTop Map（需处理 ±1px 容差边界）。
  const lineGroups = [];

  // 逐字符分析并按行分组（用 raw 的下标对应 textNode offset）
  for (let charIdx = 0; charIdx < raw.length; charIdx += 1) {
    docRange.setStart(textNode, charIdx);
    docRange.setEnd(textNode, charIdx + 1);
    const charRects = docRange.getClientRects();

    if (!charRects || charRects.length === 0) continue;

    const charRect = charRects[0];

    // 查找该字符属于哪一行（通过 Y 坐标判断，容差 2px）
    let lineGroup = lineGroups.find((g) => Math.abs(g.top - charRect.top) < 2);

    if (lineGroup) {
      // 扩展该行的边界矩形
      lineGroup.left = Math.min(lineGroup.left, charRect.left);
      lineGroup.right = Math.max(lineGroup.right, charRect.right);
      lineGroup.bottom = Math.max(lineGroup.bottom, charRect.bottom);
      lineGroup.height = Math.max(lineGroup.height, charRect.height);
    } else {
      lineGroup = {
        top: charRect.top,
        left: charRect.left,
        right: charRect.right,
        bottom: charRect.bottom,
        height: charRect.height,
        chars: [],
      };
      lineGroups.push(lineGroup);
    }

    lineGroup.chars.push(raw[charIdx]);
  }

  // 为每一行创建文本节点
  for (const group of lineGroups) {
    if (group.chars.length === 0) continue;

    // 每行独立做 white-space 规范化（不含 \u00a0），与浏览器 white-space:normal 行为一致
    const lineText = group.chars
      .join('')
      .replace(/[ \t\r\n\f]+/g, ' ')
      .trim();
    if (!lineText) continue;

    nodes.push({
      type: 'text',
      tag: '#text',
      text: lineText,
      x: group.left - rootRect.left,
      y: group.top - rootRect.top,
      width: group.right - group.left,
      height: group.height,
      style: nodeStyle,
      pdfFont,
      _origEl: origParent,
      overflowClipAncestors,
    });
  }

  return nodes;
}

/**
 * 解析文本节点，规范化空白字符，测量坐标
 *
 * 用 `raw.replace(/\s+/g, ' ').trim()` 折叠 HTML 源码里的多余空白，
 * 与浏览器 white-space:normal 渲染行为保持一致。
 *
 * @param {object}  opts
 * @param {Text}    opts.textNode              - 原始 DOM 文本节点
 * @param {Element} opts.measParent            - 克隆树父元素（用于测量坐标和读取样式）
 * @param {DOMRect} opts.rootRect              - 克隆根元素 getBoundingClientRect()
 * @param {CSSStyleDeclaration} opts.style    - 当前父元素已读取的样式
 * @param {Range} opts.docRange               - 本次解析复用的 Range
 * @param {Element} opts.origParent            - 原始树父元素（用于 _origEl）
 * @param {Array}   opts.overflowClipAncestors - overflow:hidden 祖先链
 * @returns {Array} 文本节点列表（单行返回长度为 1 的数组，多行返回多个）
 */
function parseTextNode({
  textNode,
  measParent,
  rootRect,
  style,
  docRange,
  origParent,
  overflowClipAncestors,
}) {
  const raw = textNode.textContent;

  if (raw && raw.trim()) {
    // 规范化文本：折叠 HTML 源码里的连续普通空白（不含 \u00a0），与浏览器 white-space:normal 行为一致
    // \u00a0（&nbsp;）是不可折叠空格，浏览器不会折叠，须单独保留
    const normalizedText = raw.replace(/[ \t\r\n\f]+/g, ' ').trim();

    // 读取 pdf-font 属性（已在 document-cloner.js 的 enhanceCloneRoot 中传播）
    const pdfFont = measParent.getAttribute('pdf-font');

    const nodeStyle = {
      color: style.color,
      fontSize: style.fontSize,
      fontFamily: style.fontFamily,
      fontWeight: style.fontWeight,
      fontStyle: style.fontStyle,
      textAlign: style.textAlign,
      lineHeight: style.lineHeight,
      textDecoration: style.textDecoration,
      direction: style.direction,
      opacity: style.opacity,
    };

    // 测量整个文本节点的坐标
    docRange.setStart(textNode, 0);
    docRange.setEnd(textNode, raw.length);
    const rects = docRange.getClientRects();

    if (rects && rects.length > 0) {
      // 多行文本处理：当文本换行时，getClientRects() 返回多个 rect
      // 需要逐字符分析，确定每个字符属于哪一行
      if (rects.length > 1) {
        return processMultilineText({
          textNode,
          raw, // 原始文本：用于 Range 下标（必须与 textNode offset 一一对应）
          docRange,
          rootRect,
          nodeStyle,
          pdfFont,
          origParent,
          overflowClipAncestors,
        });
      }

      // 单行文本：直接使用第一个 rect
      const r = rects[0];
      if (r.width > 0 && r.height > 0) {
        return [
          {
            type: 'text',
            tag: '#text',
            text: normalizedText,
            x: r.left - rootRect.left,
            y: r.top - rootRect.top,
            width: r.width,
            height: r.height,
            style: nodeStyle,
            pdfFont,
            _origEl: origParent,
            overflowClipAncestors,
          },
        ];
      }
    }
  }

  return [];
}

/**
 * 初始化 DFS 遍历上下文。
 *
 * @param {Element} cloneRoot - iframe 内的克隆根元素
 * @returns {{ measWin, rootRect, tableCache, clipAncestorCache, docRange, nodes }}
 */
function initTraversal(cloneRoot) {
  const measWin = cloneRoot.ownerDocument.defaultView;
  const rootRect = cloneRoot.getBoundingClientRect();
  const tableCache = buildTableCache(cloneRoot, measWin);
  // clipAncestorCache: measEl → 该节点的子节点所应看到的 clip 祖先数组
  // （即：当前节点若是 clip 祖先则 prepend 自身，否则复用父节点数组）
  const clipAncestorCache = new WeakMap();
  // 根节点不是 clip 上下文，初始化为空数组
  clipAncestorCache.set(cloneRoot, []);

  return {
    measWin,
    rootRect,
    tableCache,
    clipAncestorCache,
    docRange: null,
    nodes: [],
  };
}

/**
 * DFS 遍历一个节点及其子树，解析后追加到 ctx.nodes。
 *
 * ## overflow clip 祖先缓存（clipAncestorCache）
 *
 * traverseNode 是深度优先，父节点先于子节点处理。每个节点遍历时：
 *   1. 从父节点的 clipAncestorCache 取已有祖先数组（O(1)）
 *   2. 判断当前节点自身是否是 clip 祖先：
 *      - 是 → 把自身 entry prepend 到父节点数组，得到子节点应看到的祖先链
 *      - 否 → 直接复用父节点数组（共享引用，零分配）
 *   3. 将结果存入 clipAncestorCache 供子节点使用
 *
 * 这样每个节点只需一次 shouldCollectAsClipAncestor 判断（O(1)），
 * 彻底替代原来对每个节点向上完整遍历祖先链的 O(depth) 做法。
 * getBoundingClientRect / getComputedStyle 只在实际是 clip 祖先时才调用。
 *
 * @param {Element|null} origEl - 原始 DOM 元素；物化伪元素传 null
 * @param {Element}      measEl - iframe 内的克隆元素
 * @param {object}       ctx    - initTraversal() 返回的遍历上下文
 */
function traverseNode(origEl, measEl, ctx) {
  const { measWin, rootRect, tableCache, clipAncestorCache, nodes } = ctx;

  // origEl 为 null 表示物化的伪元素（原始 DOM 中不存在对应节点）
  if (origEl && SKIP_TAGS.has(origEl.tagName)) return;

  const style = measWin.getComputedStyle(measEl);
  if (!isVisible(style)) return;

  const rect =
    tableCache.cellRectMap.get(measEl) ?? measEl.getBoundingClientRect();

  // 从父节点缓存取祖先数组（父节点保证先于当前节点遍历）
  const parentAncestors = clipAncestorCache.get(measEl.parentElement) ?? [];

  // 当前节点是否是 clip 祖先？是则 prepend 自身 entry（子节点需要看到它）
  let childAncestors;
  if (shouldCollectAsClipAncestor(measEl, style)) {
    childAncestors = [makeClipEntry(style, rect, rootRect), ...parentAncestors];
  } else {
    childAncestors = parentAncestors;
  }

  clipAncestorCache.set(measEl, childAncestors);

  // 当前节点的 overflowClipAncestors = 父节点视角的祖先数组
  nodes.push(
    parseElement({
      origEl,
      measEl,
      rootRect,
      style,
      rect,
      tableCache,
      overflowClipAncestors: parentAncestors,
    }),
  );
  const measChildren = measEl.childNodes;
  // 伪元素没有原始子节点，origChildren 为空 NodeList
  const origChildren = origEl ? origEl.childNodes : [];

  // 跟踪原始子节点位置（跳过 iframe 中添加的伪元素 span）
  let origIndex = 0;

  /**
   * 跳过克隆时移除的忽略元素，推进到目标节点类型。
   * @param {number} nodeType - 目标节点类型
   * @returns {void}
   */
  function advanceOrig(nodeType) {
    while (origIndex < origChildren.length) {
      const child = origChildren[origIndex];
      const isIgnored =
        child.nodeType === Node.ELEMENT_NODE &&
        child.hasAttribute('htmlpdf-ignore');
      if (child.nodeType === nodeType && isIgnored === false) {
        break;
      }

      origIndex += 1;
    }
  }

  /**
   * 复用当前元素样式和解析 Range，将文本节点追加到结果。
   * @param {Text} measChild - 克隆文本节点
   * @param {Element|null} origParent - 原始父元素
   * @returns {void}
   */
  function pushTextNodes(measChild, origParent) {
    if (measChild.textContent && measChild.textContent.trim()) {
      ctx.docRange ??= measWin.document.createRange();
    }

    const textNodes = parseTextNode({
      textNode: measChild,
      measParent: measEl,
      rootRect,
      style,
      docRange: ctx.docRange,
      origParent,
      overflowClipAncestors: childAncestors,
    });
    for (const n of textNodes) nodes.push(n);
  }

  for (let i = 0; i < measChildren.length; i += 1) {
    const measChild = measChildren[i];

    if (measChild.nodeType === Node.ELEMENT_NODE) {
      if (measChild.hasAttribute('data-pseudo')) {
        // 物化的伪元素在原始 DOM 中不存在，origEl 传 null 以满足 _origEl 契约
        // （_origEl 仅用于 contains()/matchesSelector()，伪元素不参与这两类判断）
        traverseNode(null, measChild, ctx);
      } else {
        // 普通元素：从 origChildren 中找对应节点
        advanceOrig(Node.ELEMENT_NODE);
        if (origIndex < origChildren.length) {
          traverseNode(origChildren[origIndex], measChild, ctx);
          origIndex += 1;
        }
      }
    } else if (measChild.nodeType === Node.TEXT_NODE) {
      if (origEl === null) {
        // 伪元素上下文：无 origChildren，直接解析
        // _origEl 传 null（伪元素文本不参与 contains/matchesSelector 判断）
        pushTextNodes(measChild, null);
      } else {
        // 普通元素：从 origChildren 中找对应文本节点
        advanceOrig(Node.TEXT_NODE);
        if (origIndex < origChildren.length) {
          pushTextNodes(measChild, origEl);
          origIndex += 1;
        }
      }
    }
  }
}

/**
 * 解析 DOM 树，返回扁平化节点列表（含坐标、样式、分页信息）。
 *
 * @param {Element} element   - 原始根元素
 * @param {Element} cloneRoot - iframe 内的克隆根元素（用于测量）
 * @returns {Array} 扁平化节点列表
 */
export function parseNodes(element, cloneRoot) {
  const ctx = initTraversal(cloneRoot);
  traverseNode(element, cloneRoot, ctx);

  return ctx.nodes;
}
