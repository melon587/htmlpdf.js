import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createContext } from '../src/core/context.js';
import { prepareWorkerSnapshot } from '../src/worker/snapshot.js';
import { renderWorkerSnapshot } from '../src/worker/render.js';
import {
  convertWorkerOutput,
  renderInWorker,
  validateWorkerOptions,
} from '../src/worker/client.js';

const workers = [];
const workerAsset = vi.hoisted(() => ({ url: '' }));
vi.mock('../src/worker/url.js', () => ({
  getWorkerUrl: () => workerAsset.url,
}));
class MockWorker {
  constructor(url) {
    this.url = url;
    this.messages = [];
    this.terminate = vi.fn();
    workers.push(this);
  }
  postMessage(message) {
    this.messages.push(message);
  }
}

afterEach(() => vi.unstubAllGlobals());

describe('Worker snapshot and rendering', () => {
  it('strips DOM references, reuses node IDs and renders without a document', async () => {
    const node = {
      type: 'element',
      tag: 'DIV',
      x: 0,
      y: 0,
      width: 200,
      height: 20,
      _el: { invalid: () => {} },
      _origEl: { invalid: () => {} },
      overflowClipAncestors: [],
      style: { backgroundColor: '#ffffff', backgroundImage: 'none' },
    };
    const snapshot = await prepareWorkerSnapshot({
      ctx: createContext(800, {}, false),
      rootWidth: 800,
      options: {},
      allPlacements: [
        { node, page: 1, offsetYpx: 0 },
        { node, page: 2, offsetYpx: 0 },
      ],
      totalPages: 2,
      fonts: [],
      spillClosingLinesByPage: new Map(),
      pageBreakBorderMap: new WeakMap(),
    });
    expect(snapshot.nodes).toHaveLength(1);
    expect(snapshot.nodes[0]._origEl).toBeUndefined();
    expect(snapshot.placements.map((p) => p.nodeId)).toEqual([0, 0]);
    const tick = vi.fn();
    const bytes = await renderWorkerSnapshot(structuredClone(snapshot), tick);
    const pdf = new TextDecoder().decode(bytes);
    expect(pdf).toContain('%PDF-');
    expect(pdf).toContain('/Count 2');
    expect(tick.mock.calls).toEqual([
      ['render', 0.9],
      ['output', 1],
    ]);
    expect(node._el).toBeDefined();
  });

  it('prepares image crops and gradient layers on the main thread only', async () => {
    const context2d = {
      drawImage: vi.fn(),
      translate: vi.fn(),
      fillRect: vi.fn(),
      createLinearGradient: () => ({ addColorStop: vi.fn() }),
    };
    vi.stubGlobal('document', {
      createElement: () => ({
        getContext: () => context2d,
        toDataURL: () => 'data:image/png;base64,AA==',
      }),
    });
    const node = {
      type: 'element',
      tag: 'IMG',
      x: 0,
      y: 0,
      width: 100,
      height: 200,
      naturalWidth: 100,
      naturalHeight: 200,
      _srcCanvas: { invalid: () => {} },
      _srcFormat: 'PNG',
      overflowClipAncestors: [],
      style: { backgroundImage: 'linear-gradient(red, blue)' },
    };
    const snapshot = await prepareWorkerSnapshot({
      ctx: createContext(800, {}, false),
      rootWidth: 800,
      options: {},
      allPlacements: [{ node, page: 1, offsetYpx: 0 }],
      totalPages: 1,
      fonts: [],
      spillClosingLinesByPage: new Map(),
      pageBreakBorderMap: new WeakMap(),
    });
    expect(snapshot.resources).toHaveLength(1);
    const { rasterResources } = snapshot.placements[0];
    expect(rasterResources.image.resourceId).toBe(0);
    expect(rasterResources.gradients[0].resourceId).toBe(0);
    expect(snapshot.nodes[0]._srcCanvas).toBeUndefined();
    expect(context2d.drawImage).toHaveBeenCalled();
    expect(() => structuredClone(snapshot)).not.toThrow();
  });
});

describe('Worker client', () => {
  beforeEach(() => {
    workerAsset.url = `/worker-${workers.length}.js`;
    vi.stubGlobal('Worker', MockWorker);
  });

  it('accepts document callbacks for hybrid mode and checks Worker availability', () => {
    expect(() => validateWorkerOptions({})).not.toThrow();
    for (const options of [
      { beforeOutput: () => {} },
      { header: { render: () => {} } },
      { footer: { render: () => {} } },
    ]) {
      expect(() => validateWorkerOptions(options)).not.toThrow();
    }
    expect(() => validateWorkerOptions({})).not.toThrow();
    vi.stubGlobal('Worker', undefined);
    expect(() => validateWorkerOptions({})).toThrow('unavailable');
  });

  it('routes concurrent results by ID and forwards progress', async () => {
    const tick = vi.fn();
    const first = renderInWorker({}, tick);
    const second = renderInWorker({}, tick);
    const worker = workers.at(-1);
    const [a, b] = worker.messages;
    worker.onmessage({
      data: { id: a.id, type: 'progress', stage: 'render', progress: 0.9 },
    });
    const bytes = new ArrayBuffer(4);
    worker.onmessage({ data: { id: b.id, type: 'result', buffer: bytes } });
    worker.onmessage({ data: { id: a.id, type: 'result', buffer: bytes } });
    expect(await first).toBe(bytes);
    expect(await second).toBe(bytes);
    expect(tick).toHaveBeenCalledWith('render', 0.9, undefined);
    expect(worker.messages).toHaveLength(2);
  });

  it('rejects pending calls on crashes and recreates the worker', async () => {
    const task = renderInWorker({}, vi.fn());
    const rejection = expect(task).rejects.toThrow('failed');
    const crashed = workers.at(-1);
    crashed.onerror();
    await rejection;
    expect(crashed.terminate).toHaveBeenCalled();
    const next = renderInWorker({}, vi.fn());
    const recreated = workers.at(-1);
    expect(recreated).not.toBe(crashed);
    recreated.onmessage({
      data: { id: 1, type: 'result', buffer: new ArrayBuffer(0) },
    });
    await next;
  });

  it('propagates postMessage, rendering and callback errors', async () => {
    const task = renderInWorker({}, vi.fn());
    const worker = workers.at(-1);
    worker.onmessage({
      data: { id: 1, type: 'error', error: 'render failed' },
    });
    await expect(task).rejects.toThrow('render failed');
    worker.postMessage = () => {
      throw new Error('clone failed');
    };
    await expect(renderInWorker({}, vi.fn())).rejects.toThrow('clone failed');
    workerAsset.url = '/callback.js';
    const callbackTask = renderInWorker({}, () => {
      throw new Error('callback failed');
    });
    workers.at(-1).onmessage({
      data: { id: 1, type: 'progress', stage: 'render', progress: 0.9 },
    });
    await expect(callbackTask).rejects.toThrow('callback failed');
  });

  it('preserves supported output types', async () => {
    const buffer = new TextEncoder().encode('%PDF-').buffer;
    expect(convertWorkerOutput(buffer, 'arraybuffer')).toBe(buffer);
    const blob = convertWorkerOutput(buffer, 'blob');
    expect(blob.type).toBe('application/pdf');
    expect(await blob.text()).toBe('%PDF-');
    expect(convertWorkerOutput(buffer, 'dataurl')).toBe(
      'data:application/pdf;filename=generated.pdf;base64,JVBERi0=',
    );
  });
});
