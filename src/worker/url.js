const workerUrl = new URL('./htmlpdf.worker.js', import.meta.url).href;

/**
 * 获取构建阶段关联的独立 Worker 资源地址，不加载资源
 * @returns {string} Worker 资源地址
 */
export function getWorkerUrl() {
  return workerUrl;
}
