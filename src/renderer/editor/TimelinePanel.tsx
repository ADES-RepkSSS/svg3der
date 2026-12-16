import { useEffect, useMemo, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { EditorTimeline } from './model';
import type { TimelineEvaluation } from './timeline';
import {
  TIMELINE_MAX_DURATION,
  TIMELINE_MIN_DURATION,
  formatTimelineNumber,
} from './timeline';
import { validateTimelineProgram } from './timelineProgram';

export interface TimelinePanelProps {
  timeline: EditorTimeline;
  time: number;
  playing: boolean;
  evaluation: TimelineEvaluation;
  onApplyProgram: (source: string) => { ok: boolean; error?: string };
  onDurationChange: (duration: number) => void;
  onLoopChange: (loop: boolean) => void;
  onSpeedChange: (speed: number) => void;
  onTogglePlay: () => void;
  onReset: () => void;
  onSeek: (time: number) => void;
  onClose: () => void;
}

const PROGRAM_PLACEHOLDER = `# 每帧执行；time 是当前秒数
amp = 0.6 + 0.25 * sin(time)
if time > 4 {
  amp = 1.0
}`;

const SPEED_OPTIONS = [0.25, 0.5, 1, 2, 4];

function formatValue(value: number): string {
  return Number.isFinite(value) ? String(Number(value.toFixed(4))) : '—';
}

function formatTime(value: number): string {
  return value.toFixed(2);
}

export function TimelinePanel({
  timeline,
  time,
  playing,
  evaluation,
  onApplyProgram,
  onDurationChange,
  onLoopChange,
  onSpeedChange,
  onTogglePlay,
  onReset,
  onSeek,
  onClose,
}: TimelinePanelProps) {
  const [draft, setDraft] = useState(timeline.program);
  const [durationDraft, setDurationDraft] = useState(formatTimelineNumber(timeline.duration));
  const [applyError, setApplyError] = useState<string | null>(null);
  const [draftDirty, setDraftDirty] = useState(false);

  useEffect(() => {
    setDraft(timeline.program);
    setDraftDirty(false);
    setApplyError(null);
  }, [timeline.program]);

  useEffect(() => {
    setDurationDraft(formatTimelineNumber(timeline.duration));
  }, [timeline.duration]);

  const draftValidation = useMemo(() => validateTimelineProgram(draft), [draft]);
  const draftIssues = draftValidation.issues;
  const canApply = draftValidation.ok && (draftDirty || draft !== timeline.program);
  const applyProgram = (): void => {
    if (!canApply) return;
    const result = onApplyProgram(draft);
    if (result.ok) {
      setApplyError(null);
      setDraftDirty(false);
    } else {
      setApplyError(result.error ?? '应用时间程序失败。');
    }
  };

  const onProgramKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      applyProgram();
    }
  };

  const durationMax = Math.max(TIMELINE_MIN_DURATION, timeline.duration);

  return (
    <section className="editor-timeline" aria-label="时间轴">
      <div className="editor-timeline-head">
        <div className="editor-timeline-title">
          <span>时间轴</span>
          <small>
            {playing ? '播放中' : '已暂停'} · 每帧重算 · 变量可供 fx 参数与曲线表达式使用
          </small>
        </div>
        <button
          className="editor-button editor-button-ghost editor-button-small"
          onClick={onClose}
          title="收起时间轴"
        >
          收起
        </button>
      </div>

      <div className="editor-timeline-playback">
        <button
          className="editor-button editor-button-small editor-timeline-play"
          onClick={onTogglePlay}
          title={playing ? '暂停（全屏中按空格）' : '播放（全屏中按空格）'}
        >
          {playing ? '暂停' : '播放'}
        </button>
        <button
          className="editor-button editor-button-ghost editor-button-small editor-timeline-reset"
          onClick={onReset}
          title="回到时间 0"
        >
          回到开头
        </button>
        <span className="editor-timeline-time">
          {formatTime(time)} / {formatTime(timeline.duration)}s
        </span>
        <input
          className="editor-timeline-scrub"
          type="range"
          min={0}
          max={durationMax}
          step={0.01}
          value={Math.min(time, durationMax)}
          onChange={(event) => onSeek(Number(event.target.value))}
          aria-label="时间轴位置"
        />
        <label className="editor-timeline-field">
          <span>时长</span>
          <input
            className="editor-timeline-duration"
            type="number"
            min={TIMELINE_MIN_DURATION}
            max={TIMELINE_MAX_DURATION}
            step={0.1}
            value={durationDraft}
            onChange={(event) => {
              const raw = event.target.value;
              setDurationDraft(raw);
              const parsed = Number(raw);
              if (
                raw.trim() !== '' &&
                Number.isFinite(parsed) &&
                parsed >= TIMELINE_MIN_DURATION &&
                parsed <= TIMELINE_MAX_DURATION
              ) {
                onDurationChange(parsed);
              }
            }}
            onBlur={() => setDurationDraft(formatTimelineNumber(timeline.duration))}
            title={`时间轴总时长（秒），${TIMELINE_MIN_DURATION}–${TIMELINE_MAX_DURATION}`}
          />
          <span>s</span>
        </label>
        <label className="editor-timeline-field editor-timeline-loop-label">
          <input
            className="editor-timeline-loop"
            type="checkbox"
            checked={timeline.loop}
            onChange={(event) => onLoopChange(event.target.checked)}
          />
          <span>循环</span>
        </label>
        <label className="editor-timeline-field">
          <span>速度</span>
          <select
            className="editor-timeline-speed"
            value={timeline.speed}
            onChange={(event) => onSpeedChange(Number(event.target.value))}
          >
            {SPEED_OPTIONS.map((speed) => (
              <option key={speed} value={speed}>
                {speed}x
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="editor-timeline-body">
        <div className="editor-timeline-program">
          <div className="editor-timeline-program-head">
            <span>时间程序</span>
            <span className={`editor-timeline-apply-state ${draftDirty || draft !== timeline.program ? 'is-dirty' : ''}`}>
              {draft !== timeline.program
                ? draftValidation.ok
                  ? '有未应用的修改'
                  : '语法有误，尚未应用'
                : '已应用'}
            </span>
            <button
              className="editor-button editor-button-small editor-timeline-apply"
              onClick={applyProgram}
              disabled={!canApply}
              title="编译并应用程序（Ctrl+Enter）"
            >
              应用
            </button>
          </div>
          <textarea
            className="editor-timeline-program-input"
            spellCheck={false}
            value={draft}
            placeholder={PROGRAM_PLACEHOLDER}
            onChange={(event) => {
              setDraft(event.target.value);
              setDraftDirty(true);
              setApplyError(null);
            }}
            onKeyDown={onProgramKeyDown}
            aria-label="时间程序"
          />
          <div className="editor-timeline-program-foot">
            <span>
              赋值、if / else if / else、比较/逻辑、数学函数、# 或 // 注释；time 为当前秒数。
              保留名：time、t、pi、e、tau、函数名。
            </span>
          </div>
          {(draftIssues.length > 0 || applyError || (!evaluation.ok && evaluation.error)) && (
            <div className="editor-timeline-issues">
              {draftIssues.map((issue, index) => (
                <div key={`draft-${index}`} className="editor-timeline-issue">
                  程序草稿：{issue.message}
                </div>
              ))}
              {applyError && <div className="editor-timeline-issue">应用失败：{applyError}</div>}
              {!evaluation.ok && evaluation.error && (
                <div className="editor-timeline-issue">运行错误：{evaluation.error}</div>
              )}
            </div>
          )}
        </div>

        <div className="editor-timeline-variables">
          <div className="editor-timeline-program-head">
            <span>变量当前值</span>
            <span className="editor-timeline-var-count">
              {evaluation.variableNames.length} 个
            </span>
          </div>
          <div className="editor-timeline-variable-list">
            {evaluation.variableNames.length === 0 ? (
              <p className="editor-timeline-empty">
                {timeline.program.trim()
                  ? '当前程序没有赋值变量；参数表达式仍可直接使用 time。'
                  : '在左侧程序中给变量赋值，例如 a = sin(time)，即可在参数的 fx 表达式中引用。'}
              </p>
            ) : (
              evaluation.variableNames.map((name) => (
                <div key={name} className="editor-timeline-variable">
                  <code>{name}</code>
                  <span>
                    {Object.prototype.hasOwnProperty.call(evaluation.variables, name)
                      ? formatValue(evaluation.variables[name])
                      : '—'}
                  </span>
                </div>
              ))
            )}
          </div>
          <div className="editor-timeline-program-foot">
            <span>
              参数 fx：a、a*2、sin(time)；曲线表达式中的 t 仍为曲线局部参数。
            </span>
          </div>
          {!timeline.loop && (
            <div className="editor-timeline-end-note">
              不循环时：播放到结尾停在终态；若在全屏预览中播放到结尾，会自动退出全屏。
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
