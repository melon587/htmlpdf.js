/* eslint-env worker */
import { renderWorkerSnapshot } from './render';
import { paginateWorkerSnapshot } from './pagination';

let queue = Promise.resolve();

/**
 * 串行消费任务，转移 PDF 字节并报告可恢复的任务错误
 * @param {MessageEvent} event - 渲染任务消息
 * @returns {void}
 */
self.onmessage = ({ data: { id, snapshot, operation = 'render' } }) => {
  queue = queue.then(async () => {
    try {
      const startedAt = performance.now();
      if (operation === 'paginate') {
        const plan = paginateWorkerSnapshot(snapshot);
        self.postMessage({
          id,
          type: 'result',
          plan,
          duration: performance.now() - startedAt,
        });

        return;
      }

      let lastStageAt = startedAt;
      const buffer = await renderWorkerSnapshot(snapshot, (stage, progress) => {
        const now = performance.now();
        self.postMessage({
          id,
          type: 'progress',
          stage,
          progress,
          duration: now - lastStageAt,
        });
        lastStageAt = performance.now();
      });
      self.postMessage(
        { id, type: 'result', buffer, duration: performance.now() - startedAt },
        [buffer],
      );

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
