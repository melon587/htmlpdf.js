import { getFontBase64 } from '../core/font-loader';
import { prepareImage } from '../render/image';
import {
  prepareBackgroundGradients,
  getBackgroundHeight,
} from '../render/background';

/**
 * 准备可结构化克隆的节点、绘制资源和闭合线，不修改原始节点
 * @param {Object} params - 分页完成后的渲染输入
 * @returns {Promise<Object>} Worker 渲染任务
 */
export async function prepareWorkerSnapshot({
  ctx,
  allPlacements,
  totalPages,
  spillClosingLinesByPage,
  pageBreakBorderMap,
  fonts,
  rootWidth,
  options,
}) {
  const nodes = [];
  const nodeIds = new Map();
  const placements = [];
  const resources = [];
  const resourceIds = new Map();
  for (const placement of allPlacements) {
    const {
      node,
      offsetYpx = 0,
      pageActualBottomPx,
      clipTopPx = 0,
    } = placement;
    const nodeId = addSnapshotNode(node, nodeIds, nodes);
    const adjustedNode = { ...node, y: node.y - offsetYpx };
    const clipBottom = pageActualBottomPx
      ? ctx.toMM(pageActualBottomPx - offsetYpx)
      : ctx.contentHeight;
    const rasterResources = { image: null, gradients: [] };
    const isVisible =
      adjustedNode.y >= 0 ||
      adjustedNode.y + getBackgroundHeight(adjustedNode) > 0;
    if (isVisible && node.type === 'element') {
      if (node.tag === 'IMG' || node.tag === 'CANVAS') {
        rasterResources.image =
          prepareImage({
            node: adjustedNode,
            ctx,
            offsetYpx,
          }) ?? null;
      }
    }

    if (isVisible && node.type !== 'text') {
      rasterResources.gradients = prepareBackgroundGradients({
        node: adjustedNode,
        ctx,
        clipTop: ctx.toMM(clipTopPx),
        clipBottom,
        isLastSpill: placement.isLastSpill,
      });
    }

    const { page, type, isLastSpill, dfsIndex, sortKey } = placement;
    if (rasterResources.image) {
      const { dataUrl, ...image } = rasterResources.image;
      rasterResources.image = {
        ...image,
        resourceId: addSnapshotResource(dataUrl, resourceIds, resources),
      };
    }

    rasterResources.gradients = rasterResources.gradients.map(
      ({ dataUrl, format }) => ({
        format,
        resourceId: addSnapshotResource(dataUrl, resourceIds, resources),
      }),
    );
    placements.push({
      page,
      type,
      isLastSpill,
      dfsIndex,
      sortKey,
      offsetYpx,
      pageActualBottomPx,
      clipTopPx,
      nodeId,
      rasterResources,
    });
  }

  const closingLines = [];
  for (const [page, lines] of spillClosingLinesByPage) {
    for (const { node, offsetYpx, exitAtPx } of lines) {
      closingLines.push({
        page,
        nodeId: addSnapshotNode(node, nodeIds, nodes),
        offsetYpx,
        exitAtPx,
        border: pageBreakBorderMap.get(node),
      });
    }
  }
  const resolvedFonts = await Promise.all(
    fonts.map(async (config) => ({
      ...config,
      fontBase64: await getFontBase64(config),
      fontUrl: undefined,
    })),
  );
  const { format, orientation, margin, compress, header, footer } = options;

  return {
    rootWidth,
    options: {
      format,
      orientation,
      margin,
      compress,
      header: { height: header?.height ?? 0 },
      footer: { height: footer?.height ?? 0 },
    },
    totalPages,
    nodes,
    resources,
    placements,
    closingLines,
    fonts: resolvedFonts,
  };
}

/**
 * 给节点分配快照 ID，剔除 DOM 与 Canvas 引用
 * @param {Object} node - 原节点
 * @param {Map} nodeIds - 原节点到 ID 的映射
 * @param {Array} nodes - 纯数据节点数组
 * @returns {number} 节点 ID
 */
function addSnapshotNode(node, nodeIds, nodes) {
  if (nodeIds.has(node)) {
    return nodeIds.get(node);
  }

  const data = Object.fromEntries(
    Object.entries(node).filter(
      ([key]) =>
        ['_el', '_origEl', '_srcCanvas', 'src'].includes(key) === false,
    ),
  );
  const id = nodes.length;
  nodes.push(data);
  nodeIds.set(node, id);

  return id;
}

/**
 * 对重复图片字节去重，placement 仅保留资源 ID
 * @param {string} dataUrl - 图片数据
 * @param {Map} resourceIds - 数据到资源 ID 的映射
 * @param {Array} resources - 资源数组
 * @returns {number} 资源 ID
 */
function addSnapshotResource(dataUrl, resourceIds, resources) {
  if (resourceIds.has(dataUrl)) {
    return resourceIds.get(dataUrl);
  }

  const id = resources.length;
  resourceIds.set(dataUrl, id);
  resources.push(dataUrl);

  return id;
}
