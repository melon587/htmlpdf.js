/* eslint-env worker */
import { renderWorkerSnapshot } from './render';

let queue = Promise.resolve();

/**
 * 串行消费任务，转移 PDF 字节并报告可恢复的任务错误
 * @param {MessageEvent} event - 渲染任务消息
 * @returns {void}
 */
self.onmessage = ({ data: { id, snapshot } }) => {
  queue = queue.then(async () => {
    try {
      const buffer = await renderWorkerSnapshot(snapshot, (stage, progress) => {
        self.postMessage({ id, type: 'progress', stage, progress });
      });
      self.postMessage({ id, type: 'result', buffer }, [buffer]);

      return;
    } catch (error) {
      self.postMessage({
        id,
        type: 'error',
        error: error instanceof Error ? error.message : String(error),
      });

      return;
    }
  });
};
