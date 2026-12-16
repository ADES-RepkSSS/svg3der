import { evaluateExpression } from './expression';
import type { EditorDocument, EditorObject, EditorTimeline, ParamDefinition } from './model';
import { OBJECT_SCHEMAS } from './schemas';
import {
  compileTimelineProgram,
  runTimelineProgram,
} from './timelineProgram';
import type {
  CompiledTimelineProgram,
  TimelineProgramCompileResult,
  TimelineProgramIssue,
} from './timelineProgram';

export const DEFAULT_TIMELINE_DURATION = 10;
export const TIMELINE_MIN_DURATION = 0.1;
export const TIMELINE_MAX_DURATION = 3600;
export const TIMELINE_MIN_SPEED = 0.1;
export const TIMELINE_MAX_SPEED = 8;
export const DEFAULT_TIMELINE_SPEED = 1;

/** Runtime context made available to expression curves and numeric parameters. */
export interface TimelineEnvironment {
  time: number;
  variables: Record<string, number>;
}

export interface TimelineEvaluation extends TimelineEnvironment {
  ok: boolean;
  variableNames: string[];
  issues: TimelineProgramIssue[];
  error?: string;
}

export function createDefaultTimeline(): EditorTimeline {
  return {
    duration: DEFAULT_TIMELINE_DURATION,
    loop: false,
    speed: DEFAULT_TIMELINE_SPEED,
    program: '',
  };
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** Normalizes a loaded/partial timeline, including projects saved before timelines existed. */
export function normalizeTimeline(value: unknown): EditorTimeline {
  const raw = value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  return {
    duration: clampNumber(
      finiteNumber(raw.duration, DEFAULT_TIMELINE_DURATION),
      TIMELINE_MIN_DURATION,
      TIMELINE_MAX_DURATION,
    ),
    loop: typeof raw.loop === 'boolean' ? raw.loop : false,
    speed: clampNumber(
      finiteNumber(raw.speed, DEFAULT_TIMELINE_SPEED),
      TIMELINE_MIN_SPEED,
      TIMELINE_MAX_SPEED,
    ),
    program: typeof raw.program === 'string' ? raw.program.replace(/\r\n?/g, '\n') : '',
  };
}

export function clampTimelineTime(time: number, timeline: EditorTimeline): number {
  if (!Number.isFinite(time)) return 0;
  return clampNumber(time, 0, Math.max(TIMELINE_MIN_DURATION, timeline.duration));
}

const compiledCache = new Map<string, TimelineProgramCompileResult>();

/** Compiles (and caches) a program by source text. */
export function compileTimelineProgramCached(source: string): TimelineProgramCompileResult {
  const cached = compiledCache.get(source);
  if (cached) return cached;
  const compiled = compileTimelineProgram(source);
  if (compiledCache.size >= 32) compiledCache.clear();
  compiledCache.set(source, compiled);
  return compiled;
}

function emptyEvaluation(time: number, error?: string): TimelineEvaluation {
  return {
    ok: !error,
    time,
    variables: {},
    variableNames: [],
    issues: [],
    error,
  };
}

/**
 * Evaluates the timeline program at the given time. The program is pure: every
 * call starts from the declared variable defaults, so scrubbing and looping
 * are deterministic. Invalid programs never throw from this boundary.
 */
export function evaluateTimeline(
  document: Pick<EditorDocument, 'timeline'>,
  time: number,
): TimelineEvaluation {
  const timeline = normalizeTimeline(document.timeline);
  const clampedTime = clampTimelineTime(time, timeline);
  if (!timeline.program.trim()) {
    return emptyEvaluation(clampedTime);
  }
  let compiled: TimelineProgramCompileResult;
  try {
    compiled = compileTimelineProgramCached(timeline.program);
  } catch (error) {
    return emptyEvaluation(
      clampedTime,
      `时间程序编译失败：${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!compiled.program) {
    return {
      ok: false,
      time: clampedTime,
      variables: {},
      variableNames: compiled.variableNames,
      issues: compiled.issues,
      error: compiled.error ?? '时间程序无效。',
    };
  }
  try {
    const run = runTimelineProgram(compiled.program, clampedTime);
    return {
      ok: run.ok,
      time: clampedTime,
      variables: run.variables,
      variableNames: run.variableNames,
      issues: run.issues,
      error: run.error,
    };
  } catch (error) {
    return {
      ok: false,
      time: clampedTime,
      variables: {},
      variableNames: compiled.variableNames,
      issues: [],
      error: `时间程序运行失败：${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/** Variables plus the built-in `time`, ready to hand to the expression engine. */
export function timelineExpressionContext(evaluation: TimelineEvaluation): Record<string, number> {
  return { ...evaluation.variables, time: evaluation.time };
}

function clampResolvedParam(definition: ParamDefinition, value: number): number {
  const rounded = definition.kind === 'integer' ? Math.round(value) : value;
  if (definition.min !== undefined && rounded < definition.min) return definition.min;
  if (definition.max !== undefined && rounded > definition.max) return definition.max;
  return rounded;
}

/**
 * Evaluates one numeric parameter expression for the fx editor / hints.
 * Returns an error instead of throwing.
 */
export function evaluateTimelineParamExpression(
  raw: string,
  definition: ParamDefinition,
  evaluation: TimelineEvaluation,
): { value?: number; error?: string } {
  let value: number;
  try {
    value = evaluateExpression(raw, timelineExpressionContext(evaluation));
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : String(error),
    };
  }
  if (!Number.isFinite(value)) {
    return { error: '表达式结果不是有限数字。' };
  }
  return { value: clampResolvedParam(definition, value) };
}

/**
 * Resolves expression-valued numeric params for one object. The returned
 * object is a shallow copy with numeric params replaced by their evaluated
 * values; expression (curve formula) params are left intact for the
 * constructors, which receive the timeline environment separately.
 * Throws when a param expression cannot be evaluated.
 */
export function resolveObjectForTimeline(
  object: EditorObject,
  evaluation: TimelineEvaluation,
): EditorObject {
  const schema = OBJECT_SCHEMAS[object.type];
  if (!schema || schema.params.length === 0) return object;
  let changed = false;
  const params: Record<string, number | string> = { ...object.params };
  for (const definition of schema.params) {
    if (definition.kind !== 'number' && definition.kind !== 'integer') continue;
    const raw = params[definition.key];
    if (typeof raw !== 'string') continue;
    const outcome = evaluateTimelineParamExpression(raw, definition, evaluation);
    if (outcome.error) {
      throw new Error(`参数“${definition.label}”表达式 "${raw}" 无效：${outcome.error}`);
    }
    params[definition.key] = outcome.value!;
    changed = true;
  }
  return changed ? { ...object, params } : object;
}

/** Safe variant for UI display/equations. */
export function tryResolveObjectForTimeline(
  object: EditorObject,
  evaluation: TimelineEvaluation,
): { object: EditorObject; error?: string } {
  try {
    return { object: resolveObjectForTimeline(object, evaluation) };
  } catch (error) {
    return { object, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Encodes a program as a single-line command. JSON string escaping keeps
 * newlines/quotes/comments intact while the command layer's line splitter is
 * bypassed for the `timeline program` prefix (see parseTimelineProgramCommandLine).
 */
export function formatTimelineProgramCommand(source: string): string {
  return `timeline program ${JSON.stringify(source.replace(/\r\n?/g, '\n'))}`;
}

/**
 * The command layer recognizes `timeline program <argument>` before tokenizing
 * so the program body can contain arbitrary comments and punctuation. A
 * double-quoted JSON string is decoded; otherwise the rest of the line is
 * treated as a one-line program.
 */
export function parseTimelineProgramCommandLine(line: string): {
  matched: boolean;
  source?: string;
  error?: string;
} {
  const match = /^timeline\s+program(?:\s+([\s\S]*))?$/i.exec(line.trim());
  if (!match) return { matched: false };
  const rest = (match[1] ?? '').trim();
  if (!rest) return { matched: true, error: 'timeline program 需要程序文本。' };
  if (rest.startsWith('"')) {
    try {
      const decoded: unknown = JSON.parse(rest);
      if (typeof decoded !== 'string') {
        return { matched: true, error: 'timeline program 的参数必须是字符串。' };
      }
      return { matched: true, source: decoded.replace(/\r\n?/g, '\n') };
    } catch {
      return {
        matched: true,
        error: 'timeline program 的字符串参数格式无效（需要 JSON 字符串转义）。',
      };
    }
  }
  if (rest.startsWith("'")) {
    return {
      matched: true,
      error: 'timeline program 请使用双引号 JSON 字符串，或直接写单行程序。',
    };
  }
  return { matched: true, source: rest.replace(/\r\n?/g, '\n') };
}

/** Convenience for formatting timeline setting values in commands/UI. */
export function formatTimelineNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(6)));
}

export type { CompiledTimelineProgram, TimelineProgramIssue };
