import { afterEach, describe, expect, it, vi } from 'vitest';
import { htmlpdf } from '../src/main.js';

const mocks = vi.hoisted(() => ({
  cloneDocument: vi.fn(async () => ({ iframe: {}, cloneRoot: {} })),
  destroyDocument: vi.fn(),
  injectFontsToJsPDF: vi.fn(async () => {}),
  renderDocument: vi.fn(),
}));

vi.mock('../src/core', async () => {
  const { initContext, createContext } = await import('../src/core/context.js');

  return {
    initContext,
    createContext,
    ...mocks,
    parseNodes: () => [],
    preloadImages: async () => {},
    initRepeatHeader: () => null,
    getPageBreakLinesMap: () => new WeakMap(),
    streamPaginate: () => ({ totalPages: 1, allPlacements: [] }),
    getPageBreakLines: () => new Map(),
    renderHeaderFooter: () => {},
  };
});
vi.mock('../src/render/document', () => ({
  renderDocument: mocks.renderDocument,
}));

const element = { getBoundingClientRect: () => ({ width: 800 }) };
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('htmlpdf Worker dispatch', () => {
  it('does not create a Worker by default or when explicitly disabled', async () => {
    const constructor = vi.fn();
    vi.stubGlobal('Worker', constructor);
    await htmlpdf(element);
    await htmlpdf(element, { worker: false });
    expect(constructor).not.toHaveBeenCalled();
    expect(mocks.renderDocument).toHaveBeenCalledTimes(2);
  });

  it('rejects incompatible hooks before cloning the document', async () => {
    vi.stubGlobal('Worker', class {});
    await expect(
      htmlpdf(element, {
        worker: true,
        beforeOutput: () => {},
      }),
    ).rejects.toThrow('callbacks');
    expect(mocks.cloneDocument).not.toHaveBeenCalled();
  });

  it('cleans up the iframe and delegates PDF registration and rendering', async () => {
    const bytes = new TextEncoder().encode('%PDF-').buffer;
    vi.stubGlobal(
      'Worker',
      class {
        postMessage({ id, snapshot }) {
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
