/// <reference types="vite/client" />

declare module "markdown-it-task-lists" {
  import type MarkdownIt from "markdown-it";
  const taskLists: (markdown: MarkdownIt, options?: { enabled?: boolean; label?: boolean; labelAfter?: boolean }) => void;
  export default taskLists;
}

declare module "pdfjs-dist/legacy/build/pdf.min.mjs";
