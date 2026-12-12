export type ExprNode =
  | { kind: 'number'; value: number }
  | { kind: 'var'; name: string }
  | { kind: 'unary'; op: '+' | '-' | '!'; arg: ExprNode }
  | { kind: 'binary'; op: '+' | '-' | '*' | '/' | '%' | '<' | '<=' | '>' | '>=' | '==' | '!=' | '&&' | '||'; left: ExprNode; right: ExprNode }
  | { kind: 'ternary'; cond: ExprNode; whenTrue: ExprNode; whenFalse: ExprNode }
  | { kind: 'call'; name: string; args: ExprNode[] };

type TokenType = 'number' | 'ident' | 'op' | 'lparen' | 'rparen' | 'comma' | 'question' | 'colon' | 'eof';

interface Token {
  type: TokenType;
  value: string;
  pos: number;
}

const MAX_EXPRESSION_LENGTH = 512;
const MAX_AST_DEPTH = 64;

const ALLOWED_FUNCTIONS: Record<string, { minArgs: number; maxArgs: number }> = {
  min: { minArgs: 1, maxArgs: 16 },
  max: { minArgs: 1, maxArgs: 16 },
  clamp: { minArgs: 3, maxArgs: 3 },
  round: { minArgs: 1, maxArgs: 1 },
  floor: { minArgs: 1, maxArgs: 1 },
  ceil: { minArgs: 1, maxArgs: 1 },
  abs: { minArgs: 1, maxArgs: 1 },
};

function tokenize(input: string): { tokens?: Token[]; error?: string } {
  const tokens: Token[] = [];
  let i = 0;
  const len = input.length;

  while (i < len) {
    const ch = input[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i += 1;
      continue;
    }

    if ((ch >= '0' && ch <= '9') || (ch === '.' && i + 1 < len && input[i + 1] >= '0' && input[i + 1] <= '9')) {
      const start = i;
      let dotCount = 0;
      while (i < len) {
        const c = input[i];
        if (c >= '0' && c <= '9') {
          i += 1;
        } else if (c === '.') {
          dotCount += 1;
          if (dotCount > 1) {
            return { error: `Número inválido en posición ${start}` };
          }
          i += 1;
        } else {
          break;
        }
      }
      const raw = input.slice(start, i);
      const parsed = Number(raw);
      if (!Number.isFinite(parsed)) {
        return { error: `Número inválido "${raw}"` };
      }
      tokens.push({ type: 'number', value: raw, pos: start });
      continue;
    }

    if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_') {
      const start = i;
      i += 1;
      while (i < len) {
        const c = input[i];
        if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c === '_') {
          i += 1;
        } else {
          break;
        }
      }
      tokens.push({ type: 'ident', value: input.slice(start, i), pos: start });
      continue;
    }

    const two = input.slice(i, i + 2);
    if (two === '<=' || two === '>=' || two === '==' || two === '!=' || two === '&&' || two === '||') {
      tokens.push({ type: 'op', value: two, pos: i });
      i += 2;
      continue;
    }

    if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '%' || ch === '<' || ch === '>' || ch === '!') {
      tokens.push({ type: 'op', value: ch, pos: i });
      i += 1;
      continue;
    }

    if (ch === '(') {
      tokens.push({ type: 'lparen', value: ch, pos: i });
      i += 1;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen', value: ch, pos: i });
      i += 1;
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'comma', value: ch, pos: i });
      i += 1;
      continue;
    }
    if (ch === '?') {
      tokens.push({ type: 'question', value: ch, pos: i });
      i += 1;
      continue;
    }
    if (ch === ':') {
      tokens.push({ type: 'colon', value: ch, pos: i });
      i += 1;
      continue;
    }

    return { error: `Carácter inesperado "${ch}" en posición ${i}` };
  }

  tokens.push({ type: 'eof', value: '', pos: len });
  return { tokens };
}

