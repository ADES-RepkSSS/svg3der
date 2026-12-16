/**
 * Deterministic, stateless mini-program engine for the animation timeline.
 *
 * A program is compiled once and then re-executed from scratch for every frame:
 *  - every assigned variable starts at 0,
 *  - `time` (seconds) is the only external input,
 *  - there are no loops, user functions, arrays, strings or persistent state.
 *
 * The language is intentionally tiny: assignments, if / else if / else, and
 * numeric expressions built from the shared math table in expression.ts.
 * It never uses eval / new Function, so it is safe under the Electron CSP and
 * fast enough to run once per animation frame (the AST is walked, never
 * reparsed).
 *
 * This module may import from expression.ts; expression.ts must never import
 * from this module.
 */

import {
  MATH_CONSTANTS,
  MATH_FUNCTION_ARITY,
  MATH_FUNCTIONS,
  mathTruthy,
} from './expression';
import type { MathFunction } from './expression';

export interface TimelineProgramIssue {
  /** 1-based source line. */
  line: number;
  /** 1-based source column. */
  column: number;
  /** Human-readable message including the line/column prefix. */
  message: string;
}

export interface CompiledTimelineProgram {
  source: string;
  /** All assigned variables, in stable first-assignment order. */
  variableNames: string[];
}

export interface TimelineProgramCompileResult {
  program?: CompiledTimelineProgram;
  issues: TimelineProgramIssue[];
  variableNames: string[];
  error?: string;
}

export interface TimelineProgramRunResult {
  ok: boolean;
  variables: Record<string, number>;
  variableNames: string[];
  issues: TimelineProgramIssue[];
  error?: string;
}

export interface TimelineProgramValidationResult {
  ok: boolean;
  issues: TimelineProgramIssue[];
  variableNames: string[];
  error?: string;
}

/** Hard limits so runaway input produces a graceful error instead of a hang. */
const MAX_SOURCE_LENGTH = 100_000;
const MAX_BLOCK_DEPTH = 64;
const MAX_EXPRESSION_NESTING = 64;
/** Maximum AST depth; keeps recursive evaluation comfortably inside the stack. */
const MAX_EXPRESSION_DEPTH = 256;
const MAX_STATEMENTS = 5000;

const CONSTANT_NAMES: ReadonlySet<string> = new Set(Object.keys(MATH_CONSTANTS));
const FUNCTION_NAMES: ReadonlySet<string> = new Set(Object.keys(MATH_FUNCTIONS));

const KEYWORDS: ReadonlySet<string> = new Set([
  'if',
  'else',
  'and',
  'or',
  'not',
  'true',
  'false',
]);

/**
 * Keywords that the language deliberately does not support. They are rejected
 * up front with a specific reason so e.g. `for` never looks like a typo.
 */
const UNSUPPORTED_KEYWORDS: ReadonlyMap<string, string> = new Map([
  ['for', '时间线程序不支持循环（for/while）。'],
  ['while', '时间线程序不支持循环（for/while）。'],
  ['do', '时间线程序不支持循环（do/while）。'],
  ['function', '时间线程序不支持自定义函数。'],
  ['return', '时间线程序不支持 return 语句。'],
  ['yield', '时间线程序不支持 yield。'],
  ['await', '时间线程序不支持 await/async。'],
  ['async', '时间线程序不支持 await/async。'],
  ['let', '时间线程序不支持 let/const/var 声明，请直接写 name = 表达式。'],
  ['const', '时间线程序不支持 let/const/var 声明，请直接写 name = 表达式。'],
  ['var', '时间线程序不支持 let/const/var 声明，请直接写 name = 表达式。'],
  ['switch', '时间线程序只支持 if/else 分支。'],
  ['case', '时间线程序只支持 if/else 分支。'],
  ['default', '时间线程序只支持 if/else 分支。'],
  ['break', '时间线程序不支持 break/continue。'],
  ['continue', '时间线程序不支持 break/continue。'],
  ['class', '时间线程序不支持类或对象。'],
  ['new', '时间线程序不支持 new。'],
  ['delete', '时间线程序不支持 delete。'],
  ['try', '时间线程序不支持 try/catch。'],
  ['catch', '时间线程序不支持 try/catch。'],
  ['finally', '时间线程序不支持 try/catch。'],
  ['throw', '时间线程序不支持 throw。'],
  ['import', '时间线程序不支持 import/export。'],
  ['export', '时间线程序不支持 import/export。'],
  ['this', '时间线程序不支持 this。'],
  ['super', '时间线程序不支持 super。'],
  ['typeof', '时间线程序不支持 typeof/instanceof/void。'],
  ['instanceof', '时间线程序不支持 typeof/instanceof/void。'],
  ['void', '时间线程序不支持 typeof/instanceof/void。'],
  ['in', '时间线程序不支持 in 运算。'],
  ['of', '时间线程序不支持 of。'],
  ['null', '不支持 null；时间线程序只使用数值，请改用 0。'],
  ['undefined', '不支持 undefined；未赋值的变量默认是 0。'],
]);

type UnaryOp = '+' | '-' | '!';

type BinaryOp =
  | '+'
  | '-'
  | '*'
  | '/'
  | '%'
  | '^'
  | '<'
  | '<='
  | '>'
  | '>='
  | '=='
  | '!='
  | '&&'
  | '||';

/**
 * Variable reads are parsed with an `unknown` binding and resolved in a second
 * pass, once every assignment in the whole program has been collected.
 */
type VariableBinding =
  | { kind: 'unknown' }
  | { kind: 'time' }
  | { kind: 'constant'; value: number }
  | { kind: 'slot'; slot: number };

