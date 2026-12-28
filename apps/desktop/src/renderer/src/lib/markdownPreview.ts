import { marked, type Token, type Tokens } from 'marked';

/** Far more than a preview of a few lines shows: a long message is not read to its end. */
const READ_MAX = 2000;

function textOf(token: Token): string {
  switch (token.type) {
    case 'br':
    case 'space':
    case 'hr':
    case 'def':
    case 'checkbox':
      return ' ';
    case 'list': {
      const list = token as Tokens.List;
      return list.items.map((item, i) => `${list.ordered ? `${(list.start || 1) + i}.` : '•'} ${blocks(item.tokens)}`).join(' ');
    }
    case 'table': {
      const table = token as Tokens.Table;
      return [table.header, ...table.rows].map((cells) => cells.map((c) => inline(c.tokens)).join(' · ')).join(' ');
    }
    default:
      // What Markdown reads as HTML keeps its tags: "the <Button> component" is words an agent wrote.
      if ('tokens' in token && token.tokens?.length) return token.type === 'blockquote' ? blocks(token.tokens) : inline(token.tokens);
      return 'text' in token ? String(token.text) : token.raw;
  }
}

const inline = (tokens: readonly Token[]): string => tokens.map(textOf).join('');
const blocks = (tokens: readonly Token[]): string => tokens.map(textOf).join(' ');

/** The start of a Markdown message as words on one line, without its marks: `**checkout**` is checkout, a link is its text. */
export function markdownPreview(source: string): string {
  return blocks(marked.lexer(source.slice(0, READ_MAX))).replace(/\s+/g, ' ').trim();
}
