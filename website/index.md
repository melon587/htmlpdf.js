---
layout: home

hero:
  name: htmlpdfx.js
  text: Browser-native HTML to PDF
  tagline: Real vector text. Custom fonts. Repeat headers. RTL. Zero server.
  actions:
    - theme: brand
      text: Get Started
      link: /guide/getting-started
    - theme: alt
      text: Live Demo
      link: /demo
    - theme: alt
      text: View on GitHub
      link: https://github.com/melon587/htmlpdf.js

features:
  - icon: 📄
    title: Real PDF Text
    details: Every character is a genuine PDF glyph — selectable, searchable, copy-pasteable. Not a screenshot.
  - icon: 🎨
    title: Custom Fonts
    details: Load any TTF / OTF font by URL or Base64. Per-character Unicode ranges for mixed-language documents.
  - icon: 🌍
    title: RTL / BiDi
    details: Native right-to-left support for Arabic and Hebrew with automatic Unicode BiDi reordering.
  - icon: 🔁
    title: Repeat Table Headers
    details: Configure any table to repeat its header row on every page it spans, with an optional page-break border.
  - icon: 📐
    title: Header & Footer
    details: Per-page render callbacks with full access to the jsPDF instance — page numbers, titles, logos.
  - icon: 🌈
    title: Linear Gradients
    details: CSS linear-gradient() backgrounds are painted natively onto the PDF canvas. No rasterisation required.
  - icon: 🎭
    title: Pseudo-elements
    details: '::before and ::after with string content are materialised and rendered as real PDF text nodes.'
  - icon: 🖼️
    title: Cross-page Images
    details: Images and canvases that span multiple pages are automatically cropped and rendered across pages.
  - icon: 🗜️
    title: Compression
    details: Built-in jsPDF compression keeps file sizes small without sacrificing text quality.
  - icon: ✏️
    title: Before Output
    details: Modify the completed jsPDF document before serialization with a synchronous or asynchronous callback.
    link: /guide/before-output
  - icon: 🚫
    title: Ignore Elements
    details: Exclude elements and their subtrees with htmlpdf-ignore. The original page stays unchanged while exported content reflows.
    link: /guide/ignore-elements
---