type Expr =
  | { kind: 'number'; value: number; depth: number }
  | {
      kind: 'variable';
      name: string;
      line: number;
      column: number;
      binding: VariableBinding;
      depth: number;
    }
  | { kind: 'unary'; op: UnaryOp; arg: Expr; depth: number }
  | { kind: 'binary'; op: BinaryOp; left: Expr; right: Expr; depth: number }
  | { kind: 'call'; name: string; fn: MathFunction; args: Expr[]; depth: number };

type VariableExpr = Extract<Expr, { kind: 'variable' }>;

interface IfBranch {
  condition: Expr;
  body: Statement[];
}

type Statement =
  | { kind: 'assign'; name: string; slot: number; expr: Expr; line: number; column: number }
  | { kind: 'if'; branches: IfBranch[]; elseBody: Statement[] | null }
  | { kind: 'block'; body: Statement[] };

interface CompiledInternal {
  source: string;
  /** Index i in this array is slot i at run time. */
  variableNames: string[];
  statements: Statement[];
}

/** Maps public compiled objects to their private AST without mutating them. */
const compiledPrograms = new WeakMap<CompiledTimelineProgram, CompiledInternal>();

/** Internal compile/syntax error carrying a 1-based source position. */
class TimelineCompileError extends Error {
  readonly line: number;
  readonly column: number;

  constructor(line: number, column: number, detail: string) {
    super(detail);
    this.name = 'TimelineCompileError';
    this.line = line;
    this.column = column;
  }
}

// ---------------------------------------------------------------------------
// Tokenizer
// ---------------------------------------------------------------------------

type Token =
  | { kind: 'number'; value: number; line: number; column: number }
  | { kind: 'identifier'; value: string; line: number; column: number }
  | { kind: 'operator'; value: string; line: number; column: number }
  | { kind: 'newline'; line: number; column: number }
  | { kind: 'eof'; line: number; column: number };

function isLineBreak(char: string): boolean {
  return char === '\n' || char === '\r' || char === '\u2028' || char === '\u2029';
}

function describeChar(char: string): string {
  const code = char.codePointAt(0) ?? 0;
  if (code >= 0x20 && code !== 0x7f) return `"${char}"`;
  return `U+${code.toString(16).toUpperCase().padStart(4, '0')}`;
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  const length = source.length;
  let index = 0;
  let line = 1;
  let column = 1;

  while (index < length) {
    const char = source[index];
    const tokenLine = line;
    const tokenColumn = column;

    // Line breaks. CRLF counts as a single newline.
    if (isLineBreak(char)) {
      tokens.push({ kind: 'newline', line: tokenLine, column: tokenColumn });
      if (char === '\r' && source[index + 1] === '\n') {
        index += 2;
      } else {
        index += 1;
      }
      line += 1;
      column = 1;
      continue;
    }

    // Horizontal whitespace (including exotic spaces and a BOM).
    if (
      char === ' ' ||
      char === '\t' ||
      char === '\f' ||
      char === '\v' ||
      char === '\u00a0' ||
      char === '\ufeff' ||
      /\s/.test(char)
    ) {
      index += 1;
      column += 1;
      continue;
    }

    // Comments run to the end of the line. `#` always starts one; `//` does too.
    if (char === '#') {
      while (index < length && !isLineBreak(source[index])) {
        index += 1;
        column += 1;
      }
      continue;
    }
    if (char === '/' && source[index + 1] === '/') {
      while (index < length && !isLineBreak(source[index])) {
        index += 1;
        column += 1;
      }
      continue;
    }
    if (char === '/' && source[index + 1] === '*') {
      throw new TimelineCompileError(
        tokenLine,
        tokenColumn,
        '不支持 "/* */" 注释；请使用 "#" 或 "//" 注释。',
      );
    }

    // Number literal: 12, 1.5, .5, 1., 1e-3 ...
    if ((char >= '0' && char <= '9') || char === '.') {
      const match = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(source.slice(index));
      if (!match) {
        throw new TimelineCompileError(tokenLine, tokenColumn, '无效的数字。');
      }
      const raw = match[0];
      const value = Number(raw);
      if (!Number.isFinite(value)) {
        throw new TimelineCompileError(tokenLine, tokenColumn, `数字 "${raw}" 超出可表示范围。`);
      }
      const afterNumber = source[index + raw.length];
      if (afterNumber !== undefined && /[A-Za-z0-9_.]/.test(afterNumber)) {
        throw new TimelineCompileError(
          tokenLine,
          tokenColumn + raw.length,
          `无效的数字：数字 "${raw}" 后不能直接跟字母、数字、下划线或小数点。`,
        );
      }
      tokens.push({ kind: 'number', value, line: tokenLine, column: tokenColumn });
      index += raw.length;
      column += raw.length;
      continue;
    }

    // Identifier: ASCII letters, digits (not first) and underscore.
    if (/[A-Za-z_]/.test(char)) {
      let end = index + 1;
      while (end < length && /[A-Za-z0-9_]/.test(source[end])) end += 1;
      tokens.push({
        kind: 'identifier',
        value: source.slice(index, end),
        line: tokenLine,
        column: tokenColumn,
      });
      column += end - index;
      index = end;
      continue;
    }

    // Operators and punctuation. Two-character forms first.
    const two = source.slice(index, index + 2);
    if (two === '**') {
      throw new TimelineCompileError(tokenLine, tokenColumn, '乘方请使用 "^"，不支持 "**"。');
    }
    if (
      two === '<=' ||
      two === '>=' ||
      two === '==' ||
      two === '!=' ||
      two === '&&' ||
      two === '||'
    ) {
      tokens.push({ kind: 'operator', value: two, line: tokenLine, column: tokenColumn });
      index += 2;
      column += 2;
      continue;
    }
    if ('+-*/%^(),{};<>!='.includes(char)) {
      tokens.push({ kind: 'operator', value: char, line: tokenLine, column: tokenColumn });
      index += 1;
      column += 1;
      continue;
    }

    // Helpful rejections for things the language deliberately does not have.
    if (char === '&') {
      throw new TimelineCompileError(
        tokenLine,
        tokenColumn,
        '不支持的运算符 "&"；逻辑与请使用 "&&" 或 and。',
      );
    }
    if (char === '|') {
      throw new TimelineCompileError(
        tokenLine,
        tokenColumn,
        '不支持的运算符 "|"；逻辑或请使用 "||" 或 or。',
      );
    }
    if (char === '[' || char === ']') {
      throw new TimelineCompileError(
        tokenLine,
        tokenColumn,
        '不支持数组语法；时间线程序只支持数值变量。',
      );
    }
    if (char === '"' || char === "'" || char === '`') {
      throw new TimelineCompileError(
        tokenLine,
        tokenColumn,
        '不支持字符串；时间线程序只支持数值。',
      );
    }
    throw new TimelineCompileError(
      tokenLine,
      tokenColumn,
      `不支持的字符 ${describeChar(char)}。`,
    );
  }

  tokens.push({ kind: 'eof', line, column });
  return tokens;
}

