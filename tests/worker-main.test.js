import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { htmlpdf } from '../src/main.js';
import { paginateWorkerSnapshot } from '../src/worker/pagination.js';

const mocks = vi.hoisted(() => ({
  cloneDocument: vi.fn(async () => ({ iframe: {}, cloneRoot: {} })),
  destroyDocument: vi.fn(),
  injectFontsToJsPDF: vi.fn(async () => {}),
  renderDocument: vi.fn(),
  streamPaginate: vi.fn(() => ({ totalPages: 1, allPlacements: [] })),
  getPageBreakLines: vi.fn(() => new Map()),
}));
const workerAsset = vi.hoisted(() => ({ url: '', sequence: 0 }));
vi.mock('../src/worker/url.js', () => ({
  getWorkerUrl: () => workerAsset.url,
}));

vi.mock('../src/core', async () => {
  const { initContext, createContext } = await import('../src/core/context.js');
  const { renderHeaderFooter } = await import('../src/core/page.js');

  return {
    initContext,
    createContext,
    ...mocks,
    parseNodes: () => [],
    preloadImages: async () => {},
    initRepeatHeader: () => null,
    getPageBreakLinesMap: () => new WeakMap(),
    renderHeaderFooter,
  };
});
vi.mock('../src/render/document', () => ({
  renderDocument: mocks.renderDocument,
}));

const element = { getBoundingClientRect: () => ({ width: 800 }) };
beforeEach(() => {
  workerAsset.sequence += 1;
  workerAsset.url = `/dispatch-worker-${workerAsset.sequence}.js`;
});
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('htmlpdf Worker dispatch', () => {
  it('does not create a Worker by default or when explicitly disabled', async () => {
    const constructor = vi.fn();
    vi.stubGlobal('Worker', constructor);
    await htmlpdf(element);
    const progress = vi.fn();
    await htmlpdf(element, { worker: false, onProgress: progress });
    expect(constructor).not.toHaveBeenCalled();
    expect(mocks.renderDocument).toHaveBeenCalledTimes(2);
    expect(mocks.streamPaginate).toHaveBeenCalledTimes(2);
    expect(mocks.getPageBreakLines).toHaveBeenCalledTimes(2);
    expect(mocks.injectFontsToJsPDF).toHaveBeenCalledTimes(2);
    expect(mocks.destroyDocument).toHaveBeenCalledTimes(2);
    expect(progress.mock.calls.map(([event]) => event.stage)).toEqual([
      'clone',
      'images+fonts',
      'paginate',
      'render',
      'output',
    ]);
  });

  it.each(['header', 'footer', 'beforeOutput'])(
    'uses Worker pagination and a real main-thread document for %s',
    async (hook) => {
      const operations = [];
      vi.stubGlobal(
        'Worker',
        class {
          postMessage({ id, snapshot, operation }) {
            operations.push(operation);
            expect(operation).toBe('paginate');
            const plan = paginateWorkerSnapshot(structuredClone(snapshot));
            queueMicrotask(() =>
              this.onmessage({ data: { id, type: 'result', plan } }),
            );
          }
        },
      );
      const callback = vi.fn((doc) => {
        expect(doc.internal.getNumberOfPages()).toBe(1);
        doc.text('Callback content', 10, 10);
      });
      const options =
        hook === 'beforeOutput'
          ? { beforeOutput: callback }
          : { [hook]: { height: 12, render: callback } };
      const output = await htmlpdf(element, {
        ...options,
        worker: true,
        compress: false,
        output: 'arraybuffer',
      });
      expect(new TextDecoder().decode(output)).toContain('Callback content');
      expect(callback).toHaveBeenCalledOnce();
      expect(operations).toEqual(['paginate']);
      expect(mocks.streamPaginate).not.toHaveBeenCalled();
      expect(mocks.getPageBreakLines).not.toHaveBeenCalled();
      expect(mocks.renderDocument).toHaveBeenCalledOnce();
      expect(mocks.injectFontsToJsPDF).toHaveBeenCalledOnce();
      expect(mocks.destroyDocument).toHaveBeenCalledOnce();
    },
  );

  it('awaits asynchronous beforeOutput and preserves document callback errors', async () => {
    vi.stubGlobal(
      'Worker',
      class {
        postMessage({ id, snapshot }) {
          const plan = paginateWorkerSnapshot(structuredClone(snapshot));
          queueMicrotask(() =>
            this.onmessage({ data: { id, type: 'result', plan } }),
          );
        }
      },
    );
    const progress = vi.fn();
    const bytes = await htmlpdf(element, {
      worker: true,
      output: 'arraybuffer',
      compress: false,
      onProgress: progress,
      beforeOutput: async (doc) => {
        await new Promise((resolve) => setTimeout(resolve, 0));
        doc.text('Async callback', 10, 10);
      },
    });
    expect(new TextDecoder().decode(bytes)).toContain('Async callback');
    expect(progress.mock.calls.map(([event]) => event.stage)).toEqual([
      'clone',
      'images+fonts',
      'paginate',
      'render',
      'output',
    ]);
    await expect(
      htmlpdf(element, {
        worker: true,
        header: {
          height: 12,
          render: () => {
            throw new Error('header failed');
          },
        },
      }),
    ).rejects.toThrow('header failed');
    await expect(
      htmlpdf(element, {
        worker: true,
        beforeOutput: async () => {
          throw new Error('output failed');
        },
      }),
    ).rejects.toThrow('output failed');
  });

  it('cleans up the iframe and delegates PDF registration and rendering', async () => {
    const bytes = new TextEncoder().encode('%PDF-').buffer;
    const operations = [];
    vi.stubGlobal(
      'Worker',
      class {
        postMessage({ id, snapshot, operation }) {
          operations.push(operation);
          if (operation === 'paginate') {
            const plan = paginateWorkerSnapshot(structuredClone(snapshot));
            queueMicrotask(() =>
              this.onmessage({ data: { id, type: 'result', plan } }),
            );

            return;
          }

          expect(snapshot.options.header.height).toBe(12);
          queueMicrotask(() => {
            this.onmessage({
              data: { id, type: 'progress', stage: 'render', progress: 0.9 },
            });
            this.onmessage({
              data: { id, type: 'progress', stage: 'output', progress: 1 },
            });
            this.onmessage({ data: { id, type: 'result', buffer: bytes } });
          });
        }
      },
    );
    const progress = vi.fn();
    const output = await htmlpdf(element, {
      worker: true,
      output: 'arraybuffer',
      header: { height: 12 },
      onProgress: progress,
    });
    expect(output).toBe(bytes);
    expect(operations).toEqual(['paginate', 'render']);
    expect(mocks.streamPaginate).not.toHaveBeenCalled();
    expect(mocks.getPageBreakLines).not.toHaveBeenCalled();
    expect(mocks.destroyDocument).toHaveBeenCalledOnce();
    expect(mocks.injectFontsToJsPDF).not.toHaveBeenCalled();
    expect(mocks.renderDocument).not.toHaveBeenCalled();
    expect(progress.mock.calls.map(([event]) => event.stage)).toEqual([
      'clone',
      'images+fonts',
      'paginate',
      'render',
      'output',
    ]);
  });
});
