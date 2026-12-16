import assert from 'node:assert/strict';
import { createServer } from 'vite';

/**
 * Standalone tests for the deterministic animation-timeline mini-program engine
 * and the shared math tables it uses from expression.ts.
 *
 * Run from the repository root:
 *   node scripts/test-timeline-program.mjs
 */

const server = await createServer({
  appType: 'custom',
  server: { middlewareMode: true },
  logLevel: 'error',
});

try {
  const timeline = await server.ssrLoadModule('/src/renderer/editor/timelineProgram.ts');
  const expression = await server.ssrLoadModule('/src/renderer/editor/expression.ts');

  // -------------------------------------------------------------------------
  // Shared math tables in expression.ts
  // -------------------------------------------------------------------------

  const expectedMathFunctions = [
    'abs', 'acos', 'asin', 'atan', 'atan2', 'ceil', 'clamp', 'cos', 'cosh', 'deg',
    'exp', 'floor', 'fract', 'hypot', 'ifelse', 'lerp', 'ln', 'log', 'max', 'min',
    'mix', 'mod', 'pow', 'rad', 'round', 'sign', 'sin', 'sinh', 'smoothstep',
    'sqrt', 'step', 'tan', 'tanh',
  ];
  const mathFunctionNames = Object.keys(expression.MATH_FUNCTIONS).sort();
  assert.deepEqual(mathFunctionNames, [...expectedMathFunctions].sort(), 'MATH_FUNCTIONS should list the full built-in set');
  assert.deepEqual(
    Object.keys(expression.MATH_FUNCTION_ARITY).sort(),
    mathFunctionNames,
    'MATH_FUNCTION_ARITY should have an entry for every math function',
  );
  assert.deepEqual(Object.keys(expression.MATH_CONSTANTS).sort(), ['e', 'pi', 'tau']);
  assert.equal(expression.MATH_CONSTANTS.pi, Math.PI);
  assert.equal(expression.MATH_CONSTANTS.e, Math.E);
  assert.equal(expression.MATH_CONSTANTS.tau, Math.PI * 2);
  assert.equal(expression.MATH_FUNCTION_ARITY.mix.min, 3);
  assert.equal(expression.MATH_FUNCTION_ARITY.mix.max, 3);

  // Existing expression behavior must stay intact.
  assert.equal(expression.evaluateExpression('sin(pi/2)', {}), 1);
  assert.equal(expression.evaluateExpression('2^3^2', {}), 512);
  assert.equal(expression.evaluateExpression('clamp(1 + 2*3, 0, 5)', {}), 5);
  assert.throws(() => expression.evaluateExpression('1 + missing', {}), /Unknown variable/);
  assert.throws(() => expression.evaluateExpression('nope(1)', {}), /Unknown function/);
  assert.throws(() => expression.evaluateExpression('', {}), /Expression is empty/);
  // Historical expression.ts behavior: function-call names are lower-cased.
  // The timeline program engine is case-sensitive (tested below).
  assert.equal(expression.evaluateExpression('SIN(pi/2)', {}), 1);
  // Shared helpers must work in parameter expressions too.
  assert.equal(expression.evaluateExpression('mix(0, 10, 0.25)', {}), 2.5);
  assert.equal(expression.evaluateExpression('lerp(0, 10, 0.25)', {}), 2.5);
  assert.equal(expression.evaluateExpression('mix(-1, 1, 0.25)', {}), -0.5);
  assert.equal(expression.evaluateExpression('smoothstep(0, 1, 0.5)', {}), 0.5);
  assert.equal(expression.evaluateExpression('smoothstep(0, 1, -2)', {}), 0);
  assert.equal(expression.evaluateExpression('smoothstep(0, 1, 2)', {}), 1);
  assert.equal(expression.evaluateExpression('smoothstep(2, 2, 1.5)', {}), 0);
  assert.equal(expression.evaluateExpression('smoothstep(2, 2, 2)', {}), 1);
  assert.equal(expression.evaluateExpression('ifelse(0, 1, 2)', {}), 2);
  assert.equal(expression.evaluateExpression('ifelse(3, 1, 2)', {}), 1);
  assert.equal(expression.evaluateExpression('ifelse(-3, 1, 2)', {}), 1);
  assert.equal(expression.evaluateExpression('ifelse(0/0, 1, 2)', {}), 2);
  assert.equal(expression.evaluateExpression('step(0.5, 0.4)', {}), 0);
  assert.equal(expression.evaluateExpression('step(0.5, 0.5)', {}), 1);
  assert.equal(expression.evaluateExpression('step(0.5, 0.6)', {}), 1);
  // Null-prototype tables must not leak Object.prototype members as math.
  assert.throws(() => expression.evaluateExpression('constructor(1)', {}), /Unknown function/);
  assert.throws(() => expression.evaluateExpression('constructor', {}), /Unknown variable/);
  assert.throws(() => expression.evaluateExpression('toString(1)', {}), /Unknown function/);

  // -------------------------------------------------------------------------
  // Helpers for timeline program tests
  // -------------------------------------------------------------------------

  function approx(actual, expected, tolerance = 1e-9, label = '') {
    assert.equal(typeof actual, 'number', `${label}: expected a number, got ${typeof actual}`);
    assert.ok(Number.isFinite(actual), `${label}: expected a finite number, got ${actual}`);
    assert.ok(
      Math.abs(actual - expected) <= tolerance,
      `${label}: expected ${expected}, got ${actual} (tolerance ${tolerance})`,
    );
  }

  function compileOk(source) {
    const result = timeline.compileTimelineProgram(source);
    assert.deepEqual(result.issues, [], `expected program to compile, got: ${result.error ?? JSON.stringify(result.issues)}`);
    assert.equal(result.error, undefined);
    assert.ok(result.program, 'compile should return a program');
    assert.deepEqual(result.variableNames, result.program.variableNames);
    const validation = timeline.validateTimelineProgram(source);
    assert.equal(validation.ok, true);
    assert.deepEqual(validation.issues, []);
    assert.equal(validation.error, undefined);
    assert.deepEqual(validation.variableNames, result.variableNames);
    assert.equal(timeline.isTimelineProgramValid(source), true);
    return result.program;
  }

  function runAt(program, time) {
    const result = timeline.runTimelineProgram(program, time);
    assert.equal(result.ok, true, `expected ok run at time ${time}: ${result.error ?? 'unknown error'}`);
    assert.deepEqual(result.issues, [], `expected no issues at time ${time}`);
    assert.equal(result.error, undefined);
    assert.deepEqual(result.variableNames, program.variableNames);
    return result;
  }

  function expectCompileIssue(source, expected) {
    const result = timeline.compileTimelineProgram(source);
    assert.equal(result.program, undefined, 'a failed compile must not return a program');
    assert.equal(
      result.issues.length,
      1,
      `expected exactly one issue for ${JSON.stringify(source)}, got ${JSON.stringify(result.issues)}`,
    );
    const issue = result.issues[0];
    assert.equal(issue.line, expected.line, `issue line for ${JSON.stringify(source)}: ${issue.message}`);
    if (expected.column !== undefined) {
      assert.equal(issue.column, expected.column, `issue column for ${JSON.stringify(source)}: ${issue.message}`);
    }
    const parts =
      expected.includes === undefined
        ? []
        : Array.isArray(expected.includes)
          ? expected.includes
          : [expected.includes];
    for (const part of parts) {
      assert.ok(
        issue.message.includes(part),
        `expected issue message to include ${JSON.stringify(part)}, got ${JSON.stringify(issue.message)}`,
      );
    }
    if (expected.pattern) assert.match(issue.message, expected.pattern);
    assert.equal(result.error, issue.message, 'error should equal the single joined issue message');
    if (expected.variableNames !== undefined) {
      assert.deepEqual(result.variableNames, expected.variableNames);
    }
    const validation = timeline.validateTimelineProgram(source);
    assert.equal(validation.ok, false);
    assert.deepEqual(validation.issues, result.issues);
    assert.equal(validation.error, result.error);
    assert.deepEqual(validation.variableNames, result.variableNames);
    assert.equal(timeline.isTimelineProgramValid(source), false);
    return issue;
  }

  // -------------------------------------------------------------------------
  // Empty program, validate(), compile result shape
  // -------------------------------------------------------------------------

  {
    const compiled = timeline.compileTimelineProgram('');
    assert.deepEqual(compiled.issues, []);
    assert.ok(compiled.program);
    assert.deepEqual(compiled.variableNames, []);
    assert.equal(compiled.error, undefined);
    assert.equal(compiled.program.source, '');
    assert.deepEqual(compiled.program.variableNames, []);

    const validation = timeline.validateTimelineProgram('');
    assert.equal(validation.ok, true);
    assert.deepEqual(validation.issues, []);
    assert.deepEqual(validation.variableNames, []);
    assert.equal(validation.error, undefined);

    const run = timeline.runTimelineProgram(compiled.program, 3);
    assert.equal(run.ok, true);
    assert.deepEqual(run.variables, {});
    assert.deepEqual(run.variableNames, []);
    assert.deepEqual(run.issues, []);
    assert.equal(run.error, undefined);

    // Whitespace/comment-only programs are valid and empty.
    const commentsOnly = compileOk('# nothing here\n// still nothing\n\n');
    assert.deepEqual(commentsOnly.variableNames, []);
    assert.equal(timeline.runTimelineProgram(commentsOnly, 1).ok, true);
  }

  // -------------------------------------------------------------------------
  // Assignments, arithmetic, constants, time
  // -------------------------------------------------------------------------

  {
    const arithmetic = compileOk(
      [
        'sum = 1 + 2 * 3 - 4 / 2',
        'power = 2 ^ 3 ^ 2',
        'negative = -2 ^ 2',
        'unary = +5 - -2',
        'decimal = .5 + .25 + 1e2 + 5e-1',
        'modulo = 7 % 3',
        'flooredModulo = -1 % 3',
        'parens = (1 + 2) * 3',
        'leftAssoc = 10 - 3 - 2',
        'fraction = 7 / 2',
        'dotProduct = 2 * 3.5 + 1',
      ].join('\n'),
    );
    const run = runAt(arithmetic, 0);
    assert.equal(run.variables.sum, 5);
    assert.equal(run.variables.power, 512, '^ must be right-associative');
    assert.equal(run.variables.negative, -4, '-2^2 must be -(2^2)');
    assert.equal(run.variables.unary, 7);
    approx(run.variables.decimal, 101.25, 0, 'decimal/exponent literals');
    assert.equal(run.variables.modulo, 1);
    assert.equal(run.variables.flooredModulo, 2, '% uses floored modulo, matching mod()');
    assert.equal(run.variables.parens, 9);
    assert.equal(run.variables.leftAssoc, 5);
    assert.equal(run.variables.fraction, 3.5);
    assert.equal(run.variables.dotProduct, 8);
    assert.deepEqual(run.variableNames, [
      'sum', 'power', 'negative', 'unary', 'decimal', 'modulo', 'flooredModulo',
      'parens', 'leftAssoc', 'fraction', 'dotProduct',
    ]);
  }

  {
    const constants = compileOk('p = pi\nq = e\nr = tau\n');
    const run = runAt(constants, 0);
    assert.equal(run.variables.p, Math.PI);
    assert.equal(run.variables.q, Math.E);
    assert.equal(run.variables.r, Math.PI * 2);
  }

  {
    // Mirrors the program the timeline UI integration applies via
    // `timeline program` (comments with quotes must stay harmless).
    const integrationProgram = compileOk(
      [
        '# "quoted" comment stays safe in the encoded command',
        'amp = 0.4 + 0.3 * sin(time)',
        'if time > 3 {',
        '  amp = 1.2',
        '}',
        'phase = amp * 0.5',
      ].join('\n'),
    );
    assert.deepEqual(integrationProgram.variableNames, ['amp', 'phase']);
    const expectedAmp2 = 0.4 + 0.3 * Math.sin(2);
    const atTwo = runAt(integrationProgram, 2);
    approx(atTwo.variables.amp, expectedAmp2, 1e-12, 'integration amp at 2');
    approx(atTwo.variables.phase, expectedAmp2 * 0.5, 1e-12, 'integration phase at 2');
    const atFour = runAt(integrationProgram, 4);
    assert.equal(atFour.variables.amp, 1.2);
    assert.equal(atFour.variables.phase, 0.6);
    approx(runAt(integrationProgram, 2).variables.amp, expectedAmp2, 1e-12, 're-run at 2');
  }

  {
    const timeProgram = compileOk('seconds = time\ndoubled = time * 2\nshifted = time - 0.5\n');
    const atZero = runAt(timeProgram, 0);
    assert.equal(atZero.variables.seconds, 0);
    assert.equal(atZero.variables.doubled, 0);
    assert.equal(atZero.variables.shifted, -0.5);

    const atTwoAndHalf = runAt(timeProgram, 2.5);
    assert.equal(atTwoAndHalf.variables.seconds, 2.5);
    assert.equal(atTwoAndHalf.variables.doubled, 5);
    assert.equal(atTwoAndHalf.variables.shifted, 2);
    assert.deepEqual(atTwoAndHalf.variableNames, ['seconds', 'doubled', 'shifted']);

    // Negative time is just a number; time is never clamped.
    const atNegative = runAt(timeProgram, -2);
    assert.equal(atNegative.variables.seconds, -2);
    assert.equal(atNegative.variables.doubled, -4);
  }

  {
    // Reading other variables, including one assigned later in the source:
    // every collected variable is initialized to 0 before execution.
    const references = compileOk('a = 2\nb = a * 3 + 1\nc = b + a\n');
    const run = runAt(references, 0);
    assert.equal(run.variables.a, 2);
    assert.equal(run.variables.b, 7);
    assert.equal(run.variables.c, 9);

    const readBeforeAssign = runAt(compileOk('a = b + 1\nb = 2\n'), 0);
    assert.equal(readBeforeAssign.variables.a, 1, 'b starts at 0 before its assignment');
    assert.equal(readBeforeAssign.variables.b, 2);

    const selfReference = runAt(compileOk('a = a + 1\n'), 0);
    assert.equal(selfReference.variables.a, 1, 'a starts at 0 on every run');

    const reassign = runAt(compileOk('a = 1\na = a + 2\na = a * 10\n'), 0);
    assert.equal(reassign.variables.a, 30, 'later assignments win');
    assert.deepEqual(reassign.variableNames, ['a']);
  }

  // -------------------------------------------------------------------------
  // Comparisons, logical operators and keyword spellings
  // -------------------------------------------------------------------------

  {
    const logic = compileOk(
      [
        'lt = 1 < 2',
        'le = 2 <= 2',
        'gt = 3 > 4',
        'ge = 4 >= 4',
        'eq = 2 == 2',
        'ne = 2 != 2',
        'andWord = 1 < 2 and 3 > 2',
        'andSym = 1 < 2 && 3 < 2',
        'orWord = 0 or 5',
        'orSym = 0 || 0',
        'notWord = not 0',
        'notSym = !7',
        'doubleNot = !!5',
        'truthy = 2 && 3',
        'nonzeroOr = 0 || 2',
        'precedence = 1 + 2 * 3 == 7 and 2 ^ 3 == 8',
        'notGroup = not (1 == 2)',
        'notPrecedence = not 0 == 1',
        'orPrecedence = 0 or 1 and 0',
      ].join('\n'),
    );
    const run = runAt(logic, 0);
    assert.deepEqual(run.variables, {
      lt: 1,
      le: 1,
      gt: 0,
      ge: 1,
      eq: 1,
      ne: 0,
      andWord: 1,
      andSym: 0,
      orWord: 1,
      orSym: 0,
      notWord: 1,
      notSym: 0,
      doubleNot: 1,
      truthy: 1,
      nonzeroOr: 1,
      precedence: 1,
      notGroup: 1,
      notPrecedence: 1,
      orPrecedence: 0,
    });
    for (const value of Object.values(run.variables)) {
      assert.ok(value === 0 || value === 1, 'comparisons/logicals must return exactly 1 or 0');
    }
  }

  {
    // Keyword-preceded names are ordinary identifiers; keywords are exact.
    const keywordPrefixes = compileOk(
      'android = 2\norbit = 3\nnothing = 4\norder = 5\nsafe = android + orbit + nothing + order\n',
    );
    assert.equal(runAt(keywordPrefixes, 0).variables.safe, 14);
  }

  // -------------------------------------------------------------------------
  // if / else if / else, braces, nesting, conditionals
  // -------------------------------------------------------------------------

  {
    // Exact example from the approved scope.
    const example = compileOk(
      [
        'a = sin(time)',
        'b = 0.5 + 0.3 * cos(2 * time)',
        'if time > 4 {',
        '  b = 0.8 + 0.2 * sin(time * 3)',
        '} else if time > 2 {',
        '  b = 0.3',
        '} else {',
        '  b = 0',
        '}',
        'c = ifelse(b > 0.5, 1, 0)',
      ].join('\n'),
    );
    assert.deepEqual(example.variableNames, ['a', 'b', 'c']);

    const at0 = runAt(example, 0);
    approx(at0.variables.a, 0, 1e-12, 'a at 0');
    assert.equal(at0.variables.b, 0);
    assert.equal(at0.variables.c, 0);

    const at1 = runAt(example, 1);
    approx(at1.variables.a, Math.sin(1), 1e-12, 'a at 1');
    assert.equal(at1.variables.b, 0);
    assert.equal(at1.variables.c, 0);

    const at2 = runAt(example, 2);
    assert.equal(at2.variables.b, 0, 'time == 2 falls into else');
    assert.equal(at2.variables.c, 0);

    const at3 = runAt(example, 3);
    approx(at3.variables.a, Math.sin(3), 1e-12, 'a at 3');
    assert.equal(at3.variables.b, 0.3);
    assert.equal(at3.variables.c, 0);

    const at4 = runAt(example, 4);
    assert.equal(at4.variables.b, 0.3, 'time == 4 takes the middle branch');
    assert.equal(at4.variables.c, 0);

    const at5 = runAt(example, 5);
    approx(at5.variables.a, Math.sin(5), 1e-12, 'a at 5');
    approx(at5.variables.b, 0.8 + 0.2 * Math.sin(15), 1e-12, 'b at 5');
    assert.equal(at5.variables.c, 1);

    const at45 = runAt(example, 4.5);
    const b45 = 0.8 + 0.2 * Math.sin(13.5);
    approx(at45.variables.b, b45, 1e-12, 'b at 4.5');
    assert.equal(at45.variables.c, b45 > 0.5 ? 1 : 0);
  }

  {
    // Exact second example from the approved scope: stateless by design.
    const countProgram = compileOk(
      [
        '# accumulate-like-looking but stateless: every run starts at 0',
        'count = 0',
        'if time > 1 and time < 2 {',
        '  count = 1',
        '}',
      ].join('\n'),
    );
    assert.deepEqual(countProgram.variableNames, ['count']);

    assert.equal(runAt(countProgram, 0).variables.count, 0);
    assert.equal(runAt(countProgram, 1).variables.count, 0, 'time > 1 is strict');
    assert.equal(runAt(countProgram, 1.5).variables.count, 1);
    assert.equal(runAt(countProgram, 2).variables.count, 0, 'time < 2 is strict');
    assert.equal(runAt(countProgram, 0).variables.count, 0, 'a later run must not remember the earlier 1');
    assert.equal(runAt(countProgram, 3).variables.count, 0);
    assert.equal(runAt(countProgram, 1.25).variables.count, 1);
    assert.equal(runAt(countProgram, 0).variables.count, 0);
  }

  {
    const branches = compileOk(
      [
        'if time < 1 {',
        '  band = 0',
        '} else if time < 2 {',
        '  band = 1',
        '} else {',
        '  band = 2',
        '}',
      ].join('\n'),
    );
    assert.equal(runAt(branches, 0).variables.band, 0);
    assert.equal(runAt(branches, 0.999).variables.band, 0);
    assert.equal(runAt(branches, 1).variables.band, 1);
    assert.equal(runAt(branches, 1.999).variables.band, 1);
    assert.equal(runAt(branches, 2).variables.band, 2);
    assert.equal(runAt(branches, 100).variables.band, 2);
  }

  {
    // Braces on their own lines, else on its own line, comments around else,
    // and comments between a condition and its opening brace.
    const multiLine = compileOk(
      [
        'if time > 2',
        '{',
        '  value = 10',
        '}',
        '# between the branches',
        '// another comment style',
        '',
        'else',
        'if time > 1',
        '{',
        '  value = 5',
        '}',
        'else',
        '{',
        '  value = 1',
        '}',
        '',
        'if time > 0 # trailing condition comment',
        '{',
        '  flag = 1',
        '}',
        'else',
        '{',
        '  flag = 0',
        '}',
      ].join('\n'),
    );
    assert.equal(runAt(multiLine, 3).variables.value, 10);
    assert.equal(runAt(multiLine, 1.5).variables.value, 5);
    assert.equal(runAt(multiLine, 0.5).variables.value, 1);
    assert.equal(runAt(multiLine, 1).variables.flag, 1);
    assert.equal(runAt(multiLine, 0).variables.flag, 0);

    // Everything on one line still works.
    const inline = compileOk(
      'flag = 0\nif time > 1 { flag = 2; extra = 3 } else if time > 0 { flag = 1 } else { flag = 0 }',
    );
    assert.equal(runAt(inline, 2).variables.flag, 2);
    assert.equal(runAt(inline, 2).variables.extra, 3);
    assert.equal(runAt(inline, 0.5).variables.flag, 1);
    assert.equal(runAt(inline, 0.5).variables.extra, 0);
    assert.equal(runAt(inline, 0).variables.flag, 0);
    assert.equal(runAt(inline, 0).variables.extra, 0);
    assert.deepEqual(inline.variableNames, ['flag', 'extra']);
  }

  {
    // Nested ifs and nested bare blocks.
    const nested = compileOk(
      [
        'if time > 0 {',
        '  if time > 1 {',
        '    level = 2',
        '  } else {',
        '    level = 1',
        '  }',
        '} else {',
        '  level = 0',
        '}',
      ].join('\n'),
    );
    assert.equal(runAt(nested, 0).variables.level, 0);
    assert.equal(runAt(nested, 0.5).variables.level, 1);
    assert.equal(runAt(nested, 2).variables.level, 2);

    const bareBlocks = compileOk('{ a = 1; b = 2 }\nif time > 0 { { a = 3 } }\n');
    const atZero = runAt(bareBlocks, 0);
    assert.equal(atZero.variables.a, 1);
    assert.equal(atZero.variables.b, 2);
    const atOne = runAt(bareBlocks, 1);
    assert.equal(atOne.variables.a, 3);
    assert.equal(atOne.variables.b, 2);
  }

  {
    // Non-boolean condition values: nonzero (and not NaN) is true.
    const nonzero = compileOk(
      'if 0.25 { a = 1 } else { a = 0 }\nif -2 { b = 1 } else { b = 0 }\nif 0 { c = 1 } else { c = 0 }\n',
    );
    assert.deepEqual(runAt(nonzero, 0).variables, { a: 1, b: 1, c: 0 });

    // NaN is falsy (matching JavaScript ToBoolean for numbers); infinity is true.
    const nanTruthiness = compileOk(
      'if 0/0 { a = 1 } else { a = 0 }\n' +
        'if 1/0 { b = 1 } else { b = 0 }\n' +
        'notNaN = not (0/0)\n' +
        'nanAnd = (0/0) && 1\n' +
        'nanOr = (0/0) || 1\n',
    );
    assert.deepEqual(runAt(nanTruthiness, 0).variables, {
      a: 0,
      b: 1,
      notNaN: 1,
      nanAnd: 0,
      nanOr: 1,
    });

    // `and` binds tighter than `or`; `not` binds tighter than comparisons here,
    // which matches the `!` spelling (not a == b) is parsed as (not a) == b.
    const logicIf = compileOk(
      'if time > 0 and not (time > 10) or time == 20 {\n  active = 1\n} else {\n  active = 0\n}\n',
    );
    assert.equal(runAt(logicIf, 5).variables.active, 1);
    assert.equal(runAt(logicIf, 0).variables.active, 0);
    assert.equal(runAt(logicIf, 15).variables.active, 0);
    assert.equal(runAt(logicIf, 20).variables.active, 1);

    const equalityBranch = compileOk('if time == 2 {\n  hit = 1\n} else {\n  hit = 0\n}\n');
    assert.equal(runAt(equalityBranch, 2).variables.hit, 1);
    assert.equal(runAt(equalityBranch, 1.999).variables.hit, 0);
  }

  {
    // Extra grammar coverage: parenthesized conditions, empty blocks, trailing
    // semicolons, statements after an if/else block, comments at block edges,
    // unary/power combinations, nested calls and identifier characters.
    const extras = compileOk(
      [
        'if (time > 1) { a = 1 } else { a = 0 }',
        'if time > 0 { }',
        'if time > 0 { b = 1; } else { b = 0; }',
        'if time > 0 { c = 1 } else { c = 2 }; d = c + 1',
        'if time > 0 { # comment at the start of a block',
        '  e2 = 2 # trailing comment inside the block',
        '} # comment after the closing brace',
        'powerUnary = 2 ^ -2',
        'powerPrecedence = -3 * 2 ^ 3',
        'callNested = max(min(3, 9), ifelse(1, 4, 5))',
        'name_1 = 1; _name2 = name_1 + 1; v1 = _name2 * 2',
        'tight = 1+2*3-4/2',
        'exponentForms = 1.e3 + .5e1',
      ].join('\n'),
    );
    assert.deepEqual(extras.variableNames, [
      'a', 'b', 'c', 'd', 'e2', 'powerUnary', 'powerPrecedence', 'callNested',
      'name_1', '_name2', 'v1', 'tight', 'exponentForms',
    ]);

    const atTwo = runAt(extras, 2);
    assert.deepEqual(atTwo.variables, {
      a: 1,
      b: 1,
      c: 1,
      d: 2,
      e2: 2,
      powerUnary: 0.25,
      powerPrecedence: -24,
      callNested: 4,
      name_1: 1,
      _name2: 2,
      v1: 4,
      tight: 5,
      exponentForms: 1005,
    });

    const atZero = runAt(extras, 0);
    assert.equal(atZero.variables.a, 0);
    assert.equal(atZero.variables.b, 0);
    assert.equal(atZero.variables.c, 2);
    assert.equal(atZero.variables.d, 3);
    assert.equal(atZero.variables.e2, 0);
  }

  {
    // Compact, whitespace-free syntax should parse the same way.
    const compact = compileOk('if(time>1){compact=1}else{compact=0}\nnoSpace=1+2*3\n');
    assert.equal(runAt(compact, 2).variables.compact, 1);
    assert.equal(runAt(compact, 0).variables.compact, 0);
    assert.equal(runAt(compact, 0).variables.noSpace, 7);
    assert.deepEqual(compact.variableNames, ['compact', 'noSpace']);
  }

  {
    // Variables assigned on only some paths still exist and default to 0.
    const defaults = compileOk(
      [
        'a = 1',
        'if time > 1 {',
        '  a = 2',
        '  onlyThen = 10',
        '} else {',
        '  onlyElse = 20',
        '}',
      ].join('\n'),
    );
    assert.deepEqual(runAt(defaults, 0).variables, { a: 1, onlyThen: 0, onlyElse: 20 });
    assert.deepEqual(runAt(defaults, 2).variables, { a: 2, onlyThen: 10, onlyElse: 0 });
    assert.deepEqual(defaults.variableNames, ['a', 'onlyThen', 'onlyElse']);
  }

  {
    // First-assignment order across branches and duplicate assignments.
    const orderProgram = compileOk(
      [
        'b = 1',
        'a = 2',
        'if time > 0 {',
        '  c = 3',
        '  b = 4',
        '} else {',
        '  d = 5',
        '}',
        'a = 6',
      ].join('\n'),
    );
    assert.deepEqual(orderProgram.variableNames, ['b', 'a', 'c', 'd']);
    assert.deepEqual(runAt(orderProgram, 0).variables, { b: 1, a: 6, c: 0, d: 5 });
    assert.deepEqual(runAt(orderProgram, 1).variables, { b: 4, a: 6, c: 3, d: 0 });

    const elseIfOrder = compileOk(
      'if time > 2 { x = 1 } else if time > 1 { y = 2 } else { z = 3 }',
    );
    assert.deepEqual(elseIfOrder.variableNames, ['x', 'y', 'z']);
  }

  // -------------------------------------------------------------------------
  // Comments, blank lines, semicolons, line endings
  // -------------------------------------------------------------------------

  {
    const comments = compileOk(
      [
        '# header comment',
        '// another comment style',
        '',
        'a = 1 // trailing slash comment',
        'b = 2 # trailing hash comment',
        '',
        'c = a + b; d = c * 2; # trailing after semicolon',
        'f = d + 1 // last real line trailing',
        '// final comment with no newline after it',
      ].join('\n'),
    );
    assert.deepEqual(comments.variableNames, ['a', 'b', 'c', 'd', 'f']);
    assert.deepEqual(runAt(comments, 0).variables, { a: 1, b: 2, c: 3, d: 6, f: 7 });

    // Comment at end of file without a trailing newline.
    const trailingComment = compileOk('a = 1 // no newline after this');
    assert.equal(runAt(trailingComment, 0).variables.a, 1);

    // Extra semicolons / blank statements are harmless.
    const semis = compileOk(';; a = 1;;\n\n;\nb = a + 1;;;\n');
    assert.deepEqual(runAt(semis, 0).variables, { a: 1, b: 2 });

    // CRLF line endings work, including line numbers in errors.
    const crlf = compileOk('a = 1\r\nb = a + 1 // comment\r\n');
    assert.deepEqual(runAt(crlf, 0).variables, { a: 1, b: 2 });
    const crlfError = timeline.compileTimelineProgram('a = 1\r\nb = nope\r\n');
    assert.equal(crlfError.issues.length, 1);
    assert.equal(crlfError.issues[0].line, 2);
    assert.equal(crlfError.issues[0].column, 5);
    assert.match(crlfError.issues[0].message, /未知变量 "nope"/);
  }

  // -------------------------------------------------------------------------
  // Shared helper functions inside timeline programs
  // -------------------------------------------------------------------------

  {
    const helpers = compileOk(
      [
        'blend = mix(2, 6, 0.25)',
        'blendNeg = mix(-1, 1, 0.25)',
        'lerped = lerp(2, 6, 0.5)',
        'smoothMid = smoothstep(0, 1, 0.5)',
        'smoothLow = smoothstep(0, 1, -5)',
        'smoothHigh = smoothstep(0, 1, 5)',
        'smoothDegenerateLow = smoothstep(2, 2, 1.5)',
        'smoothDegenerateAt = smoothstep(2, 2, 2)',
        'chooseTrue = ifelse(0.25, 7, 8)',
        'chooseFalse = ifelse(0, 7, 8)',
        'chooseNegative = ifelse(-3, 7, 8)',
        'chooseNaN = ifelse(0/0, 7, 8)',
        'steppedLow = step(0.5, 0.25)',
        'steppedAtEdge = step(0.5, 0.5)',
        'steppedHigh = step(0.5, 0.75)',
        'clamped = clamp(1 + 2 * 3, 0, 5)',
        'fracted = fract(2.25)',
        'maxed = max(1, 9, 3)',
        'minned = min(5, 2, 8)',
        'modded = mod(-1, 3)',
        'hyp = hypot(3, 4)',
        'degrees = deg(pi)',
        'radians = rad(180)',
        'rounded = round(2.6)',
        'signed = sign(-3)',
        'naturalLog = ln(e)',
        'logTen = log(100)',
        'powerValue = pow(2, 8)',
        'atanValue = atan2(1, 1)',
      ].join('\n'),
    );
    const run = runAt(helpers, 0);
    approx(run.variables.blend, 3, 1e-12, 'mix');
    approx(run.variables.blendNeg, -0.5, 1e-12, 'mix negative');
    approx(run.variables.lerped, 4, 1e-12, 'lerp');
    approx(run.variables.smoothMid, 0.5, 1e-12, 'smoothstep mid');
    assert.equal(run.variables.smoothLow, 0);
    assert.equal(run.variables.smoothHigh, 1);
    assert.equal(run.variables.smoothDegenerateLow, 0);
    assert.equal(run.variables.smoothDegenerateAt, 1);
    assert.equal(run.variables.chooseTrue, 7);
    assert.equal(run.variables.chooseFalse, 8);
    assert.equal(run.variables.chooseNegative, 7);
    assert.equal(run.variables.chooseNaN, 8);
    assert.equal(run.variables.steppedLow, 0);
    assert.equal(run.variables.steppedAtEdge, 1);
    assert.equal(run.variables.steppedHigh, 1);
    assert.equal(run.variables.clamped, 5);
    assert.equal(run.variables.fracted, 0.25);
    assert.equal(run.variables.maxed, 9);
    assert.equal(run.variables.minned, 2);
    assert.equal(run.variables.modded, 2);
    assert.equal(run.variables.hyp, 5);
    approx(run.variables.degrees, 180, 1e-9, 'deg');
    approx(run.variables.radians, Math.PI, 1e-12, 'rad');
    assert.equal(run.variables.rounded, 3);
    assert.equal(run.variables.signed, -1);
    approx(run.variables.naturalLog, 1, 1e-12, 'ln');
    approx(run.variables.logTen, 2, 1e-12, 'log');
    assert.equal(run.variables.powerValue, 256);
    approx(run.variables.atanValue, Math.PI / 4, 1e-12, 'atan2');
  }

  // -------------------------------------------------------------------------
  // Statelessness, determinism, compiled-program reuse and immutability
  // -------------------------------------------------------------------------

  {
    const source = [
      'count = 0',
      'if time > 1 and time < 2 {',
      '  count = 1',
      '}',
      'touched = 0',
      'if count == 1 {',
      '  touched = count * 10',
      '}',
    ].join('\n');
    const program = compileOk(source);
    const expectedByTime = new Map([
      [0, { count: 0, touched: 0 }],
      [1.25, { count: 1, touched: 10 }],
      [1.5, { count: 1, touched: 10 }],
      [1.75, { count: 1, touched: 10 }],
      [2, { count: 0, touched: 0 }],
      [5, { count: 0, touched: 0 }],
    ]);

    // Run in a deliberately shuffled order, repeating times; every time must
    // yield the same result no matter what ran before it.
    for (const time of [0, 1.5, 2, 1.25, 5, 1.75, 0, 1.5, 1.25, 0, 1.75, 2, 5, 1.5, 0]) {
      const run = runAt(program, time);
      assert.deepEqual(run.variables, expectedByTime.get(time), `variables at time ${time}`);
      assert.equal(run.variables.count, expectedByTime.get(time).count);
    }

    // A fresh compile of the same source produces identical results.
    const fresh = compileOk(source);
    assert.deepEqual(timeline.runTimelineProgram(fresh, 1.5), timeline.runTimelineProgram(program, 1.5));

    // Each run returns fresh objects, and mutating one result cannot affect
    // later runs or the compiled program.
    const snapshotNames = [...program.variableNames];
    const first = runAt(program, 1.5);
    const second = runAt(program, 1.5);
    assert.notEqual(first, second);
    assert.notEqual(first.variables, second.variables);
    assert.notEqual(first.variableNames, second.variableNames);
    assert.notEqual(first.issues, second.issues);
    assert.deepEqual(first, second);
    first.variables.count = 999;
    first.variableNames.push('injected');
    first.variableNames[0] = 'renamed';
    first.issues.push({ line: 1, column: 1, message: 'injected' });
    assert.equal(runAt(program, 1.5).variables.count, 1);
    assert.deepEqual(program.variableNames, snapshotNames);
    assert.equal(program.source, source);

    // Structured-cloned / deserialized compiled objects still run (recompiled
    // from source once and cached against the clone).
    const clone = { source: program.source, variableNames: [...program.variableNames] };
    const cloneRun = timeline.runTimelineProgram(clone, 1.5);
    assert.equal(cloneRun.ok, true);
    assert.deepEqual(cloneRun.variables, expectedByTime.get(1.5));
    assert.equal(timeline.runTimelineProgram(JSON.parse(JSON.stringify(program)), 0).variables.count, 0);

    // Invalid program objects fail gracefully instead of throwing.
    const invalidRun = timeline.runTimelineProgram(null, 0);
    assert.equal(invalidRun.ok, false);
    assert.deepEqual(invalidRun.variables, {});
    assert.deepEqual(invalidRun.variableNames, []);
    assert.match(invalidRun.error, /无效的时间线程序对象/);

    const badSourceRun = timeline.runTimelineProgram({ source: 'a = nope', variableNames: [] }, 0);
    assert.equal(badSourceRun.ok, false);
    assert.match(badSourceRun.error, /未知变量 "nope"/);
  }

  // -------------------------------------------------------------------------
  // Compile errors: unknown names, reserved names, syntax, line numbers
  // -------------------------------------------------------------------------

  {
    // Unknown variable: exact message/position from the spec example.
    const unknownVar = expectCompileIssue('a = 1\nb = foo\n', {
      line: 2,
      column: 5,
      includes: ['第 2 行第 5 列', '未知变量 "foo"'],
      variableNames: ['a', 'b'],
    });
    assert.equal(unknownVar.message, '第 2 行第 5 列：未知变量 "foo"。');

    expectCompileIssue('a = 1\nif missing > 1 {\n  a = 2\n}\n', {
      line: 2,
      column: 4,
      includes: ['未知变量 "missing"'],
    });
    // Even an unreachable branch is checked statically.
    expectCompileIssue('if 0 {\n  a = nope\n}\n', {
      line: 2,
      column: 7,
      includes: ['未知变量 "nope"'],
    });
    // Case sensitivity: variables are case-sensitive.
    expectCompileIssue('a = 1\nb = A + 1\n', {
      line: 2,
      column: 5,
      includes: ['未知变量 "A"'],
    });
    expectCompileIssue('b = Time\n', {
      line: 1,
      column: 5,
      includes: ['未知变量 "Time"', '区分大小写', '"time"'],
    });
    // Reserved `t` is not readable; use `time`.
    expectCompileIssue('a = t\n', {
      line: 1,
      column: 5,
      includes: ['"t" 是保留名称', 'time'],
    });
    // A function name used as a bare variable gets a targeted message.
    expectCompileIssue('a = sin\n', {
      line: 1,
      column: 5,
      includes: ['内置函数 "sin"', 'sin(...)'],
    });
    // Prototype names are ordinary unknown names, never Object.prototype hits.
    expectCompileIssue('a = constructor\n', {
      line: 1,
      column: 5,
      includes: ['未知变量 "constructor"'],
    });
    expectCompileIssue('a = __proto__\n', {
      line: 1,
      column: 5,
      includes: ['未知变量 "__proto__"'],
    });
  }

  {
    // Unknown functions, case sensitivity, arity.
    expectCompileIssue('a = 1\n\nb = bogus(a)\n', {
      line: 3,
      column: 5,
      includes: ['第 3 行第 5 列', '未知函数 "bogus"'],
      variableNames: ['a', 'b'],
    });
    expectCompileIssue('a = SIN(time)\n', {
      line: 1,
      column: 5,
      includes: ['未知函数 "SIN"', '区分大小写', '"sin"'],
    });
    expectCompileIssue('a = toString(1)\n', {
      line: 1,
      column: 5,
      includes: ['未知函数 "toString"'],
    });
    expectCompileIssue('a = mix(1, 2)\n', {
      line: 1,
      column: 5,
      includes: ['函数 "mix"', '需要 3 个参数', '提供了 2 个'],
    });
    expectCompileIssue('a = sin(1, 2)\n', {
      line: 1,
      column: 5,
      includes: ['函数 "sin"', '需要 1 个参数', '提供了 2 个'],
    });
    expectCompileIssue('a = max()\n', {
      line: 1,
      column: 5,
      includes: ['函数 "max"', '至少需要 1 个参数', '提供了 0 个'],
    });
    expectCompileIssue('a = time(1)\n', {
      line: 1,
      column: 5,
      includes: ['内置变量 "time" 不能像函数一样调用'],
    });
    expectCompileIssue('a = pi(1)\n', {
      line: 1,
      column: 5,
      includes: ['内置常量 "pi" 不能像函数一样调用'],
    });
  }

  {
    // Reserved names cannot be assigned.
    expectCompileIssue('time = 1\n', {
      line: 1,
      column: 1,
      includes: ['不能给内置变量 "time" 赋值'],
    });
    expectCompileIssue('a = 1\nt = 2\n', {
      line: 2,
      column: 1,
      includes: ['"t" 是保留名称', 'time'],
    });
    expectCompileIssue('a = 1\nsin = 2\n', {
      line: 2,
      column: 1,
      includes: ['不能给内置函数 "sin" 赋值'],
    });
    expectCompileIssue('pi = 3\n', {
      line: 1,
      column: 1,
      includes: ['不能给内置常量 "pi" 赋值'],
    });
    expectCompileIssue('tau = 1\n', {
      line: 1,
      column: 1,
      includes: ['不能给内置常量 "tau" 赋值'],
    });
    expectCompileIssue('if time > 0 {\n  e = 1\n}\n', {
      line: 2,
      column: 3,
      includes: ['不能给内置常量 "e" 赋值'],
    });
    expectCompileIssue('if = 1\n', {
      line: 1,
      column: 1,
      includes: ['不能使用关键字 "if" 作为变量名'],
    });
    expectCompileIssue('not = 1\n', {
      line: 1,
      column: 1,
      includes: ['不能使用关键字 "not" 作为变量名'],
    });
  }

  {
    // Syntax errors: line/column and clear messages.
    expectCompileIssue('a = 1\nb = 2 +', {
      line: 2,
      includes: ['表达式不完整'],
    });
    expectCompileIssue('a = 1\nb = )\n', {
      line: 2,
      column: 5,
      includes: ['此处需要数字、变量、函数调用或 "("', '")"'],
    });
    expectCompileIssue('a = 1 b = 2\n', {
      line: 1,
      column: 7,
      includes: ['语句之间缺少换行或 ";"'],
    });
    expectCompileIssue('if time > 0 { a = 1 b = 2 }\n', {
      line: 1,
      column: 21,
      includes: ['语句之间缺少换行或 ";"'],
    });
    expectCompileIssue('a = 1\nif time > 0 {\n  a = 2\n', {
      line: 2,
      column: 13,
      includes: ['代码块缺少闭合的 "}"'],
    });
    expectCompileIssue('if time > 0 {\n  if time > 1 {\n    a = 2\n  }\n', {
      line: 1,
      column: 13,
      includes: ['代码块缺少闭合的 "}"'],
    });
    expectCompileIssue('if time > 0 {\n  a = 1\n} else {\n  a = 2\n', {
      line: 3,
      column: 8,
      includes: ['代码块缺少闭合的 "}"'],
    });
    expectCompileIssue('if time > 0 a = 1\n', {
      line: 1,
      column: 13,
      includes: ['if 条件后应为 "{"'],
    });
    expectCompileIssue('if time = 1 {\n  a = 2\n}\n', {
      line: 1,
      column: 9,
      includes: ['if 条件中请使用 "=="'],
    });
    expectCompileIssue('a == 1\n', {
      line: 1,
      column: 3,
      includes: ['赋值请使用单个 "="'],
    });
    expectCompileIssue('a 1\n', {
      line: 1,
      column: 3,
      includes: ['语句应为赋值'],
    });
    expectCompileIssue('a = 1 = 2\n', {
      line: 1,
      column: 7,
      includes: ['表达式中不能使用 "="'],
    });
    expectCompileIssue('a = and 1\n', {
      line: 1,
      column: 5,
      includes: ['逻辑运算符 "and" 前面缺少表达式'],
    });
    expectCompileIssue('a = 1\n}\n', {
      line: 2,
      column: 1,
      includes: ['多余的 "}"'],
    });
    expectCompileIssue('a = 1\nelse { a = 2 }\n', {
      line: 2,
      column: 1,
      includes: ['多余的 "else"'],
    });
    expectCompileIssue(
      'if time > 0 {\n  a = 1\n} else {\n  a = 2\n} else {\n  a = 3\n}\n',
      {
        line: 5,
        column: 3,
        includes: ['多余的 "else"'],
      },
    );
    expectCompileIssue('if {\n  a = 1\n}\n', {
      line: 1,
      column: 4,
      includes: ['此处需要数字、变量、函数调用或 "("'],
    });
    expectCompileIssue('if time > {', {
      line: 1,
      column: 11,
      includes: ['此处需要数字、变量、函数调用或 "("', '"{"'],
    });
    expectCompileIssue('a = (1 + 2\n', {
      line: 1,
      column: 11,
      includes: ['括号没有闭合'],
    });
    expectCompileIssue('a = sin(1\n', {
      line: 1,
      column: 10,
      includes: ['参数列表未闭合'],
    });
    expectCompileIssue('a = true\n', {
      line: 1,
      column: 5,
      includes: ['不支持布尔字面量 "true"', '1 或 0'],
    });
    expectCompileIssue('a = 2 ** 3\n', {
      line: 1,
      column: 7,
      includes: ['乘方请使用 "^"'],
    });
    expectCompileIssue('a = foo(1)\nb = 1\n', {
      line: 1,
      column: 5,
      includes: ['未知函数 "foo"'],
      // Unknown functions are rejected while parsing, so names after the
      // offending statement have not been collected yet.
      variableNames: ['a'],
    });
  }

  {
    // Unsupported keywords/features get targeted errors, not silent acceptance.
    expectCompileIssue('for i = 0 { a = 1 }\n', {
      line: 1,
      column: 1,
      includes: ['不支持的关键字 "for"', '循环'],
    });
    expectCompileIssue('a = 1\nwhile time < 2 {\n  a = a + 1\n}\n', {
      line: 2,
      column: 1,
      includes: ['不支持的关键字 "while"', '循环'],
    });
    expectCompileIssue('function f() {\n  a = 1\n}\n', {
      line: 1,
      column: 1,
      includes: ['不支持的关键字 "function"', '自定义函数'],
    });
    expectCompileIssue('let a = 1\n', {
      line: 1,
      column: 1,
      includes: ['不支持的关键字 "let"', 'name = 表达式'],
    });
    expectCompileIssue('a = 1\nswitch (time) {\n  a = 2\n}\n', {
      line: 2,
      column: 1,
      includes: ['不支持的关键字 "switch"', 'if/else'],
    });
    expectCompileIssue('a = null\n', {
      line: 1,
      column: 5,
      includes: ['不支持的关键字 "null"', '0'],
    });
    expectCompileIssue('a = [1, 2]\n', {
      line: 1,
      column: 5,
      includes: ['不支持数组'],
    });
    expectCompileIssue('a = "hello"\n', {
      line: 1,
      column: 5,
      includes: ['不支持字符串'],
    });
    expectCompileIssue('a = 1\nb = 2 @ 3\n', {
      line: 2,
      column: 7,
      includes: ['不支持的字符 "@"'],
    });
    expectCompileIssue('a = 1\nb = 2 & 3\n', {
      line: 2,
      column: 7,
      includes: ['不支持的运算符 "&"', '&&'],
    });
    expectCompileIssue('a = 1\nb = 2 | 3\n', {
      line: 2,
      column: 7,
      includes: ['不支持的运算符 "|"', '||'],
    });
    expectCompileIssue('a = 1 /* comment */\n', {
      line: 1,
      column: 7,
      includes: ['不支持 "/* */" 注释'],
    });
    expectCompileIssue('a = foo(1)\n', {
      line: 1,
      column: 5,
      includes: ['未知函数 "foo"'],
    });
  }

  // -------------------------------------------------------------------------
  // Runaway-input limits: graceful errors, no hang/stack overflow
  // -------------------------------------------------------------------------

  {
    const tooLong = timeline.compileTimelineProgram(' '.repeat(100_001));
    assert.equal(tooLong.issues.length, 1);
    assert.equal(tooLong.issues[0].line, 1);
    assert.equal(tooLong.program, undefined);
    assert.match(tooLong.issues[0].message, /程序源码过长/);

    const tooDeepBlocks = timeline.compileTimelineProgram('{'.repeat(65) + '}'.repeat(65));
    assert.equal(tooDeepBlocks.issues.length, 1);
    assert.match(tooDeepBlocks.issues[0].message, /代码块嵌套过深/);

    // 64 levels is the allowed boundary and must still work.
    const maxBlocks = compileOk('{'.repeat(64) + 'a = 1' + '}'.repeat(64));
    assert.equal(runAt(maxBlocks, 0).variables.a, 1);

    const tooDeepExpression = timeline.compileTimelineProgram(
      'a = ' + '('.repeat(65) + '1' + ')'.repeat(65),
    );
    assert.equal(tooDeepExpression.issues.length, 1);
    assert.match(tooDeepExpression.issues[0].message, /表达式嵌套过深/);

    const maxExpressionNesting = compileOk('a = ' + '('.repeat(64) + '1' + ')'.repeat(64));
    assert.equal(runAt(maxExpressionNesting, 0).variables.a, 1);

    const longChain = timeline.compileTimelineProgram(
      'a = ' + Array.from({ length: 300 }, () => '1').join(' + '),
    );
    assert.equal(longChain.issues.length, 1);
    assert.equal(longChain.issues[0].line, 1);
    assert.match(longChain.issues[0].message, /表达式过于复杂/);

    // A still-long-but-bounded chain must evaluate correctly (deep AST walk).
    const longOk = compileOk('a = ' + Array.from({ length: 200 }, () => '1').join(' + '));
    assert.equal(runAt(longOk, 0).variables.a, 200);

    const manyStatements = Array.from({ length: 5001 }, (_, index) => `v${index} = 1`).join('\n');
    const tooManyStatements = timeline.compileTimelineProgram(manyStatements);
    assert.equal(tooManyStatements.issues.length, 1);
    assert.equal(tooManyStatements.issues[0].line, 5001);
    assert.match(tooManyStatements.issues[0].message, /程序语句过多/);
  }

  // -------------------------------------------------------------------------
  // Non-finite values: reported as runtime issues, finite values still returned
  // -------------------------------------------------------------------------

  {
    const divByZero = compileOk('a = 1\nb = 1/0\n');
    const run = timeline.runTimelineProgram(divByZero, 0);
    assert.equal(run.ok, false);
    assert.deepEqual(run.variables, { a: 1 }, 'only finite variables are returned');
    assert.deepEqual(run.variableNames, ['a', 'b'], 'variableNames still lists every assigned variable');
    assert.equal(run.issues.length, 1);
    assert.equal(run.issues[0].line, 2);
    assert.equal(run.issues[0].column, 1);
    assert.equal(run.issues[0].message, '第 2 行第 1 列：变量 "b" 的最终值不是有限数值（Infinity）。');
    assert.equal(run.error, run.issues[0].message);

    const nanProgram = compileOk('a = 0/0\nb = ln(-1)\n');
    const nanRun = timeline.runTimelineProgram(nanProgram, 0);
    assert.equal(nanRun.ok, false);
    assert.deepEqual(nanRun.variables, {});
    assert.equal(nanRun.issues.length, 2);
    assert.deepEqual(nanRun.issues.map((issue) => issue.line), [1, 2]);
    assert.match(nanRun.issues[0].message, /变量 "a" 的最终值不是有限数值（NaN）/);
    assert.match(nanRun.issues[1].message, /变量 "b" 的最终值不是有限数值（NaN）/);
  }

  {
    const multi = compileOk('a = 1/0\nb = 1\nc = -1/0\nd = 0/0\n');
    const run = timeline.runTimelineProgram(multi, 0);
    assert.equal(run.ok, false);
    assert.deepEqual(run.variables, { b: 1 });
    assert.equal(run.issues.length, 3);
    assert.deepEqual(run.issues.map((issue) => issue.line), [1, 3, 4]);
    assert.equal(
      run.error,
      '第 1 行第 1 列：变量 "a" 的最终值不是有限数值（Infinity）；第 3 行第 1 列：变量 "c" 的最终值不是有限数值（-Infinity）；第 4 行第 1 列：变量 "d" 的最终值不是有限数值（NaN）。',
    );
    assert.equal(run.error.includes('\n'), false, 'error must be suitable for a single-line status');
  }

  {
    // A non-finite intermediate is fine as long as the final value is finite.
    const recovered = runAt(compileOk('a = 1/0\na = 2\n'), 0);
    assert.equal(recovered.variables.a, 2);

    // Runtime issue position is the assignment that last wrote the bad value.
    const branchNaN = compileOk('a = 1\nif time > 1 {\n  a = 1/0\n}\n');
    assert.deepEqual(runAt(branchNaN, 0).variables, { a: 1 });
    const badRun = timeline.runTimelineProgram(branchNaN, 2);
    assert.equal(badRun.ok, false);
    assert.deepEqual(badRun.variables, {});
    assert.equal(badRun.issues.length, 1);
    assert.equal(badRun.issues[0].line, 3);
    assert.equal(badRun.issues[0].column, 3);
    assert.equal(badRun.issues[0].message, '第 3 行第 3 列：变量 "a" 的最终值不是有限数值（Infinity）。');

    // The same program can be fine at one time and non-finite at another.
    const reciprocal = compileOk('a = 1 / time\n');
    assert.equal(timeline.runTimelineProgram(reciprocal, 0).ok, false);
    const atTwo = runAt(reciprocal, 2);
    assert.equal(atTwo.variables.a, 0.5);

    // Unselected ifelse() branches discard non-finite values; only final
    // variable values are reported.
    const eagerIfelse = runAt(compileOk('a = ifelse(1, 5, 1/0)\nb = ifelse(0, 1/0, 7)\n'), 0);
    assert.deepEqual(eagerIfelse.variables, { a: 5, b: 7 });
    assert.equal(eagerIfelse.ok, true);
  }

  // -------------------------------------------------------------------------
  // Exotic variable names must stay safe plain data
  // -------------------------------------------------------------------------

  {
    const exotic = compileOk('__proto__ = 0.5\nconstructor = 2\ntoString = 3\nvalueOf = 4\n');
    const run = runAt(exotic, 0);
    assert.equal(Object.getPrototypeOf(run.variables), Object.prototype);
    assert.equal(Object.prototype.hasOwnProperty.call(run.variables, '__proto__'), true);
    assert.equal(run.variables['__proto__'], 0.5);
    assert.equal(run.variables.constructor, 2);
    assert.equal(run.variables.toString, 3);
    assert.equal(run.variables.valueOf, 4);
    assert.deepEqual(run.variableNames, ['__proto__', 'constructor', 'toString', 'valueOf']);
    for (const value of Object.values(run.variables)) {
      assert.equal(typeof value, 'number');
      assert.ok(Number.isFinite(value));
    }
  }

  // -------------------------------------------------------------------------
  // Performance sanity: compile once, execute ~1000 frames
  // -------------------------------------------------------------------------

  {
    const perfSource = [
      'angle = time * 2',
      'x = sin(angle) * 0.5 + cos(angle * 0.5) * 0.25',
      'if time > 10 {',
      '  x = x + 0.1',
      '} else if time > 5 {',
      '  x = x * 0.9',
      '}',
      'y = ifelse(x > 0, mix(0, 1, fract(time)), step(0.5, x))',
      'z = clamp(y, 0, 1)',
    ].join('\n');
    const perfProgram = compileOk(perfSource);
    const frames = 1000;
    const startedAt = performance.now();
    let checksum = 0;
    for (let frame = 0; frame < frames; frame += 1) {
      const result = timeline.runTimelineProgram(perfProgram, frame / 60);
      assert.equal(result.ok, true, `frame ${frame}: ${result.error ?? 'unknown error'}`);
      assert.deepEqual(result.issues, []);
      checksum += result.variables.x + result.variables.y + result.variables.z;
    }
    const elapsedMs = performance.now() - startedAt;
    assert.ok(Number.isFinite(checksum), 'checksum should be finite');
    assert.ok(elapsedMs < 2000, `1000 runs should be fast, took ${elapsedMs.toFixed(1)} ms`);
    console.log(
      `Timeline program tests OK: ${frames} runs in ${elapsedMs.toFixed(1)} ms (${(elapsedMs / frames).toFixed(3)} ms/frame).`,
    );
  }
} finally {
  await server.close();
}