export function parseExpression(expr: string): { ast?: ExprNode; error?: string } {
  if (typeof expr !== 'string') {
    return { error: 'La expresión debe ser texto.' };
  }
  const trimmed = expr.trim();
  if (!trimmed) {
    return { error: 'La expresión está vacía.' };
  }
  if (trimmed.length > MAX_EXPRESSION_LENGTH) {
    return { error: `La expresión supera el máximo de ${MAX_EXPRESSION_LENGTH} caracteres.` };
  }

  const tokenized = tokenize(trimmed);
  if (tokenized.error || !tokenized.tokens) {
    return { error: tokenized.error ?? 'Error al tokenizar la expresión.' };
  }

  const tokens = tokenized.tokens;
  let index = 0;

  const peek = () => tokens[index];
  const consume = () => tokens[index++];

  const parseTernary = (depth: number): ExprNode => {
    if (depth > MAX_AST_DEPTH) {
      throw new Error('La expresión excede la profundidad máxima permitida.');
    }
    const cond = parseOr(depth + 1);
    if (peek().type === 'question') {
      consume();
      const whenTrue = parseTernary(depth + 1);
      if (peek().type !== 'colon') {
        throw new Error('Falta ":" en expresión condicional.');
      }
      consume();
      const whenFalse = parseTernary(depth + 1);
      return { kind: 'ternary', cond, whenTrue, whenFalse };
    }
    return cond;
  };

  const parseOr = (depth: number): ExprNode => {
    let left = parseAnd(depth + 1);
    while (peek().type === 'op' && peek().value === '||') {
      consume();
      const right = parseAnd(depth + 1);
      left = { kind: 'binary', op: '||', left, right };
    }
    return left;
  };

  const parseAnd = (depth: number): ExprNode => {
    let left = parseEquality(depth + 1);
    while (peek().type === 'op' && peek().value === '&&') {
      consume();
      const right = parseEquality(depth + 1);
      left = { kind: 'binary', op: '&&', left, right };
    }
    return left;
  };

  const parseEquality = (depth: number): ExprNode => {
    let left = parseComparison(depth + 1);
    while (peek().type === 'op' && (peek().value === '==' || peek().value === '!=')) {
      const op = consume().value as '==' | '!=';
      const right = parseComparison(depth + 1);
      left = { kind: 'binary', op, left, right };
    }
    return left;
  };

  const parseComparison = (depth: number): ExprNode => {
    let left = parseAdditive(depth + 1);
    while (peek().type === 'op' && (peek().value === '<' || peek().value === '<=' || peek().value === '>' || peek().value === '>=')) {
      const op = consume().value as '<' | '<=' | '>' | '>=';
      const right = parseAdditive(depth + 1);
      left = { kind: 'binary', op, left, right };
    }
    return left;
  };

  const parseAdditive = (depth: number): ExprNode => {
    let left = parseMultiplicative(depth + 1);
    while (peek().type === 'op' && (peek().value === '+' || peek().value === '-')) {
      const op = consume().value as '+' | '-';
      const right = parseMultiplicative(depth + 1);
      left = { kind: 'binary', op, left, right };
    }
    return left;
  };

  const parseMultiplicative = (depth: number): ExprNode => {
    let left = parseUnary(depth + 1);
    while (peek().type === 'op' && (peek().value === '*' || peek().value === '/' || peek().value === '%')) {
      const op = consume().value as '*' | '/' | '%';
      const right = parseUnary(depth + 1);
      left = { kind: 'binary', op, left, right };
    }
    return left;
  };

  const parseUnary = (depth: number): ExprNode => {
    if (depth > MAX_AST_DEPTH) {
      throw new Error('La expresión excede la profundidad máxima permitida.');
    }
    const tok = peek();
    if (tok.type === 'op' && (tok.value === '+' || tok.value === '-' || tok.value === '!')) {
      consume();
      return { kind: 'unary', op: tok.value, arg: parseUnary(depth + 1) };
    }
    return parsePrimary(depth + 1);
  };

  const parsePrimary = (depth: number): ExprNode => {
    if (depth > MAX_AST_DEPTH) {
      throw new Error('La expresión excede la profundidad máxima permitida.');
    }
    const tok = peek();
    if (tok.type === 'number') {
      consume();
      return { kind: 'number', value: Number(tok.value) };
    }
    if (tok.type === 'ident') {
      consume();
      if (peek().type === 'lparen') {
        const fnMeta = ALLOWED_FUNCTIONS[tok.value];
        if (!fnMeta) {
          throw new Error(`Función no permitida: "${tok.value}"`);
        }
        consume();
        const args: ExprNode[] = [];
        if (peek().type !== 'rparen') {
          args.push(parseTernary(depth + 1));
          while (peek().type === 'comma') {
            consume();
            args.push(parseTernary(depth + 1));
          }
        }
        if (peek().type !== 'rparen') {
          throw new Error(`Falta ")" al cerrar llamada a ${tok.value}`);
        }
        consume();
        if (args.length < fnMeta.minArgs || args.length > fnMeta.maxArgs) {
          throw new Error(`Cantidad de argumentos inválida en ${tok.value}()`);
        }
        return { kind: 'call', name: tok.value, args };
      }
      return { kind: 'var', name: tok.value };
    }
    if (tok.type === 'lparen') {
      consume();
      const inner = parseTernary(depth + 1);
      if (peek().type !== 'rparen') {
        throw new Error('Falta paréntesis de cierre ")"');
      }
      consume();
      return inner;
    }
    throw new Error(`Token inesperado "${tok.value || 'fin de expresión'}" en posición ${tok.pos}`);
  };

  try {
    const ast = parseTernary(0);
    if (peek().type !== 'eof') {
      return { error: `Token inesperado "${peek().value}" en posición ${peek().pos}` };
    }
    return { ast };
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Expresión inválida.' };
  }
}