function describeToken(token: Token): string {
  switch (token.kind) {
    case 'number':
      return `数字 ${token.value}`;
    case 'identifier':
      return `"${token.value}"`;
    case 'operator':
      return `"${token.value}"`;
    case 'newline':
      return '换行';
    case 'eof':
      return '程序结尾';
  }
}

// ---------------------------------------------------------------------------
// Parser
// ---------------------------------------------------------------------------

class Parser {
  readonly variableNames: string[] = [];
  readonly variableIndex = new Map<string, number>();

  private index = 0;
  private statementCount = 0;
  private blockDepth = 0;
  private expressionNesting = 0;

  constructor(private readonly tokens: Token[]) {}

  parseProgram(): Statement[] {
    return this.parseStatementList(false, null);
  }

  // -- statements ----------------------------------------------------------

  private parseStatementList(insideBlock: boolean, openToken: Token | null): Statement[] {
    const statements: Statement[] = [];
    for (;;) {
      this.skipSeparators();
      const token = this.current();

      if (token.kind === 'eof') {
        if (insideBlock) {
          throw this.errorAt(openToken ?? token, '代码块缺少闭合的 "}"。');
        }
        return statements;
      }
      if (token.kind === 'operator' && token.value === '}') {
        if (!insideBlock) {
          throw this.errorAt(token, '多余的 "}"：前面没有对应的 "{"。');
        }
        this.index += 1;
        return statements;
      }

      this.statementCount += 1;
      if (this.statementCount > MAX_STATEMENTS) {
        throw this.errorAt(token, `程序语句过多（最多 ${MAX_STATEMENTS} 条）。`);
      }

      const statement = this.parseStatement();
      statements.push(statement);

      // A newline or ";" must separate two statements (a closing "}" or EOF
      // also terminates the final statement of a block/program).
      if (!this.atStatementBoundary()) {
        const next = this.current();
        if (next.kind === 'identifier' && next.value === 'else') {
          throw this.errorAt(next, '多余的 "else"：前面没有对应的 if。');
        }
        if (next.kind === 'operator' && next.value === '=') {
          throw this.errorAt(
            next,
            '表达式中不能使用 "="；比较请使用 "=="，赋值语句只能有一个 "="。',
          );
        }
        throw this.errorAt(
          next,
          `语句之间缺少换行或 ";"，但遇到了 ${describeToken(next)}。`,
        );
      }
    }
  }

  private parseStatement(): Statement {
    const token = this.current();

    if (token.kind === 'identifier') {
      const name = token.value;

      if (name === 'if') {
        const after = this.peek(1);
        if (after.kind === 'operator' && after.value === '=') {
          throw this.errorAt(token, '不能使用关键字 "if" 作为变量名。');
        }
        return this.parseIf();
      }

      if (name === 'else') {
        const after = this.peek(1);
        if (after.kind === 'operator' && after.value === '=') {
          throw this.errorAt(token, '不能使用关键字 "else" 作为变量名。');
        }
        throw this.errorAt(token, '多余的 "else"：前面没有对应的 if。');
      }

      if (KEYWORDS.has(name)) {
        const after = this.peek(1);
        if (after.kind === 'operator' && after.value === '=') {
          throw this.errorAt(token, `不能使用关键字 "${name}" 作为变量名。`);
        }
        if (name === 'true' || name === 'false') {
          throw this.errorAt(token, `不支持布尔字面量 "${name}"；条件请使用 1 或 0。`);
        }
        throw this.errorAt(token, `关键字 "${name}" 不能出现在语句开头。`);
      }

      const unsupported = UNSUPPORTED_KEYWORDS.get(name);
      if (unsupported !== undefined) {
        throw this.errorAt(token, `不支持的关键字 "${name}"：${unsupported}`);
      }

      const after = this.peek(1);
      if (after.kind === 'operator' && after.value === '(') {
        throw this.errorAt(
          token,
          '此处不支持单独的函数调用；时间线程序只支持赋值和 if 语句。',
        );
      }
      if (after.kind === 'operator' && after.value === '==') {
        throw this.errorAt(after, '赋值请使用单个 "="（"==" 用于比较）。');
      }
      if (!(after.kind === 'operator' && after.value === '=')) {
        const at = after.kind === 'newline' || after.kind === 'eof' ? token : after;
        throw this.errorAt(at, `语句应为赋值（"${name} = 表达式"）或 if 条件。`);
      }

      this.checkAssignable(token);
      this.index += 2; // name and "="
      const slot = this.recordVariable(name);
      const expr = this.parseExpression();
      return { kind: 'assign', name, slot, expr, line: token.line, column: token.column };
    }

    if (token.kind === 'operator' && token.value === '{') {
      const body = this.parseBlock(token);
      return { kind: 'block', body };
    }

    if (token.kind === 'operator' && token.value === '=') {
      throw this.errorAt(token, '这里缺少变量名；赋值应写成 "name = 表达式"。');
    }

    throw this.errorAt(
      token,
      `语句应为赋值（"name = 表达式"）或 if 条件，但遇到了 ${describeToken(token)}。`,
    );
  }

