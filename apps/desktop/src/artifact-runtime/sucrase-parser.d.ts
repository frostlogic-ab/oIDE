// Sucrase ships no `exports` map and keeps its declarations under dist/types: these name the
// internal modules jsx-source.ts uses (its tokenizer, for JSX positions) with Sucrase's own types.
declare module 'sucrase/dist/parser/index.js' {
  export { parse } from 'sucrase/dist/types/parser/index';
}
declare module 'sucrase/dist/parser/tokenizer/index.js' {
  export { JSXRole } from 'sucrase/dist/types/parser/tokenizer/index';
}
declare module 'sucrase/dist/parser/tokenizer/types.js' {
  export { TokenType } from 'sucrase/dist/types/parser/tokenizer/types';
}
