import { getWorkerUrl } from './url.js';

const clients = new Map();

/**
 * 校验显式 Worker 模式，不忽略已有 jsPDF 回调
 * @param {Object} options - 导出配置
 * @returns {void}
 */
export function validateWorkerOptions(options) {
  const { header, footer, beforeOutput } = options;
  if (typeof Worker === 'undefined') {
    throw new Error('[htmlpdf] Web Worker is unavailable.');
  }

  if (
    typeof header?.render === 'function' ||
    typeof footer?.render === 'function' ||
    typeof beforeOutput === 'function'
  ) {
    throw new Error(
      '[htmlpdf] Worker mode does not support header/footer render or ' +
        'beforeOutput callbacks. Use the main-thread mode for these callbacks.',
    );
  }
}

/**
 * 获取按 URL 复用的 Worker，崩溃时拒绝所有等待任务
 * @param {string} url - 同源 Worker 产物地址
 * @returns {Object} Worker 客户端
 */
function getWorkerClient(url) {
  if (clients.has(url)) {
    return clients.get(url);
  }

  const worker = new Worker(url);
  const pending = new Map();
  const client = { worker, pending, seq: 0 };
  worker.onmessage = ({ data }) => {
    const request = pending.get(data.id);
    if (request) {
      if (data.type === 'progress') {
        try {
          request.tick(data.stage, data.progress);
        } catch (error) {
          pending.delete(data.id);
          request.reject(error);
        }
      } else {
        pending.delete(data.id);
        if (data.type === 'result') {
          request.resolve(data.buffer);
        } else {
          request.reject(new Error(data.error));
        }
      }
    }
  };
  worker.onerror = worker.onmessageerror = () => {
    clients.delete(url);
    worker.terminate();
    for (const request of pending.values()) {
      request.reject(new Error('[htmlpdf] PDF Worker failed.'));
    }
    pending.clear();
  };
  clients.set(url, client);

  return client;
}

/**
 * 提交纯数据任务，不传递 DOM、函数或 jsPDF 实例
 * @param {Object} snapshot - 渲染快照
 * @param {Function} tick - 主线程进度回调
 * @returns {Promise<ArrayBuffer>} PDF 字节
 */
export function renderInWorker(snapshot, tick) {
  const client = getWorkerClient(getWorkerUrl());
  const { worker, pending } = client;
  client.seq += 1;
  const id = client.seq;

  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, tick });
    try {
      worker.postMessage({ id, snapshot });
    } catch (error) {
      pending.delete(id);
      reject(error);
    }
  });
}

/**
 * 将 Worker 返回的 PDF 字节转换为已有输出格式
 * @param {ArrayBuffer} buffer - PDF 字节
 * @param {string} output - 输出格式
 * @returns {Blob|string|ArrayBuffer} 导出结果
 */
export function convertWorkerOutput(buffer, output) {
  if (output === 'arraybuffer') {
    return buffer;
  }

  if (output === 'dataurl') {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 8192) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    }

    return `data:application/pdf;filename=generated.pdf;base64,${btoa(binary)}`;
  }

  return new Blob([buffer], { type: 'application/pdf' });
}
