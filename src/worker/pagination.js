import { streamPaginate } from '../core/stream-pagination';
import { getPageBreakLines } from '../core/page-break-lines';

/**
 * 保存纯数据祖先关系，供原分页算法进行身份和包含关系判断。
 */
class PaginationElement {
  /**
   * 初始化祖先链接。
   * @returns {PaginationElement} 关系节点
   */
  constructor() {
    this.parentElement = null;
  }

  /**
   * 按祖先链接判断包含关系，不访问浏览器 DOM。
   * @param {PaginationElement|null} element - 待检查的关系节点
   * @returns {boolean} 是否包含自身或后代
   */
  contains(element) {
    for (let ancestor = element; ancestor; ancestor = ancestor.parentElement) {
      if (ancestor === this) return true;
    }

    return false;
  }
}

/**
 * 提取分页所需坐标、祖先身份和已匹配的表格配置，不发送绘制资源。
 * @param {Object} input - 主线程节点、上下文及表格映射
 * @returns {Object} 可结构化克隆的分页输入
 */
export function preparePaginationSnapshot({
  nodes,
  ctx,
  repeatHeader,
  pageBreakBorderMap,
}) {
  const elementIds = new Map();
  const parents = [];
  for (const { _origEl } of nodes) {
    for (let element = _origEl; element; element = element.parentElement) {
      if (elementIds.has(element)) break;

      elementIds.set(element, parents.length);
      parents.push(element);
    }
  }

  const nodeIds = new Map(nodes.map((node, id) => [node, id]));
  const metas = [];
  const metaIds = new Map();
  const data = nodes.map((node, nodeId) => {
    const {
      type,
      tag,
      y,
      height,
      pageBreak,
      rowSpan,
      rowSpanChildMaxHeight,
      rowBackgroundRects,
      _origEl,
    } = node;
    const meta = repeatHeader?.getHeaderMetaForNode(node);
    if (meta && metaIds.has(meta) === false) {
      metaIds.set(meta, metas.length);
      metas.push({
        headerNodeId: nodeIds.get(meta.headerNode),
        headerChildrenIds: meta.headerChildren.map((child) =>
          nodeIds.get(child),
        ),
        firstDataTRId: nodeIds.get(meta.firstDataTR) ?? null,
      });
    }

    return {
      nodeId,
      type,
      tag,
      y,
      height,
      pageBreak,
      rowSpan,
      rowSpanChildMaxHeight,
      rowBackgroundRects,
      elementId: elementIds.get(_origEl) ?? null,
      metaId: meta ? metaIds.get(meta) : null,
      border: pageBreakBorderMap.get(node),
    };
  });

  return {
    nodes: data,
    parents: parents.map(
      (element) => elementIds.get(element.parentElement) ?? null,
    ),
    metas,
    contentHeightPx: ctx.contentHeightPx,
  };
}

/**
 * 在 Worker 重建关系图，复用原分页与闭合线算法并返回节点 ID 计划。
 * @param {Object} snapshot - 纯数据分页输入
 * @returns {Object} 页数、placement 和闭合线计划
 */
export function paginateWorkerSnapshot(snapshot) {
  const { parents, metas, contentHeightPx } = snapshot;
  const elements = parents.map(() => new PaginationElement());
  parents.forEach((parentId, id) => {
    elements[id].parentElement = parentId === null ? null : elements[parentId];
  });
  const nodes = snapshot.nodes.map(({ elementId, ...node }) => ({
    ...node,
    _origEl: elementId === null ? null : elements[elementId],
  }));
  const headerMetas = metas.map(
    ({ headerNodeId, headerChildrenIds, firstDataTRId }) => ({
      headerNode: nodes[headerNodeId],
      headerChildren: headerChildrenIds.map((id) => nodes[id]),
      firstDataTR: firstDataTRId === null ? null : nodes[firstDataTRId],
    }),
  );
  const repeatHeader =
    headerMetas.length > 0
      ? { getHeaderMetaForNode: (node) => headerMetas[node.metaId] ?? null }
      : null;
  const ctx = { contentHeightPx };
  const pageBreakBorderMap = new Map();
  for (const node of nodes) {
    if (node.border) pageBreakBorderMap.set(node, node.border);
  }
  const { totalPages, allPlacements } = streamPaginate({
    nodes,
    ctx,
    repeatHeader,
  });
  const linesByPage = getPageBreakLines({
    nodes,
    ctx,
    allPlacements,
    pageBreakBorderMap,
  });

  return {
    totalPages,
    placements: allPlacements.map(({ node, ...placement }) => ({
      ...placement,
      nodeId: node.nodeId,
      y: node.y,
    })),
    closingLines: [...linesByPage].flatMap(([page, lines]) =>
      lines.map(({ node, ...line }) => ({
        ...line,
        page,
        nodeId: node.nodeId,
      })),
    ),
  };
}

/**
 * 将 Worker 返回的节点 ID 重新关联原节点，保留 Canvas 和 DOM 绘制资源。
 * @param {Object} plan - Worker 分页计划
 * @param {Array} nodes - 主线程原节点
 * @returns {Object} 共用绘制层的分页输入
 */
export function restorePaginationPlan(plan, nodes) {
  const { totalPages, placements, closingLines } = plan;
  const spillClosingLinesByPage = new Map();
  for (const { page, nodeId, ...line } of closingLines) {
    if (spillClosingLinesByPage.has(page) === false) {
      spillClosingLinesByPage.set(page, []);
    }

    spillClosingLinesByPage.get(page).push({ ...line, node: nodes[nodeId] });
  }

  return {
    totalPages,
    allPlacements: placements.map(({ nodeId, y, ...placement }) => ({
      ...placement,
      node:
        placement.type === 'repeat-header' ||
        placement.type === 'repeat-header-child'
          ? { ...nodes[nodeId], y }
          : nodes[nodeId],
    })),
    spillClosingLinesByPage,
  };
}
