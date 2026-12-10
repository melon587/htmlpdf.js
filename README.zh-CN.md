# htmlpdfx.js

[![npm version](https://img.shields.io/npm/v/htmlpdfx.js.svg)](https://www.npmjs.com/package/htmlpdfx.js) [![license](https://img.shields.io/npm/l/htmlpdfx.js.svg)](https://github.com/melon587/htmlpdf.js/blob/main/LICENSE)

[English](./README.md) | [中文文档](./README.zh-CN.md)

**直接在浏览器里把 HTML 导出为多页 PDF。**

[html2pdf.js](https://github.com/eKoopmans/html2pdf.js) 和 [html2canvas](https://github.com/niklasvh/html2canvas) 会先把页面画成图片，再把这张图嵌进 PDF。文字不能选中、不能搜索，小字号（尤其是中文）常常发糊。htmlpdfx.js 读取现有 DOM，写入真正的 PDF 文字：报价单、发票和报表里的文字可选中、可搜索，长表格跨页时表头会重复。不用搭 PDF 服务，也不用维护第二套模板。模型若把报价单、发票或报表写成 HTML，htmlpdfx.js 就在浏览器里把这段 HTML 排成 PDF。

**[在线试用](https://melon587.github.io/htmlpdf.js/demo.html)** · [官方文档](https://melon587.github.io/htmlpdf.js/)

```javascript
import { htmlpdf } from 'htmlpdfx.js';
const blob = await htmlpdf(document.getElementById('content'));
```

在演示页点击 **Download PDF**，打开导出的文件，翻页看看表头是否重复，也可以试着选中 PDF 里的文字。

---

### 为什么不用 Puppeteer？

Puppeteer 需要 Node.js 服务端，并携带完整浏览器二进制文件（约 300 MB）。htmlpdfx.js 完全运行在浏览器中——无需后端、无部署负担、无额外基础设施。

### 为什么不直接用 jsPDF？

jsPDF 有自己的布局 API，你需要专门学习它，还要维护一套独立的 PDF 模板与 HTML 并行，并手动保持同步。htmlpdfx.js 直接读取你现有的 DOM——你的 HTML 模板就是 PDF 模板。

## ✨ 特性

- 📄 **多页渲染** - 自动将内容拆分到多个 PDF 页面
- 🎨 **自定义字体** - 支持不同字重和样式的自定义字体族，包括多语言混排（如英文 + 中文 + 阿拉伯语）
- 🌍 **RTL/BiDi 支持** - 原生支持从右到左的语言（阿拉伯语、希伯来语），自动文本重排序
- 📑 **分页控制** - 使用 `page-break="before"` 或 `page-break="avoid"` 属性控制分页
- 🔁 **表头重复** - 使用 `repeat-header` 属性在每页自动重复表格表头
- 📐 **页眉页脚** - 可自定义页眉页脚，支持页码显示
- 🖼️ **跨页裁切** - 跨多页的图片和画布会自动裁切并在各页渲染
- 🎭 **伪元素** - 支持 `::before` 和 `::after` 伪元素的字符串内容
- 🌈 **线性渐变** - 渲染 CSS `linear-gradient()` 背景（支持上下左右方向、角度、多色停点）
- 🔲 **圆角边框** - 完整渲染 `border-radius`（圆角背景、边框和图片均支持）
- 🗜️ **压缩** - 内置 PDF 压缩支持
- 🎯 **基于内容的渲染** - 使用浏览器的计算布局（`getBoundingClientRect()`）捕获元素位置，支持 Flexbox、Grid 和大多数 CSS 布局

## 📦 安装

```bash
npm install htmlpdfx.js
```

## 🚀 快速开始

```javascript
import { htmlpdf } from 'htmlpdfx.js';

// 基础用法
const element = document.getElementById('content');
const blob = await htmlpdf(element);

// 下载 PDF
const a = document.createElement('a');
a.href = URL.createObjectURL(blob);
a.download = 'document.pdf';
a.click();
```

## 📖 使用示例

### 可选 Worker 模式

```javascript
const blob = await htmlpdf(element, {
  worker: true,
});
```

`worker` 默认 `false`，开启后才异步加载包内独立的 `dist/htmlpdf.worker.js`，后续复用，无需配置 URL。通过 script 标签使用时将 Worker 与主库同目录部署；ESM 产物提供 Vite/Webpack 可识别的静态 `new URL(..., import.meta.url)` 资源引用。需要 HTTP(S) 和允许 Worker 地址的 CSP；跨域 CDN 主库需注意 classic Worker 的同源限制。DOM 克隆、测量、表格选择器匹配及图片/渐变准备始终在主线程。

开启后根据文档回调自动选择执行模式：

| 配置 | Worker | 主线程 |
| --- | --- | --- |
| 无 `header.render`、`footer.render`、`beforeOutput` 函数 | 分页、重复表头渲染计划、跨页闭合线计算、jsPDF 字体注册、绘制、压缩与输出 | DOM 与绘制资源准备、输出格式转换 |
| 存在上述任一函数（混合模式） | 分页、重复表头渲染计划、跨页闭合线计算 | DOM 与资源准备、字体注册、正文绘制、全部文档回调、压缩与输出 |

混合模式中的回调仍接收真实 jsPDF 实例，支持现有绘图方法、插件及异步 `beforeOutput`，不序列化或忽略函数。仅设置页眉页脚 `height` 或提供 `onProgress` 不触发混合模式。`worker: false` 则全部走主线程。

不承诺导出更快：快照复制、通信和首次加载有成本，DOM 测量仍可能阻塞；混合模式的正文绘制与输出也仍可能阻塞主线程。可根据文档规模和回调需求自行选择是否开启。实现边界和迁移记录见仓库 `WORKER.md`，对比示例见 `examples/worker.html`。

### 基础配置

```javascript
const blob = await htmlpdf(element, {
  format: 'a4', // 页面格式：'a4'、'letter' 等
  orientation: 'portrait', // 'portrait'（纵向）或 'landscape'（横向）
  margin: 10, // 页边距（单位：px）
  compress: true, // 启用 PDF 压缩
  output: 'blob', // 输出格式：'blob'、'dataurl' 或 'arraybuffer'
});
```

### 元素级字体覆盖（`pdf-font`）

使用 `pdf-font` 属性为特定元素指定字体，不影响全局字体配置。适合文档中不同区域需要使用不同字体的场景。

> **前提**：`pdf-font` 中填写的字体名必须已在全局 `fonts` 配置中注册，否则该字体会被跳过并打印警告。

当 `pdf-font` 匹配到已配置的字体时，导出会把有效的字体列表同步到隐藏 iframe 中的克隆元素，用于布局测量。后代元素可继承或覆盖该设置，物化后的伪元素也会同步。原页面的字体样式不变，因此网页和 PDF 可以使用不同的字体。对于混排文本，浏览器根据注入的 `@font-face` 及由 `charRanges` 生成的 `unicode-range` 选择字体；字体文件需成功加载并覆盖相应字符。

**基础用法 — 为单个元素指定字体：**

```javascript
// 第一步：在全局 fonts 中注册字体
const blob = await htmlpdf(element, {
  fonts: [
    {
      fontFamily: 'Roboto',
      fontUrl: '/fonts/Roboto-Regular.ttf',
      isDefault: true,
    },
    {
      fontFamily: 'NotoSansCJK',
      fontUrl: '/fonts/NotoSansCJK-Regular.ttf',
      charRanges: [[0x4e00, 0x9fff]],
    },
  ],
});
```

```html
<!-- 第二步：在 HTML 中通过 pdf-font 指定该元素使用哪个已注册字体 -->
<!-- 该段落强制使用 NotoSansCJK，不受全局默认字体影响 -->
<p pdf-font="NotoSansCJK">你好世界</p>
```

**多字体 — 用于单个元素内的多语言混排：**

```html
<!-- 静态属性（逗号分隔） -->
<p pdf-font="Roboto,NotoSansCJK">Hello 你好</p>

<!-- Vue 动态绑定（数组） -->
<p :pdf-font="['Roboto', 'NotoSansCJK']">Hello 你好</p>
```

当指定多个字体时，配置了 `charRanges` 的字体会按字符范围精确匹配，第一个未配置 `charRanges` 的字体作为该元素的默认兜底字体。

**`pdf-font` 元素的优先级链：**

```
pdf-font 字体（有 charRanges）
  → pdf-font 字体（无 charRanges，作元素默认）
    → 全局 charRanges 字体
      → 全局 isDefault 字体
        → helvetica
```

**精细控制 — 结合 `pdf-font` 与 `charRanges`：**

全局配置使用 Roboto 作为默认字体，但某个段落全部是中文，希望直接用 NotoSansCJK 渲染而不走 charRanges 匹配：

```javascript
// 全局配置
fonts: [
  { fontFamily: 'Roboto', isDefault: true },
  { fontFamily: 'NotoSansCJK', charRanges: [[0x4e00, 0x9fff]] },
];
```

```html
<!-- 该段落以 NotoSansCJK 作为默认字体（无需每个字符走 charRanges 匹配） -->
<p pdf-font="NotoSansCJK">全中文段落，直接用 NotoSansCJK 渲染</p>
```

---

### 自定义字体

> 需要提供 `.ttf` 字体文件。可以从以下仓库获取现成字体：https://github.com/melon587/fonts.git

```javascript
const blob = await htmlpdf(element, {
  fonts: [
    {
      fontFamily: 'Roboto',
      fontUrl: 'https://example.com/fonts/roboto-regular.ttf',
      fontWeight: 400,
      fontStyle: 'normal',
      isDefault: true,
    },
    {
      fontFamily: 'Roboto',
      fontUrl: 'https://example.com/fonts/roboto-bold.ttf',
      fontWeight: 700,
      fontStyle: 'normal',
    },
  ],
});
```

### 多语言混排（英文 + 中文 + 阿拉伯语）

```javascript
const blob = await htmlpdf(element, {
  fonts: [
    {
      fontFamily: 'Roboto',
      fontUrl: 'https://example.com/Roboto-Regular.ttf',
      fontWeight: 400,
      fontStyle: 'normal',
      isDefault: true, // 英文和其他拉丁字符的默认字体
    },
    {
      fontFamily: 'NotoSansCJK',
      fontUrl: 'https://example.com/NotoSansCJK-Regular.ttf',
      fontWeight: 400,
      fontStyle: 'normal',
      charRanges: [
        [0x4e00, 0x9fff], // CJK 统一表意文字（中文）
      ],
    },
    {
      fontFamily: 'NotoSansArabic',
      fontUrl: 'https://example.com/NotoSansArabic-Regular.ttf',
      fontWeight: 400,
      fontStyle: 'normal',
      charRanges: [
        [0x0600, 0x06ff], // 阿拉伯语
        [0x0750, 0x077f], // 阿拉伯语补充
      ],
    },
  ],
});
```

### 页眉和页脚

`render` 回调中的 `headerHeight` / `footerHeight`（单位 mm）可帮助你将文字定位在页眉/页脚区域内，无需硬编码偏移量。

```javascript
const blob = await htmlpdf(element, {
  header: {
    height: 10, // 页眉高度（单位：mm）
    render(doc, { pageNumber, totalPages, pageWidth, margin, headerHeight }) {
      doc.setFont('noto-sans-sc'); // 渲染中文需先设置字体
      doc.setFontSize(9);
      // 在页眉区域（y=0 ~ y=headerHeight）内垂直居中
      const y = headerHeight * 0.65;
      doc.text('我的文档', margin, y);
      doc.text(
        `第 ${pageNumber} 页 / 共 ${totalPages} 页`,
        pageWidth - margin,
        y,
        {
          align: 'right',
        },
      );
    },
  },
  footer: {
    height: 8, // 页脚高度（单位：mm）
    render(
      doc,
      { pageNumber, totalPages, pageWidth, pageHeight, footerHeight },
    ) {
      doc.setFont('noto-sans-sc'); // 渲染中文需先设置字体
      doc.setFontSize(8);
      // 在页脚区域（y=pageHeight-footerHeight ~ y=pageHeight）内垂直居中
      const y = pageHeight - footerHeight * 0.35;
      doc.text(`${pageNumber} / ${totalPages}`, pageWidth / 2, y, {
        align: 'center',
      });
    },
  },
});
```

### 输出前钩子

通过 `beforeOutput`，在正文、页眉页脚全部绘制完成后，输出 PDF 数据前直接操作 jsPDF 实例：

```javascript
const blob = await htmlpdf(element, {
  beforeOutput: async (doc, { totalPages, ctx }) => {
    doc.setProperties({ title: '报价单' });
    for (let page = 1; page <= totalPages; page += 1) {
      doc.setPage(page);
      doc.setFont('helvetica');
      doc.setFontSize(10);
      doc.text('Reviewed', ctx.pageWidth - 10, 10, { align: 'right' });
    }
  },
});
```

每份 PDF 在 `ctx.output()` 内调用一次，支持同步和异步回调，异步操作完成后才输出。回调异常会让 `htmlpdf()` reject，返回值不参与输出。`totalPages` 直接使用分页结果的总页数；绘制前请显式 `setPage()`。增删页面不会重新分页或补画页眉页脚，修改后的页数通过 `doc.getNumberOfPages()` 获取。`ctx` 中的布局数据按只读使用。

### 忽略元素

添加 `htmlpdf-ignore`，导出时排除元素及其整棵子树：

```html
<div htmlpdf-ignore>页面正常显示，但不导出到 PDF</div>
```

忽略元素只从克隆文档移除，并在之后重新测量布局和分页，原始页面不变。元素自身不保留占位，剩余内容由浏览器重新布局；容器的固定宽高及其他 CSS 约束仍然生效。

按属性是否存在判断，`htmlpdf-ignore="false"` 也会忽略，取消忽略需要移除属性。导出根元素或其祖先被忽略时，`htmlpdf()` 会 reject。不提供 `ignoreElements` 回调或其他属性别名。

### 分页控制

```html
<!-- 在此元素前强制分页 -->
<div page-break="before">此内容从新页开始</div>

<!-- 避免在此元素内分页 -->
<div page-break="avoid">此内容不会被拆分到多页</div>
```

> **自动 avoid**：`TR`、`SVG` 和 `VIDEO` 元素无需设置任何属性，自动获得 `page-break="avoid"` 效果——这些元素永远不会被跨页截断。

### 表头重复

通过 `tables` 添加表格选择器和表头选择器：

```html
<table id="my-table">
  <thead id="my-table-header">
    <tr>
      <th>姓名</th>
      <th>邮箱</th>
      <th>部门</th>
    </tr>
  </thead>
  <tbody>
    <!-- 表格行... -->
  </tbody>
</table>
```

```javascript
const blob = await htmlpdf(element, {
  tables: [
    {
      selector: '#my-table',
      repeatHeader: '#my-table-header',
    },
  ],
});
```

### 伪元素

htmlpdf 支持 `::before` 和 `::after` 伪元素，但**仅支持字符串内容**：

```css
/* ✅ 支持：字符串内容 */
.icon::before {
  content: '✓ ';
  color: green;
}

.badge::after {
  content: 'NEW';
  background: red;
  color: white;
}

/* ✅ 支持：Unicode 转义 */
.star::before {
  content: '\2605'; /* ★ */
}

/* ❌ 不支持：计数器、attr()、url() */
.item::before {
  content: counter(item); /* 不支持计数器 */
}
```

**计数器的替代方案**：在导出前使用 JavaScript 生成编号元素：

```javascript
// 导出 PDF 前
document.querySelectorAll('.step-list li').forEach((li, index) => {
  const span = document.createElement('span');
  span.className = 'step-number';
  span.textContent = index + 1;
  li.insertBefore(span, li.firstChild);
});

// 然后导出
await htmlpdf(element);
```

## 📚 API 参考

### `htmlpdf(element, options)`

将 HTML 元素转换为 PDF。

#### 参数

- **element** `HTMLElement` - 要转换的 DOM 元素
- **options** `Object` - 配置选项

#### 选项

| 选项 | 类型 | 默认值 | 描述 |
| --- | --- | --- | --- |
| `output` | `string` | `'blob'` | 输出格式：`'blob'`、`'dataurl'` 或 `'arraybuffer'` |
| `format` | `string` | `'a4'` | 页面格式（任何 jsPDF 支持的格式） |
| `orientation` | `string` | `'portrait'` | 页面方向：`'portrait'`（纵向）或 `'landscape'`（横向） |
| `margin` | `number` | `0` | 页边距（单位：px） |
| `compress` | `boolean` | `true` | 启用 PDF 压缩 |
| `fonts` | `Array` | `[]` | 自定义字体配置 |
| `header` | `Object` | - | 页眉配置 `{ height: mm, render(doc, info) }` |
| `footer` | `Object` | - | 页脚配置 `{ height: mm, render(doc, info) }` |
| `tables` | `Array` | `[]` | 表格配置，例如 `[{ selector: '#t1', repeatHeader: 'thead', pageBreakBorder: '1px solid #ccc' }]` |
| `debug` | `boolean` | `false` | 在控制台打印每个阶段的计时日志 |
| `onProgress` | `Function` | - | 进度回调 `({ stage, progress: 0~1 }) => void`。阶段值：`'clone'`、`'images'`、`'fonts'`、`'paginate'`、`'render'`、`'output'` |
| `beforeOutput` | `Function` | - | 输出前钩子 `(doc, { totalPages, ctx }) => void \| Promise<void>`，全部渲染完成后调用一次 |

#### 字体配置

每个字体配置对象支持以下字段：

| 字段 | 类型 | 必需 | 描述 |
| --- | --- | --- | --- |
| `fontFamily` | `string` | ✅ | 字体族名称（例如 `'Roboto'`、`'NotoSansCJK'`） |
| `fontUrl` | `string` | \* | .ttf 字体文件的 URL（如未提供 `fontBase64` 则必需） |
| `fontBase64` | `string` | \* | Base64 编码的字体数据（如未提供 `fontUrl` 则必需） |
| `fontWeight` | `number\|string` | ❌ | 字体粗细：`400`、`700`、`'bold'` 等（默认：`400`） |
| `fontStyle` | `string` | ❌ | 字体样式：`'normal'` 或 `'italic'`（默认：`'normal'`） |
| `isDefault` | `boolean` | ❌ | 如果为 `true`，此字体用于所有未被 `charRanges` 匹配的字符 |
| `charRanges` | `Array<[number, number]>` | ❌ | 此字体的 Unicode 范围，例如 `[[0x4E00, 0x9FFF]]` 表示 CJK |

**字体选择规则：**

1. **charRanges 优先**：字符首先与具有 `charRanges` 的字体按数组顺序匹配
2. **isDefault 回退**：如果没有 `charRanges` 匹配，使用标记为 `isDefault: true` 的字体
3. **Helvetica 回退**：如果没有匹配（无 `isDefault`，也无命中的 `charRanges`），回退到内置的 `helvetica`

**示例：多语言混排**

```javascript
fonts: [
  {
    fontFamily: 'NotoSansCJK',
    fontUrl: 'https://example.com/NotoSansCJK-Regular.ttf',
    charRanges: [[0x4e00, 0x9fff]], // 中文字符
  },
  {
    fontFamily: 'Roboto',
    fontUrl: 'https://example.com/Roboto-Regular.ttf',
    isDefault: true, // 用于所有其他字符（英文、数字等）
  },
];
```

**注意：**

- `charRanges` 和 `isDefault` 互斥（每个字体只能使用其中一个）
- 当多个字体的 `charRanges` 重叠时，数组顺序决定优先级
- 字体按 URL 缓存在页面生命周期内；更改 URL 是清除缓存的正确方式

#### 返回值

返回一个 `Promise`，解析为：

- `Blob` - 如果 `output` 为 `'blob'`
- `string` - 如果 `output` 为 `'dataurl'`
- `ArrayBuffer` - 如果 `output` 为 `'arraybuffer'`

## 🎨 支持的 CSS 特性

### ✅ 完全支持

- **文本**：`color`、`fontSize`、`fontFamily`、`fontWeight`、`fontStyle`、`textAlign`、`lineHeight`、`textDecoration`
- **背景**：纯色（`background-color`）、线性渐变（`linear-gradient()`）、背景图片（`background-image: url(...)`），支持 `background-size` 和 `background-position`
- **边框**：所有边框样式（`border-width`、`border-color`、`border-style`、`border-radius`），完整支持圆角绘制
- **图片**：`<img>` 标签，支持跨页裁切
- **画布**：`<canvas>` 元素，支持跨页裁切
- **伪元素**：`::before` 和 `::after`，支持字符串内容
- **RTL/BiDi**：从右到左的文本（阿拉伯语、希伯来语），自动文本重排序

### ⚠️ 布局注意事项

**基于内容的定位**：htmlpdf 使用浏览器的计算布局（通过 `getBoundingClientRect()`）来确定元素位置。这意味着：

- ✅ **Flexbox 和 Grid 布局可以工作** - 由 flex/grid 定位的元素会在其计算位置渲染
- ✅ **大多数布局能正确渲染** - 只要浏览器正确计算位置，htmlpdf 就能捕获它们

**但是，对于表格特别需要注意：**

- ✅ **使用原生 `<table>` 标签** - 推荐用于表格数据，特别是使用表头重复等功能时
- ⚠️ **避免用 flex/grid 做表格** - 虽然技术上支持，但使用 `display: flex` 或 `display: grid` 创建类表格布局可能会在表格特定功能（重复表头、表格内分页）时产生意外行为

**性能优化建议：**

- ⚡ **保持 HTML 结构简单** - htmlpdf 递归遍历 DOM 树；深度嵌套的元素会显著增加处理时间
- ⚡ **减少包裹元素** - 尽可能避免不必要的 `<div>` 包裹层
- ⚡ **扁平化复杂布局** - 在生成 PDF 前简化嵌套的 flex/grid 结构可以获得更好的性能

**示例 - 性能优化：**

```html
<!-- ❌ 避免：深度嵌套结构 -->
<div class="wrapper">
  <div class="container">
    <div class="row">
      <div class="col">
        <div class="card">
          <div class="card-body">
            <p>内容</p>
          </div>
        </div>
      </div>
    </div>
  </div>
</div>

<!-- ✅ 更好：扁平化结构 -->
<div class="content">
  <p>内容</p>
</div>
```

**示例 - 推荐的表格结构：**

```html
<!-- ✅ 推荐：原生表格 -->
<table>
  <thead>
    <tr>
      <th>列 1</th>
      <th>列 2</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td>数据 1</td>
      <td>数据 2</td>
    </tr>
  </tbody>
</table>

<!-- ⚠️ 不推荐用于表格：Flex/Grid -->
<div style="display: grid; grid-template-columns: 1fr 1fr;">
  <div>列 1</div>
  <div>列 2</div>
  <div>数据 1</div>
  <div>数据 2</div>
</div>
```

### ⚠️ 部分支持

- **背景**：仅支持标准方向（to top/bottom/left/right、对角线方向如 `to top right`、角度值）的 `linear-gradient()`。不支持径向/锥形渐变。
- **伪元素**：仅支持 `content: "string"`。不支持计数器（`counter()`）、属性（`attr()`）和图片（`url()`）。
- **布局**：Flexbox 和 Grid 通过计算布局位置支持，但在复杂嵌套布局或表格特定功能中可能有限制。

### ❌ 不支持

- **高级布局**：变换（`rotate`、`scale`、`skew`）、浮动元素、绝对定位边缘情况
- **高级 CSS**：动画、过渡、滤镜、阴影、backdrop-filter
- **复杂边框**：边框图片、高级边框样式（groove、ridge、inset、outset）
- **渐变**：径向渐变、锥形渐变、重复渐变

## 🎯 浏览器支持

支持 ES6+ 的现代浏览器：

- Chrome/Edge 90+
- Firefox 88+
- Safari 14+

## ⚠️ 已知限制

### 仅限浏览器

htmlpdfx.js **无法在 Node.js、Deno 或任何服务端环境中运行**。它依赖以下浏览器 API，这些 API 在浏览器之外不存在：

- `getBoundingClientRect()` — 获取元素坐标
- `getComputedStyle()` — 读取 CSS 属性
- `Range.getClientRects()` — 测量多行文本

这个库有意设计为仅限浏览器运行——这正是它的核心价值所在。

### CSS 变换

CSS `transform`（rotate、scale、skew、matrix、translate）**不会被渲染**。元素始终按其未经变换的布局位置绘制。

### 不支持的 CSS

- 盒阴影、文字阴影、`filter`、`backdrop-filter`
- CSS 动画和过渡（只捕获静态初始状态）
- 径向渐变、锥形渐变、重复渐变
- `clip-path`、`mask`、非矩形区域的 `overflow: hidden`

### 图片

- SVG `<img>` 标签不会渲染（内联 `<svg>` 元素也不支持）
- 如果浏览器在 iframe 中拦截了 `background-image` 的 Data URI，渲染可能失败

## 🤝 贡献

欢迎贡献！请随时提交 Pull Request。

## 📄 许可证

MIT © [melon587](https://github.com/melon587)

## 🙏 致谢

基于 [jsPDF](https://github.com/parallax/jsPDF) 构建