  private parseIf(): Statement {
    this.index += 1; // consume "if"
    const branches: IfBranch[] = [this.parseIfBranch()];
    let elseBody: Statement[] | null = null;

    for (;;) {
      const saved = this.index;
      this.skipNewlines();
      const token = this.current();
      if (token.kind === 'identifier' && token.value === 'else') {
        this.index += 1; // consume "else"
        this.skipNewlines();
        const next = this.current();
        if (next.kind === 'identifier' && next.value === 'if') {
          this.index += 1; // consume "if"
          branches.push(this.parseIfBranch());
          continue;
        }
        if (next.kind === 'operator' && next.value === '{') {
          elseBody = this.parseBlock(next);
          break;
        }
        if (next.kind === 'operator' && next.value === '=') {
          throw this.errorAt(next, '不能使用关键字 "else" 作为变量名。');
        }
        throw this.errorAt(next, 'else 后应为 "{" 或 "if"。');
      }
      // Not an else: put the newlines back so the statement separator check
      // and the outer statement list still see them.
      this.index = saved;
      break;
    }

    return { kind: 'if', branches, elseBody };
  }

  private parseIfBranch(): IfBranch {
    const condition = this.parseExpression();
    this.skipNewlines();
    const open = this.current();
    if (open.kind === 'operator' && open.value === '=') {
      throw this.errorAt(open, 'if 条件中请使用 "==" 进行比较，而不是 "="。');
    }
    if (!(open.kind === 'operator' && open.value === '{')) {
      throw this.errorAt(open, 'if 条件后应为 "{"。');
    }
    const body = this.parseBlock(open);
    return { condition, body };
  }

  private parseBlock(open: Token): Statement[] {
    this.index += 1; // consume "{"
    this.blockDepth += 1;
    try {
      if (this.blockDepth > MAX_BLOCK_DEPTH) {
        throw this.errorAt(open, `代码块嵌套过深（最多 ${MAX_BLOCK_DEPTH} 层）。`);
      }
      return this.parseStatementList(true, open);
    } finally {
      this.blockDepth -= 1;
    }
  }

  private recordVariable(name: string): number {
    const existing = this.variableIndex.get(name);
    if (existing !== undefined) return existing;
    const slot = this.variableNames.length;
    this.variableNames.push(name);
    this.variableIndex.set(name, slot);
    return slot;
  }

  private checkAssignable(token: Extract<Token, { kind: 'identifier' }>): void {
    const name = token.value;
    if (name === 'time') {
      throw this.errorAt(token, '不能给内置变量 "time" 赋值。');
    }
    if (name === 't') {
      throw this.errorAt(token, '"t" 是保留名称，不能赋值；当前时间请使用 "time"。');
    }
    if (CONSTANT_NAMES.has(name)) {
      throw this.errorAt(token, `不能给内置常量 "${name}" 赋值。`);
    }
    if (FUNCTION_NAMES.has(name)) {
      throw this.errorAt(token, `不能给内置函数 "${name}" 赋值。`);
    }
  }

  // -- expressions ---------------------------------------------------------

  private parseExpression(): Expr {
    return this.parseOr();
  }

  private parseOr(): Expr {
    let left = this.parseAnd();
    for (;;) {
      const token = this.current();
      if (
        (token.kind === 'operator' && token.value === '||') ||
        (token.kind === 'identifier' && token.value === 'or')
      ) {
        this.index += 1;
        const right = this.parseAnd();
        left = this.makeBinary(token, '||', left, right);
      } else {
        return left;
      }
    }
  }

  private parseAnd(): Expr {
    let left = this.parseComparison();
    for (;;) {
      const token = this.current();
      if (
        (token.kind === 'operator' && token.value === '&&') ||
        (token.kind === 'identifier' && token.value === 'and')
      ) {
        this.index += 1;
        const right = this.parseComparison();
        left = this.makeBinary(token, '&&', left, right);
      } else {
        return left;
      }
    }
  }

  private parseComparison(): Expr {
    let left = this.parseAddSub();
    for (;;) {
      const token = this.current();
      if (
        token.kind === 'operator' &&
        (token.value === '<' ||
          token.value === '<=' ||
          token.value === '>' ||
          token.value === '>=' ||
          token.value === '==' ||
          token.value === '!=')
      ) {
        this.index += 1;
        const right = this.parseAddSub();
        left = this.makeBinary(token, token.value as BinaryOp, left, right);
      } else {
        return left;
      }
    }
  }

  private parseAddSub(): Expr {
    let left = this.parseMulDiv();
    for (;;) {
      const token = this.current();
      if (token.kind === 'operator' && (token.value === '+' || token.value === '-')) {
        this.index += 1;
        const right = this.parseMulDiv();
        left = this.makeBinary(token, token.value as BinaryOp, left, right);
      } else {
        return left;
      }
    }
  }

  private parseMulDiv(): Expr {
    let left = this.parseUnary();
    for (;;) {
      const token = this.current();
      if (
        token.kind === 'operator' &&
        (token.value === '*' || token.value === '/' || token.value === '%')
      ) {
        this.index += 1;
        const right = this.parseUnary();
        left = this.makeBinary(token, token.value as BinaryOp, left, right);
      } else {
        return left;
      }
    }
  }

