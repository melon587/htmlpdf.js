import { renderNode } from './node';
import { drawSpillClosingLines } from './border';

/**
 * 按既有顺序绘制所有节点，再绘制表格跨页闭合线
 * @param {Object} params - 上下文、placement、字体及闭合线
 * @returns {void}
 */
export function renderDocument({
  ctx,
  allPlacements,
  fonts,
  totalPages,
  spillClosingLinesByPage,
  pageBreakBorderMap,
}) {
  const { doc, toMM } = ctx;
  let currentPage = 1;
  for (const placement of allPlacements) {
    while (placement.page > currentPage) {
      doc.addPage();
      currentPage += 1;
    }
    doc.setPage(placement.page);
    ctx.rasterResources = placement.rasterResources;
    renderNode({
      node: placement.node,
      ctx,
      offsetYpx: placement.offsetYpx,
      fonts,
      isLastSpill: placement.isLastSpill,
      pageActualBottomPx: placement.pageActualBottomPx,
      clipTopPx: placement.clipTopPx ?? 0,
    });
  }
  delete ctx.rasterResources;

  for (let page = 1; page <= totalPages; page += 1) {
    const spillLines = spillClosingLinesByPage.get(page);
    if (spillLines && spillLines.length > 0) {
      doc.setPage(page);
      for (const { node, offsetYpx, exitAtPx } of spillLines) {
        drawSpillClosingLines({
          node,
          ctx,
          clipBottom: toMM(exitAtPx - offsetYpx),
          pageBreakBorder: pageBreakBorderMap.get(node),
        });
      }
    }
  }
}
