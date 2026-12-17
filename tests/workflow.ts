// Reads the GitHub Actions workflows for tests/release.test.ts: a parser for
// the YAML they use and a reader of the commands in their run scripts. Both
// throw on anything they do not handle, so a workflow cannot hide a step or a
// command from the checks behind syntax these readers skip.

import { posix } from 'node:path';

export type Yaml = string | Yaml[] | { [key: string]: Yaml };

type Line = { number: number; indent: number; text: string };

// Block mappings and sequences, literal block scalars (|), plain and quoted
// scalars, flow sequences of scalars and the empty mapping {}.
export function parseYaml(source: string): Yaml {
  const raw = source.replace(/\r\n?/g, '\n').split('\n');
  const lines: Line[] = [];
  const blocks = new Map<number, string>();
  const fail = (line: Line | undefined, message: string): never => {
    throw new Error(`YAML line ${line?.number ?? raw.length}: ${message}`);
  };
  for (let i = 0; i < raw.length; i++) {
    const text = raw[i]!;
    if (/^\s*(#|$)/.test(text)) continue;
    if (/\t/.test(text.match(/^\s*/)![0]))
      fail({ number: i + 1, indent: 0, text }, 'tab indentation');
    const indent = text.length - text.trimStart().length;
    lines.push({ number: i + 1, indent, text: text.trim() });
    // A literal block scalar: every following line that is blank or indented deeper.
    const block = /(?:^|:\s+|^-\s+)\|([+-]?)$/.exec(text.trim());
    if (
      block &&
      !/^['"]/.test(
        text
          .trim()
          .replace(/^-\s+/, '')
          .replace(/^[^:]*:\s+/, ''),
      )
    ) {
      const body: string[] = [];
      let j = i + 1;
      while (
        j < raw.length &&
        (raw[j]!.trim() === '' || raw[j]!.length - raw[j]!.trimStart().length > indent)
      ) {
        body.push(raw[j]!);
        j++;
      }
      while (body.length && body.at(-1)!.trim() === '') body.pop();
      const depth = Math.min(
        ...body.filter((l) => l.trim()).map((l) => l.length - l.trimStart().length),
      );
      const value = body.map((l) => l.slice(depth)).join('\n');
      blocks.set(lines.length - 1, block[1] === '-' ? value : `${value}\n`);
      i = j - 1;
    }
  }

  const scalar = (text: string, line: Line): Yaml => {
    if (/^[&*!|>%@`]/.test(text) || text === '---') fail(line, `unsupported value ${text}`);
    if (text === '{}') return {};
    if (text.startsWith('{')) fail(line, 'flow mappings are not supported');
    if (text.startsWith('[')) {
      if (!text.endsWith(']')) fail(line, 'unterminated flow sequence');
      const inner = text.slice(1, -1).trim();
      return inner ? inner.split(',').map((item) => scalar(item.trim(), line)) : [];
    }
    if (text.startsWith("'")) {
      const match = /^'((?:[^']|'')*)'(?:\s+#.*)?$/.exec(text);
      if (!match) fail(line, 'bad single-quoted scalar');
      return match![1]!.replaceAll("''", "'");
    }
    if (text.startsWith('"')) {
      const match = /^("(?:[^"\\]|\\.)*")(?:\s+#.*)?$/.exec(text);
      if (!match) fail(line, 'bad double-quoted scalar');
      return JSON.parse(match![1]!) as string;
    }
    return text.replace(/\s+#.*$/, '');
  };

  let at = 0;
  const value = (indent: number): Yaml => {
    const line = lines[at];
    if (!line || line.indent < indent) return '';
    if (line.indent !== indent) fail(line, 'unexpected indentation');
    return /^-(\s|$)/.test(line.text) ? sequence(indent) : mapping(indent);
  };
  // The value after "key:" or "- ": inline, a block scalar or a nested block.
  const rest = (text: string, line: Line, index: number, parent: number): Yaml => {
    if (blocks.has(index)) return blocks.get(index)!;
    if (text) return scalar(text, line);
    const next = lines[at];
    return next && next.indent > parent ? value(next.indent) : '';
  };
  const mapping = (indent: number, first?: { text: string; index: number }): Yaml => {
    const result: { [key: string]: Yaml } = {};
    for (;;) {
      const index = first ? first.index : at;
      const line = lines[index];
      const text = first ? first.text : line?.text;
      if (!line || text === undefined) break;
      if (!first && (line.indent !== indent || /^-(\s|$)/.test(text))) break;
      first = undefined;
      const match = /^([\w.-]+|'[^']*'|"[^"]*"):(?:\s+(.*))?$/.exec(text);
      if (!match) fail(line, `expected "key: value", found ${text}`);
      const key = match![1]!.replace(/^(['"])(.*)\1$/, '$2');
      if (Object.hasOwn(result, key)) fail(line, `duplicate key ${key}`);
      at = index + 1;
      result[key] = rest((match![2] ?? '').trim(), line, index, indent);
    }
    return result;
  };
  const sequence = (indent: number): Yaml => {
    const result: Yaml[] = [];
    for (;;) {
      const line = lines[at];
      if (!line || line.indent !== indent || !/^-(\s|$)/.test(line.text)) break;
      const index = at;
      const text = line.text.slice(1).trim();
      at++;
      if (/^([\w.-]+|'[^']*'|"[^"]*"):(\s|$)/.test(text)) {
        // "- key: value" starts a mapping indented past the dash.
        result.push(mapping(indent + 2, { text, index }));
      } else {
        result.push(rest(text, line, index, indent));
      }
    }
    return result;
  };
  const document = value(0);
  if (at < lines.length) fail(lines[at], 'unexpected content');
  return document;
}

// writes: the files its output redirections write to, relative to the job.
// assignments: the NAME=value words before it, which set its environment, or
// the shell's when no command follows; a for loop sets its variable.
// plain: the command is a statement of its own at the top level of the script,
// so a cd in it sets the directory of everything after it, unconditionally.
export type Command = {
  words: string[];
  cwd: string;
  writes: string[];
  assignments: string[];
  plain: boolean;
};

const ASSIGNMENT = /^[A-Za-z_]\w*(?:\[[^\]]*\])?\+?=/;

type Word = { word: string; nested: Token[][] };
type Token = { op: string } | Word | { write: string; nested: Token[][] };

// Reserved words that may come before the command of a line, and after it.
// Operators after which bash reads on past a newline.
const CONTINUED = new Set(['&&', '||', '|', '|&']);

const RESERVED = new Set([
  '!',
  '{',
  '}',
  'if',
  'then',
  'else',
  'elif',
  'fi',
  'do',
  'done',
  'while',
  'until',
]);

// Splits a bash script into words and operators. Quotes are removed and each
// $(...) is read as a nested script. Here-documents, backquotes, arithmetic and
// unterminated quotes throw.
function lex(source: string, start: number, nested: boolean): { tokens: Token[]; end: number } {
  const tokens: Token[] = [];
  let word: string | null = null;
  let inner: Token[][] = [];
  let redirect: string | null = null;
  let depth = 0;
  const unsupported = (what: string): never => {
    throw new Error(
      `Unsupported shell syntax: ${what} at ${JSON.stringify(source.slice(at, at + 40))}`,
    );
  };
  const flush = () => {
    if (word !== null && redirect === null) tokens.push({ word, nested: inner });
    // The target of > >> >| <> &> &>> is a file written, and so is that of >&
    // unless it names a file descriptor. Those of < and <& are read.
    else if (
      word !== null &&
      (/^(?:>>?|>\||<>|&>>?)$/.test(redirect!) ||
        (redirect === '>&' && !/^(?:\d+-?|-)$/.test(word)))
    )
      tokens.push({ write: word, nested: inner });
    else if (word !== null) tokens.push({ write: '', nested: inner });
    if (word !== null) redirect = null;
    word = null;
    inner = [];
  };
  const commandStart = () => {
    const last = tokens.at(-1);
    return word === null && (!last || 'op' in last || ('word' in last && RESERVED.has(last.word)));
  };
  const substitute = (from: number) => {
    if (source[from] === '(') unsupported('arithmetic');
    const result = lex(source, from, true);
    inner.push(result.tokens);
    word = `${word ?? ''}$(...)`;
    return result.end;
  };
  let at = start;
  while (at < source.length) {
    const c = source[at]!;
    if (c === ' ' || c === '\t') {
      flush();
      at++;
    } else if (c === '\n') {
      flush();
      tokens.push({ op: '\n' });
      at++;
    } else if (c === '#' && word === null) {
      while (at < source.length && source[at] !== '\n') at++;
    } else if (c === '\\') {
      if (source[at + 1] !== '\n') word = (word ?? '') + (source[at + 1] ?? '');
      at += 2;
    } else if (c === "'") {
      const close = source.indexOf("'", at + 1);
      if (close < 0) unsupported('unterminated quote');
      word = (word ?? '') + source.slice(at + 1, close);
      at = close + 1;
    } else if (c === '"') {
      word ??= '';
      at++;
      for (;;) {
        const d = source[at];
        if (d === undefined) unsupported('unterminated quote');
        if (d === '"') break;
        if (d === '`') unsupported('backquote');
        if (d === '\\') {
          const e = source[at + 1] ?? '';
          word += '$`"\\\n'.includes(e) ? (e === '\n' ? '' : e) : `\\${e}`;
          at += 2;
        } else if (d === '$' && source[at + 1] === '(') {
          at = substitute(at + 2);
        } else {
          word += d;
          at++;
        }
      }
      at++;
    } else if (c === '`') {
      unsupported('backquote');
    } else if (c === '$' && source[at + 1] === '(') {
      at = substitute(at + 2);
    } else if (
      c === '[' &&
      source.startsWith('[[', at) &&
      /\s/.test(source[at + 2] ?? '') &&
      commandStart()
    ) {
      // A conditional expression is one word: its regex may hold ( ) and |.
      const close = /\s\]\](?=[\s;]|$)/g;
      close.lastIndex = at;
      const match = close.exec(source);
      if (!match) unsupported('unterminated [[');
      const body = source.slice(at, match!.index + match![0].length);
      if (/\$\(|`/.test(body)) unsupported('command substitution in [[');
      tokens.push({ word: '[[', nested: [] });
      at = match!.index + match![0].length;
    } else if (c === '&' && source[at + 1] === '>') {
      flush();
      redirect = source.startsWith('&>>', at) ? '&>>' : '&>';
      at += redirect.length;
    } else if (c === ';' || c === '&' || c === '|') {
      flush();
      const op = /^(?:;;|&&|\|\||\|&|[;&|])/.exec(source.slice(at))![0];
      if (op === ';;') unsupported('case');
      tokens.push({ op });
      at += op.length;
    } else if (c === '(' || c === ')') {
      if (c === ')' && nested && depth === 0) {
        flush();
        return { tokens, end: at + 1 };
      }
      flush();
      depth += c === '(' ? 1 : -1;
      tokens.push({ op: c });
      at++;
    } else if (c === '<' || c === '>') {
      if (source.startsWith('<<', at)) unsupported('here-document');
      if (source[at + 1] === '(') unsupported('process substitution');
      // A file descriptor number before the operator belongs to it.
      if (word !== null && /^\d+$/.test(word) && !inner.length) word = null;
      flush();
      const op = /^(?:>>|>&|<&|>\||<>|[<>])/.exec(source.slice(at))![0];
      at += op.length;
      redirect = op;
    } else {
      word = (word ?? '') + c;
      at++;
    }
  }
  if (nested) unsupported('unterminated $(');
  flush();
  return { tokens, end: at };
}

// The path the shell opens for a file name given in directory cwd. One that
// starts with a variable or ~, or a directory that does, is kept as written:
// the rules cannot tell where it is, and normalizing $X/.. would hide that.
export function locate(cwd: string, path: string): string {
  if (/^[$~]/.test(path)) return path;
  if (path.startsWith('/')) return posix.normalize(path);
  if (/^[$~]/.test(cwd)) return `${cwd}/${path}`;
  return posix.join(cwd, path);
}

// The simple commands of a bash run script, those in $(...) included, each as
// its words. Reserved words and variable assignments are left out, and a for
// loop's header is not a command. A redirection that writes a file is an entry
// of its own, without words. cd sets the directory of the commands after it,
// until the end of a ( subshell ); cd - leaves it at $OLDPWD.
export function shellCommands(script: string, cwd = '.'): Command[] {
  return commands(lex(script, 0, false).tokens, cwd);
}

function commands(tokens: Token[], start: string, nested = false): Command[] {
  const result: Command[] = [];
  const directories = [start];
  let words: Word[] = [];
  // Open if, while, until, for and { } bodies, and the operator before the
  // current statement.
  let depth = 0;
  let before: string | undefined;
  const separates = (op: string | undefined) => op === undefined || op === '\n' || op === ';';
  const end = (after?: string) => {
    const cwd = directories.at(-1)!;
    for (const token of words) {
      for (const list of token.nested) result.push(...commands(list, cwd, true));
    }
    let index = 0;
    while (index < words.length && RESERVED.has(words[index]!.word)) {
      const word = words[index]!.word;
      if (word === 'if' || word === 'while' || word === 'until' || word === '{') depth++;
      if (word === 'fi' || word === 'done' || word === '}') depth--;
      index++;
    }
    const first = words[index]?.word;
    if (first === 'case' || first === 'function' || first === 'select' || first === 'coproc') {
      throw new Error(`Unsupported shell syntax: ${first}`);
    }
    // A statement of its own at the top level of the script: no reserved word,
    // list, pipeline, background job, subshell or substitution around it.
    const plain =
      !nested &&
      index === 0 &&
      depth === 0 &&
      directories.length === 1 &&
      separates(before) &&
      separates(after);
    if (first === 'for') {
      depth++;
      const name = words[index + 1]?.word ?? '';
      if (!/^[A-Za-z_]\w*$/.test(name)) throw new Error('Unsupported shell syntax: for (( ))');
      result.push({ words: [], cwd, writes: [], assignments: [`${name}=`], plain: false });
    } else {
      const from = index;
      while (index < words.length && ASSIGNMENT.test(words[index]!.word)) index++;
      const assignments = words.slice(from, index).map((token) => token.word);
      const command = words.slice(index).map((token) => token.word);
      if (command.length || assignments.length) {
        result.push({
          words: command,
          cwd,
          writes: [],
          assignments,
          plain: plain && !assignments.length,
        });
      }
      if (command[0] === 'cd') {
        // cd [-L|-P [-e]] [-@] [--] [dir]
        const operands = command.slice(1);
        let at = 0;
        while (/^-[LPe@]+$/.test(operands[at] ?? '')) at++;
        if (operands[at] === '--') at++;
        const target = operands[at] ?? '~';
        directories[directories.length - 1] = target === '-' ? '$OLDPWD' : locate(cwd, target);
      }
    }
    words = [];
  };
  for (const token of tokens) {
    if ('word' in token) {
      words.push(token);
      continue;
    }
    if ('write' in token) {
      const cwd = directories.at(-1)!;
      for (const list of token.nested) result.push(...commands(list, cwd, true));
      if (token.write) {
        result.push({
          words: [],
          cwd,
          writes: [locate(cwd, token.write)],
          assignments: [],
          plain: false,
        });
      }
      continue;
    }
    // A list or pipeline goes on past newlines after &&, || or a pipe.
    if (token.op === '\n' && !words.length && CONTINUED.has(before ?? '')) continue;
    end(token.op);
    before = token.op;
    if (token.op === '(') directories.push(directories.at(-1)!);
    if (token.op === ')') directories.pop();
    if (!directories.length) throw new Error('Unbalanced parentheses');
  }
  end();
  return result;
}