  private parseUnary(): Expr {
    const token = this.current();
    if (
      token.kind === 'operator' &&
      (token.value === '+' || token.value === '-' || token.value === '!')
    ) {
      this.index += 1;
      this.enterExpression(token);
      const arg = this.parseUnary();
      this.leaveExpression();
      return this.makeUnary(token, token.value as UnaryOp, arg);
    }
    if (token.kind === 'identifier' && token.value === 'not') {
      this.index += 1;
      this.enterExpression(token);
      const arg = this.parseUnary();
      this.leaveExpression();
      return this.makeUnary(token, '!', arg);
    }
    return this.parsePower();
  }

  private parsePower(): Expr {
    const base = this.parsePrimary();
    const token = this.current();
    if (token.kind === 'operator' && token.value === '^') {
      this.index += 1;
      this.enterExpression(token);
      // Right-associative: 2^3^2 === 2^(3^2). Parsing the RHS through
      // parseUnary also allows 2^-3 and keeps -2^2 === -(2^2).
      const right = this.parseUnary();
      this.leaveExpression();
      return this.makeBinary(token, '^', base, right);
    }
    return base;
  }

  private parsePrimary(): Expr {
    const token = this.current();

    if (token.kind === 'number') {
      this.index += 1;
      return { kind: 'number', value: token.value, depth: 1 };
    }

    if (token.kind === 'operator' && token.value === '(') {
      this.index += 1;
      this.enterExpression(token);
      const expr = this.parseExpression();
      const close = this.current();
      if (!(close.kind === 'operator' && close.value === ')')) {
        throw this.errorAt(close, '括号没有闭合：缺少 ")"。');
      }
      this.index += 1;
      this.leaveExpression();
      return expr;
    }

    if (token.kind === 'identifier') {
      const name = token.value;
      if (name === 'if' || name === 'else') {
        throw this.errorAt(token, `关键字 "${name}" 不能出现在表达式中。`);
      }
      if (name === 'and' || name === 'or' || name === 'not') {
        throw this.errorAt(token, `逻辑运算符 "${name}" 前面缺少表达式。`);
      }
      if (name === 'true' || name === 'false') {
        throw this.errorAt(token, `不支持布尔字面量 "${name}"；请使用 1 或 0。`);
      }
      const unsupported = UNSUPPORTED_KEYWORDS.get(name);
      if (unsupported !== undefined) {
        throw this.errorAt(token, `不支持的关键字 "${name}"：${unsupported}`);
      }

      this.index += 1;
      if (this.consumeOperator('(')) {
        return this.parseCall(name, token);
      }
      return {
        kind: 'variable',
        name,
        line: token.line,
        column: token.column,
        binding: { kind: 'unknown' },
        depth: 1,
      };
    }

    if (token.kind === 'operator' && token.value === '=') {
      throw this.errorAt(
        token,
        '表达式中不能使用 "="；比较请使用 "=="，赋值请单独写成语句。',
      );
    }
    if (token.kind === 'eof') {
      throw this.errorAt(token, '表达式不完整：此处需要数字、变量、函数调用或 "("。');
    }
    throw this.errorAt(
      token,
      `此处需要数字、变量、函数调用或 "("，但遇到了 ${describeToken(token)}。`,
    );
  }

  private parseCall(name: string, nameToken: Token): Expr {
    // The "(" has already been consumed by the caller.
    this.enterExpression(nameToken);
    const args: Expr[] = [];
    if (!this.consumeOperator(')')) {
      for (;;) {
        args.push(this.parseExpression());
        const next = this.current();
        if (next.kind === 'operator' && next.value === ',') {
          this.index += 1;
          continue;
        }
        if (next.kind === 'operator' && next.value === ')') {
          this.index += 1;
          break;
        }
        throw this.errorAt(next, `函数 "${name}" 的参数列表未闭合：缺少 "," 或 ")"。`);
      }
    }
    this.leaveExpression();

    const fn = this.resolveFunction(name, nameToken, args.length);

    let childDepth = 0;
    for (const arg of args) {
      if (arg.depth > childDepth) childDepth = arg.depth;
    }
    const depth = childDepth + 1;
    if (depth > MAX_EXPRESSION_DEPTH) {
      throw this.errorAt(nameToken, '表达式过于复杂（函数调用嵌套过深）。');
    }
    return { kind: 'call', name, fn, args, depth };
  }

  private resolveFunction(name: string, token: Token, argCount: number): MathFunction {
    const fn = Object.prototype.hasOwnProperty.call(MATH_FUNCTIONS, name)
      ? MATH_FUNCTIONS[name]
      : undefined;
    if (!fn) {
      if (name === 'time') {
        throw this.errorAt(token, '内置变量 "time" 不能像函数一样调用；请直接使用 time。');
      }
      if (name === 't') {
        throw this.errorAt(
          token,
          '"t" 是保留名称，不能像函数一样调用；当前时间请使用 "time"。',
        );
      }
      if (CONSTANT_NAMES.has(name)) {
        throw this.errorAt(token, `内置常量 "${name}" 不能像函数一样调用。`);
      }
      const lower = name.toLowerCase();
      if (lower !== name && Object.prototype.hasOwnProperty.call(MATH_FUNCTIONS, lower)) {
        throw this.errorAt(
          token,
          `未知函数 "${name}"（函数名区分大小写，是否应为 "${lower}"？）。`,
        );
      }
      throw this.errorAt(token, `未知函数 "${name}"。`);
    }

    const arity = Object.prototype.hasOwnProperty.call(MATH_FUNCTION_ARITY, name)
      ? MATH_FUNCTION_ARITY[name]
      : undefined;
    if (arity && (argCount < arity.min || argCount > arity.max)) {
      let expectation: string;
      if (arity.min === arity.max) {
        expectation = `需要 ${arity.min} 个参数`;
      } else if (argCount < arity.min) {
        expectation = `至少需要 ${arity.min} 个参数`;
      } else {
        expectation = `最多接受 ${arity.max} 个参数`;
      }
      throw this.errorAt(token, `函数 "${name}" ${expectation}，但提供了 ${argCount} 个。`);
    }
    return fn;
  }

