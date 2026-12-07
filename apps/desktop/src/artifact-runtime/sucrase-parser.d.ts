// Sucrase ships no `exports` map and keeps its declarations under dist/types: these name the two
// internal modules compile.ts uses (its tokenizer, for JSX columns) with Sucrase's own types.
declare module 'sucrase/dist/parser/index.js' {
  export { parse } from 'sucrase/dist/types/parser/index';
}
declare module 'sucrase/dist/parser/tokenizer/types.js' {
  export { TokenType } from 'sucrase/dist/types/parser/tokenizer/types';
}