export function evaluateAst(node: ExprNode, vars: Record<string, number>): number {
  switch (node.kind) {
    case 'number':
      return node.value;
    case 'var': {
      if (!Object.prototype.hasOwnProperty.call(vars, node.name)) {
        throw new Error(`Variable desconocida "${node.name}"`);
      }
      const val = vars[node.name];
      if (!Number.isFinite(val)) {
        throw new Error(`Valor inválido para variable "${node.name}"`);
      }
      return val;
    }
    case 'unary': {
      const val = evaluateAst(node.arg, vars);
      if (node.op === '+') return val;
      if (node.op === '-') return -val;
      return val === 0 ? 1 : 0;
    }
    case 'ternary': {
      const cond = evaluateAst(node.cond, vars);
      return cond !== 0 ? evaluateAst(node.whenTrue, vars) : evaluateAst(node.whenFalse, vars);
    }
    case 'binary': {
      if (node.op === '&&') {
        return evaluateAst(node.left, vars) !== 0 && evaluateAst(node.right, vars) !== 0 ? 1 : 0;
      }
      if (node.op === '||') {
        return evaluateAst(node.left, vars) !== 0 || evaluateAst(node.right, vars) !== 0 ? 1 : 0;
      }
      const left = evaluateAst(node.left, vars);
      const right = evaluateAst(node.right, vars);
      switch (node.op) {
        case '+': return left + right;
        case '-': return left - right;
        case '*': return left * right;
        case '/':
          if (right === 0) throw new Error('División por cero.');
          return left / right;
        case '%':
          if (right === 0) throw new Error('Módulo por cero.');
          return left % right;
        case '<': return left < right ? 1 : 0;
        case '<=': return left <= right ? 1 : 0;
        case '>': return left > right ? 1 : 0;
        case '>=': return left >= right ? 1 : 0;
        case '==': return left === right ? 1 : 0;
        case '!=': return left !== right ? 1 : 0;
      }
    }
    case 'call': {
      const args = node.args.map((arg) => evaluateAst(arg, vars));
      switch (node.name) {
        case 'min': return Math.min(...args);
        case 'max': return Math.max(...args);
        case 'clamp': {
          const lo = Math.min(args[1], args[2]);
          const hi = Math.max(args[1], args[2]);
          return Math.min(hi, Math.max(lo, args[0]));
        }
        case 'round': return Math.round(args[0]);
        case 'floor': return Math.floor(args[0]);
        case 'ceil': return Math.ceil(args[0]);
        case 'abs': return Math.abs(args[0]);
        default:
          throw new Error(`Función no soportada: "${node.name}"`);
      }
    }
  }
}