  private makeUnary(token: Token, op: UnaryOp, arg: Expr): Expr {
    const depth = arg.depth + 1;
    if (depth > MAX_EXPRESSION_DEPTH) {
      throw this.errorAt(token, '表达式过于复杂（一元运算链过长）。');
    }
    return { kind: 'unary', op, arg, depth };
  }

  private makeBinary(token: Token, op: BinaryOp, left: Expr, right: Expr): Expr {
    const depth = (left.depth > right.depth ? left.depth : right.depth) + 1;
    if (depth > MAX_EXPRESSION_DEPTH) {
      throw this.errorAt(token, `表达式过于复杂（连续运算超过 ${MAX_EXPRESSION_DEPTH} 层）。`);
    }
    return { kind: 'binary', op, left, right, depth };
  }

  // -- parser helpers ------------------------------------------------------

  private enterExpression(token: Token): void {
    this.expressionNesting += 1;
    if (this.expressionNesting > MAX_EXPRESSION_NESTING) {
      throw this.errorAt(token, `表达式嵌套过深（最多 ${MAX_EXPRESSION_NESTING} 层）。`);
    }
  }

  private leaveExpression(): void {
    this.expressionNesting -= 1;
  }

  private current(): Token {
    return this.tokens[this.index];
  }

  private peek(offset: number): Token {
    const target = this.index + offset;
    return this.tokens[target < this.tokens.length ? target : this.tokens.length - 1];
  }

  private consumeOperator(value: string): boolean {
    const token = this.current();
    if (token.kind === 'operator' && token.value === value) {
      this.index += 1;
      return true;
    }
    return false;
  }

  private skipSeparators(): void {
    for (;;) {
      const token = this.current();
      if (token.kind === 'newline' || (token.kind === 'operator' && token.value === ';')) {
        this.index += 1;
      } else {
        return;
      }
    }
  }

  private skipNewlines(): void {
    while (this.current().kind === 'newline') this.index += 1;
  }

  private atStatementBoundary(): boolean {
    const token = this.current();
    if (token.kind === 'newline' || token.kind === 'eof') return true;
    if (token.kind === 'operator') return token.value === ';' || token.value === '}';
    return false;
  }

  private errorAt(token: Token, detail: string): TimelineCompileError {
    return new TimelineCompileError(token.line, token.column, detail);
  }
}

// ---------------------------------------------------------------------------
// Resolution pass: bind reads to slots / constants / `time`, validate calls
// ---------------------------------------------------------------------------

function resolveVariable(expr: VariableExpr, variableIndex: ReadonlyMap<string, number>): void {
  const name = expr.name;

  if (name === 'time') {
    expr.binding = { kind: 'time' };
    return;
  }
  if (Object.prototype.hasOwnProperty.call(MATH_CONSTANTS, name)) {
    expr.binding = { kind: 'constant', value: MATH_CONSTANTS[name] };
    return;
  }
  const slot = variableIndex.get(name);
  if (slot !== undefined) {
    expr.binding = { kind: 'slot', slot };
    return;
  }

  const fail = (detail: string): never => {
    throw new TimelineCompileError(expr.line, expr.column, detail);
  };

  if (name === 't') {
    throw new TimelineCompileError(
      expr.line,
      expr.column,
      '"t" 是保留名称，不能作为变量读取；当前时间请使用 "time"。',
    );
  }
  if (FUNCTION_NAMES.has(name)) {
    return fail(`内置函数 "${name}" 不能作为变量使用；请写成 ${name}(...)。`);
  }
  if (name === 'true' || name === 'false') {
    return fail(`不支持布尔字面量 "${name}"；请使用 1 或 0。`);
  }
  const unsupported = UNSUPPORTED_KEYWORDS.get(name);
  if (unsupported !== undefined) {
    return fail(`不支持的关键字 "${name}"：${unsupported}`);
  }
  if (KEYWORDS.has(name)) {
    return fail(`关键字 "${name}" 不能作为变量使用。`);
  }

  // Case-sensitivity hints: the language is case-sensitive, but the most
  // common mistake is worth calling out explicitly.
  const lower = name.toLowerCase();
  if (lower === 'time') {
    return fail(`未知变量 "${name}"（变量名区分大小写，当前时间请使用 "time"）。`);
  }
  if (Object.prototype.hasOwnProperty.call(MATH_CONSTANTS, lower)) {
    return fail(`未知变量 "${name}"（变量名区分大小写，是否应为 "${lower}"？）。`);
  }
  if (Object.prototype.hasOwnProperty.call(MATH_FUNCTIONS, lower)) {
    return fail(`未知变量 "${name}"；函数名区分大小写，调用函数请写成 "${lower}(...)"。`);
  }
  return fail(`未知变量 "${name}"。`);
}

function resolveExpression(expr: Expr, variableIndex: ReadonlyMap<string, number>): void {
  switch (expr.kind) {
    case 'number':
      return;
    case 'variable':
      resolveVariable(expr, variableIndex);
      return;
    case 'unary':
      resolveExpression(expr.arg, variableIndex);
      return;
    case 'binary':
      resolveExpression(expr.left, variableIndex);
      resolveExpression(expr.right, variableIndex);
      return;
    case 'call':
      for (const arg of expr.args) resolveExpression(arg, variableIndex);
      return;
  }
}

function resolveStatements(
  statements: readonly Statement[],
  variableIndex: ReadonlyMap<string, number>,
): void {
  for (const statement of statements) {
    switch (statement.kind) {
      case 'assign':
        resolveExpression(statement.expr, variableIndex);
        break;
      case 'if':
        for (const branch of statement.branches) {
          resolveExpression(branch.condition, variableIndex);
          resolveStatements(branch.body, variableIndex);
        }
        if (statement.elseBody) resolveStatements(statement.elseBody, variableIndex);
        break;
      case 'block':
        resolveStatements(statement.body, variableIndex);
        break;
    }
  }
}

