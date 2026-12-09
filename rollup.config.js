import resolve from '@rollup/plugin-node-resolve';
import commonjs from '@rollup/plugin-commonjs';
import json from '@rollup/plugin-json';
import terser from '@rollup/plugin-terser';
import { rollup } from 'rollup';

const isProd = process.env.MINIFY === 'true';

/**
 * 创建主库和 Worker 共用的依赖打包插件
 * @returns {Array} Rollup 插件列表
 */
function createPlugins() {
  return [
    resolve({ exportConditions: ['browser', 'module', 'import', 'default'] }),
    json(),
    commonjs({ include: 'node_modules/**' }),
    isProd && terser(),
  ].filter(Boolean);
}

/**
 * 独立打包 Worker 并建立可被宿主构建工具识别的资源引用
 * @returns {Object} Rollup 插件
 */
function bundleWorker() {
  let workerReference;

  return {
    name: 'htmlpdf-worker-asset',
    /**
     * 生成独立 Worker 及映射，并跟踪其源码依赖
     * @returns {Promise<void>} 构建完成
     */
    async buildStart() {
      const bundle = await rollup({
        input: 'src/worker/entry.js',
        plugins: createPlugins(),
      });
      try {
        for (const file of bundle.watchFiles) this.addWatchFile(file);
        const { output } = await bundle.generate({
          format: 'iife',
          sourcemap: true,
          sourcemapFile: 'dist/htmlpdf.worker.js',
          inlineDynamicImports: true,
        });
        const [{ code, map }] = output;
        workerReference = this.emitFile({
          type: 'asset',
          fileName: 'htmlpdf.worker.js',
          source: `${code}\n//# sourceMappingURL=htmlpdf.worker.js.map\n`,
        });
        this.emitFile({
          type: 'asset',
          fileName: 'htmlpdf.worker.js.map',
          source: map.toString(),
        });
      } finally {
        await bundle.close();
      }
    },
    /**
     * 将资源定位模块关联到 Worker 产物
     * @param {string} code - 模块源码
     * @param {string} id - 模块路径
     * @returns {Object|null} 转换结果
     */
    transform(code, id) {
      if (id.replaceAll('\\', '/').endsWith('/src/worker/url.js')) {
        return {
          code: code.replace(
            "new URL('./htmlpdf.worker.js', import.meta.url).href",
            `import.meta.ROLLUP_FILE_URL_${workerReference}`,
          ),
          map: { mappings: '' },
        };
      }

      return null;
    },
  };
}

const library = {
  input: 'src/index.js',
  output: [
    {
      file: 'dist/htmlpdf.js',
      format: 'umd',
      name: 'htmlpdf',
      sourcemap: true,
      inlineDynamicImports: true,
    },
    {
      file: 'dist/htmlpdf.esm.js',
      format: 'esm',
      sourcemap: true,
      inlineDynamicImports: true,
    },
  ],
  plugins: [bundleWorker(), ...createPlugins()],
};

export default library;