export function collectAstVariables(node: ExprNode, out: Set<string> = new Set()): Set<string> {
  switch (node.kind) {
    case 'number':
      return out;
    case 'var':
      out.add(node.name);
      return out;
    case 'unary':
      return collectAstVariables(node.arg, out);
    case 'binary':
      collectAstVariables(node.left, out);
      return collectAstVariables(node.right, out);
    case 'ternary':
      collectAstVariables(node.cond, out);
      collectAstVariables(node.whenTrue, out);
      return collectAstVariables(node.whenFalse, out);
    case 'call':
      for (const arg of node.args) collectAstVariables(arg, out);
      return out;
  }
}

export function evaluateMeasureValue(
  value: number | string,
  vars: Record<string, number>
): { value?: number; error?: string } {
  if (typeof value === 'number') {
    return Number.isFinite(value)
      ? { value }
      : { error: 'El valor numérico no es finito.' };
  }
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed) {
    return { error: 'La medida está vacía.' };
  }
  const asDirectNum = Number(trimmed.replace(',', '.'));
  if (/^-?\d+([.,]\d+)?$/.test(trimmed) && Number.isFinite(asDirectNum)) {
    return { value: asDirectNum };
  }
  const parsed = parseExpression(trimmed);
  if (parsed.error || !parsed.ast) {
    return { error: parsed.error ?? 'Fórmula inválida.' };
  }
  try {
    const result = evaluateAst(parsed.ast, vars);
    if (!Number.isFinite(result)) {
      return { error: 'El resultado de la fórmula no es un número finito.' };
    }
    return { value: result };
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Error al evaluar la fórmula.' };
  }
}

export function isReservedExpressionFunction(name: string): boolean {
  return Object.prototype.hasOwnProperty.call(ALLOWED_FUNCTIONS, name);
}

export function renameExpressionVariable(
  expr: string,
  oldName: string,
  newName: string
): { result: string; changed: boolean; error?: string } {
  if (typeof expr !== 'string') {
    return { result: '', changed: false, error: 'La expresión debe ser texto.' };
  }
  if (!oldName || !newName || oldName === newName || !expr.trim()) {
    return { result: expr, changed: false };
  }

  const tokenized = tokenize(expr);
  if (tokenized.error || !tokenized.tokens) {
    return { result: expr, changed: false, error: tokenized.error ?? 'Error al tokenizar la expresión.' };
  }

  const tokens = tokenized.tokens;
  let out = '';
  let cursor = 0;
  let changed = false;

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.type === 'ident' && tok.value === oldName && tokens[i + 1]?.type !== 'lparen') {
      out += expr.slice(cursor, tok.pos) + newName;
      cursor = tok.pos + tok.value.length;
      changed = true;
    }
  }

  if (!changed) {
    return { result: expr, changed: false };
  }
  out += expr.slice(cursor);
  return { result: out, changed: true };
}

export function findUnknownExpressionVariables(
  expr: string,
  knownVars: Set<string>
): { unknown: string[]; error?: string } {
  const parsed = parseExpression(expr);
  if (parsed.error || !parsed.ast) {
    return { unknown: [], error: parsed.error ?? 'Expresión inválida.' };
  }
  const used = collectAstVariables(parsed.ast);
  const unknown: string[] = [];
  for (const name of used) {
    if (!knownVars.has(name)) {
      unknown.push(name);
    }
  }
  return { unknown };
}

export function evaluateConditionExpression(
  expr: string,
  vars: Record<string, number>
): { visible?: boolean; error?: string } {
  const parsed = parseExpression(expr);
  if (parsed.error || !parsed.ast) {
    return { error: parsed.error ?? 'Condición inválida.' };
  }
  try {
    const result = evaluateAst(parsed.ast, vars);
    if (!Number.isFinite(result)) {
      return { error: 'La condición produjo un valor inválido.' };
    }
    return { visible: result !== 0 };
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Error al evaluar condición.' };
  }
}