// ---------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------

function evaluateExpr(expr: Expr, slots: Float64Array, time: number): number {
  switch (expr.kind) {
    case 'number':
      return expr.value;
    case 'variable': {
      const binding = expr.binding;
      if (binding.kind === 'slot') return slots[binding.slot];
      if (binding.kind === 'constant') return binding.value;
      if (binding.kind === 'time') return time;
      // Unreachable: every read is resolved before a program can be run.
      return 0;
    }
    case 'unary': {
      const value = evaluateExpr(expr.arg, slots, time);
      if (expr.op === '+') return value;
      if (expr.op === '-') return -value;
      return mathTruthy(value) ? 0 : 1;
    }
    case 'binary': {
      const left = evaluateExpr(expr.left, slots, time);
      const right = evaluateExpr(expr.right, slots, time);
      switch (expr.op) {
        case '+':
          return left + right;
        case '-':
          return left - right;
        case '*':
          return left * right;
        case '/':
          return left / right;
        case '%':
          // Floored modulo, matching the shared mod(value, divisor) helper
          // (e.g. -1 % 3 === 2).
          return left - right * Math.floor(left / right);
        case '^':
          return Math.pow(left, right);
        case '<':
          return left < right ? 1 : 0;
        case '<=':
          return left <= right ? 1 : 0;
        case '>':
          return left > right ? 1 : 0;
        case '>=':
          return left >= right ? 1 : 0;
        case '==':
          return left === right ? 1 : 0;
        case '!=':
          return left !== right ? 1 : 0;
        case '&&':
          return mathTruthy(left) && mathTruthy(right) ? 1 : 0;
        case '||':
          return mathTruthy(left) || mathTruthy(right) ? 1 : 0;
      }
      // Unreachable, keeps strict switch checking happy.
      return Number.NaN;
    }
    case 'call': {
      // Arguments are evaluated left to right and eagerly: there are no side
      // effects, and ifelse() is documented as receiving already-evaluated
      // arguments.
      const args = expr.args;
      const fn = expr.fn;
      if (args.length === 0) return fn();
      if (args.length === 1) return fn(evaluateExpr(args[0], slots, time));
      if (args.length === 2) {
        return fn(
          evaluateExpr(args[0], slots, time),
          evaluateExpr(args[1], slots, time),
        );
      }
      if (args.length === 3) {
        return fn(
          evaluateExpr(args[0], slots, time),
          evaluateExpr(args[1], slots, time),
          evaluateExpr(args[2], slots, time),
        );
      }
      const values = new Array<number>(args.length);
      for (let i = 0; i < args.length; i++) values[i] = evaluateExpr(args[i], slots, time);
      return fn(...values);
    }
  }
}

function executeStatements(
  statements: readonly Statement[],
  slots: Float64Array,
  time: number,
  lastLine: Int32Array,
  lastColumn: Int32Array,
): void {
  for (const statement of statements) {
    switch (statement.kind) {
      case 'assign': {
        slots[statement.slot] = evaluateExpr(statement.expr, slots, time);
        lastLine[statement.slot] = statement.line;
        lastColumn[statement.slot] = statement.column;
        break;
      }
      case 'if': {
        let matched = false;
        for (const branch of statement.branches) {
          if (mathTruthy(evaluateExpr(branch.condition, slots, time))) {
            executeStatements(branch.body, slots, time, lastLine, lastColumn);
            matched = true;
            break;
          }
        }
        if (!matched && statement.elseBody) {
          executeStatements(statement.elseBody, slots, time, lastLine, lastColumn);
        }
        break;
      }
      case 'block':
        executeStatements(statement.body, slots, time, lastLine, lastColumn);
        break;
    }
  }
}

// ---------------------------------------------------------------------------
// Issue helpers
// ---------------------------------------------------------------------------

function makeIssue(line: number, column: number, detail: string): TimelineProgramIssue {
  const normalizedLine = Number.isFinite(line) && line >= 1 ? Math.floor(line) : 1;
  const normalizedColumn = Number.isFinite(column) && column >= 1 ? Math.floor(column) : 1;
  const text = detail.endsWith('。') ? detail : `${detail}。`;
  return {
    line: normalizedLine,
    column: normalizedColumn,
    message: `第 ${normalizedLine} 行第 ${normalizedColumn} 列：${text}`,
  };
}

/** Join issues into one status-line string, e.g. `第 1 行第 5 列：…；第 2 行…。` */
function joinIssues(issues: readonly TimelineProgramIssue[]): string | undefined {
  if (issues.length === 0) return undefined;
  const parts = issues.map((issue) => issue.message.replace(/。$/, ''));
  return `${parts.join('；')}。`;
}

// ---------------------------------------------------------------------------
// Compile
// ---------------------------------------------------------------------------

interface CompileInternalResult {
  internal?: CompiledInternal;
  issues: TimelineProgramIssue[];
  variableNames: string[];
}

