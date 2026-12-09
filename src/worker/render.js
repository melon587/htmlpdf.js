import { createContext } from '../core/context';
import { injectFontsToJsPDF } from '../core/font-loader';
import { renderDocument } from '../render/document';

/**
 * 在无 DOM 环境重建文档，复用绘制层并输出 PDF 字节
 * @param {Object} snapshot - 纯数据渲染任务
 * @param {Function} reportProgress - 阶段完成通知
 * @returns {Promise<ArrayBuffer>} PDF 字节
 */
export async function renderWorkerSnapshot(snapshot, reportProgress) {
  const {
    rootWidth,
    options,
    fonts,
    nodes,
    placements,
    closingLines,
    resources,
  } = snapshot;
  const ctx = createContext(rootWidth, options);
  await injectFontsToJsPDF(ctx, fonts);
  const spillClosingLinesByPage = new Map();
  const pageBreakBorderMap = new Map();
  for (const { page, nodeId, offsetYpx, exitAtPx, border } of closingLines) {
    if (spillClosingLinesByPage.has(page) === false) {
      spillClosingLinesByPage.set(page, []);
    }

    const node = nodes[nodeId];
    spillClosingLinesByPage.get(page).push({ node, offsetYpx, exitAtPx });
    pageBreakBorderMap.set(node, border);
  }
  renderDocument({
    ctx,
    allPlacements: placements.map(
      ({ nodeId, rasterResources, ...placement }) => ({
        ...placement,
        node: nodes[nodeId],
        rasterResources: {
          image: rasterResources.image
            ? {
                ...rasterResources.image,
                dataUrl: resources[rasterResources.image.resourceId],
              }
            : null,
          gradients: rasterResources.gradients.map((layer) => ({
            ...layer,
            dataUrl: resources[layer.resourceId],
          })),
        },
      }),
    ),
    fonts,
    totalPages: snapshot.totalPages,
    spillClosingLinesByPage,
    pageBreakBorderMap,
  });
  reportProgress('render', 0.9);
  const buffer = ctx.doc.output('arraybuffer');
  reportProgress('output', 1);

  return buffer;
}
