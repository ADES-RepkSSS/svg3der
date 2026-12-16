/**
 * Small deterministic math expression compiler used by expression-driven
 * editor curves. It intentionally does not use eval/new Function so the
 * Electron Content-Security-Policy can stay strict.
 */

type Node =
  | { kind: 'number'; value: number }
  | { kind: 'variable'; name: string }
  | { kind: 'unary'; op: '+' | '-'; arg: Node }
  | { kind: 'binary'; op: '+' | '-' | '*' | '/' | '^'; left: Node; right: Node }
  | { kind: 'call'; name: string; args: Node[] };

type Token =
  | { kind: 'number'; value: number; position: number }
  | { kind: 'identifier'; value: string; position: number }
  | { kind: 'operator'; value: string; position: number }
  | { kind: 'end'; position: number };

const FUNCTIONS: Record<string, (...args: number[]) => number> = {
  abs: Math.abs,
  acos: Math.acos,
  asin: Math.asin,
  atan: Math.atan,
  atan2: Math.atan2,
  ceil: Math.ceil,
  clamp: (value, min, max) => Math.min(max, Math.max(min, value)),
  cos: Math.cos,
  cosh: Math.cosh,
  deg: (radians) => (radians * 180) / Math.PI,
  exp: Math.exp,
  floor: Math.floor,
  fract: (value) => value - Math.floor(value),
  hypot: Math.hypot,
  ln: Math.log,
  log: Math.log10,
  max: Math.max,
  min: Math.min,
  mod: (value, divisor) => value - divisor * Math.floor(value / divisor),
  pow: Math.pow,
  rad: (degrees) => (degrees * Math.PI) / 180,
  round: Math.round,
  sign: Math.sign,
  sin: Math.sin,
  sinh: Math.sinh,
  sqrt: Math.sqrt,
  tan: Math.tan,
  tanh: Math.tanh,
};

const CONSTANTS: Record<string, number> = {
  e: Math.E,
  pi: Math.PI,
  tau: Math.PI * 2,
};

export class ExpressionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExpressionError';
  }
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;

  while (index < source.length) {
    const char = source[index];
    if (/\s/.test(char)) {
      index += 1;
      continue;
    }

    if (/[0-9.]/.test(char)) {
      const rest = source.slice(index);
      const match = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(rest);
      if (!match) {
        throw new ExpressionError(`Invalid number at position ${index + 1}.`);
      }
      tokens.push({ kind: 'number', value: Number(match[0]), position: index });
      index += match[0].length;
      continue;
    }

    if (/[A-Za-z_]/.test(char)) {
      let end = index + 1;
      while (end < source.length && /[A-Za-z0-9_]/.test(source[end])) end += 1;
      tokens.push({ kind: 'identifier', value: source.slice(index, end), position: index });
      index = end;
      continue;
    }

    if ('+-*/^(),'.includes(char)) {
      tokens.push({ kind: 'operator', value: char, position: index });
      index += 1;
      continue;
    }

    throw new ExpressionError(`Unexpected character "${char}" at position ${index + 1}.`);
  }

  tokens.push({ kind: 'end', position: source.length });
  return tokens;
}

class Parser {
  private index = 0;

  constructor(private readonly tokens: Token[]) {}

  parse(): Node {
    const result = this.parseAddSub();
    if (this.current().kind !== 'end') {
      throw this.error(`Unexpected token after expression.`);
    }
    return result;
  }

  private error(message: string): ExpressionError {
    return new ExpressionError(`${message} (token ${this.index + 1})`);
  }

  private current(): Token {
    return this.tokens[this.index];
  }

  private consumeOperator(value: string): boolean {
    const token = this.current();
    if (token.kind === 'operator' && token.value === value) {
      this.index += 1;
      return true;
    }
    return false;
  }

  private parseAddSub(): Node {
    let left = this.parseMulDiv();
    for (;;) {
      if (this.consumeOperator('+')) {
        left = { kind: 'binary', op: '+', left, right: this.parseMulDiv() };
      } else if (this.consumeOperator('-')) {
        left = { kind: 'binary', op: '-', left, right: this.parseMulDiv() };
      } else {
        return left;
      }
    }
  }