function compileInternal(source: string): CompileInternalResult {
  if (typeof source !== 'string') {
    const issue = makeIssue(1, 1, '时间线程序源码必须是文本。');
    return { issues: [issue], variableNames: [] };
  }
  if (source.length > MAX_SOURCE_LENGTH) {
    const issue = makeIssue(
      1,
      1,
      `程序源码过长（最多 ${MAX_SOURCE_LENGTH} 个字符，当前 ${source.length} 个）。`,
    );
    return { issues: [issue], variableNames: [] };
  }

  let parser: Parser | undefined;
  try {
    const tokens = tokenize(source);
    parser = new Parser(tokens);
    const statements = parser.parseProgram();
    resolveStatements(statements, parser.variableIndex);
    const variableNames = [...parser.variableNames];
    return {
      internal: { source, variableNames, statements },
      issues: [],
      variableNames: [...variableNames],
    };
  } catch (error) {
    const variableNames = parser ? [...parser.variableNames] : [];
    if (error instanceof TimelineCompileError) {
      return {
        issues: [makeIssue(error.line, error.column, error.message)],
        variableNames,
      };
    }
    // Defensive: the compiler should only ever throw TimelineCompileError, but
    // a UI calling compile on every keystroke must never crash.
    const message = error instanceof Error ? error.message : String(error);
    return {
      issues: [makeIssue(1, 1, `编译时间线程序时发生内部错误：${message}`)],
      variableNames,
    };
  }
}

/**
 * Compile a timeline program once. The returned `program` is immutable from the
 * engine's point of view and can be passed to runTimelineProgram every frame.
 */
export function compileTimelineProgram(source: string): TimelineProgramCompileResult {
  const result = compileInternal(source);
  if (!result.internal) {
    return {
      issues: result.issues,
      variableNames: result.variableNames,
      error: joinIssues(result.issues),
    };
  }
  const internal = result.internal;
  const program: CompiledTimelineProgram = {
    source: internal.source,
    variableNames: [...internal.variableNames],
  };
  compiledPrograms.set(program, internal);
  return {
    program,
    issues: [],
    variableNames: [...internal.variableNames],
  };
}

/**
 * Compile and return a status summary. `ok` is true exactly when the program
 * compiled with no issues.
 */
export function validateTimelineProgram(source: string): TimelineProgramValidationResult {
  const result = compileTimelineProgram(source);
  const ok = result.issues.length === 0;
  const validation: TimelineProgramValidationResult = {
    ok,
    issues: result.issues,
    variableNames: result.variableNames,
  };
  if (result.error !== undefined) validation.error = result.error;
  return validation;
}

/** Convenience boolean helper around validateTimelineProgram. */
export function isTimelineProgramValid(source: string): boolean {
  return compileTimelineProgram(source).issues.length === 0;
}

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------

interface ResolvedProgram {
  internal?: CompiledInternal;
  issues?: TimelineProgramIssue[];
}

/**
 * Look up the private AST for a compiled program. If the caller passes a
 * structured clone / deserialized `{ source, variableNames }` object instead of
 * the original compiled object, compile from its source and cache the result
 * against that object so subsequent frames stay fast.
 */
function resolveProgramInternal(program: unknown): ResolvedProgram {
  if (program !== null && typeof program === 'object') {
    const key = program as CompiledTimelineProgram;
    const cached = compiledPrograms.get(key);
    if (cached) return { internal: cached };
    const source = (program as { source?: unknown }).source;
    if (typeof source === 'string') {
      const compiled = compileInternal(source);
      if (compiled.internal) {
        compiledPrograms.set(key, compiled.internal);
        return { internal: compiled.internal };
      }
      return { issues: compiled.issues };
    }
  }
  return {
    issues: [makeIssue(1, 1, '无效的时间线程序对象；请先调用 compileTimelineProgram。')],
  };
}

function formatNonFinite(value: number): string {
  if (Number.isNaN(value)) return 'NaN';
  return value > 0 ? 'Infinity' : '-Infinity';
}

/**
 * Execute a compiled program from scratch at `time` (seconds).
 *
 * - Every assigned variable is initialized to 0, then the program runs once.
 * - The returned `variables` object is fresh on every call and contains only
 *   plain finite numbers; a variable whose final value is NaN/Infinity is
 *   reported as an issue (and `ok` becomes false) instead of being returned.
 * - `variableNames` always lists every assigned variable, in first-assignment
 *   order, even when a value is omitted because it is non-finite.
 */
export function runTimelineProgram(
  program: CompiledTimelineProgram,
  time: number,
): TimelineProgramRunResult {
  const resolved = resolveProgramInternal(program);
  if (!resolved.internal) {
    const issues =
      resolved.issues && resolved.issues.length > 0
        ? resolved.issues
        : [makeIssue(1, 1, '无法运行时间线程序。')];
    return {
      ok: false,
      variables: {},
      variableNames: [],
      issues,
      error: joinIssues(issues),
    };
  }

  const internal = resolved.internal;
  const names = internal.variableNames;
  const variableNames = [...names];
  const variables: Record<string, number> = {};
  const issues: TimelineProgramIssue[] = [];
  const currentTime = Number(time);

  try {
    const slots = new Float64Array(names.length);
    const lastLine = new Int32Array(names.length);
    const lastColumn = new Int32Array(names.length);

    executeStatements(internal.statements, slots, currentTime, lastLine, lastColumn);

    for (let i = 0; i < names.length; i++) {
      const raw = slots[i];
      if (Number.isFinite(raw)) {
        // Normalize -0 to 0 so results stay plain, comparable numbers.
        const value = raw === 0 ? 0 : raw;
        // defineProperty keeps exotic variable names such as "__proto__" as
        // ordinary own data properties.
        Object.defineProperty(variables, names[i], {
          value,
          enumerable: true,
          writable: true,
          configurable: true,
        });
        continue;
      }
      const line = lastLine[i] > 0 ? lastLine[i] : 1;
      const column = lastColumn[i] > 0 ? lastColumn[i] : 1;
      issues.push(
        makeIssue(
          line,
          column,
          `变量 "${names[i]}" 的最终值不是有限数值（${formatNonFinite(raw)}）。`,
        ),
      );
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    issues.push(makeIssue(1, 1, `运行时间线程序时发生内部错误：${message}`));
  }

  const ok = issues.length === 0;
  const result: TimelineProgramRunResult = {
    ok,
    variables,
    variableNames,
    issues,
  };
  if (!ok) result.error = joinIssues(issues);
  return result;
}
