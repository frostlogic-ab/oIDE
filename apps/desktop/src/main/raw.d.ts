/** Vite's `?raw` imports (bundled as text by electron-vite and Vitest): the orchestrator's command descriptions. */
declare module '*?raw' {
  const text: string;
  export default text;
}

/** Vite's `import.meta.glob` (electron-vite and Vitest): the orchestrator's feature map and the user guide, as text. */
interface ImportMeta {
  glob<T = unknown>(pattern: string | readonly string[], options: { query?: string; import?: string; eager: true }): Record<string, T>;
}

/** Vite's `?inline` imports of images, as `data:` URLs (the web server's icons). */
declare module '*.png?inline' {
  const dataUrl: string;
  export default dataUrl;
}