  private parseMulDiv(): Node {
    let left = this.parseUnary();
    for (;;) {
      if (this.consumeOperator('*')) {
        left = { kind: 'binary', op: '*', left, right: this.parseUnary() };
      } else if (this.consumeOperator('/')) {
        left = { kind: 'binary', op: '/', left, right: this.parseUnary() };
      } else {
        return left;
      }
    }
  }

  private parseUnary(): Node {
    if (this.consumeOperator('+')) return { kind: 'unary', op: '+', arg: this.parseUnary() };
    if (this.consumeOperator('-')) return { kind: 'unary', op: '-', arg: this.parseUnary() };
    return this.parsePower();
  }

  private parsePower(): Node {
    const base = this.parsePrimary();
    if (this.consumeOperator('^')) {
      // Right-associative; unary on the RHS gives -2^2 = -(2^2).
      return { kind: 'binary', op: '^', left: base, right: this.parseUnary() };
    }
    return base;
  }

  private parsePrimary(): Node {
    const token = this.current();
    if (token.kind === 'number') {
      this.index += 1;
      return { kind: 'number', value: token.value };
    }
    if (token.kind === 'identifier') {
      this.index += 1;
      const following = this.current();
      if (following.kind === 'operator' && following.value === '(') {
        this.index += 1;
        const args: Node[] = [];
        const afterOpen = this.current();
        if (afterOpen.kind === 'operator' && afterOpen.value === ')') {
          this.index += 1;
          return { kind: 'call', name: token.value.toLowerCase(), args };
        }
        for (;;) {
          args.push(this.parseAddSub());
          if (this.consumeOperator(',')) continue;
          const close = this.current();
          if (close.kind === 'operator' && close.value === ')') {
            this.index += 1;
            break;
          }
          throw this.error('Expected "," or ")".');
        }
        return { kind: 'call', name: token.value.toLowerCase(), args };
      }
      return { kind: 'variable', name: token.value };
    }
    if (token.kind === 'operator' && token.value === '(') {
      this.index += 1;
      const value = this.parseAddSub();
      if (!this.consumeOperator(')')) throw this.error('Expected ")".');
      return value;
    }
    throw this.error('Expected a number, variable or parenthesized expression.');
  }
}

function evaluateNode(node: Node, variables: Record<string, number>): number {
  switch (node.kind) {
    case 'number':
      return node.value;
    case 'variable': {
      const value = Object.prototype.hasOwnProperty.call(variables, node.name)
        ? variables[node.name]
        : CONSTANTS[node.name];
      if (value === undefined) throw new ExpressionError(`Unknown variable "${node.name}".`);
      return value;
    }
    case 'unary':
      return node.op === '-' ? -evaluateNode(node.arg, variables) : evaluateNode(node.arg, variables);
    case 'binary': {
      const left = evaluateNode(node.left, variables);
      const right = evaluateNode(node.right, variables);
      switch (node.op) {
        case '+':
          return left + right;
        case '-':
          return left - right;
        case '*':
          return left * right;
        case '/':
          return left / right;
        case '^':
          return Math.pow(left, right);
      }
      // Unreachable, keeps strict switch checking happy.
      return Number.NaN;
    }
    case 'call': {
      const fn = FUNCTIONS[node.name];
      if (!fn) throw new ExpressionError(`Unknown function "${node.name}".`);
      return fn(...node.args.map((arg) => evaluateNode(arg, variables)));
    }
  }
}

type CompiledExpression = (variables: Record<string, number>) => number;
const cache = new Map<string, CompiledExpression>();

export function compileExpression(source: string): CompiledExpression {
  const existing = cache.get(source);
  if (existing) return existing;
  const trimmed = source.trim();
  if (!trimmed) throw new ExpressionError('Expression is empty.');
  const ast = new Parser(tokenize(trimmed)).parse();
  const compiled: CompiledExpression = (variables) => evaluateNode(ast, variables);
  cache.set(source, compiled);
  return compiled;
}

export function evaluateExpression(
  source: string,
  variables: Record<string, number>,
): number {
  return compileExpression(source)(variables);
}
