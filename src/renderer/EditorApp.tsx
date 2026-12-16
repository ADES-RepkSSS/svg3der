import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from 'react';
import {
  computeFreeCameraPose,
  createDefaultCameraView,
  createFreeCameraFromView,
  getCameraFraming,
  moveFreeCamera,
  rotateFreeCamera,
} from './core/camera';
import type { CameraViewState, FreeCameraState, ViewMode } from './core/camera';
import { GeometryBuffer } from './core/geometry';
import {
  addCurvePointObject,
  addConstructedObject,
  addIntersectionPointObject,
  addPrimitiveObject,
  createDefaultDocument,
  findObjectEverywhere,
  getPlane,
  groupForObject,
  uniqueGroupName,
  uniqueObjectName,
  uniquePlaneName,
  updateObjectParam,
} from './editor/document';
import {
  nearestStrokeFraction,
} from './editor/constructors';
import { intersectCurveObjects } from './editor/analytic';
import { compileExpression } from './editor/expression';
import { evaluateEditorDocument } from './editor/evaluate';
import { computeEditorCameraPose } from './editor/editorCamera';
import { objectEquation } from './editor/equations';
import { COMMAND_HELP, executeProgram } from './editor/commands';
import type { CommandChoice, CommandOutcome } from './editor/commands';
import {
  buildNewPlaneCopyScript,
  collectCopyBundle,
  commandNumber,
  commandQuoteToken,
  commandQuoteValue,
  serializeBundleWithSourceNames,
  serializeCopyBundle,
  serializeObjectsForLog,
  targetGroupNames,
  targetObjectNames,
} from './editor/commandScript';
import type { CopyBundle } from './editor/commandScript';
import { isSelectionDrivenCommandLine } from './editor/geometryCommands';
import { syncPlaneIntersections } from './editor/planeIntersections';
import {
  clampTimelineTime,
  evaluateTimeline,
  evaluateTimelineParamExpression,
  formatTimelineProgramCommand,
  tryResolveObjectForTimeline,
} from './editor/timeline';
import type { TimelineEvaluation } from './editor/timeline';
import { TimelinePanel } from './editor/TimelinePanel';
import type { MenuAction } from '../shared/ipc';
import { getCommandHintState } from './editor/quickCommands';
import type {
  EditorDocument,
  EditorGroup,
  EditorObject,
  EvaluatedDocument,
  ObjectType,
  ParamDefinition,
  PickSegment,
  SelectedStroke,
  StrokeStyle,
} from './editor/model';
import {
  pickClosestSegmentPoint,
  pickNearbyObjects,
  pickStroke,
  projectPoint,
} from './editor/picking';
import { getPlaneFrame, localPointToWorld } from './editor/planeFrame';
import { editorLocalToScreen, editorScreenToLocal } from './editor/pointer';
import { parseProject, serializeProject } from './editor/project';
import {
  getObjectSchema,
  PALETTE_GROUPS,
  visibleParamDefinitions,
} from './editor/schemas';
import { normalizeHexColor, resolveStrokeStyle } from './editor/style';
import { MagicRenderer } from './gpu/MagicRenderer';
import './editor.css';

const EXAMPLE_SCRIPT = `# 示例：添加心形和玫瑰线，然后在视口交叉处直接左键生成/选择交点
add heart name=demoHeart scale=0.62
add rose name=demoRose radius=1.05 petals=5 rotationDeg=20
# 高级：批量交点集 → 星形（也可在视口中逐个点击交点）
# intersect demoHeart demoRose name=demoHits
# connect demoHits mode=star step=3 name=demoStar
`;

const INITIAL_CONSOLE = [
  '就绪。当前平面为空；在左侧添加对象，曲线交叉处左键可直接生成/选择交点。输入 help 查看命令。',
];

const POINT_LIKE_TYPES = new Set<ObjectType>([
  'point',
  'intersectionPoint',
  'curvePoint',
  'vertexPoint',
  'geoMidpoint',
  'geoMirrorPoint',
  'geoCentralMirrorPoint',
  'geoRotatePoint',
  'geoRotationalSymmetryPoint',
]);
const CURVE_LIKE_TYPES = new Set<ObjectType>([
  'line',
  'guide',
  'circle',
  'ellipse',
  'arc',
  'rectangle',
  'polygon',
  'star',
  'starPolygon',
  'connect',
  'pointChain',
  'geoLine',
  'geoRay',
  'geoSegment',
  'geoCircle',
  'geoEllipse',
  'geoRectangle',
  'geoPolygon',
  'geoMirror',
  'geoCentralMirror',
  'geoRotate',
  'geoRotationalSymmetry',
  'rose',
  'spiral',
  'lissajous',
  'heart',
  'wave',
  'parametric',
  'polar',
]);

const PLANE_LINE_TYPES = new Set<ObjectType>([
  'line',
  'guide',
  'geoLine',
  'geoRay',
  'geoSegment',
]);

interface PointerSnapPoint {
  kind: 'point' | 'intersection' | 'free';
  planeId: string;
  localX: number;
  localY: number;
  screenX: number;
  screenY: number;
  objectId?: string;
  aId?: string;
  bId?: string;
}

interface PointerContext {
  point: PointerSnapPoint | null;
  intersection: PointerSnapPoint | null;
  free: PointerSnapPoint | null;
}

interface PointFlowAnchor {
  planeId: string;
  objectId: string;
  label: string;
  x: number;
  y: number;
}

interface PointDragSession {
  planeId: string;
  objectId: string;
  baseDocument: EditorDocument;
  currentDocument: EditorDocument;
  grabOffsetX: number;
  grabOffsetY: number;
  startClientX: number;
  startClientY: number;
  moved: boolean;
  wasDirty: boolean;
}

interface RepeatRecipe {
  source: string;
  choice?: string;
}

interface CommandLogEntry {
  id: string;
  planeId: string;
  planeName: string;
  commands: string;
  summary: string;
  timestamp: number;
  mergeKey?: string;
}

function inverseGroupPoint(
  group: EditorGroup,
  point: [number, number],
): [number, number] | null {
  if (!Number.isFinite(group.scale) || Math.abs(group.scale) < 1e-9) return null;
  const radians = (group.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const dx = point[0] - group.pivotX - group.offsetX;
  const dy = point[1] - group.pivotY - group.offsetY;
  const inverseScale = 1 / group.scale;
  return [
    group.pivotX + (dx * cos + dy * sin) * inverseScale,
    group.pivotY + (-dx * sin + dy * cos) * inverseScale,
  ];
}

function isTextEntryTarget(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  if (!element) return false;
  return (
    element.tagName === 'INPUT' ||
    element.tagName === 'TEXTAREA' ||
    element.tagName === 'SELECT' ||
    element.isContentEditable
  );
}

/** Space starts the command prompt unless the user is actually typing text. */
function isSpaceTypingTarget(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  if (!element) return false;
  if (element.isContentEditable) return true;
  if (element.tagName === 'TEXTAREA' || element.tagName === 'SELECT') return true;
  if (element.tagName !== 'INPUT') return false;
  const type = (element as HTMLInputElement).type.toLowerCase();
  return ![
    'button',
    'checkbox',
    'radio',
    'range',
    'color',
    'file',
    'image',
    'reset',
    'submit',
  ].includes(type);
}

function selectionKey(stroke: SelectedStroke): string {
  return `${stroke.planeId}|${stroke.objectId}|${stroke.strokeId}`;
}

function formatNumber(value: number): string {
  return new Intl.NumberFormat('en-US').format(Math.round(value));
}

function StyleEditor({
  style,
  onChange,
  onClear,
}: {
  style: StrokeStyle;
  onChange: (patch: Partial<StrokeStyle>) => void;
  onClear?: () => void;
}) {
  const color = normalizeHexColor(style.color) ?? '#ffffff';
  const guide = style.guide === true;
  return (
    <div className="editor-style-editor">
      <label className="editor-style-row editor-guide-toggle">
        <span>辅助线</span>
        <input
          type="checkbox"
          checked={guide}
          onChange={(event) => onChange({ guide: event.target.checked })}
        />
        <span className="editor-style-value">
          {guide ? '紫色辅助线 · 预览/渲染隐藏' : '关闭'}
        </span>
      </label>
      {!guide && (
        <>
          <div className="editor-style-row">
            <span>颜色</span>
            <input
              className="editor-color-input"
              type="color"
              value={color}
              onChange={(event) => onChange({ color: event.target.value })}
              aria-label="线段颜色"
            />
            <span className="editor-style-value">{color}</span>
          </div>
          <label className="editor-style-row">
            <span>线宽</span>
            <input
              type="range"
              min={0.2}
              max={4}
              step={0.01}
              value={Math.min(4, Math.max(0.2, style.width))}
              onChange={(event) => onChange({ width: Number(event.target.value) })}
            />
            <span className="editor-style-value">{style.width.toFixed(2)}</span>
          </label>
          <label className="editor-style-row">
            <span>辉光</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={style.glow}
              onChange={(event) => onChange({ glow: Number(event.target.value) })}
            />
            <span className="editor-style-value">{style.glow.toFixed(2)}</span>
          </label>
          <label className="editor-style-row">
            <span>不透明度</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={style.opacity}
              onChange={(event) => onChange({ opacity: Number(event.target.value) })}
            />
            <span className="editor-style-value">{style.opacity.toFixed(2)}</span>
          </label>
        </>
      )}
      {onClear && (
        <button className="editor-button editor-button-ghost" onClick={onClear}>
          清除覆盖，回退到对象默认
        </button>
      )}
    </div>
  );
}

function formatEvaluatedNumber(value: number): string {
  return String(Number(value.toFixed(4)));
}

/**
 * Expression text that happens to be a plain number (e.g. "1.2") is wrapped
 * in parentheses before it is stored. This keeps it in expression/fx mode
 * through the command parser, copy/paste and project save/load instead of
 * silently collapsing back to a numeric param.
 */
function expressionParamText(value: string): string {
  const trimmed = value.trim();
  if (trimmed !== '' && Number.isFinite(Number(trimmed))) return `(${trimmed})`;
  return trimmed;
}

function NumericExpressionParam({
  definition,
  expression,
  timeline,
  onChange,
}: {
  definition: ParamDefinition;
  expression: string;
  timeline: TimelineEvaluation;
  onChange: (value: number | string) => void;
}) {
  const [draft, setDraft] = useState(expression);
  useEffect(() => {
    setDraft(expression);
  }, [expression]);
  const syntaxError = useMemo(() => {
    try {
      compileExpression(draft);
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }, [draft]);
  const evaluation = syntaxError
    ? null
    : evaluateTimelineParamExpression(draft, definition, timeline);
  const canConvertToNumber = !syntaxError && evaluation?.value !== undefined;

  return (
    <div className="editor-param-control editor-param-expression-control">
      <input
        className="editor-param-expression-input"
        data-param-expression={definition.key}
        type="text"
        value={draft}
        spellCheck={false}
        onChange={(event) => {
          const text = event.target.value;
          setDraft(text);
          try {
            compileExpression(text);
            onChange(expressionParamText(text));
          } catch {
            // Keep the invalid draft local; the last valid expression stays applied.
          }
        }}
        title="数值参数表达式：可引用时间程序变量与 time，例如 a、a*2、sin(time)"
      />
      <button
        type="button"
        className="editor-param-fx is-active"
        data-param-fx={definition.key}
        disabled={!canConvertToNumber}
        onClick={() => {
          if (canConvertToNumber) onChange(evaluation!.value!);
        }}
        title={
          canConvertToNumber
            ? '切换回普通数值（使用当前时间下的计算结果）'
            : '修复表达式后即可切换回数值'
        }
      >
        fx
      </button>
      <span
        className={`editor-param-eval ${
          syntaxError || evaluation?.error ? 'is-error' : ''
        }`}
        title={syntaxError ?? evaluation?.error ?? '当前时间下的计算值'}
      >
        {syntaxError
          ? '语法错误'
          : evaluation?.error
            ? `错误：${evaluation.error}`
            : `= ${formatEvaluatedNumber(evaluation!.value!)}`}
      </span>
    </div>
  );
}

function ParamEditor({
  definition,
  value,
  timeline,
  onChange,
}: {
  definition: ParamDefinition;
  value: number | string;
  timeline: TimelineEvaluation;
  onChange: (value: number | string) => void;
}) {
  if (definition.kind === 'expression') {
    return (
      <label
        className="editor-param editor-param-expression"
        data-param-key={definition.key}
        data-param-mode="curve-expression"
      >
        <span>{definition.label}</span>
        <input
          type="text"
          value={String(value)}
          spellCheck={false}
          onChange={(event) => onChange(event.target.value)}
          title="曲线表达式：t 为曲线局部参数；也可使用时间程序变量与 time"
        />
      </label>
    );
  }
  if (definition.kind === 'select') {
    return (
      <label className="editor-param" data-param-key={definition.key} data-param-mode="select">
        <span>{definition.label}</span>
        <select value={String(value)} onChange={(event) => onChange(event.target.value)}>
          {(definition.options ?? []).map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
    );
  }

  const numeric =
    typeof value === 'number' && Number.isFinite(value)
      ? value
      : Number(definition.default);
  const step = definition.step ?? (definition.kind === 'integer' ? 1 : 0.01);
  if (typeof value === 'string') {
    return (
      <label
        className="editor-param"
        data-param-key={definition.key}
        data-param-mode="expression"
      >
        <span>{definition.label}</span>
        <NumericExpressionParam
          definition={definition}
          expression={value}
          timeline={timeline}
          onChange={onChange}
        />
      </label>
    );
  }
  return (
    <label className="editor-param" data-param-key={definition.key} data-param-mode="number">
      <span>{definition.label}</span>
      <div className="editor-param-control">
        {definition.slider && definition.min !== undefined && definition.max !== undefined && (
          <input
            type="range"
            min={definition.min}
            max={definition.max}
            step={step}
            value={numeric}
            onChange={(event) => {
              const parsed = Number(event.target.value);
              onChange(definition.kind === 'integer' ? Math.round(parsed) : parsed);
            }}
          />
        )}
        <input
          type="number"
          min={definition.min}
          max={definition.max}
          step={step}
          value={numeric}
          onChange={(event) => {
            const parsed = Number(event.target.value);
            if (!Number.isFinite(parsed)) return;
            onChange(definition.kind === 'integer' ? Math.round(parsed) : parsed);
          }}
        />
        <button
          type="button"
          className="editor-param-fx"
          data-param-fx={definition.key}
          onClick={() => onChange(expressionParamText(String(numeric)))}
          title="切换为表达式：可引用时间程序变量与 time，例如 a、a*2、sin(time)"
        >
          fx
        </button>
      </div>
    </label>
  );
}

function selectedStyleFor(
  document: EditorDocument,
  selection: SelectedStroke | undefined,
): StrokeStyle | null {
  if (!selection) return null;
  const plane = document.planes.find((candidate) => candidate.id === selection.planeId);
  const object = plane?.objects.find((candidate) => candidate.id === selection.objectId);
  if (!object) return null;
  return resolveStrokeStyle(object.style, object.strokeStyles[String(selection.strokeId)]);
}

export default function EditorApp() {
  const [history, setHistory] = useState<{
    past: EditorDocument[];
    present: EditorDocument;
    future: EditorDocument[];
  }>(() => ({ past: [], present: createDefaultDocument(), future: [] }));
  const document = history.present;
  const [activePlaneId, setActivePlaneId] = useState('plane-main');
  const [mode, setMode] = useState<ViewMode>('2d');
  const [selectedObjectIds, setSelectedObjectIds] = useState<string[]>([]);
  const [selectedStrokes, setSelectedStrokes] = useState<SelectedStroke[]>([]);
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [activeTool, setActiveTool] = useState<'select' | 'point'>('select');
  const [showPreview, setShowPreview] = useState(true);
  const [pointsExpanded, setPointsExpanded] = useState(false);
  const [chainMode, setChainMode] = useState('polygon');
  const [chainStep, setChainStep] = useState(2);
  const [hingeAngle, setHingeAngle] = useState(90);
  const [rotationAngle, setRotationAngle] = useState(90);
  const [commandSource, setCommandSource] = useState('');
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [quickCommandOpen, setQuickCommandOpen] = useState(false);
  const [quickCommandText, setQuickCommandText] = useState('');
  const [quickCommandError, setQuickCommandError] = useState<string | null>(null);
  const [quickCommandChoices, setQuickCommandChoices] = useState<{
    source: string;
    choices: CommandChoice[];
  } | null>(null);
  const [pointFlowAnchor, setPointFlowAnchor] = useState<PointFlowAnchor | null>(null);
  const [consoleLines, setConsoleLines] = useState<string[]>(INITIAL_CONSOLE);
  const [evalInfo, setEvalInfo] = useState<{
    lineSegments: number;
    strokeCount: number;
    errors: string[];
  }>({ lineSegments: 0, strokeCount: 0, errors: [] });
  const [gpuName, setGpuName] = useState('');
  const [engineReady, setEngineReady] = useState(false);
  const [previewReady, setPreviewReady] = useState(false);
  const [fatalError, setFatalError] = useState<string | null>(null);
  const [projectPath, setProjectPath] = useState<string | null>(null);
  const [consoleTab, setConsoleTab] = useState<'script' | 'commands'>('script');
  const [commandLog, setCommandLog] = useState<CommandLogEntry[]>([]);
  const [fullscreenPreview, setFullscreenPreview] = useState(false);
  const [timelineOpen, setTimelineOpen] = useState(false);
  const [timelineTime, setTimelineTime] = useState(0);
  const [timelinePlaying, setTimelinePlaying] = useState(false);
  const [fullscreenDragging, setFullscreenDragging] = useState(false);
  const [dirty, setDirty] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<MagicRenderer | null>(null);
  const previewRendererRef = useRef<MagicRenderer | null>(null);
  const evalInfoRef = useRef<{
    lineSegments: number;
    strokeCount: number;
    errors: string[];
  }>({ lineSegments: 0, strokeCount: 0, errors: [] });
  const bufferRef = useRef<GeometryBuffer | null>(null);
  if (!bufferRef.current) bufferRef.current = new GeometryBuffer();
  const previewBufferRef = useRef<GeometryBuffer | null>(null);
  if (!previewBufferRef.current) previewBufferRef.current = new GeometryBuffer();
  const viewRef = useRef<CameraViewState>(createDefaultCameraView());
  const previewViewRef = useRef<CameraViewState>({
    zoom: 0.92,
    panX: 0,
    panY: 0,
    yawOffset: 0.35,
    elevationOffset: 0.18,
  });
  const viewProjRef = useRef<Float32Array>(new Float32Array(16));
  const pickRef = useRef<PickSegment[]>([]);
  const evaluationRef = useRef<EvaluatedDocument | null>(null);
  const dirtyRef = useRef(true);
  const previewDirtyRef = useRef(true);
  const liveStateRef = useRef({
    document,
    activePlaneId,
    mode,
    selectedStrokes,
    showPreview,
    fullscreenPreview,
  });
  const viewResetKeyRef = useRef('');
  const consoleLogRef = useRef<HTMLDivElement | null>(null);
  const commandLogRef = useRef<HTMLDivElement | null>(null);
  const quickCommandInputRef = useRef<HTMLInputElement | null>(null);
  const quickCommandOpenRef = useRef(false);
  const quickCommandTextRef = useRef('');
  const lastSpaceAtRef = useRef(0);
  const lastRepeatRef = useRef<RepeatRecipe | null>(null);
  const objectClipboardRef = useRef<CopyBundle | null>(null);
  const planeClipboardRef = useRef<CopyBundle | null>(null);
  const commandLogCounterRef = useRef(0);
  const menuActionRef = useRef<(action: MenuAction) => void>(() => {});
  const fullscreenPreviewRef = useRef(false);
  const fullscreenViewRef = useRef(createDefaultCameraView());
  const timelineTimeRef = useRef(0);
  const timelinePlayingRef = useRef(false);
  const timelineEndRef = useRef<() => void>(() => {});
  const timelineUiAtRef = useRef(0);
  const lastFrameAtRef = useRef(0);
  const fullscreenFlyRef = useRef<FreeCameraState>(
    createFreeCameraFromView(createDefaultCameraView()),
  );
  const fullscreenFlyInitialRef = useRef<FreeCameraState>(
    createFreeCameraFromView(createDefaultCameraView()),
  );
  const fullscreenKeysRef = useRef<Set<string>>(new Set());
  const fullscreenDragRef = useRef<{
    pointerId: number;
    lastX: number;
    lastY: number;
  } | null>(null);
  const fullscreenOverlayRef = useRef<HTMLDivElement | null>(null);
  const pointFlowRef = useRef<PointFlowAnchor | null>(null);
  const findPointerContextRef = useRef<
    (x: number, y: number, width: number, height: number, tolerance?: number) => PointerContext | null
  >(() => null);
  const startPointFlowRef = useRef<(clientX: number, clientY: number) => boolean>(() => false);
  const pointDragSessionRef = useRef<PointDragSession | null>(null);
  const beginPointDragRef = useRef<(clientX: number, clientY: number) => boolean>(() => false);
  const updatePointDragRef = useRef<(clientX: number, clientY: number) => void>(() => {});
  const finishPointDragRef = useRef<(commit: boolean) => void>(() => {});
  const intersectionCacheRef = useRef<{
    source: EvaluatedDocument | null;
    pairs: Map<string, Array<[number, number]>>;
  }>({ source: null, pairs: new Map() });
  const rubberLineRef = useRef<SVGLineElement | null>(null);
  const hoverMarkerRef = useRef<SVGCircleElement | null>(null);
  const anchorMarkerRef = useRef<SVGCircleElement | null>(null);
  const viewportClickRef = useRef<
    (clientX: number, clientY: number, shiftKey: boolean, ctrlKey: boolean) => boolean
  >(() => false);
  const shortcutsRef = useRef<{
    undo: () => void;
    redo: () => void;
    save: (forceDialog?: boolean) => void;
    open: () => void;
    openCommand: () => void;
    cancel: () => void;
    recenter: () => void;
    deleteSelection: () => void;
    repeatLast: () => void;
    newProject: () => void;
    copySelection: () => void;
    pasteObjects: () => void;
    copyPlaneContent: () => void;
    pastePlaneContent: () => void;
    copyPlaneAsNew: () => void;
    toggleFullscreenPreview: () => void;
    exitFullscreenPreview: () => void;
    toggleTimelinePlayback: () => void;
    resetFullscreenCamera: () => void;
  }>({
    undo: () => {},
    redo: () => {},
    save: () => {},
    open: () => {},
    openCommand: () => {},
    cancel: () => {},
    recenter: () => {},
    deleteSelection: () => {},
    repeatLast: () => {},
    newProject: () => {},
    copySelection: () => {},
    pasteObjects: () => {},
    copyPlaneContent: () => {},
    pastePlaneContent: () => {},
    copyPlaneAsNew: () => {},
    toggleFullscreenPreview: () => {},
    exitFullscreenPreview: () => {},
    toggleTimelinePlayback: () => {},
    resetFullscreenCamera: () => {},
  });

  const setDocument = (
    updater: EditorDocument | ((previous: EditorDocument) => EditorDocument),
  ): void => {
    setHistory((previous) => {
      const requested =
        typeof updater === 'function' ? updater(previous.present) : updater;
      const next = requested === previous.present ? requested : syncPlaneIntersections(requested);
      if (next === previous.present) return previous;
      return {
        past: [...previous.past.slice(-99), previous.present],
        present: next,
        future: [],
      };
    });
    setDirty(true);
  };

  const clearSelection = (): void => {
    setSelectedStrokes([]);
    setSelectedObjectIds([]);
    setSelectedGroupId(null);
  };

  const appendConsole = (lines: string[]): void => {
    if (lines.length === 0) return;
    setConsoleLines((previous) => [...previous, ...lines].slice(-200));
  };

  const recordCommandEntry = (
    commands: string,
    options: {
      planeId?: string;
      planeName?: string;
      summary?: string;
      mergeKey?: string;
    } = {},
  ): void => {
    const text = commands.trim();
    if (!text) return;
    const planeId = options.planeId ?? activePlaneId;
    const planeName =
      options.planeName ??
      document.planes.find((plane) => plane.id === planeId)?.name ??
      planeId;
    const timestamp = Date.now();
    setCommandLog((previous) => {
      const last = previous[previous.length - 1];
      if (
        options.mergeKey &&
        last &&
        last.mergeKey === options.mergeKey &&
        last.planeId === planeId
      ) {
        return [
          ...previous.slice(0, -1),
          {
            ...last,
            planeName,
            commands: text,
            summary: options.summary ?? last.summary,
            timestamp,
          },
        ];
      }
      const entry: CommandLogEntry = {
        id: `cmdlog_${timestamp.toString(36)}_${commandLogCounterRef.current}`,
        planeId,
        planeName,
        commands: text,
        summary: options.summary ?? '',
        timestamp,
        mergeKey: options.mergeKey,
      };
      commandLogCounterRef.current += 1;
      return [...previous, entry].slice(-600);
    });
  };

  const formatStyleCommand = (name: string, style: StrokeStyle): string =>
    `style ${commandQuoteToken(name)} color=${style.color} width=${commandNumber(
      style.width,
    )} glow=${commandNumber(style.glow)} opacity=${commandNumber(
      style.opacity,
    )} guide=${style.guide === true ? 'true' : 'false'}`;

  const formatSegmentStyleCommand = (
    name: string,
    strokeId: number,
    override: Partial<StrokeStyle>,
  ): string => {
    const fields: string[] = [];
    if (override.color !== undefined) fields.push(`color=${override.color}`);
    if (override.width !== undefined) fields.push(`width=${commandNumber(override.width)}`);
    if (override.glow !== undefined) fields.push(`glow=${commandNumber(override.glow)}`);
    if (override.opacity !== undefined) {
      fields.push(`opacity=${commandNumber(override.opacity)}`);
    }
    if (override.guide !== undefined) fields.push(`guide=${override.guide ? 'true' : 'false'}`);
    return fields.length > 0
      ? `segstyle ${commandQuoteToken(name)} ${strokeId} ${fields.join(' ')}`
      : `clearseg ${commandQuoteToken(name)} ${strokeId}`;
  };

  const formatParamAssignment = (key: string, value: number | string): string =>
    typeof value === 'number' ? `${key}=${commandNumber(value)}` : `${key}=${commandQuoteValue(value)}`;

  const formatPlaneSetCommand = (plane: {
    name: string;
    origin: [number, number, number];
    yawDeg: number;
    tiltDeg: number;
    rollDeg: number;
  }): string =>
    `plane set name=${commandQuoteValue(plane.name)} x=${commandNumber(
      plane.origin[0],
    )} y=${commandNumber(plane.origin[1])} z=${commandNumber(
      plane.origin[2],
    )} yaw=${commandNumber(plane.yawDeg)} tilt=${commandNumber(
      plane.tiltDeg,
    )} roll=${commandNumber(plane.rollDeg)}`;

  const formatGroupSetCommand = (group: EditorGroup): string =>
    `group set ${commandQuoteToken(group.name)} pivotX=${commandNumber(
      group.pivotX,
    )} pivotY=${commandNumber(group.pivotY)} offsetX=${commandNumber(
      group.offsetX,
    )} offsetY=${commandNumber(group.offsetY)} rotationDeg=${commandNumber(
      group.rotationDeg,
    )} scale=${commandNumber(group.scale)}`;

  const selectionPrefix = (selectionIds: string[], planeId: string): string => {
    const plane = getPlane(document, planeId);
    if (!plane) return '';
    const names = selectionIds
      .map((id) => plane.objects.find((object) => object.id === id)?.name)
      .filter((name): name is string => Boolean(name));
    if (names.length === 0) return '';
    return `select ${names.map(commandQuoteToken).join(' ')}`;
  };

  const resolveLoggedCommand = (
    source: string,
    choice: string | undefined,
    planeId: string,
  ): string => {
    let resolved = source.trim();
    if (!choice) return resolved;
    if (choice === 'left' || choice === 'right') {
      if (!/(^|\s)(left|right)(\s|$)/.test(resolved)) {
        resolved = `${resolved} ${choice}`;
      }
      return resolved;
    }
    if (choice.startsWith('center:') || choice.startsWith('axis:')) {
      const id = choice.slice(choice.indexOf(':') + 1);
      const found = getPlane(document, planeId)?.objects.find(
        (object) => object.id === id,
      );
      if (found) resolved = `${resolved} ${commandQuoteToken(found.name)}`;
    }
    return resolved;
  };

  const buildLoggedCommand = (
    source: string,
    options: {
      choice?: string;
      selectionIds?: string[];
      planeId?: string;
      includeSelection?: boolean;
    } = {},
  ): string => {
    const planeId = options.planeId ?? activePlaneId;
    const resolved = resolveLoggedCommand(source, options.choice, planeId);
    const executableLines = resolved
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#'));
    const hasSelectLine = executableLines.some(
      (line) => line.split(/\s+/)[0]?.toLowerCase() === 'select',
    );
    const usesSelection =
      options.includeSelection !== false &&
      !hasSelectLine &&
      executableLines.some((line) => isSelectionDrivenCommandLine(line));
    if (!usesSelection) return resolved;
    const prefix = selectionPrefix(options.selectionIds ?? selectedObjectIds, planeId);
    return prefix ? `${prefix}\n${resolved}` : resolved;
  };

  const runUiCommand = (
    script: string,
    options: {
      summary: string;
      planeId?: string;
      mergeKey?: string;
      selectionIds?: string[];
      choice?: string;
      log?: boolean;
    },
  ): CommandOutcome => {
    const outcome = executeProgram(script, document, activePlaneId, {
      selection: options.selectionIds ?? selectedObjectIds,
      choice: options.choice,
      timelineTime: timelineTimeRef.current,
    });
    if (outcome.document !== document) setDocument(outcome.document);
    setActivePlaneId(outcome.activePlaneId);
    appendConsole(outcome.messages);
    if (outcome.error) {
      appendConsole([`错误：${outcome.error}`]);
      return outcome;
    }
    if (
      options.log !== false &&
      !(outcome.choices && outcome.choices.length > 0)
    ) {
      recordCommandEntry(script, {
        planeId: outcome.activePlaneId,
        planeName: getPlane(outcome.document, outcome.activePlaneId)?.name,
        summary: options.summary,
        mergeKey: options.mergeKey,
      });
    }
    return outcome;
  };

  const writeSystemClipboard = async (text: string): Promise<void> => {
    try {
      if (window.svg3der?.writeClipboardText) {
        await window.svg3der.writeClipboardText(text);
        return;
      }
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      appendConsole([`写入系统剪贴板失败：${message}`]);
    }
  };

  useEffect(() => {
    fullscreenPreviewRef.current = fullscreenPreview;
    liveStateRef.current = {
      document,
      activePlaneId,
      mode,
      selectedStrokes,
      showPreview,
      fullscreenPreview,
    };
    dirtyRef.current = true;
    previewDirtyRef.current = true;
  }, [document, activePlaneId, mode, selectedStrokes, showPreview, fullscreenPreview]);

  useEffect(() => {
    const duration = document.timeline.duration;
    if (timelineTimeRef.current > duration) {
      timelineTimeRef.current = duration;
      setTimelineTime(duration);
      dirtyRef.current = true;
      previewDirtyRef.current = true;
    }
  }, [document.timeline.duration]);

  useEffect(() => {
    if (!fullscreenPreview) return;
    const overlay = fullscreenOverlayRef.current;
    if (!overlay) return;
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      if (event.deltaY === 0) return;
      const step = -event.deltaY * 0.0018;
      fullscreenFlyRef.current = moveFreeCamera(
        fullscreenFlyRef.current,
        { forward: step, right: 0, up: 0 },
        1,
        1,
      );
    };
    overlay.addEventListener('wheel', onWheel, { passive: false });
    return () => overlay.removeEventListener('wheel', onWheel);
  }, [fullscreenPreview]);

  useEffect(() => {
    const key = mode === '2d' ? `${mode}:${activePlaneId}` : mode;
    if (viewResetKeyRef.current !== key) {
      viewResetKeyRef.current = key;
      viewRef.current = createDefaultCameraView();
    }
  }, [mode, activePlaneId]);

  useEffect(() => {
    if (mode === '3d' && activeTool === 'point') setActiveTool('select');
  }, [mode, activeTool]);

  useEffect(() => {
    if (!document.planes.some((plane) => plane.id === activePlaneId)) {
      const fallback = document.planes[0];
      if (fallback) setActivePlaneId(fallback.id);
    }
    if (
      selectedGroupId &&
      !document.planes.some((plane) =>
        plane.groups.some((group) => group.id === selectedGroupId),
      )
    ) {
      setSelectedGroupId(null);
    }
    setSelectedObjectIds((previous) => {
      const next = previous.filter((id) => findObjectEverywhere(document, id));
      return next.length === previous.length ? previous : next;
    });
    setSelectedStrokes((previous) => {
      const next = previous.filter((stroke) => {
        const plane = document.planes.find((candidate) => candidate.id === stroke.planeId);
        return Boolean(plane?.objects.some((object) => object.id === stroke.objectId));
      });
      return next.length === previous.length ? previous : next;
    });
  }, [document, activePlaneId, selectedGroupId]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'F11') {
        event.preventDefault();
        shortcutsRef.current.toggleFullscreenPreview();
        return;
      }
      if (event.key === 'Escape' && fullscreenPreviewRef.current) {
        event.preventDefault();
        shortcutsRef.current.exitFullscreenPreview();
        return;
      }
      if (fullscreenPreviewRef.current) {
        if (event.code === 'Space') {
          event.preventDefault();
          if (!event.repeat) shortcutsRef.current.toggleTimelinePlayback();
          return;
        }
        if (
          event.code === 'KeyR' &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.altKey
        ) {
          event.preventDefault();
          if (!event.repeat) shortcutsRef.current.resetFullscreenCamera();
          return;
        }
        if (
          event.code === 'KeyW' ||
          event.code === 'KeyA' ||
          event.code === 'KeyS' ||
          event.code === 'KeyD' ||
          event.code === 'KeyQ' ||
          event.code === 'KeyE' ||
          event.code === 'ShiftLeft' ||
          event.code === 'ShiftRight' ||
          event.code === 'ArrowUp' ||
          event.code === 'ArrowDown' ||
          event.code === 'ArrowLeft' ||
          event.code === 'ArrowRight'
        ) {
          event.preventDefault();
          fullscreenKeysRef.current.add(event.code);
          return;
        }
        // Fullscreen preview owns the keyboard; no editor shortcuts leak through.
        return;
      }
      if (
        event.code === 'Space' &&
        !event.repeat &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey
      ) {
        const now = performance.now();
        const target = event.target as HTMLElement | null;
        const inQuickInput = target === quickCommandInputRef.current;
        if (
          quickCommandOpenRef.current &&
          quickCommandTextRef.current.trim() === '' &&
          now - lastSpaceAtRef.current <= 320
        ) {
          event.preventDefault();
          lastSpaceAtRef.current = 0;
          shortcutsRef.current.cancel();
          shortcutsRef.current.recenter();
          return;
        }
        if (quickCommandOpenRef.current) {
          if (inQuickInput) {
            if (quickCommandTextRef.current === '') lastSpaceAtRef.current = now;
            return;
          }
          event.preventDefault();
          quickCommandInputRef.current?.focus();
          return;
        }
        if (!isSpaceTypingTarget(event.target)) {
          event.preventDefault();
          lastSpaceAtRef.current = now;
          shortcutsRef.current.openCommand();
          return;
        }
        return;
      }
      if (event.key === 'Escape' && !isTextEntryTarget(event.target)) {
        event.preventDefault();
        shortcutsRef.current.cancel();
        return;
      }
      if (
        (event.key === 'Delete' || event.key === 'Backspace') &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !isTextEntryTarget(event.target)
      ) {
        if (quickCommandOpenRef.current) return;
        event.preventDefault();
        shortcutsRef.current.deleteSelection();
        return;
      }
      if (
        event.key.toLowerCase() === 'r' &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !isTextEntryTarget(event.target)
      ) {
        if (quickCommandOpenRef.current) return;
        event.preventDefault();
        shortcutsRef.current.repeatLast();
        return;
      }
      if (!(event.ctrlKey || event.metaKey) || isTextEntryTarget(event.target)) return;
      const key = event.key.toLowerCase();
      if (key === 'z' && !event.shiftKey) {
        event.preventDefault();
        shortcutsRef.current.undo();
      } else if (key === 'y' || (key === 'z' && event.shiftKey)) {
        event.preventDefault();
        shortcutsRef.current.redo();
      } else if (key === 's') {
        event.preventDefault();
        shortcutsRef.current.save(event.shiftKey);
      } else if (key === 'o') {
        event.preventDefault();
        shortcutsRef.current.open();
      } else if (key === 'n') {
        event.preventDefault();
        shortcutsRef.current.newProject();
      } else if (key === 'c') {
        event.preventDefault();
        if (event.shiftKey) shortcutsRef.current.copyPlaneContent();
        else shortcutsRef.current.copySelection();
      } else if (key === 'v') {
        event.preventDefault();
        if (event.shiftKey) shortcutsRef.current.pastePlaneContent();
        else shortcutsRef.current.pasteObjects();
      }
    };
    const onKeyUp = (event: KeyboardEvent): void => {
      fullscreenKeysRef.current.delete(event.code);
    };
    const onWindowBlur = (): void => {
      fullscreenKeysRef.current.clear();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onWindowBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onWindowBlur);
    };
  }, []);

  useEffect(() => {
    const fileName = projectPath ? projectPath.split(/[\\/]/).pop() : '未命名工程';
    window.document.title = `${dirty ? '● ' : ''}${fileName} — SVG3DER`;
  }, [projectPath, dirty]);

  useEffect(() => {
    if (!quickCommandOpen) return;
    const frame = requestAnimationFrame(() => {
      quickCommandInputRef.current?.focus();
      quickCommandInputRef.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [quickCommandOpen]);

  useEffect(() => {
    if (!window.svg3der) return;
    let alive = true;
    window.svg3der
      .getAppInfo()
      .then((info) => {
        if (alive) setGpuName(info.activeGpu ?? '');
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    consoleLogRef.current?.scrollTo({ top: 999999 });
  }, [consoleLines]);

  useEffect(() => {
    commandLogRef.current?.scrollTo({ top: 999999 });
  }, [commandLog]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const buffer = bufferRef.current;
    const previewCanvas = previewCanvasRef.current;
    const previewBuffer = previewBufferRef.current;
    if (!canvas || !buffer || !previewCanvas || !previewBuffer) return;
    let cancelled = false;
    let rafId = 0;

    const boot = async (): Promise<void> => {
      try {
        const renderer = await MagicRenderer.create(canvas);
        if (cancelled) {
          renderer.device.destroy();
          return;
        }
        rendererRef.current = renderer;
        setEngineReady(true);
        console.log(
          `Editor WebGPU: ${renderer.environment.description} | ${renderer.environment.vendor} | ${renderer.environment.architecture}`,
        );
        const loop = (): void => {
          rafId = requestAnimationFrame(loop);
          if (cancelled) return;
          const dpr = Math.min(window.devicePixelRatio || 1, 2);
          const cssWidth = Math.max(1, canvas.clientWidth || 1);
          const cssHeight = Math.max(1, canvas.clientHeight || 1);
          const wantedWidth = Math.max(1, Math.floor(cssWidth * dpr));
          const wantedHeight = Math.max(1, Math.floor(cssHeight * dpr));
          if (canvas.width !== wantedWidth || canvas.height !== wantedHeight) {
            canvas.width = wantedWidth;
            canvas.height = wantedHeight;
          }

          const state = liveStateRef.current;
          const renderMode: ViewMode = state.fullscreenPreview ? '3d' : state.mode;
          const now = performance.now();
          const rawFrameDt = lastFrameAtRef.current > 0 ? (now - lastFrameAtRef.current) / 1000 : 0;
          lastFrameAtRef.current = now;
          const frameDt = Math.max(0, Math.min(0.1, rawFrameDt));

          // Advance the timeline. Geometry is re-evaluated and re-uploaded
          // every frame while playing; the React time state is throttled so
          // the editor UI stays responsive.
          if (timelinePlayingRef.current) {
            const timeline = state.document.timeline;
            const duration = Math.max(0.1, timeline.duration);
            let nextTime = timelineTimeRef.current + frameDt * Math.max(0.1, timeline.speed);
            let reachedEnd = false;
            if (nextTime >= duration) {
              if (timeline.loop) {
                nextTime = nextTime % duration;
              } else {
                nextTime = duration;
                reachedEnd = true;
              }
            }
            timelineTimeRef.current = nextTime;
            dirtyRef.current = true;
            previewDirtyRef.current = true;
            if (reachedEnd) {
              timelineEndRef.current();
            } else if (now - timelineUiAtRef.current >= 50) {
              timelineUiAtRef.current = now;
              setTimelineTime(nextTime);
            }
          }

          if (state.fullscreenPreview) {
            const keys = fullscreenKeysRef.current;
            const forwardInput =
              (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) -
              (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0);
            const rightInput =
              (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) -
              (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);
            const upInput = (keys.has('KeyE') ? 1 : 0) - (keys.has('KeyQ') ? 1 : 0);
            if ((forwardInput !== 0 || rightInput !== 0 || upInput !== 0) && frameDt > 0) {
              const speed =
                3.2 * (keys.has('ShiftLeft') || keys.has('ShiftRight') ? 2.5 : 1);
              fullscreenFlyRef.current = moveFreeCamera(
                fullscreenFlyRef.current,
                { forward: forwardInput, right: rightInput, up: upInput },
                speed,
                frameDt,
              );
            }
            const overlay = fullscreenOverlayRef.current;
            if (overlay) {
              const fly = fullscreenFlyRef.current;
              overlay.dataset.camera = `${fly.position
                .map((value) => value.toFixed(3))
                .join(',')};${fly.yaw.toFixed(3)};${fly.pitch.toFixed(3)}`;
            }
          }

          if (dirtyRef.current) {
            const evaluated: EvaluatedDocument = evaluateEditorDocument(buffer, state.document, {
              mode: renderMode,
              activePlaneId: state.activePlaneId,
              selectedStrokes: state.fullscreenPreview ? [] : state.selectedStrokes,
              includeGuides: !state.fullscreenPreview,
              timelineTime: timelineTimeRef.current,
            });
            renderer.setGeometry(buffer);
            pickRef.current = evaluated.pickSegments;
            evaluationRef.current = evaluated;
            dirtyRef.current = false;
            const previous = evalInfoRef.current;
            if (
              previous.lineSegments !== evaluated.lineSegments ||
              previous.strokeCount !== evaluated.strokeCount ||
              previous.errors.length !== evaluated.errors.length ||
              previous.errors.some((error, index) => error !== evaluated.errors[index])
            ) {
              const nextInfo = {
                lineSegments: evaluated.lineSegments,
                strokeCount: evaluated.strokeCount,
                errors: evaluated.errors,
              };
              evalInfoRef.current = nextInfo;
              setEvalInfo(nextInfo);
            }
          }

          const activePlane =
            state.document.planes.find((plane) => plane.id === state.activePlaneId) ??
            state.document.planes[0];
          if (!activePlane) return;
          const pose = state.fullscreenPreview
            ? computeFreeCameraPose(
                canvas.width,
                canvas.height,
                fullscreenFlyRef.current,
              )
            : computeEditorCameraPose(
                renderMode,
                canvas.width,
                canvas.height,
                activePlane,
                viewRef.current,
              );
          viewProjRef.current = pose.viewProj;
          renderer.renderToCanvas(pose.viewProj, { time: 0, bloom: true });

          const previewRenderer = previewRendererRef.current;
          if (!state.fullscreenPreview && state.mode === '2d' && state.showPreview && previewRenderer) {
            const previewDpr = Math.min(window.devicePixelRatio || 1, 2);
            const previewCssWidth = Math.max(1, previewCanvas.clientWidth || 1);
            const previewCssHeight = Math.max(1, previewCanvas.clientHeight || 1);
            const previewWidth = Math.max(1, Math.floor(previewCssWidth * previewDpr));
            const previewHeight = Math.max(1, Math.floor(previewCssHeight * previewDpr));
            if (
              previewCanvas.width !== previewWidth ||
              previewCanvas.height !== previewHeight
            ) {
              previewCanvas.width = previewWidth;
              previewCanvas.height = previewHeight;
            }
            if (previewDirtyRef.current) {
              evaluateEditorDocument(previewBuffer, state.document, {
                mode: '3d',
                activePlaneId: state.activePlaneId,
                selectedStrokes: [],
                includeGuides: false,
                timelineTime: timelineTimeRef.current,
              });
              previewRenderer.setGeometry(previewBuffer);
              previewDirtyRef.current = false;
            }
            const previewPose = computeEditorCameraPose(
              '3d',
              previewCanvas.width,
              previewCanvas.height,
              activePlane,
              previewViewRef.current,
            );
            previewRenderer.renderToCanvas(previewPose.viewProj, { time: 0, bloom: true });
          }
        };

        rafId = requestAnimationFrame(loop);
        // Preview renderer creation can take a little longer than the main
        // device; start the main loop first so the editor stays responsive.
        void (async () => {
          try {
            const previewRenderer = await MagicRenderer.create(previewCanvas);
            if (cancelled) {
              previewRenderer.device.destroy();
              return;
            }
            previewRendererRef.current = previewRenderer;
            setPreviewReady(true);
          } catch (error) {
            console.warn('EDITOR_PREVIEW_WEBGPU_INIT_FAILED', error);
          }
        })();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error('EDITOR_WEBGPU_INIT_FAILED', message);
        if (!cancelled) setFatalError(message);
      }
    };

    void boot();
    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      previewRendererRef.current?.device.destroy();
      previewRendererRef.current = null;
      rendererRef.current?.device.destroy();
      rendererRef.current = null;
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const touches = new Map<number, { x: number; y: number }>();
    let touchPanning = false;
    let clickGesture: {
      pointerId: number;
      startX: number;
      startY: number;
      moved: boolean;
      shiftKey: boolean;
      ctrlKey: boolean;
    } | null = null;
    let pointDragPointerId: number | null = null;
    let panPointerId: number | null = null;
    let orbitPointerId: number | null = null;
    let lastX = 0;
    let lastY = 0;
    let lastOverlayUpdate = 0;

    const setOverlayVisible = (element: Element | null, visible: boolean): void => {
      if (!(element instanceof SVGElement)) return;
      element.style.display = visible ? '' : 'none';
    };

    const hideTransientOverlays = (): void => {
      setOverlayVisible(rubberLineRef.current, false);
      setOverlayVisible(hoverMarkerRef.current, false);
    };

    const updatePointerOverlay = (clientX: number, clientY: number): void => {
      const now = performance.now();
      if (now - lastOverlayUpdate < 16) return;
      lastOverlayUpdate = now;
      if (quickCommandOpenRef.current) {
        hideTransientOverlays();
        setOverlayVisible(anchorMarkerRef.current, false);
        return;
      }
      const rect = canvas.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      const flow = pointFlowRef.current;
      const context = findPointerContextRef.current(
        x,
        y,
        rect.width,
        rect.height,
        flow ? 13 : 10,
      );
      const hover = hoverMarkerRef.current;
      if (
        hover &&
        context?.intersection &&
        !context.point &&
        context.intersection.planeId === (flow?.planeId ?? liveStateRef.current.activePlaneId)
      ) {
        hover.setAttribute('cx', String(context.intersection.screenX));
        hover.setAttribute('cy', String(context.intersection.screenY));
        setOverlayVisible(hover, true);
      } else {
        setOverlayVisible(hover, false);
      }

      const line = rubberLineRef.current;
      const anchorMarker = anchorMarkerRef.current;
      if (!flow || !context) {
        setOverlayVisible(line, false);
        setOverlayVisible(anchorMarker, false);
        return;
      }
      const state = liveStateRef.current;
      const plane = state.document.planes.find((candidate) => candidate.id === flow.planeId);
      if (!plane) {
        setOverlayVisible(line, false);
        setOverlayVisible(anchorMarker, false);
        return;
      }
      const anchorScreen = editorLocalToScreen(
        state.mode,
        rect.width,
        rect.height,
        plane,
        [flow.x, flow.y],
        viewRef.current,
        viewProjRef.current,
      );
      const target = context.point ?? context.intersection ?? context.free;
      if (anchorMarker && anchorScreen) {
        anchorMarker.setAttribute('cx', String(anchorScreen[0]));
        anchorMarker.setAttribute('cy', String(anchorScreen[1]));
        setOverlayVisible(anchorMarker, true);
      } else {
        setOverlayVisible(anchorMarker, false);
      }
      if (
        line &&
        anchorScreen &&
        target &&
        target.planeId === flow.planeId &&
        Math.hypot(target.screenX - anchorScreen[0], target.screenY - anchorScreen[1]) > 0.5
      ) {
        line.setAttribute('x1', String(anchorScreen[0]));
        line.setAttribute('y1', String(anchorScreen[1]));
        line.setAttribute('x2', String(target.screenX));
        line.setAttribute('y2', String(target.screenY));
        setOverlayVisible(line, true);
      } else {
        setOverlayVisible(line, false);
      }
    };

    const clampZoom = (value: number, min: number, max: number): number =>
      Math.min(max, Math.max(min, value));

    const panByPixels = (dx: number, dy: number): void => {
      const state = liveStateRef.current;
      const view = viewRef.current;
      const config = getCameraFraming('editor');
      const height = Math.max(1, canvas.clientHeight || 1);
      const worldPerPixel =
        state.mode === '2d'
          ? (2 * config.halfHeight2D) / Math.max(0.05, view.zoom) / height
          : (2 * (config.distance / Math.max(0.05, view.zoom)) * Math.tan(config.fovRadians / 2)) /
            height;
      view.panX -= dx * worldPerPixel;
      view.panY += dy * worldPerPixel;
    };

    const orbitByPixels = (dx: number, dy: number): void => {
      const view = viewRef.current;
      view.yawOffset -= dx * 0.006;
      view.elevationOffset = Math.max(
        -1.1,
        Math.min(1.1, view.elevationOffset + dy * 0.004),
      );
    };

    const centroidOfTouches = (): { x: number; y: number } => {
      let x = 0;
      let y = 0;
      for (const point of touches.values()) {
        x += point.x;
        y += point.y;
      }
      const count = Math.max(1, touches.size);
      return { x: x / count, y: y / count };
    };

    const onPointerDown = (event: PointerEvent): void => {
      if (event.pointerType === 'touch') {
        touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
        if (touches.size >= 3) touchPanning = true;
        canvas.setPointerCapture(event.pointerId);
        event.preventDefault();
        return;
      }
      lastX = event.clientX;
      lastY = event.clientY;
      const activeElement = window.document.activeElement;
      if (activeElement instanceof HTMLElement && activeElement !== window.document.body) {
        activeElement.blur();
      }
      if (event.button === 0) {
        clickGesture = {
          pointerId: event.pointerId,
          startX: event.clientX,
          startY: event.clientY,
          moved: false,
          shiftKey: event.shiftKey,
          ctrlKey: event.ctrlKey || event.metaKey,
        };
        canvas.setPointerCapture(event.pointerId);
        if (
          !event.shiftKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          !pointFlowRef.current &&
          beginPointDragRef.current(event.clientX, event.clientY)
        ) {
          pointDragPointerId = event.pointerId;
        }
      } else if (event.button === 1) {
        panPointerId = event.pointerId;
        canvas.setPointerCapture(event.pointerId);
        event.preventDefault();
      } else if (event.button === 2) {
        event.preventDefault();
        if (liveStateRef.current.mode === '3d') {
          orbitPointerId = event.pointerId;
          canvas.setPointerCapture(event.pointerId);
        } else {
          panPointerId = event.pointerId;
          canvas.setPointerCapture(event.pointerId);
        }
      }
    };

    const onPointerMove = (event: PointerEvent): void => {
      if (event.pointerType === 'touch') {
        if (!touches.has(event.pointerId)) return;
        const before = centroidOfTouches();
        touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
        if (touchPanning && touches.size >= 3) {
          const after = centroidOfTouches();
          panByPixels(after.x - before.x, after.y - before.y);
        }
        if (touches.size >= 3) event.preventDefault();
        return;
      }
      if (clickGesture && clickGesture.pointerId === event.pointerId) {
        if (pointDragPointerId === event.pointerId) {
          if (
            Math.hypot(
              event.clientX - clickGesture.startX,
              event.clientY - clickGesture.startY,
            ) > 3
          ) {
            clickGesture.moved = true;
          }
          if (clickGesture.moved) {
            updatePointDragRef.current(event.clientX, event.clientY);
          }
          hideTransientOverlays();
          return;
        }
        if (Math.hypot(event.clientX - clickGesture.startX, event.clientY - clickGesture.startY) > 4) {
          clickGesture.moved = true;
        }
        updatePointerOverlay(event.clientX, event.clientY);
        return;
      }
      if (panPointerId === event.pointerId) {
        panByPixels(event.clientX - lastX, event.clientY - lastY);
        lastX = event.clientX;
        lastY = event.clientY;
        hideTransientOverlays();
        return;
      }
      if (orbitPointerId === event.pointerId) {
        orbitByPixels(event.clientX - lastX, event.clientY - lastY);
        lastX = event.clientX;
        lastY = event.clientY;
        hideTransientOverlays();
        return;
      }
      updatePointerOverlay(event.clientX, event.clientY);
    };

    const endPointer = (event: PointerEvent, allowClick: boolean): void => {
      if (event.pointerType === 'touch') {
        touches.delete(event.pointerId);
        if (touches.size < 3) touchPanning = false;
        if (canvas.hasPointerCapture(event.pointerId)) {
          canvas.releasePointerCapture(event.pointerId);
        }
        return;
      }
      if (clickGesture && clickGesture.pointerId === event.pointerId) {
        const gesture = clickGesture;
        clickGesture = null;
        const draggedPoint = pointDragPointerId === event.pointerId;
        if (draggedPoint) {
          pointDragPointerId = null;
          finishPointDragRef.current(Boolean(allowClick && gesture.moved));
        }
        if (canvas.hasPointerCapture(event.pointerId)) {
          canvas.releasePointerCapture(event.pointerId);
        }
        if (allowClick && (!gesture.moved || pointFlowRef.current)) {
          viewportClickRef.current(
            event.clientX,
            event.clientY,
            gesture.shiftKey,
            gesture.ctrlKey,
          );
        }
        return;
      }
      if (panPointerId === event.pointerId) {
        panPointerId = null;
        if (canvas.hasPointerCapture(event.pointerId)) {
          canvas.releasePointerCapture(event.pointerId);
        }
        return;
      }
      if (orbitPointerId === event.pointerId) {
        orbitPointerId = null;
        if (canvas.hasPointerCapture(event.pointerId)) {
          canvas.releasePointerCapture(event.pointerId);
        }
      }
    };

    const onPointerUp = (event: PointerEvent): void => endPointer(event, true);
    const onPointerCancel = (event: PointerEvent): void => endPointer(event, false);

    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      const state = liveStateRef.current;
      const view = viewRef.current;
      const rect = canvas.getBoundingClientRect();
      const width = Math.max(1, rect.width);
      const height = Math.max(1, rect.height);
      const aspect = width / height;
      const ndcX = ((event.clientX - rect.left) / width) * 2 - 1;
      const ndcY = 1 - ((event.clientY - rect.top) / height) * 2;
      const delta =
        event.deltaY *
        (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height : 1);
      const factor = Math.exp(-delta * 0.0015);

      if (state.mode === '2d') {
        const halfHeight = config2DHalfHeight() / Math.max(0.05, view.zoom);
        const halfWidth = halfHeight * aspect;
        const worldX = view.panX + ndcX * halfWidth;
        const worldY = view.panY + ndcY * halfHeight;
        const newZoom = clampZoom(view.zoom * factor, 0.1, 40);
        const newHalfHeight = config2DHalfHeight() / newZoom;
        const newHalfWidth = newHalfHeight * aspect;
        view.zoom = newZoom;
        view.panX = worldX - ndcX * newHalfWidth;
        view.panY = worldY - ndcY * newHalfHeight;
      } else {
        const config = getCameraFraming('editor');
        const oldZoom = view.zoom;
        const newZoom = clampZoom(oldZoom * factor, 0.15, 20);
        const ratio = newZoom / oldZoom;
        const distance = config.distance / oldZoom;
        const halfHeight = distance * Math.tan(config.fovRadians / 2);
        const halfWidth = halfHeight * aspect;
        const shift = 1 - 1 / ratio;
        view.panX += shift * ndcX * halfWidth;
        view.panY += shift * ndcY * halfHeight;
        view.zoom = newZoom;
      }
    };

    const onDoubleClick = (event: MouseEvent): void => {
      event.preventDefault();
      startPointFlowRef.current(event.clientX, event.clientY);
    };

    const onPointerLeave = (): void => {
      hideTransientOverlays();
    };

    const onContextMenu = (event: MouseEvent): void => {
      event.preventDefault();
    };

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerCancel);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('dblclick', onDoubleClick);
    canvas.addEventListener('pointerleave', onPointerLeave);
    canvas.addEventListener('contextmenu', onContextMenu);
    return () => {
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerCancel);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('dblclick', onDoubleClick);
      canvas.removeEventListener('pointerleave', onPointerLeave);
      canvas.removeEventListener('contextmenu', onContextMenu);
    };
  }, []);

  useEffect(() => {
    const preview = previewCanvasRef.current;
    const previewFrame = preview?.parentElement;
    if (!preview || !previewFrame) return;
    let pointerId: number | null = null;
    let lastX = 0;
    let lastY = 0;
    const onPointerDown = (event: PointerEvent): void => {
      if (event.button !== 0 && event.button !== 2) return;
      event.preventDefault();
      pointerId = event.pointerId;
      lastX = event.clientX;
      lastY = event.clientY;
      preview.setPointerCapture(event.pointerId);
      previewFrame.classList.add('is-dragging');
    };
    const onPointerMove = (event: PointerEvent): void => {
      if (pointerId !== event.pointerId) return;
      const view = previewViewRef.current;
      view.yawOffset -= (event.clientX - lastX) * 0.008;
      view.elevationOffset = Math.max(
        -1.1,
        Math.min(1.1, view.elevationOffset + (event.clientY - lastY) * 0.006),
      );
      lastX = event.clientX;
      lastY = event.clientY;
    };
    const finish = (event: PointerEvent): void => {
      if (pointerId !== event.pointerId) return;
      pointerId = null;
      if (preview.hasPointerCapture(event.pointerId)) {
        preview.releasePointerCapture(event.pointerId);
      }
      previewFrame.classList.remove('is-dragging');
    };
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      const view = previewViewRef.current;
      view.zoom = Math.max(0.15, Math.min(20, view.zoom * Math.exp(-event.deltaY * 0.0015)));
    };
    preview.addEventListener('pointerdown', onPointerDown);
    preview.addEventListener('pointermove', onPointerMove);
    preview.addEventListener('pointerup', finish);
    preview.addEventListener('pointercancel', finish);
    preview.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      preview.removeEventListener('pointerdown', onPointerDown);
      preview.removeEventListener('pointermove', onPointerMove);
      preview.removeEventListener('pointerup', finish);
      preview.removeEventListener('pointercancel', finish);
      preview.removeEventListener('wheel', onWheel);
    };
  }, []);

  const activePlane = useMemo(
    () => getPlane(document, activePlaneId) ?? document.planes[0],
    [document, activePlaneId],
  );
  const nonPointObjects = activePlane
    ? activePlane.objects.filter((object) => !POINT_LIKE_TYPES.has(object.type))
    : [];
  const pointObjects = activePlane
    ? activePlane.objects.filter((object) => POINT_LIKE_TYPES.has(object.type))
    : [];
  const selectedPointCount = pointObjects.filter((object) =>
    selectedObjectIds.includes(object.id),
  ).length;
  const primarySelection = useMemo(() => {
    if (selectedObjectIds.length !== 1) return undefined;
    return findObjectEverywhere(document, selectedObjectIds[0]);
  }, [document, selectedObjectIds]);
  const primaryObject = primarySelection?.object;
  const timelineEvaluation = useMemo(
    () => evaluateTimeline(document, timelineTime),
    [document, timelineTime],
  );
  const primaryResolvedObject = useMemo(() => {
    if (!primaryObject) return undefined;
    return tryResolveObjectForTimeline(primaryObject, timelineEvaluation).object;
  }, [primaryObject, timelineEvaluation]);
  const firstSelectedStrokeStyle = useMemo(
    () => selectedStyleFor(document, selectedStrokes[0]),
    [document, selectedStrokes],
  );
  const selectedObjectsOnActivePlane = useMemo(() => {
    if (!activePlane) return [];
    return selectedObjectIds
      .map((id) => activePlane.objects.find((object) => object.id === id))
      .filter((object): object is EditorObject => Boolean(object));
  }, [activePlane, selectedObjectIds]);
  const selectedGroup = useMemo(
    () => (selectedGroupId ? activePlane?.groups.find((group) => group.id === selectedGroupId) : undefined),
    [activePlane, selectedGroupId],
  );
  const groupBaseStyle = useMemo(() => {
    if (!selectedGroup || !activePlane) return undefined;
    const object = activePlane.objects.find((candidate) =>
      selectedGroup.objectIds.includes(candidate.id),
    );
    return object?.style;
  }, [activePlane, selectedGroup]);
  const canCreateGroup =
    selectedObjectsOnActivePlane.length >= 2 &&
    selectedObjectsOnActivePlane.every(
      (object) => !activePlane || !groupForObject(activePlane, object.id),
    );
  const pointLikeSelectedObjects = selectedObjectsOnActivePlane.filter((object) =>
    POINT_LIKE_TYPES.has(object.type),
  );
  const canCreateChain =
    selectedObjectsOnActivePlane.length >= 2 &&
    pointLikeSelectedObjects.length === selectedObjectsOnActivePlane.length;
  const hingeSource =
    selectedObjectsOnActivePlane.length === 1 &&
    (selectedObjectsOnActivePlane[0].type === 'guide' ||
      selectedObjectsOnActivePlane[0].type === 'line')
      ? selectedObjectsOnActivePlane[0]
      : undefined;
  const planeLineSource = selectedObjectsOnActivePlane.find((object) =>
    PLANE_LINE_TYPES.has(object.type),
  );
  const planePointSource = selectedObjectsOnActivePlane.find((object) =>
    POINT_LIKE_TYPES.has(object.type),
  );
  const canCreatePlaneFromLinePoint =
    selectedObjectsOnActivePlane.length === 2 &&
    Boolean(planeLineSource) &&
    Boolean(planePointSource) &&
    planeLineSource?.id !== planePointSource?.id;
  const mirrorLineIndexes = selectedObjectsOnActivePlane
    .map((object, index) => (PLANE_LINE_TYPES.has(object.type) ? index : -1))
    .filter((index) => index >= 0);
  const mirrorAxisCandidate =
    mirrorLineIndexes.length === 1
      ? selectedObjectsOnActivePlane[mirrorLineIndexes[0]]
      : mirrorLineIndexes.length > 1 &&
          PLANE_LINE_TYPES.has(selectedObjectsOnActivePlane[0]?.type)
        ? selectedObjectsOnActivePlane[0]
        : undefined;
  const centralPointIndexes = selectedObjectsOnActivePlane
    .map((object, index) => (POINT_LIKE_TYPES.has(object.type) ? index : -1))
    .filter((index) => index >= 0);
  const centralCenterCandidate =
    centralPointIndexes.length === 1
      ? selectedObjectsOnActivePlane[centralPointIndexes[0]]
      : centralPointIndexes.length > 1 &&
          POINT_LIKE_TYPES.has(selectedObjectsOnActivePlane[0]?.type)
        ? selectedObjectsOnActivePlane[0]
        : undefined;
  const canMirrorSelection =
    selectedObjectsOnActivePlane.length >= 2 && mirrorLineIndexes.length > 0;
  const canCentralSelection =
    selectedObjectsOnActivePlane.length >= 2 && centralPointIndexes.length > 0;
  const canRotateSelection =
    selectedObjectsOnActivePlane.length >= 2 && centralPointIndexes.length > 0;

  const selectPlane = (planeId: string): void => {
    setActivePlaneId(planeId);
    clearSelection();
  };

  const handleAddPlane = (): void => {
    if (!activePlane) return;
    const frame = getPlaneFrame(activePlane);
    const name = uniquePlaneName(document, 'plane');
    const origin: [number, number, number] = [
      activePlane.origin[0] + frame.nx * 1.25,
      activePlane.origin[1] + frame.ny * 1.25,
      activePlane.origin[2] + frame.nz * 1.25,
    ];
    const script = `plane add name=${commandQuoteValue(name)} x=${commandNumber(
      origin[0],
    )} y=${commandNumber(origin[1])} z=${commandNumber(origin[2])} yaw=${commandNumber(
      activePlane.yawDeg,
    )} tilt=${commandNumber(activePlane.tiltDeg)} roll=${commandNumber(activePlane.rollDeg)}`;
    const outcome = runUiCommand(script, { summary: '新建平行平面' });
    if (outcome.error) return;
    setActivePlaneId(outcome.activePlaneId);
    clearSelection();
  };

  const handleAddObject = (type: ObjectType): void => {
    if (!activePlane) return;
    const name = uniqueObjectName(document, type, activePlane.id);
    const outcome = runUiCommand(`add ${type} name=${commandQuoteValue(name)}`, {
      summary: `调色板：添加 ${getObjectSchema(type).label}`,
    });
    if (outcome.error) return;
    const created = getPlane(outcome.document, activePlane.id)?.objects.find(
      (object) => object.name === name,
    );
    if (!created) return;
    setSelectedObjectIds([created.id]);
    setSelectedStrokes([]);
    setSelectedGroupId(null);
  };

  const handleObjectRowClick = (
    objectId: string,
    event: ReactMouseEvent<HTMLButtonElement>,
  ): void => {
    setSelectedStrokes([]);
    setSelectedGroupId(null);
    if (event.shiftKey || event.ctrlKey || event.metaKey) {
      setSelectedObjectIds((previous) =>
        previous.includes(objectId)
          ? previous.filter((id) => id !== objectId)
          : [...previous, objectId],
      );
    } else {
      setSelectedObjectIds([objectId]);
    }
  };

  const handleDeletePrimary = (): void => {
    if (!primarySelection) return;
    const { object } = primarySelection;
    const outcome = runUiCommand(`del ${commandQuoteToken(object.name)}`, {
      summary: '删除对象',
    });
    if (outcome.error) return;
    setSelectedObjectIds([]);
    setSelectedStrokes((previous) =>
      previous.filter((stroke) => stroke.objectId !== object.id),
    );
    setSelectedGroupId(null);
  };

  const handleObjectStyle = (patch: Partial<StrokeStyle>): void => {
    if (!primarySelection) return;
    const { plane, object } = primarySelection;
    const nextStyle: StrokeStyle = { ...object.style, ...patch };
    runUiCommand(formatStyleCommand(object.name, nextStyle), {
      summary: '修改对象样式',
      mergeKey: `style:${plane.id}:${object.id}`,
    });
  };

  const handleParamChange = (key: string, value: number | string): void => {
    if (!primarySelection) return;
    const { plane, object } = primarySelection;
    runUiCommand(
      `set ${commandQuoteToken(object.name)} ${formatParamAssignment(key, value)}`,
      {
        summary: '修改对象参数',
        mergeKey: `param:${plane.id}:${object.id}:${key}`,
      },
    );
  };

  const handleSegmentStyle = (patch: Partial<StrokeStyle>): void => {
    if (selectedStrokes.length === 0) return;
    const commands: string[] = [];
    const keys: string[] = [];
    for (const stroke of selectedStrokes) {
      const object = getPlane(document, stroke.planeId)?.objects.find(
        (candidate) => candidate.id === stroke.objectId,
      );
      if (!object) continue;
      const nextOverride: Partial<StrokeStyle> = {
        ...(object.strokeStyles[String(stroke.strokeId)] ?? {}),
        ...patch,
      };
      commands.push(formatSegmentStyleCommand(object.name, stroke.strokeId, nextOverride));
      keys.push(`${stroke.planeId}:${stroke.objectId}:${stroke.strokeId}`);
    }
    if (commands.length === 0) return;
    runUiCommand(commands.join('\n'), {
      summary: '修改线段样式',
      mergeKey: `segstyle:${keys.sort().join('|')}`,
    });
  };

  const handleClearSegmentStyle = (): void => {
    if (selectedStrokes.length === 0) return;
    const commands: string[] = [];
    const keys: string[] = [];
    for (const stroke of selectedStrokes) {
      const object = getPlane(document, stroke.planeId)?.objects.find(
        (candidate) => candidate.id === stroke.objectId,
      );
      if (!object) continue;
      commands.push(`clearseg ${commandQuoteToken(object.name)} ${stroke.strokeId}`);
      keys.push(`${stroke.planeId}:${stroke.objectId}:${stroke.strokeId}`);
    }
    if (commands.length === 0) return;
    runUiCommand(commands.join('\n'), {
      summary: '清除线段样式',
      mergeKey: `segstyle:${keys.sort().join('|')}`,
    });
  };

  const handlePlaneNameChange = (value: string): void => {
    if (!activePlane || !value.trim()) return;
    if (document.planes.some((plane) => plane.id !== activePlane.id && plane.name === value)) {
      return;
    }
    const nextPlane = { ...activePlane, name: value };
    runUiCommand(formatPlaneSetCommand(nextPlane), {
      summary: '重命名平面',
      mergeKey: `plane:${activePlane.id}`,
    });
  };

  const handlePlaneNumberChange = (
    key: 'x' | 'y' | 'z' | 'yawDeg' | 'tiltDeg' | 'rollDeg',
    value: number,
  ): void => {
    if (!activePlane || !Number.isFinite(value)) return;
    const nextPlane = {
      ...activePlane,
      origin: [...activePlane.origin] as [number, number, number],
    };
    if (key === 'x' || key === 'y' || key === 'z') {
      const axis = key === 'x' ? 0 : key === 'y' ? 1 : 2;
      nextPlane.origin[axis] = value;
    } else {
      nextPlane[key] = value;
    }
    runUiCommand(formatPlaneSetCommand(nextPlane), {
      summary: '修改平面变换',
      mergeKey: `plane:${activePlane.id}`,
    });
  };

  const applyStrokeSelection = (
    hit: SelectedStroke,
    additiveStroke: boolean,
    additiveObject: boolean,
  ): void => {
    let nextStrokes = selectedStrokes;
    let nextObjectIds = selectedObjectIds;
    if (additiveObject) {
      const exists = selectedObjectIds.includes(hit.objectId);
      if (exists) {
        nextObjectIds = selectedObjectIds.filter((id) => id !== hit.objectId);
        nextStrokes = selectedStrokes.filter((stroke) => stroke.objectId !== hit.objectId);
      } else {
        nextObjectIds = [...selectedObjectIds, hit.objectId];
        nextStrokes = selectedStrokes.some(
          (stroke) => selectionKey(stroke) === selectionKey(hit),
        )
          ? selectedStrokes
          : [...selectedStrokes, hit];
      }
    } else if (additiveStroke) {
      const exists = selectedStrokes.some(
        (stroke) => selectionKey(stroke) === selectionKey(hit),
      );
      nextStrokes = exists
        ? selectedStrokes.filter((stroke) => selectionKey(stroke) !== selectionKey(hit))
        : [...selectedStrokes, hit];
      nextObjectIds = [...new Set(nextStrokes.map((stroke) => stroke.objectId))];
    } else {
      nextStrokes = [hit];
      nextObjectIds = [hit.objectId];
    }
    setSelectedStrokes(nextStrokes);
    setSelectedObjectIds(nextObjectIds);
    setSelectedGroupId(null);
    if (activePlaneId !== hit.planeId) setActivePlaneId(hit.planeId);
  };

  const handleCreateGroup = (): void => {
    if (!activePlane || !canCreateGroup) return;
    const groupName = uniqueGroupName(document, activePlane.id);
    const memberNames = selectedObjectsOnActivePlane.map((object) => object.name);
    const script = `group add ${memberNames
      .map(commandQuoteToken)
      .join(' ')} name=${commandQuoteValue(groupName)}`;
    const outcome = runUiCommand(script, { summary: '成组' });
    if (outcome.error) return;
    const createdGroup = getPlane(outcome.document, activePlane.id)?.groups.find(
      (group) => group.name === groupName,
    );
    setSelectedStrokes([]);
    if (createdGroup) {
      setSelectedGroupId(createdGroup.id);
      setSelectedObjectIds(createdGroup.objectIds);
    }
  };

  const handleSelectGroup = (groupId: string): void => {
    if (!activePlane) return;
    const group = activePlane.groups.find((candidate) => candidate.id === groupId);
    if (!group) return;
    setSelectedGroupId(group.id);
    setSelectedObjectIds(group.objectIds);
    setSelectedStrokes([]);
  };

  const handleUngroup = (): void => {
    if (!activePlane || !selectedGroup) return;
    const outcome = runUiCommand(
      `group ungroup ${commandQuoteToken(selectedGroup.name)}`,
      { summary: '解组' },
    );
    if (outcome.error) return;
    setSelectedGroupId(null);
  };

  const handleDeleteGroup = (): void => {
    if (!activePlane || !selectedGroup) return;
    const groupName = selectedGroup.name;
    const outcome = runUiCommand(`group delete ${commandQuoteToken(groupName)}`, {
      summary: '删除组及成员',
    });
    if (outcome.error) return;
    setSelectedGroupId(null);
    setSelectedStrokes([]);
    setSelectedObjectIds([]);
  };

  const handleGroupNumberChange = (
    key: 'pivotX' | 'pivotY' | 'offsetX' | 'offsetY' | 'rotationDeg' | 'scale',
    value: number,
  ): void => {
    if (!activePlane || !selectedGroup || !Number.isFinite(value)) return;
    const nextGroup = { ...selectedGroup, [key]: value };
    runUiCommand(formatGroupSetCommand(nextGroup), {
      summary: '修改组变换',
      mergeKey: `group-values:${selectedGroup.id}`,
    });
  };

  const handleGroupNameChange = (value: string): void => {
    if (!activePlane || !selectedGroup) return;
    if (!value.trim()) return;
    runUiCommand(
      `group set ${commandQuoteToken(selectedGroup.name)} name=${commandQuoteValue(
        value,
      )}`,
      { summary: '重命名组' },
    );
  };

  const handleGroupStyle = (patch: Partial<StrokeStyle>): void => {
    if (!activePlane || !selectedGroup) return;
    const commands: string[] = [];
    for (const objectId of selectedGroup.objectIds) {
      const object = activePlane.objects.find((candidate) => candidate.id === objectId);
      if (!object) continue;
      commands.push(formatStyleCommand(object.name, { ...object.style, ...patch }));
    }
    if (commands.length === 0) return;
    runUiCommand(commands.join('\n'), {
      summary: '修改组样式',
      mergeKey: `group-style:${selectedGroup.id}`,
    });
  };

  const handleSelectedObjectsStyle = (patch: Partial<StrokeStyle>): void => {
    if (!activePlane || selectedObjectsOnActivePlane.length === 0) return;
    const commands = selectedObjectsOnActivePlane.map((object) =>
      formatStyleCommand(object.name, { ...object.style, ...patch }),
    );
    runUiCommand(commands.join('\n'), {
      summary: '修改所选对象样式',
      mergeKey: `selected-style:${selectedObjectsOnActivePlane
        .map((object) => object.id)
        .sort()
        .join(',')}`,
    });
  };

  const handleCreateChain = (): void => {
    if (!activePlane || !canCreateChain) return;
    const name = uniqueObjectName(document, 'chain', activePlane.id);
    const step = Math.max(1, Math.min(16, Math.round(chainStep)));
    const script = `chain ${pointLikeSelectedObjects
      .map((object) => commandQuoteToken(object.name))
      .join(' ')} mode=${chainMode} step=${step} name=${commandQuoteValue(name)}`;
    const outcome = runUiCommand(script, { summary: '由所选点连图' });
    if (outcome.error) return;
    const created = getPlane(outcome.document, activePlane.id)?.objects.find(
      (object) => object.name === name,
    );
    if (created) {
      setSelectedObjectIds([created.id]);
      setSelectedStrokes([]);
    }
    setSelectedGroupId(null);
  };

  const handlePlaneFromHinge = (): void => {
    if (!activePlane || !hingeSource) return;
    const script = `plane hinge ${commandQuoteToken(hingeSource.name)} angle=${commandNumber(
      hingeAngle,
    )}`;
    const outcome = runUiCommand(script, { summary: '由辅助线建平面' });
    if (outcome.error) return;
    setActivePlaneId(outcome.activePlaneId);
    clearSelection();
  };

  const handlePlaneFromLinePoint = (): void => {
    if (!activePlane || !planeLineSource || !planePointSource) return;
    const script = `plane from ${commandQuoteToken(
      planeLineSource.name,
    )} ${commandQuoteToken(planePointSource.name)} ${commandNumber(hingeAngle)}`;
    const outcome = runUiCommand(script, { summary: '由交线与点建平面' });
    if (outcome.error) return;
    setActivePlaneId(outcome.activePlaneId);
    clearSelection();
  };

  const undoDocument = (): void => {
    if (history.past.length === 0) return;
    setHistory((previous) => {
      if (previous.past.length === 0) return previous;
      const restored = previous.past[previous.past.length - 1];
      return {
        past: previous.past.slice(0, -1),
        present: restored,
        future: [previous.present, ...previous.future],
      };
    });
    setDirty(true);
    clearSelection();
  };

  const redoDocument = (): void => {
    if (history.future.length === 0) return;
    setHistory((previous) => {
      if (previous.future.length === 0) return previous;
      const restored = previous.future[0];
      return {
        past: [...previous.past, previous.present],
        present: restored,
        future: previous.future.slice(1),
      };
    });
    setDirty(true);
    clearSelection();
  };

  const handleSaveProject = async (forceDialog = false): Promise<void> => {
    if (!window.svg3der) {
      appendConsole(['保存失败：当前环境没有桌面桥接。']);
      return;
    }
    try {
      const payload = serializeProject(document, activePlaneId, mode, viewRef.current);
      const saved = await window.svg3der.saveProject(
        payload,
        forceDialog ? undefined : projectPath ?? undefined,
      );
      if (!saved) return;
      setProjectPath(saved.path);
      setDirty(false);
      appendConsole([`工程已保存：${saved.path}`]);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      appendConsole([`保存失败：${message}`]);
    }
  };

  const handleOpenProject = async (): Promise<void> => {
    if (!window.svg3der) {
      appendConsole(['打开失败：当前环境没有桌面桥接。']);
      return;
    }
    try {
      const result = await window.svg3der.openProject();
      if (!result) return;
      const project = parseProject(result.data);
      const syncedDocument = syncPlaneIntersections(project.document);
      setHistory({ past: [], present: syncedDocument, future: [] });
      setActivePlaneId(project.activePlaneId);
      setMode(project.mode);
      setActiveTool('select');
      viewRef.current = project.view
        ? { ...project.view }
        : createDefaultCameraView();
      viewResetKeyRef.current =
        project.mode === '2d' ? `${project.mode}:${project.activePlaneId}` : project.mode;
      setSelectedStrokes([]);
      setSelectedObjectIds([]);
      setSelectedGroupId(null);
      setProjectPath(result.path);
      setDirty(false);
      lastRepeatRef.current = null;
      setCommandLog([]);
      setConsoleTab('script');
      setTimelineOpen(false);
      timelinePlayingRef.current = false;
      setTimelinePlaying(false);
      timelineTimeRef.current = 0;
      setTimelineTime(0);
      timelineUiAtRef.current = 0;
      appendConsole([`已打开工程：${result.path}`]);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      appendConsole([`打开失败：${message}`]);
    }
  };

  viewportClickRef.current = (
    clientX: number,
    clientY: number,
    shiftKey: boolean,
    ctrlKey: boolean,
  ): boolean => {
    const canvas = canvasRef.current;
    if (!canvas || !activePlane) return false;
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const additiveStroke = shiftKey;
    const additiveObject = ctrlKey;
    const additive = additiveStroke || additiveObject;
    const planeData = evaluationRef.current?.planeData.get(activePlaneId);

    // Double-click point flow: the next click finishes a segment from the
    // anchor to the nearest point/intersection (or free plane position).
    const flow = pointFlowRef.current;
    if (flow) {
      if (flow.planeId !== activePlaneId) {
        clearPointFlow();
        return false;
      }
      const context = findPointerContextRef.current(
        x,
        y,
        rect.width,
        rect.height,
        12,
      );
      const target = context ? context.point ?? context.intersection ?? context.free : null;
      if (!target) return false;
      const length = Math.hypot(target.localX - flow.x, target.localY - flow.y);
      if (length < 1e-4) return false;
      if (!getPlane(document, activePlaneId)?.objects.some((object) => object.id === flow.objectId)) {
        clearPointFlow();
        return false;
      }
      let next = document;
      let targetObjectId: string;
      const newObjectIds: string[] = [];
      if (target.kind === 'point' && target.objectId) {
        targetObjectId = target.objectId;
      } else if (target.kind === 'intersection' && target.aId && target.bId) {
        const pointName = uniqueObjectName(next, 'intersection', activePlaneId);
        next = addIntersectionPointObject(
          next,
          activePlaneId,
          target.aId,
          target.bId,
          target.localX,
          target.localY,
          pointName,
        );
        const createdTarget = getPlane(next, activePlaneId)?.objects.find(
          (object) => object.name === pointName,
        );
        if (!createdTarget) return false;
        targetObjectId = createdTarget.id;
        newObjectIds.push(createdTarget.id);
      } else {
        const pointName = uniqueObjectName(next, 'point', activePlaneId);
        next = addPrimitiveObject(next, activePlaneId, 'point', pointName);
        const createdTarget = getPlane(next, activePlaneId)?.objects.find(
          (object) => object.name === pointName,
        );
        if (!createdTarget) return false;
        next = updateObjectParam(next, activePlaneId, createdTarget.id, 'x', target.localX);
        next = updateObjectParam(next, activePlaneId, createdTarget.id, 'y', target.localY);
        targetObjectId = createdTarget.id;
        newObjectIds.push(createdTarget.id);
      }
      const segmentName = uniqueObjectName(next, 'segment', activePlaneId);
      next = addConstructedObject(
        next,
        activePlaneId,
        'geoSegment',
        segmentName,
        { kind: 'twoPoints', a: flow.objectId, b: targetObjectId },
      );
      const created = getPlane(next, activePlaneId)?.objects.find(
        (object) => object.name === segmentName,
      );
      if (!created) return false;
      newObjectIds.push(created.id);
      setDocument(next);
      const logCommands = serializeObjectsForLog(next, activePlaneId, newObjectIds);
      if (logCommands) {
        recordCommandEntry(logCommands, {
          planeId: activePlaneId,
          summary: '双击点连线',
        });
      }
      applyStrokeSelection(
        { planeId: activePlaneId, objectId: created.id, strokeId: 0 },
        false,
        false,
      );
      clearPointFlow();
      return true;
    }

    if (activeTool === 'point' && mode === '2d') {
      const config = getCameraFraming('editor');
      const view = viewRef.current;
      const aspect = rect.width / Math.max(1, rect.height);
      const ndcX = (x / Math.max(1, rect.width)) * 2 - 1;
      const ndcY = 1 - (y / Math.max(1, rect.height)) * 2;
      const halfHeight = config.halfHeight2D / Math.max(0.05, view.zoom);
      const halfWidth = halfHeight * aspect;
      let localX = view.panX + ndcX * halfWidth;
      let localY = view.panY + ndcY * halfHeight;
      const snapped = pickClosestSegmentPoint(
        pickRef.current,
        viewProjRef.current,
        x,
        y,
        rect.width,
        rect.height,
        12,
      );
      if (snapped) {
        const frame = getPlaneFrame(activePlane);
        const dx = snapped.x - frame.ox;
        const dy = snapped.y - frame.oy;
        const dz = snapped.z - frame.oz;
        localX = dx * frame.rx + dy * frame.ry + dz * frame.rz;
        localY = dx * frame.ux + dy * frame.uy + dz * frame.uz;
      }
      if (snapped && planeData) {
        const sourceObject = activePlane.objects.find(
          (object) => object.id === snapped.objectId,
        );
        const canonicalStrokes = planeData.strokesByObject.get(snapped.objectId) ?? [];
        let sourceStroke = canonicalStrokes[0];
        let chosenFraction = sourceStroke
          ? nearestStrokeFraction(sourceStroke, localX, localY)
          : null;
        for (const stroke of canonicalStrokes.slice(1)) {
          const candidate = nearestStrokeFraction(stroke, localX, localY);
          if (candidate && (!chosenFraction || candidate.distance < chosenFraction.distance)) {
            sourceStroke = stroke;
            chosenFraction = candidate;
          }
        }
        if (sourceObject && sourceStroke && chosenFraction && CURVE_LIKE_TYPES.has(sourceObject.type)) {
          {
            const name = uniqueObjectName(document, 'curvePoint', activePlaneId);
            let next = addCurvePointObject(
              document,
              activePlaneId,
              sourceObject.id,
              sourceStroke.id,
              chosenFraction.t,
              name,
            );
            const created = getPlane(next, activePlaneId)?.objects.find(
              (object) => object.name === name,
            );
            if (created) {
              next = updateObjectParam(
                next,
                activePlaneId,
                created.id,
                'strokeId',
                sourceStroke.id,
              );
              setDocument(next);
              const logCommands = serializeObjectsForLog(next, activePlaneId, [created.id]);
              if (logCommands) {
                recordCommandEntry(logCommands, {
                  planeId: activePlaneId,
                  summary: '取点工具：线上点',
                });
              }
              applyStrokeSelection(
                { planeId: activePlaneId, objectId: created.id, strokeId: 0 },
                additiveStroke,
                additiveObject,
              );
              return true;
            }
          }
        }
      }
      const name = uniqueObjectName(document, 'point', activePlaneId);
      let next = addPrimitiveObject(document, activePlaneId, 'point', name);
      const created = getPlane(next, activePlaneId)?.objects.find(
        (object) => object.name === name,
      );
      if (!created) return false;
      next = updateObjectParam(next, activePlaneId, created.id, 'x', localX);
      next = updateObjectParam(next, activePlaneId, created.id, 'y', localY);
      setDocument(next);
      const logCommands = serializeObjectsForLog(next, activePlaneId, [created.id]);
      if (logCommands) {
        recordCommandEntry(logCommands, {
          planeId: activePlaneId,
          summary: '取点工具：自由点',
        });
      }
      applyStrokeSelection(
        { planeId: activePlaneId, objectId: created.id, strokeId: 0 },
        additiveStroke,
        additiveObject,
      );
      return true;
    }

    // Clicking an existing point/intersection marker selects that point object.
    if (planeData) {
      const frame = getPlaneFrame(activePlane);
      let bestObject: EditorObject | null = null;
      let bestDistance = 9;
      for (const object of activePlane.objects) {
        if (!POINT_LIKE_TYPES.has(object.type)) continue;
        const coordinate = planeData.pointCoordsByObject.get(object.id);
        if (!coordinate) continue;
        const world = localPointToWorld(frame, coordinate);
        const projected = projectPoint(
          viewProjRef.current,
          world[0],
          world[1],
          world[2],
          rect.width,
          rect.height,
        );
        if (!projected) continue;
        const distance = Math.hypot(projected[0] - x, projected[1] - y);
        if (distance < bestDistance) {
          bestDistance = distance;
          bestObject = object;
        }
      }
      if (bestObject) {
        applyStrokeSelection(
          { planeId: activePlaneId, objectId: bestObject.id, strokeId: 0 },
          additiveStroke,
          additiveObject,
        );
        return true;
      }
    }

    // Direct intersection picking: clicking where two curves cross creates or
    // selects an intersection point without a separate "find intersections"
    // button.
    if (planeData) {
      const candidates = pickNearbyObjects(
        pickRef.current,
        viewProjRef.current,
        x,
        y,
        rect.width,
        rect.height,
        11,
        8,
      )
        .filter((candidate) => candidate.planeId === activePlaneId)
        .map((candidate) =>
          activePlane.objects.find((object) => object.id === candidate.objectId),
        )
        .filter(
          (object): object is EditorObject =>
            object !== undefined && CURVE_LIKE_TYPES.has(object.type),
        );
      if (candidates.length >= 2) {
        const frame = getPlaneFrame(activePlane);
        let best:
          | { a: EditorObject; b: EditorObject; point: [number, number] }
          | null = null;
        let bestDistance = 9;
        for (let i = 0; i < candidates.length; i++) {
          for (let j = i + 1; j < candidates.length; j++) {
            const a = candidates[i];
            const b = candidates[j];
            const strokesA = planeData.strokesByObject.get(a.id) ?? [];
            const strokesB = planeData.strokesByObject.get(b.id) ?? [];
            const analyticA = planeData.analyticByObject.get(a.id);
            const analyticB = planeData.analyticByObject.get(b.id);
            if ((strokesA.length === 0 && !analyticA) || (strokesB.length === 0 && !analyticB)) {
              continue;
            }
            const points = intersectCurveObjects(analyticA, analyticB, strokesA, strokesB);
            for (const point of points) {
              const world = localPointToWorld(frame, point);
              const projected = projectPoint(
                viewProjRef.current,
                world[0],
                world[1],
                world[2],
                rect.width,
                rect.height,
              );
              if (!projected) continue;
              const distance = Math.hypot(projected[0] - x, projected[1] - y);
              if (distance < bestDistance) {
                bestDistance = distance;
                best = { a, b, point };
              }
            }
          }
        }
        if (best) {
          const name = uniqueObjectName(document, 'intersection', activePlaneId);
          let next = addIntersectionPointObject(
            document,
            activePlaneId,
            best.a.id,
            best.b.id,
            best.point[0],
            best.point[1],
            name,
          );
          const created = getPlane(next, activePlaneId)?.objects.find(
            (object) => object.name === name,
          );
          if (created) {
            next = updateObjectParam(next, activePlaneId, created.id, 'a', best.a.id);
            next = updateObjectParam(next, activePlaneId, created.id, 'b', best.b.id);
            setDocument(next);
            const logCommands = serializeObjectsForLog(next, activePlaneId, [created.id]);
            if (logCommands) {
              recordCommandEntry(logCommands, {
                planeId: activePlaneId,
                summary: '点击交点创建交点',
              });
            }
            applyStrokeSelection(
              { planeId: activePlaneId, objectId: created.id, strokeId: 0 },
              additiveStroke,
              additiveObject,
            );
            return true;
          }
        }
      }
    }

    const hit = pickStroke(
      pickRef.current,
      viewProjRef.current,
      x,
      y,
      rect.width,
      rect.height,
      8,
    );
    if (hit) {
      applyStrokeSelection(
        { planeId: hit.planeId, objectId: hit.objectId, strokeId: hit.strokeId },
        additiveStroke,
        additiveObject,
      );
      return true;
    }
    if (!additive) {
      setSelectedStrokes([]);
      setSelectedObjectIds([]);
      setSelectedGroupId(null);
    }
    return false;
  };

  const selectOutcomeObjects = (outcome: CommandOutcome): void => {
    const entries =
      outcome.createdObjects && outcome.createdObjects.length > 0
        ? outcome.createdObjects
        : outcome.createdObject
          ? [outcome.createdObject]
          : [];
    const ids = entries
      .filter((entry) => entry.planeId === outcome.activePlaneId)
      .map((entry) => entry.objectId)
      .filter((id) => Boolean(findObjectEverywhere(outcome.document, id)));
    if (ids.length > 0) {
      setSelectedObjectIds(ids);
      setSelectedStrokes([]);
      setSelectedGroupId(null);
      return;
    }
    if (outcome.activePlaneId !== activePlaneId) clearSelection();
  };

  const copySelectionToClipboard = (): void => {
    const collected = collectCopyBundle(document, activePlaneId, selectedObjectIds);
    if (collected.error || !collected.bundle) {
      appendConsole([collected.error ?? '没有可复制的对象。']);
      return;
    }
    objectClipboardRef.current = collected.bundle;
    const sourceScript = serializeBundleWithSourceNames(collected.bundle).commands;
    if (!sourceScript) {
      appendConsole(['没有可复制的对象。']);
      return;
    }
    void writeSystemClipboard(sourceScript);
    appendConsole([`已复制 ${collected.bundle.objects.length} 个对象。`]);
    recordCommandEntry(sourceScript, {
      planeId: activePlaneId,
      summary: `复制选区（${collected.bundle.objects.length} 个对象）`,
    });
  };

  const copyPlaneContentToClipboard = (): void => {
    const collected = collectCopyBundle(document, activePlaneId, [], { wholePlane: true });
    if (collected.error || !collected.bundle) {
      appendConsole([collected.error ?? '当前平面没有可复制的内容。']);
      return;
    }
    planeClipboardRef.current = collected.bundle;
    const sourceScript = serializeBundleWithSourceNames(collected.bundle).commands;
    if (!sourceScript) {
      appendConsole(['当前平面没有可复制的内容。']);
      return;
    }
    void writeSystemClipboard(sourceScript);
    appendConsole([`已复制整面内容（${collected.bundle.objects.length} 个对象）。`]);
    recordCommandEntry(sourceScript, {
      planeId: activePlaneId,
      summary: `复制整面内容（${collected.bundle.objects.length} 个对象）`,
    });
  };

  const pasteObjectsIntoActivePlane = (): void => {
    const bundle = objectClipboardRef.current;
    if (!bundle) {
      appendConsole(['剪贴板中没有复制的对象。']);
      return;
    }
    let serialized;
    try {
      serialized = serializeCopyBundle(bundle, {
        targetObjectNames: targetObjectNames(document, activePlaneId),
        targetGroupNames: targetGroupNames(document, activePlaneId),
      });
    } catch (error) {
      appendConsole([
        `粘贴失败：${error instanceof Error ? error.message : String(error)}`,
      ]);
      return;
    }
    if (!serialized.commands) {
      appendConsole(['剪贴板中没有可粘贴的对象。']);
      return;
    }
    const outcome = runUiCommand(serialized.commands, { summary: '粘贴对象' });
    if (outcome.error) return;
    selectOutcomeObjects(outcome);
  };

  const pastePlaneContentIntoActivePlane = (): void => {
    const bundle = planeClipboardRef.current;
    if (!bundle) {
      appendConsole(['剪贴板中没有复制的整面内容。']);
      return;
    }
    let serialized;
    try {
      serialized = serializeCopyBundle(bundle, {
        targetObjectNames: targetObjectNames(document, activePlaneId),
        targetGroupNames: targetGroupNames(document, activePlaneId),
      });
    } catch (error) {
      appendConsole([
        `粘贴失败：${error instanceof Error ? error.message : String(error)}`,
      ]);
      return;
    }
    if (!serialized.commands) {
      appendConsole(['剪贴板中没有可粘贴的整面内容。']);
      return;
    }
    const outcome = runUiCommand(serialized.commands, { summary: '粘贴整面内容' });
    if (outcome.error) return;
    selectOutcomeObjects(outcome);
  };

  const copyPlaneAsNew = (): void => {
    let script: string;
    let newPlaneName: string;
    try {
      const built = buildNewPlaneCopyScript(document, activePlaneId);
      script = built.commands;
      newPlaneName = built.newPlaneName;
    } catch (error) {
      appendConsole([
        `复制整面失败：${error instanceof Error ? error.message : String(error)}`,
      ]);
      return;
    }
    const outcome = runUiCommand(script, { summary: '整面复制为新平面' });
    if (outcome.error) return;
    setActivePlaneId(outcome.activePlaneId);
    clearSelection();
    appendConsole([`已复制为新平面 ${newPlaneName}。`]);
  };

  const runClipboardCommand = (name: string): boolean => {
    if (name === 'copy') {
      copySelectionToClipboard();
      return true;
    }
    if (name === 'copyall') {
      copyPlaneContentToClipboard();
      return true;
    }
    if (name === 'paste') {
      pasteObjectsIntoActivePlane();
      return true;
    }
    if (name === 'pasteall') {
      pastePlaneContentIntoActivePlane();
      return true;
    }
    if (name === 'copyplane' || name === 'newplanecopy') {
      copyPlaneAsNew();
      return true;
    }
    return false;
  };

  const copyReplayScriptForPlane = (): void => {
    const collected = collectCopyBundle(document, activePlaneId, [], { wholePlane: true });
    if (collected.error || !collected.bundle) {
      appendConsole([collected.error ?? '当前平面没有可复制的对象。']);
      return;
    }
    const serialized = serializeBundleWithSourceNames(collected.bundle);
    if (!serialized.commands) {
      appendConsole(['当前平面没有可复制的对象。']);
      return;
    }
    void writeSystemClipboard(serialized.commands);
    appendConsole([
      `已复制本面回放命令（${serialized.objectCount} 个对象、${serialized.groupCount} 个组）。`,
    ]);
  };

  const copyReplayScriptForSelection = (): void => {
    const collected = collectCopyBundle(document, activePlaneId, selectedObjectIds);
    if (collected.error || !collected.bundle) {
      appendConsole([collected.error ?? '没有选中的对象。']);
      return;
    }
    const serialized = serializeBundleWithSourceNames(collected.bundle);
    if (!serialized.commands) {
      appendConsole(['没有选中的对象。']);
      return;
    }
    void writeSystemClipboard(serialized.commands);
    appendConsole([
      `已复制选中对象回放命令（${serialized.objectCount} 个对象、${serialized.groupCount} 个组）。`,
    ]);
  };

  const copyHistoryForActivePlane = (): void => {
    const entries = commandLog.filter((entry) => entry.planeId === activePlaneId);
    if (entries.length === 0) {
      appendConsole(['当前平面还没有成功的命令记录。']);
      return;
    }
    const text = entries.map((entry) => entry.commands).join('\n');
    void writeSystemClipboard(text);
    appendConsole([`已复制当前平面的 ${entries.length} 条命令记录。`]);
  };

  const copyCommandText = (text: string): void => {
    void writeSystemClipboard(text);
    appendConsole(['已复制命令文本。']);
  };

  const presentChoiceOutcome = (
    source: string,
    choices: CommandChoice[],
  ): void => {
    quickCommandOpenRef.current = true;
    setQuickCommandOpen(true);
    setQuickCommandText(source);
    quickCommandTextRef.current = source;
    setQuickCommandError(null);
    setQuickCommandChoices({ source, choices });
  };

  const presentCommandError = (source: string, message: string): void => {
    quickCommandOpenRef.current = true;
    setQuickCommandOpen(true);
    setQuickCommandText(source);
    quickCommandTextRef.current = source;
    setQuickCommandChoices(null);
    setQuickCommandError(message);
  };

  const rememberRepeat = (source: string, choice?: string): void => {
    const trimmed = source.trim();
    if (!trimmed || /^help\b/i.test(trimmed)) return;
    lastRepeatRef.current = { source: trimmed, choice };
  };

  const runSelectionCommand = (source: string): void => {
    const startPlaneId = activePlaneId;
    const startSelectionIds = selectedObjectIds;
    const outcome = executeProgram(source, document, activePlaneId, {
      selection: selectedObjectIds,
      timelineTime: timelineTimeRef.current,
    });
    if (outcome.document !== document) setDocument(outcome.document);
    setActivePlaneId(outcome.activePlaneId);
    appendConsole(outcome.messages);
    if (outcome.choices && outcome.choices.length > 0) {
      presentChoiceOutcome(source, outcome.choices);
      return;
    }
    if (outcome.error) {
      appendConsole([`错误：${outcome.error}`]);
      presentCommandError(source, outcome.error);
      return;
    }
    selectOutcomeObjects(outcome);
    rememberRepeat(source, outcome.repeatChoice);
    if (!/^\s*help\b/i.test(source)) {
      recordCommandEntry(
        buildLoggedCommand(source, {
          choice: outcome.repeatChoice,
          selectionIds: startSelectionIds,
          planeId: startPlaneId,
        }),
        {
          planeId: outcome.activePlaneId,
          planeName: getPlane(outcome.document, outcome.activePlaneId)?.name,
          summary: '对称 / 旋转按钮',
        },
      );
    }
  };

  const handleRunCommands = (): void => {
    const startPlaneId = activePlaneId;
    const startSelectionIds = selectedObjectIds;
    const preflightLines = commandSource
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#'));
    if (
      preflightLines.length === 1 &&
      runClipboardCommand(preflightLines[0].toLowerCase())
    ) {
      return;
    }
    const outcome = executeProgram(commandSource, document, activePlaneId, {
      selection: selectedObjectIds,
      timelineTime: timelineTimeRef.current,
    });
    if (outcome.document !== document) setDocument(outcome.document);
    setActivePlaneId(outcome.activePlaneId);
    appendConsole(outcome.messages);
    if (outcome.error) {
      appendConsole([`错误：${outcome.error}`]);
    } else if (outcome.messages.length === 0) {
      appendConsole(['脚本中没有可执行的命令。']);
    }

    selectOutcomeObjects(outcome);
    const executableLines = commandSource
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#'));
    if (
      !outcome.error &&
      !(outcome.choices && outcome.choices.length > 0) &&
      executableLines.length === 1
    ) {
      rememberRepeat(commandSource, outcome.repeatChoice);
    }
    if (
      !outcome.error &&
      !(outcome.choices && outcome.choices.length > 0) &&
      !/^\s*help\b/i.test(commandSource)
    ) {
      recordCommandEntry(
        buildLoggedCommand(commandSource, {
          selectionIds: startSelectionIds,
          planeId: startPlaneId,
        }),
        {
          planeId: outcome.activePlaneId,
          planeName: getPlane(outcome.document, outcome.activePlaneId)?.name,
          summary: '脚本',
        },
      );
    }
  };

  const handleSyncCorners = (): void => {
    if (!primaryObject) return;
    if (primaryObject.type !== 'polygon' && primaryObject.type !== 'rectangle') return;
    runUiCommand(`corners ${commandQuoteToken(primaryObject.name)}`, {
      summary: '补齐拐角点',
    });
  };

  const openQuickCommand = (): void => {
    if (quickCommandOpenRef.current) return;
    quickCommandOpenRef.current = true;
    setQuickCommandOpen(true);
    setQuickCommandText('');
    quickCommandTextRef.current = '';
    setQuickCommandError(null);
    setQuickCommandChoices(null);
  };

  const closeQuickCommand = (): void => {
    quickCommandOpenRef.current = false;
    setQuickCommandOpen(false);
    setQuickCommandText('');
    quickCommandTextRef.current = '';
    setQuickCommandError(null);
    setQuickCommandChoices(null);
  };

  const runQuickCommandSource = (source: string, choice?: string): void => {
    const startPlaneId = activePlaneId;
    const startSelectionIds = selectedObjectIds;
    const clipboardName = source.trim().toLowerCase();
    if (runClipboardCommand(clipboardName)) {
      closeQuickCommand();
      return;
    }
    const outcome = executeProgram(
      source,
      document,
      activePlaneId,
      { selection: selectedObjectIds, choice, timelineTime: timelineTimeRef.current },
    );
    if (outcome.document !== document) setDocument(outcome.document);
    setActivePlaneId(outcome.activePlaneId);
    appendConsole(outcome.messages);
    if (outcome.choices && outcome.choices.length > 0) {
      setQuickCommandError(null);
      setQuickCommandChoices({ source, choices: outcome.choices });
      if (outcome.messages.length === 0) {
        appendConsole(['该构造有多个解，请选择一个解。']);
      }
      return;
    }
    setQuickCommandChoices(null);
    if (outcome.error) {
      appendConsole([`错误：${outcome.error}`]);
      setQuickCommandError(outcome.error);
      return;
    }
    if (/^help\b/i.test(source)) {
      setConsoleOpen(true);
    }
    if (outcome.messages.length === 0) {
      appendConsole(['命令没有产生变化。']);
    }
    selectOutcomeObjects(outcome);
    rememberRepeat(source, outcome.repeatChoice ?? choice);
    if (!/^\s*help\b/i.test(source)) {
      recordCommandEntry(
        buildLoggedCommand(source, {
          choice: outcome.repeatChoice ?? choice,
          selectionIds: startSelectionIds,
          planeId: startPlaneId,
        }),
        {
          planeId: outcome.activePlaneId,
          planeName: getPlane(outcome.document, outcome.activePlaneId)?.name,
          summary: '快速命令',
        },
      );
    }
    closeQuickCommand();
  };

  const executeQuickCommand = (): void => {
    const source = quickCommandText.trim();
    if (!source) return;
    runQuickCommandSource(source);
  };

  const executeQuickChoice = (choice: CommandChoice): void => {
    const pending = quickCommandChoices;
    if (!pending) return;
    setQuickCommandChoices(null);
    setQuickCommandError(null);
    runQuickCommandSource(pending.source, choice.key);
  };

  const hidePointFlowOverlays = (): void => {
    if (rubberLineRef.current) rubberLineRef.current.style.display = 'none';
    if (anchorMarkerRef.current) anchorMarkerRef.current.style.display = 'none';
  };

  const clearPointFlow = (): void => {
    if (!pointFlowRef.current) return;
    pointFlowRef.current = null;
    setPointFlowAnchor(null);
    hidePointFlowOverlays();
  };

  const handleDeleteSelection = (): void => {
    if (quickCommandOpenRef.current) return;
    if (selectedGroupId) {
      handleDeleteGroup();
      clearPointFlow();
      return;
    }
    if (selectedObjectIds.length === 0) return;
    const deletable = selectedObjectsOnActivePlane.filter(
      (object) => object.type !== 'planeIntersection',
    );
    if (
      selectedObjectsOnActivePlane.some((object) => object.type === 'planeIntersection')
    ) {
      appendConsole([
        '交线对象由平面自动维护，不能删除；可在右侧切换为辅助线或修改样式。',
      ]);
    }
    if (deletable.length === 0) return;
    const script = deletable
      .map((object) => `del ${commandQuoteToken(object.name)}`)
      .join('\n');
    const outcome = runUiCommand(script, { summary: '删除对象' });
    if (outcome.error) return;
    setSelectedObjectIds([]);
    setSelectedStrokes([]);
    setSelectedGroupId(null);
    clearPointFlow();
  };

  const handleRepeatLast = (): void => {
    const recipe = lastRepeatRef.current;
    if (!recipe) {
      presentCommandError('', '还没有可重复的操作：请先执行一条命令。');
      return;
    }
    if (pointFlowRef.current) clearPointFlow();
    const startPlaneId = activePlaneId;
    const startSelectionIds = selectedObjectIds;
    let choice = recipe.choice;
    if (choice?.startsWith('axis:')) {
      const axisId = choice.slice('axis:'.length);
      const axisStillSelected = selectedObjectIds.includes(axisId);
      const lineCount = selectedObjectsOnActivePlane.filter((object) =>
        PLANE_LINE_TYPES.has(object.type),
      ).length;
      const mixedWithNonLines = lineCount > 0 && lineCount < selectedObjectsOnActivePlane.length;
      if (!axisStillSelected && mixedWithNonLines) choice = undefined;
    } else if (choice?.startsWith('center:')) {
      const centerId = choice.slice('center:'.length);
      const centerStillSelected = selectedObjectIds.includes(centerId);
      const pointCount = selectedObjectsOnActivePlane.filter((object) =>
        POINT_LIKE_TYPES.has(object.type),
      ).length;
      const mixedWithNonPoints =
        pointCount > 0 && pointCount < selectedObjectsOnActivePlane.length;
      if (!centerStillSelected && mixedWithNonPoints) choice = undefined;
    }
    const outcome = executeProgram(recipe.source, document, activePlaneId, {
      selection: selectedObjectIds,
      choice,
      timelineTime: timelineTimeRef.current,
    });
    if (outcome.document !== document) setDocument(outcome.document);
    setActivePlaneId(outcome.activePlaneId);
    appendConsole(outcome.messages);
    if (outcome.choices && outcome.choices.length > 0) {
      presentChoiceOutcome(recipe.source, outcome.choices);
      return;
    }
    if (outcome.error) {
      appendConsole([`重复失败：${outcome.error}`]);
      presentCommandError(recipe.source, outcome.error);
      return;
    }
    selectOutcomeObjects(outcome);
    rememberRepeat(recipe.source, outcome.repeatChoice ?? choice);
    recordCommandEntry(
      buildLoggedCommand(recipe.source, {
        choice,
        selectionIds: startSelectionIds,
        planeId: startPlaneId,
      }),
      {
        planeId: outcome.activePlaneId,
        planeName: getPlane(outcome.document, outcome.activePlaneId)?.name,
        summary: '重复上一次操作',
      },
    );
    appendConsole([
      `已重复上一次操作：${recipe.source}${choice ? '（沿用上次所选解）' : ''}。`,
    ]);
  };

  const exitFullscreenPreview = (): void => {
    if (!fullscreenPreviewRef.current) {
      setFullscreenPreview(false);
      return;
    }
    fullscreenPreviewRef.current = false;
    fullscreenKeysRef.current.clear();
    fullscreenDragRef.current = null;
    setFullscreenDragging(false);
    setFullscreenPreview(false);
    if (window.svg3der?.setFullscreen) {
      void window.svg3der.setFullscreen(false).catch(() => {
        // The window may already have left fullscreen via the OS shortcut.
      });
    }
  };

  const enterFullscreenPreview = (): void => {
    if (fullscreenPreviewRef.current) return;
    if (pointFlowRef.current) clearPointFlow();
    if (quickCommandOpenRef.current) closeQuickCommand();
    fullscreenViewRef.current =
      mode === '3d'
        ? { ...viewRef.current }
        : { ...previewViewRef.current };
    const initialFly = createFreeCameraFromView(fullscreenViewRef.current);
    fullscreenFlyInitialRef.current = {
      ...initialFly,
      position: [...initialFly.position] as [number, number, number],
    };
    fullscreenFlyRef.current = {
      ...initialFly,
      position: [...initialFly.position] as [number, number, number],
    };
    fullscreenKeysRef.current.clear();
    fullscreenDragRef.current = null;
    setFullscreenDragging(false);
    fullscreenPreviewRef.current = true;
    setFullscreenPreview(true);
    if (window.svg3der?.setFullscreen) {
      void window.svg3der.setFullscreen(true).catch((error: unknown) => {
        appendConsole([
          `进入系统全屏失败：${error instanceof Error ? error.message : String(error)}`,
        ]);
      });
    }
  };

  const toggleFullscreenPreview = (): void => {
    if (fullscreenPreviewRef.current) exitFullscreenPreview();
    else enterFullscreenPreview();
  };

  const resetFullscreenCamera = (): void => {
    fullscreenFlyRef.current = {
      ...fullscreenFlyInitialRef.current,
      position: [...fullscreenFlyInitialRef.current.position] as [number, number, number],
    };
  };

  const seekTimelineTo = (time: number): void => {
    const next = clampTimelineTime(time, document.timeline);
    timelineTimeRef.current = next;
    setTimelineTime(next);
    dirtyRef.current = true;
    previewDirtyRef.current = true;
  };

  const toggleTimelinePlayback = (): void => {
    if (timelinePlayingRef.current) {
      timelinePlayingRef.current = false;
      setTimelinePlaying(false);
      setTimelineTime(timelineTimeRef.current);
      return;
    }
    const duration = Math.max(0.1, document.timeline.duration);
    let start = timelineTimeRef.current;
    if (start >= duration - 1e-6) start = 0;
    timelineTimeRef.current = start;
    setTimelineTime(start);
    timelinePlayingRef.current = true;
    setTimelinePlaying(true);
    timelineUiAtRef.current = performance.now();
    dirtyRef.current = true;
    previewDirtyRef.current = true;
  };

  const resetTimelineToStart = (): void => {
    seekTimelineTo(0);
  };

  const handleTimelineDurationChange = (duration: number): void => {
    runUiCommand(`timeline set duration=${commandNumber(duration)}`, {
      summary: '设置时间轴时长',
      mergeKey: 'timeline-settings',
    });
  };

  const handleTimelineLoopChange = (loop: boolean): void => {
    runUiCommand(`timeline set loop=${loop ? 'true' : 'false'}`, {
      summary: '设置时间轴循环',
      mergeKey: 'timeline-settings',
    });
  };

  const handleTimelineSpeedChange = (speed: number): void => {
    runUiCommand(`timeline set speed=${commandNumber(speed)}`, {
      summary: '设置时间轴速度',
      mergeKey: 'timeline-settings',
    });
  };

  const handleApplyTimelineProgram = (
    source: string,
  ): { ok: boolean; error?: string } => {
    const outcome = runUiCommand(formatTimelineProgramCommand(source), {
      summary: '应用时间程序',
      mergeKey: 'timeline-program',
    });
    if (outcome.error) return { ok: false, error: outcome.error };
    dirtyRef.current = true;
    previewDirtyRef.current = true;
    return { ok: true };
  };

  const toggleTimelineOpen = (): void => {
    setTimelineOpen((previous) => !previous);
  };

  // Playback footer: the render loop calls this once when a non-looping
  // timeline reaches its end. In fullscreen preview that also leaves
  // fullscreen, as requested; in the editor the playhead stops at the end.
  timelineEndRef.current = () => {
    timelinePlayingRef.current = false;
    setTimelinePlaying(false);
    const duration = Math.max(0.1, document.timeline.duration);
    timelineTimeRef.current = duration;
    setTimelineTime(duration);
    dirtyRef.current = true;
    previewDirtyRef.current = true;
    if (fullscreenPreviewRef.current) exitFullscreenPreview();
  };

  const onFullscreenPointerDown = (
    event: ReactPointerEvent<HTMLDivElement>,
  ): void => {
    if (event.button !== 0 && event.button !== 2) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('button')) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    fullscreenDragRef.current = {
      pointerId: event.pointerId,
      lastX: event.clientX,
      lastY: event.clientY,
    };
    setFullscreenDragging(true);
  };

  const onFullscreenPointerMove = (
    event: ReactPointerEvent<HTMLDivElement>,
  ): void => {
    const drag = fullscreenDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.lastX;
    const dy = event.clientY - drag.lastY;
    drag.lastX = event.clientX;
    drag.lastY = event.clientY;
    if (dx === 0 && dy === 0) return;
    // FPS-style drag: drag right looks right, drag up looks up.
    fullscreenFlyRef.current = rotateFreeCamera(
      fullscreenFlyRef.current,
      -dx * 0.0026,
      -dy * 0.0026,
    );
  };

  const finishFullscreenPointer = (
    event: ReactPointerEvent<HTMLDivElement>,
  ): void => {
    if (fullscreenDragRef.current?.pointerId !== event.pointerId) return;
    fullscreenDragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setFullscreenDragging(false);
  };

  const onFullscreenContextMenu = (event: ReactMouseEvent<HTMLDivElement>): void => {
    event.preventDefault();
  };

  const handleNewProject = (): void => {
    if (dirty && !window.confirm('当前工程尚未保存，确定新建吗？')) return;
    if (fullscreenPreviewRef.current) exitFullscreenPreview();
    const blank = syncPlaneIntersections(createDefaultDocument());
    setHistory({ past: [], present: blank, future: [] });
    setActivePlaneId('plane-main');
    setMode('2d');
    setActiveTool('select');
    setShowPreview(true);
    setSelectedStrokes([]);
    setSelectedObjectIds([]);
    setSelectedGroupId(null);
    setProjectPath(null);
    setDirty(false);
    setCommandLog([]);
    setConsoleTab('script');
    setConsoleOpen(false);
    setTimelineOpen(false);
    timelinePlayingRef.current = false;
    setTimelinePlaying(false);
    timelineTimeRef.current = 0;
    setTimelineTime(0);
    timelineUiAtRef.current = 0;
    setConsoleLines([...INITIAL_CONSOLE, '已新建工程。']);
    setCommandSource('');
    viewRef.current = createDefaultCameraView();
    viewResetKeyRef.current = '2d:plane-main';
    lastRepeatRef.current = null;
    closeQuickCommand();
    clearPointFlow();
  };

  const handleMenuAction = (action: MenuAction): void => {
    switch (action) {
      case 'file:new':
        handleNewProject();
        break;
      case 'file:open':
        void handleOpenProject();
        break;
      case 'file:save':
        void handleSaveProject(false);
        break;
      case 'file:saveAs':
        void handleSaveProject(true);
        break;
      case 'edit:undo':
        undoDocument();
        break;
      case 'edit:redo':
        redoDocument();
        break;
      case 'edit:copy':
        copySelectionToClipboard();
        break;
      case 'edit:paste':
        pasteObjectsIntoActivePlane();
        break;
      case 'edit:delete':
        handleDeleteSelection();
        break;
      case 'edit:copy-plane':
        copyPlaneContentToClipboard();
        break;
      case 'edit:paste-plane':
        pastePlaneContentIntoActivePlane();
        break;
      case 'edit:copy-plane-as-new':
      case 'plane:duplicate':
        copyPlaneAsNew();
        break;
      case 'plane:new-parallel':
        handleAddPlane();
        break;
      case 'plane:from-hinge':
        handlePlaneFromHinge();
        break;
      case 'plane:from-line-point':
        handlePlaneFromLinePoint();
        break;
      case 'view:2d':
        setMode('2d');
        break;
      case 'view:3d':
        setMode('3d');
        break;
      case 'view:toggle-preview':
        if (mode === '2d') setShowPreview((previous) => !previous);
        else {
          setMode('2d');
          setShowPreview(true);
        }
        break;
      case 'view:toggle-script':
        if (consoleOpen && consoleTab === 'script') setConsoleOpen(false);
        else {
          setConsoleOpen(true);
          setConsoleTab('script');
        }
        break;
      case 'view:toggle-commands':
        if (consoleOpen && consoleTab === 'commands') setConsoleOpen(false);
        else {
          setConsoleOpen(true);
          setConsoleTab('commands');
        }
        break;
      case 'view:toggle-timeline':
        toggleTimelineOpen();
        break;
      case 'view:fullscreen-preview':
        toggleFullscreenPreview();
        break;
      case 'view:recenter':
        recenterView();
        break;
      case 'view:reset':
        resetView();
        break;
      case 'help:commands':
        setConsoleOpen(true);
        setConsoleTab('script');
        appendConsole([COMMAND_HELP]);
        break;
      default:
        break;
    }
  };

  menuActionRef.current = handleMenuAction;

  useEffect(() => {
    const unsubscribe = window.svg3der?.onMenuAction?.((action) => {
      menuActionRef.current(action);
    });
    return () => {
      unsubscribe?.();
    };
  }, []);

  useEffect(() => {
    const unsubscribe = window.svg3der?.onFullscreenChange?.((isFullscreen) => {
      if (!isFullscreen && fullscreenPreviewRef.current) {
        fullscreenPreviewRef.current = false;
        fullscreenKeysRef.current.clear();
        fullscreenDragRef.current = null;
        setFullscreenDragging(false);
        setFullscreenPreview(false);
      }
    });
    return () => {
      unsubscribe?.();
    };
  }, []);

  const beginPointFlow = (anchor: PointFlowAnchor): void => {
    pointFlowRef.current = anchor;
    setPointFlowAnchor(anchor);
  };

  findPointerContextRef.current = (
    x: number,
    y: number,
    width: number,
    height: number,
    tolerance = 12,
  ): PointerContext | null => {
    const evaluated = evaluationRef.current;
    const plane = getPlane(document, activePlaneId);
    if (!evaluated || !plane) return null;
    const planeData = evaluated.planeData.get(activePlaneId);
    if (!planeData) return null;
    const view = viewRef.current;
    const viewProj = viewProjRef.current;

    let point: PointerSnapPoint | null = null;
    let bestPointDistance = tolerance;
    for (const object of plane.objects) {
      if (!POINT_LIKE_TYPES.has(object.type)) continue;
      const coordinate = planeData.pointCoordsByObject.get(object.id);
      if (!coordinate) continue;
      const screen = editorLocalToScreen(
        mode,
        width,
        height,
        plane,
        coordinate,
        view,
        viewProj,
      );
      if (!screen) continue;
      const distance = Math.hypot(screen[0] - x, screen[1] - y);
      if (distance <= bestPointDistance) {
        bestPointDistance = distance;
        point = {
          kind: 'point',
          planeId: activePlaneId,
          localX: coordinate[0],
          localY: coordinate[1],
          screenX: screen[0],
          screenY: screen[1],
          objectId: object.id,
        };
      }
    }

    const cache = intersectionCacheRef.current;
    if (cache.source !== evaluated) {
      cache.source = evaluated;
      cache.pairs.clear();
    }
    const nearbyIds = pickNearbyObjects(
      pickRef.current,
      viewProj,
      x,
      y,
      width,
      height,
      tolerance + 3,
      8,
    )
      .filter((hit) => hit.planeId === activePlaneId)
      .map((hit) => hit.objectId);
    const candidates: EditorObject[] = [];
    for (const objectId of new Set(nearbyIds)) {
      const object = plane.objects.find((candidate) => candidate.id === objectId);
      if (object && CURVE_LIKE_TYPES.has(object.type)) candidates.push(object);
    }
    let intersection: PointerSnapPoint | null = null;
    let bestIntersectionDistance = tolerance;
    for (let i = 0; i < candidates.length; i++) {
      for (let j = i + 1; j < candidates.length; j++) {
        const a = candidates[i];
        const b = candidates[j];
        const strokesA = planeData.strokesByObject.get(a.id) ?? [];
        const strokesB = planeData.strokesByObject.get(b.id) ?? [];
        const analyticA = planeData.analyticByObject.get(a.id);
        const analyticB = planeData.analyticByObject.get(b.id);
        if ((strokesA.length === 0 && !analyticA) || (strokesB.length === 0 && !analyticB)) continue;
        const key = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`;
        let points = cache.pairs.get(key);
        if (!points) {
          points = intersectCurveObjects(analyticA, analyticB, strokesA, strokesB);
          cache.pairs.set(key, points);
        }
        for (const candidate of points) {
          const screen = editorLocalToScreen(
            mode,
            width,
            height,
            plane,
            candidate,
            view,
            viewProj,
          );
          if (!screen) continue;
          const distance = Math.hypot(screen[0] - x, screen[1] - y);
          if (distance > bestIntersectionDistance) continue;
          bestIntersectionDistance = distance;
          intersection = {
            kind: 'intersection',
            planeId: activePlaneId,
            localX: candidate[0],
            localY: candidate[1],
            screenX: screen[0],
            screenY: screen[1],
            aId: a.id,
            bId: b.id,
          };
        }
      }
    }

    const freeLocal = editorScreenToLocal(
      mode,
      width,
      height,
      plane,
      x,
      y,
      view,
      viewProj,
    );
    const free: PointerSnapPoint | null = freeLocal
      ? {
          kind: 'free',
          planeId: activePlaneId,
          localX: freeLocal[0],
          localY: freeLocal[1],
          screenX: x,
          screenY: y,
        }
      : null;
    return { point, intersection, free };
  };

  startPointFlowRef.current = (clientX: number, clientY: number): boolean => {
    if (activeTool !== 'select') return false;
    const canvas = canvasRef.current;
    const plane = activePlane;
    if (!canvas || !plane) return false;
    const rect = canvas.getBoundingClientRect();
    const context = findPointerContextRef.current(
      clientX - rect.left,
      clientY - rect.top,
      rect.width,
      rect.height,
      12,
    );
    const target = context?.point;
    if (!target?.objectId) return false;
    const object = plane.objects.find((candidate) => candidate.id === target.objectId);
    if (!object) return false;
    beginPointFlow({
      planeId: activePlaneId,
      objectId: object.id,
      label: object.name,
      x: target.localX,
      y: target.localY,
    });
    return true;
  };

  beginPointDragRef.current = (clientX: number, clientY: number): boolean => {
    if (activeTool !== 'select' || pointFlowRef.current) return false;
    const canvas = canvasRef.current;
    const plane = activePlane;
    if (!canvas || !plane) return false;
    const rect = canvas.getBoundingClientRect();
    const context = findPointerContextRef.current(
      clientX - rect.left,
      clientY - rect.top,
      rect.width,
      rect.height,
      11,
    );
    const target = context?.point;
    if (!target?.objectId) return false;
    const object = plane.objects.find((candidate) => candidate.id === target.objectId);
    if (!object || object.type !== 'point') return false;
    const pointerLocal = editorScreenToLocal(
      mode,
      rect.width,
      rect.height,
      plane,
      clientX - rect.left,
      clientY - rect.top,
      viewRef.current,
      viewProjRef.current,
    );
    if (!pointerLocal) return false;
    pointDragSessionRef.current = {
      planeId: activePlaneId,
      objectId: object.id,
      baseDocument: document,
      currentDocument: document,
      grabOffsetX: target.localX - pointerLocal[0],
      grabOffsetY: target.localY - pointerLocal[1],
      startClientX: clientX,
      startClientY: clientY,
      moved: false,
      wasDirty: dirty,
    };
    applyStrokeSelection(
      { planeId: activePlaneId, objectId: object.id, strokeId: 0 },
      false,
      false,
    );
    return true;
  };

  updatePointDragRef.current = (clientX: number, clientY: number): void => {
    const session = pointDragSessionRef.current;
    if (!session) return;
    if (
      !session.moved &&
      Math.hypot(clientX - session.startClientX, clientY - session.startClientY) <= 3
    ) {
      return;
    }
    session.moved = true;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const plane = getPlane(session.currentDocument, session.planeId);
    if (!plane) return;
    const rect = canvas.getBoundingClientRect();
    const pointerLocal = editorScreenToLocal(
      liveStateRef.current.mode,
      rect.width,
      rect.height,
      plane,
      clientX - rect.left,
      clientY - rect.top,
      viewRef.current,
      viewProjRef.current,
    );
    if (!pointerLocal) return;
    const displayedX = pointerLocal[0] + session.grabOffsetX;
    const displayedY = pointerLocal[1] + session.grabOffsetY;
    let rawX = displayedX;
    let rawY = displayedY;
    const group = groupForObject(plane, session.objectId);
    if (group) {
      const raw = inverseGroupPoint(group, [displayedX, displayedY]);
      if (!raw) return;
      rawX = raw[0];
      rawY = raw[1];
    }
    const object = plane.objects.find((candidate) => candidate.id === session.objectId);
    if (!object || object.type !== 'point') return;
    const currentX = typeof object.params.x === 'number' ? object.params.x : 0;
    const currentY = typeof object.params.y === 'number' ? object.params.y : 0;
    if (Math.abs(currentX - rawX) < 1e-12 && Math.abs(currentY - rawY) < 1e-12) return;
    let next = updateObjectParam(
      session.currentDocument,
      session.planeId,
      session.objectId,
      'x',
      rawX,
    );
    next = updateObjectParam(
      next,
      session.planeId,
      session.objectId,
      'y',
      rawY,
    );
    session.currentDocument = next;
    setHistory((previous) => ({ ...previous, present: next, future: [] }));
    setDirty(true);
  };

  finishPointDragRef.current = (commit: boolean): void => {
    const session = pointDragSessionRef.current;
    if (!session) return;
    pointDragSessionRef.current = null;
    if (commit && session.moved) {
      setHistory((previous) => {
        if (previous.present === session.baseDocument) return previous;
        return {
          past: [...previous.past.slice(-99), session.baseDocument],
          present: previous.present,
          future: [],
        };
      });
      setDirty(true);
      const movedPlane = getPlane(session.currentDocument, session.planeId);
      const movedObject = movedPlane?.objects.find(
        (object) => object.id === session.objectId,
      );
      if (movedObject) {
        const x = typeof movedObject.params.x === 'number' ? movedObject.params.x : 0;
        const y = typeof movedObject.params.y === 'number' ? movedObject.params.y : 0;
        recordCommandEntry(
          `set ${commandQuoteToken(movedObject.name)} x=${commandNumber(x)} y=${commandNumber(y)}`,
          {
            planeId: session.planeId,
            planeName: movedPlane?.name,
            summary: '拖动自由点',
            mergeKey: `drag:${session.planeId}:${session.objectId}`,
          },
        );
      }
      return;
    }
    setHistory((previous) => ({ ...previous, present: session.baseDocument }));
    setDirty(session.wasDirty);
  };

  const recenterView = (): void => {
    const view = viewRef.current;
    view.panX = 0;
    view.panY = 0;
    view.yawOffset = 0;
    view.elevationOffset = 0;
  };

  const resetView = (): void => {
    viewRef.current = createDefaultCameraView();
  };

  const planeObjectCount = activePlane?.objects.length ?? 0;
  const planeLabel = activePlane?.name ?? '—';
  const projectLabel = projectPath ? projectPath.split(/[\\/]/).pop() : '未命名工程';
  const objectLabel = primaryObject
    ? `${getObjectSchema(primaryObject.type).label} · ${primaryObject.name}`
    : '';
  const referenceInfo = useMemo(() => {
    if (!primaryObject || !primarySelection) return '';
    if (
      primaryObject.type === 'intersections' ||
      primaryObject.type === 'intersectionPoint'
    ) {
      const a = findObjectEverywhere(document, String(primaryObject.params.a ?? ''))?.object.name;
      const b = findObjectEverywhere(document, String(primaryObject.params.b ?? ''))?.object.name;
      return `来源：${a ?? '?'} × ${b ?? '?'}`;
    }
    if (primaryObject.type === 'connect') {
      const source = findObjectEverywhere(
        document,
        String(primaryObject.params.source ?? ''),
      )?.object.name;
      return `来源：${source ?? '?'}`;
    }
    if (primaryObject.type === 'pointChain') {
      const names =
        typeof primaryObject.params.points === 'string'
          ? primaryObject.params.points
              .split(',')
              .map((reference) => reference.trim())
              .filter(Boolean)
              .map(
                (reference) =>
                  findObjectEverywhere(document, reference)?.object.name ?? reference,
              )
          : [];
      return `点：${names.join(', ') || '—'}`;
    }
    if (primaryObject.type === 'curvePoint') {
      const source = findObjectEverywhere(
        document,
        String(primaryObject.params.source ?? ''),
      )?.object.name;
      const t = typeof primaryObject.params.t === 'number'
        ? primaryObject.params.t.toFixed(3)
        : '—';
      return `依附：${source ?? '?'} · t=${t}`;
    }
    if (primaryObject.type === 'vertexPoint') {
      const source = findObjectEverywhere(
        document,
        String(primaryObject.params.source ?? ''),
      )?.object.name;
      const index = typeof primaryObject.params.index === 'number'
        ? primaryObject.params.index + 1
        : '?';
      return `依附：${source ?? '?'} · 第 ${index} 个拐角`;
    }
    return '';
  }, [primaryObject, primarySelection, document]);

  const quickCommandHints = useMemo(
    () =>
      quickCommandOpen
        ? getCommandHintState(
            quickCommandText,
            document,
            activePlaneId,
            selectedObjectIds,
          )
        : null,
    [quickCommandOpen, quickCommandText, document, activePlaneId, selectedObjectIds],
  );

  shortcutsRef.current = {
    undo: undoDocument,
    redo: redoDocument,
    save: (forceDialog) => {
      void handleSaveProject(forceDialog);
    },
    open: () => {
      void handleOpenProject();
    },
    openCommand: () => {
      clearPointFlow();
      openQuickCommand();
    },
    cancel: () => {
      if (quickCommandOpenRef.current) {
        closeQuickCommand();
        return;
      }
      clearPointFlow();
    },
    recenter: () => {
      recenterView();
    },
    deleteSelection: () => {
      handleDeleteSelection();
    },
    repeatLast: () => {
      handleRepeatLast();
    },
    newProject: () => {
      handleNewProject();
    },
    copySelection: () => {
      copySelectionToClipboard();
    },
    pasteObjects: () => {
      pasteObjectsIntoActivePlane();
    },
    copyPlaneContent: () => {
      copyPlaneContentToClipboard();
    },
    pastePlaneContent: () => {
      pastePlaneContentIntoActivePlane();
    },
    copyPlaneAsNew: () => {
      copyPlaneAsNew();
    },
    toggleFullscreenPreview: () => {
      toggleFullscreenPreview();
    },
    exitFullscreenPreview: () => {
      exitFullscreenPreview();
    },
    toggleTimelinePlayback: () => {
      toggleTimelinePlayback();
    },
    resetFullscreenCamera: () => {
      resetFullscreenCamera();
    },
  };

  if (!activePlane) {
    return (
      <div className="editor-app editor-fatal">
        <div className="editor-veil">
          <strong>没有可编辑的平面。</strong>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`editor-app ${fullscreenPreview ? 'is-fullscreen-preview' : ''}`}
    >
      <header className="editor-topbar" title={gpuName || 'WebGPU'}>
        <div className="editor-brand">
          <span className="editor-brand-mark">✦</span>
          <div>
            <div className="editor-brand-title">MAGIC CIRCLE EDITOR</div>
            <div className="editor-brand-sub">
              {mode === '2d' ? '2D 平面' : '3D 场景'} · {planeLabel} ·{' '}
              {document.planes.length} 平面 · {planeObjectCount} 对象 ·{' '}
              {formatNumber(evalInfo.lineSegments)} 线段 · {projectLabel}
              {dirty ? ' •' : ''}
            </div>
          </div>
        </div>
        <div className="editor-top-actions">
          <div className="editor-segment" role="group" aria-label="视图模式">
            <button
              className={mode === '2d' ? 'is-active' : ''}
              onClick={() => setMode('2d')}
              title="正交编辑当前平面"
            >
              2D 平面
            </button>
            <button
              className={mode === '3d' ? 'is-active' : ''}
              onClick={() => setMode('3d')}
              title="查看所有平面"
            >
              3D 场景
            </button>
          </div>
          <button
            className={`editor-button editor-button-ghost ${
              mode === '2d' && showPreview ? 'is-active' : ''
            }`}
            onClick={() => setShowPreview((previous) => !previous)}
            disabled={mode !== '2d' || !previewReady}
            title="在 2D 编辑视图中显示 3D 预览"
          >
            3D 预览
          </button>
          <button
            className={`editor-button editor-button-ghost ${consoleOpen ? 'is-active' : ''}`}
            onClick={() => setConsoleOpen((previous) => !previous)}
            title="多行脚本与运行日志（Space 打开单行快速命令）"
          >
            脚本
          </button>
          <button
            className={`editor-button editor-button-ghost editor-top-timeline ${
              timelineOpen ? 'is-active' : ''
            }`}
            onClick={toggleTimelineOpen}
            title="时间轴：播放/暂停、时间程序与变量"
          >
            时间轴{timelinePlaying ? ' ●' : ''}
          </button>
          <button className="editor-button editor-button-ghost" onClick={recenterView} title="只重置平移/旋转，保留缩放">
            归中
          </button>
          <button className="editor-button editor-button-ghost" onClick={resetView} title="重置视角和缩放">
            重置视图
          </button>
        </div>
      </header>

      <aside className="editor-left">
        <section className="editor-panel-section">
          <div className="editor-section-head">
            <span>平面</span>
            <button className="editor-button editor-button-small" onClick={handleAddPlane}>
              + 新建
            </button>
          </div>
          <div className="editor-list">
            {document.planes.map((plane) => (
              <button
                key={plane.id}
                className={`editor-list-row ${plane.id === activePlane.id ? 'is-active' : ''}`}
                onClick={() => selectPlane(plane.id)}
                title={`原点 (${plane.origin[0].toFixed(2)}, ${plane.origin[1].toFixed(2)}, ${plane.origin[2].toFixed(2)})`}
              >
                <span>{plane.name}</span>
                <small>{plane.objects.length}</small>
              </button>
            ))}
          </div>
          <div className="editor-chain-controls">
            <label className="editor-inline-field">
              <span>二面角°</span>
              <input
                type="number"
                step={1}
                value={hingeAngle}
                title="0° 与当前平面共面，90° 二面垂直；不修改时默认 90°"
                onChange={(event) => {
                  const parsed = Number(event.target.value);
                  if (Number.isFinite(parsed)) setHingeAngle(parsed);
                }}
              />
            </label>
            <button
              className="editor-button"
              disabled={!hingeSource}
              onClick={handlePlaneFromHinge}
              title="先选中一条辅助线或线段，再以它为轴旋转当前平面创建新平面"
            >
              由辅助线建平面
            </button>
            <button
              className="editor-button editor-button-primary"
              disabled={!canCreatePlaneFromLinePoint}
              onClick={handlePlaneFromLinePoint}
              title="选中 1 条直线/射线/线段/辅助线和 1 个点；线作为两平面交线，新平面中心为所选点到交线的垂足；二面角默认 90° 垂直，可直接输入其他角度"
            >
              由交线与点建平面
            </button>
          </div>
          <p className="editor-hint">
            {canCreatePlaneFromLinePoint
              ? `交线：${planeLineSource?.name} · 中心点：${planePointSource?.name}。中心为所选点到交线的垂足；二面角 ${hingeAngle}°（未修改时默认 90° 垂直）。`
              : hingeSource
                ? `当前参考线：${hingeSource.name}。二面角 ${hingeAngle}°。`
                : '选 1 条线 + 1 个点创建新平面（二面角默认 90° 垂直）；或选 1 条辅助线/线段绕其旋转建平面。'}
          </p>
        </section>

        <section className="editor-panel-section">
          <div className="editor-section-head">
            <span>组</span>
            <button
              className="editor-button editor-button-small"
              disabled={!canCreateGroup}
              onClick={handleCreateGroup}
              title="Ctrl/Shift+点击多个对象后成组，可统一样式和变换"
            >
              成组
            </button>
          </div>
          <div className="editor-list">
            {activePlane.groups.length === 0 && (
              <p className="editor-empty">尚无组。用 Ctrl+点击选择多个对象后点击“成组”。</p>
            )}
            {activePlane.groups.map((group) => (
              <button
                key={group.id}
                className={`editor-list-row ${selectedGroupId === group.id ? 'is-active' : ''}`}
                onClick={() => handleSelectGroup(group.id)}
                title="点击选择整组；在右侧统一变换/样式/解组"
              >
                <span>{group.name}</span>
                <small>{group.objectIds.length}</small>
              </button>
            ))}
          </div>
        </section>

        <section className="editor-panel-section">
          <div className="editor-section-head">
            <span>对称</span>
            <small>使用已选对象</small>
          </div>
          <div className="editor-symmetry-controls">
            <button
              className="editor-button"
              disabled={!canMirrorSelection}
              onClick={() => runSelectionCommand('mirror')}
              title="线对称：选中线和源对象；只有一条线时它就是轴，多条线时执行后选择轴。辅助线、线段、射线和点都可作为源或轴"
            >
              线对称（镜像）
            </button>
            <button
              className="editor-button"
              disabled={!canCentralSelection}
              onClick={() => runSelectionCommand('central')}
              title="中心对称：选中点和源对象；只有一个点时它就是中心，多个点时执行后选择中心"
            >
              中心对称
            </button>
          </div>
          <div className="editor-chain-controls">
            <label className="editor-inline-field">
              <span>旋转角°</span>
              <input
                type="number"
                step={1}
                value={rotationAngle}
                title="旋转一次：正值逆时针、负值顺时针，默认 90°；整圈旋转对称：角度需整除 360°"
                onChange={(event) => {
                  const parsed = Number(event.target.value);
                  if (Number.isFinite(parsed)) setRotationAngle(parsed);
                }}
              />
            </label>
          </div>
          <div className="editor-symmetry-controls">
            <button
              className="editor-button"
              disabled={!canRotateSelection}
              onClick={() => runSelectionCommand(`rotate ${rotationAngle}`)}
              title="旋转一次：按旋转角生成一份旋转副本；中心+源对象，多个点时执行后选择中心；角度默认 90°"
            >
              旋转一次
            </button>
            <button
              className="editor-button"
              disabled={!canRotateSelection}
              onClick={() => runSelectionCommand(`rotatesym ${rotationAngle}`)}
              title="整圈旋转对称：角度需整除 360°（如 30°、45°、60°、72°、90°、120°、180°），自动补齐整圈副本；90° 会生成 3 个副本形成 4 等分"
            >
              旋转对称（整圈）
            </button>
          </div>
          <p className="editor-hint">
            线对称：选中一条或多条线以及源对象；只有一条线时它就是轴，多条线时执行后选择轴（也可用 mirror &lt;轴名&gt; 指定）。中心对称：选中心点和源对象；只有一个点时它就是中心，多个点时执行后选择中心（也可用 central &lt;中心点名&gt; 指定）。旋转：选中中心点和源对象，设置旋转角；旋转一次只生成一份副本，整圈旋转对称要求角度能整除 360° 并补齐整圈副本（如 90° → 4 等分，共 3 个副本）；角度默认 90°，正值逆时针。镜像会继承源对象的默认样式（如辅助线）；镜像后的对象可在落在其上的点处拆成可选线段（分段样式需在镜像上重新指定）。
          </p>
          {selectedObjectsOnActivePlane.length > 0 && (
            <p className="editor-hint">
              当前顺序：
              {selectedObjectsOnActivePlane.map((object, index) => `${index + 1}.${object.name}`).join(' → ')}
              {mirrorLineIndexes.length > 1
                ? '；线对称：执行后选择轴'
                : mirrorAxisCandidate
                  ? `；线对称轴：${mirrorAxisCandidate.name}`
                  : ''}
              {centralPointIndexes.length > 1
                ? '；中心对称/旋转：执行后选择中心'
                : centralCenterCandidate
                  ? `；中心对称/旋转中心：${centralCenterCandidate.name}`
                  : ''}
            </p>
          )}
        </section>

        <section className="editor-panel-section">
          <div className="editor-section-head">
            <span>对象</span>
            <small>{activePlane.objects.length}</small>
          </div>
          <div className="editor-list editor-object-list">
            {activePlane.objects.length === 0 && (
              <p className="editor-empty">这个平面还没有对象。从下面的预制函数开始，或先添加一条辅助线。</p>
            )}
            {nonPointObjects.map((object) => (
              <button
                key={object.id}
                className={`editor-list-row editor-object-row ${
                  selectedObjectIds.includes(object.id) ? 'is-active' : ''
                }`}
                onClick={(event) => handleObjectRowClick(object.id, event)}
                title="单击选择；Ctrl/Shift 多选对象或线段；成组前请先多选对象"
              >
                <span className="editor-object-type">{getObjectSchema(object.type).label}</span>
                <span className="editor-object-name">{object.name}</span>
                <small>{Object.keys(object.strokeStyles).length > 0 ? '●' : ''}</small>
              </button>
            ))}
            {pointObjects.length > 0 && (
              <>
                <button
                  className="editor-list-row editor-points-folder"
                  onClick={() => setPointsExpanded((expanded) => !expanded)}
                  title="点对象统一归并在这里；单击展开/折叠"
                >
                  <span>{pointsExpanded ? '▾' : '▸'} 点（{pointObjects.length}）</span>
                  <small>{selectedPointCount > 0 ? `已选 ${selectedPointCount}` : ''}</small>
                </button>
                {pointsExpanded &&
                  pointObjects.map((object) => (
                    <button
                      key={object.id}
                      className={`editor-list-row editor-object-row editor-point-row ${
                        selectedObjectIds.includes(object.id) ? 'is-active' : ''
                      }`}
                      onClick={(event) => handleObjectRowClick(object.id, event)}
                      title="单击选择点；Ctrl/Shift 多选。双击视口中的点可拉出线段。"
                    >
                      <span className="editor-object-type">{getObjectSchema(object.type).label}</span>
                      <span className="editor-object-name">{object.name}</span>
                      <small>{Object.keys(object.strokeStyles).length > 0 ? '●' : ''}</small>
                    </button>
                  ))}
              </>
            )}
          </div>
        </section>

        <section className="editor-panel-section">
          <div className="editor-section-head">
            <span>预制函数</span>
            <small>点击添加</small>
          </div>
          {PALETTE_GROUPS.map((group) => (
            <div key={group.group} className="editor-palette-group">
              <div className="editor-palette-label">{group.label}</div>
              <div className="editor-palette-grid">
                {group.types.map((type) => {
                  const schema = getObjectSchema(type);
                  return (
                    <button
                      key={type}
                      className="editor-palette-button"
                      onClick={() => handleAddObject(type)}
                      title={`${schema.description}\n类型: ${type}`}
                    >
                      {schema.label}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </section>

        <section className="editor-panel-section">
          <div className="editor-section-head">
            <span>点与连图</span>
          </div>
          <div className="editor-chain-controls">
            <label className="editor-inline-field">
              <span>连接方式</span>
              <select
                value={chainMode}
                onChange={(event) => setChainMode(event.target.value)}
              >
                <option value="polygon">多边形</option>
                <option value="star">星形</option>
                <option value="fan">扇形</option>
                <option value="web">网状</option>
              </select>
            </label>
            <label className="editor-inline-field">
              <span>步长</span>
              <input
                type="number"
                min={1}
                max={16}
                value={chainStep}
                onChange={(event) => {
                  const parsed = Number(event.target.value);
                  if (Number.isFinite(parsed)) setChainStep(Math.max(1, Math.min(16, Math.round(parsed))));
                }}
              />
            </label>
            <button
              className="editor-button"
              disabled={!canCreateChain}
              onClick={handleCreateChain}
              title="Ctrl/Shift+点击多个点、交点或线上点后连成图案"
            >
              由所选点连图
            </button>
          </div>
          <p className="editor-hint">
            曲线交叉处：左键点击可直接生成/选择交点。Ctrl+左键多选对象，Shift+左键多选线段。
            程序输入中仍可用 <code>intersect</code> / <code>connect</code> 批量处理交点集。
          </p>
        </section>
      </aside>

      <main
        className={`editor-center ${timelineOpen ? 'has-timeline' : ''} ${
          consoleOpen ? 'is-console-open' : ''
        } ${
          consoleOpen && consoleTab === 'commands' ? 'is-commandlog-open' : ''
        }`}
      >
        <div className="editor-view-wrap">
          <canvas ref={canvasRef} className="editor-canvas" />
          <svg className="editor-pointer-overlay" aria-hidden="true">
            <line
              ref={rubberLineRef}
              className="editor-rubber-line"
              style={{ display: 'none' }}
            />
            <circle
              ref={hoverMarkerRef}
              className="editor-hover-marker"
              r={6}
              style={{ display: 'none' }}
            />
            <circle
              ref={anchorMarkerRef}
              className="editor-anchor-marker"
              r={5}
              style={{ display: 'none' }}
            />
          </svg>
          {quickCommandOpen && (
            <div
              className="editor-command-backdrop"
              onPointerDown={(event) => {
                if (event.target === event.currentTarget) closeQuickCommand();
              }}
            >
              <div className="editor-command-panel" role="dialog" aria-label="快速命令">
                <div className="editor-command-row">
                  <span className="editor-command-prompt">›</span>
                  <input
                    ref={quickCommandInputRef}
                    className="editor-command-input"
                    value={quickCommandText}
                    placeholder="输入命令，例如 point 0 0 / line 30 / circle 2"
                    spellCheck={false}
                    autoComplete="off"
                    onChange={(event) => {
                      quickCommandTextRef.current = event.target.value;
                      setQuickCommandText(event.target.value);
                      setQuickCommandError(null);
                      setQuickCommandChoices(null);
                    }}
                    onKeyDown={(event) => {
                      if (
                        quickCommandChoices &&
                        /^[1-9]$/.test(event.key)
                      ) {
                        const choice = quickCommandChoices.choices[Number(event.key) - 1];
                        if (choice) {
                          event.preventDefault();
                          executeQuickChoice(choice);
                          return;
                        }
                      }
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        if (quickCommandChoices) {
                          setQuickCommandError('请选择一个解：点击方案，或按 1 / 2。');
                          return;
                        }
                        executeQuickCommand();
                      } else if (event.key === 'Escape') {
                        event.preventDefault();
                        closeQuickCommand();
                      } else if (
                        event.key === 'Tab' &&
                        quickCommandHints?.suggestions[0]
                      ) {
                        event.preventDefault();
                        quickCommandTextRef.current = quickCommandHints.suggestions[0].insertText;
                        setQuickCommandText(quickCommandHints.suggestions[0].insertText);
                        setQuickCommandError(null);
                        setQuickCommandChoices(null);
                      }
                    }}
                  />
                  <span className="editor-command-keys">
                    {quickCommandChoices ? '点击方案或按 1 / 2 选择 · Esc 关闭' : 'Enter 执行 · Esc 关闭'}
                  </span>
                </div>
                {selectedObjectsOnActivePlane.length > 0 && (
                  <div
                    className="editor-command-selection"
                    title="几何命令会按此顺序自动使用已选对象"
                  >
                    <span className="editor-command-selection-label">
                      已选 {selectedObjectsOnActivePlane.length} 个对象
                    </span>
                    {selectedObjectsOnActivePlane.map((object, index) => (
                      <span
                        key={object.id}
                        className="editor-command-selection-chip"
                        title={getObjectSchema(object.type).label}
                      >
                        {index + 1}. {object.name}
                      </span>
                    ))}
                  </div>
                )}
                {quickCommandError && (
                  <div className="editor-command-error">{quickCommandError}</div>
                )}
                {quickCommandChoices && (
                  <div className="editor-command-choices">
                    <div className="editor-command-choices-title">
                      请选择（{quickCommandChoices.choices.length} 项）：
                    </div>
                    <div className="editor-command-choice-list">
                      {quickCommandChoices.choices.map((choice, index) => (
                        <button
                          key={choice.key}
                          className="editor-command-choice"
                          onClick={() => executeQuickChoice(choice)}
                          title={choice.detail}
                        >
                          <strong>
                            {index + 1}. {choice.label}
                          </strong>
                          {choice.detail && <span>{choice.detail}</span>}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {quickCommandHints && (
                  <div className="editor-command-hints">
                    <div className="editor-command-usage">{quickCommandHints.usage}</div>
                    {quickCommandHints.detail && (
                      <div className="editor-command-detail">{quickCommandHints.detail}</div>
                    )}
                    {quickCommandHints.suggestions.length > 0 && (
                      <div className="editor-command-suggestions">
                        {quickCommandHints.suggestions.map((suggestion) => (
                          <button
                            key={`${suggestion.label}|${suggestion.insertText}`}
                            className="editor-command-suggestion"
                            onClick={() => {
                              quickCommandTextRef.current = suggestion.insertText;
                              setQuickCommandText(suggestion.insertText);
                              setQuickCommandError(null);
                              setQuickCommandChoices(null);
                              requestAnimationFrame(() => {
                                quickCommandInputRef.current?.focus();
                                const length = suggestion.insertText.length;
                                quickCommandInputRef.current?.setSelectionRange(length, length);
                              });
                            }}
                            title={suggestion.detail}
                          >
                            <strong>{suggestion.label}</strong>
                            {suggestion.detail && <span>{suggestion.detail}</span>}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
          <div className="editor-tools">
            <button
              className={activeTool === 'select' ? 'is-active' : ''}
              onClick={() => setActiveTool('select')}
              title="选择线段/对象；曲线交叉处点击直接生成交点"
            >
              选择
            </button>
            <button
              className={activeTool === 'point' ? 'is-active' : ''}
              onClick={() => {
                setActiveTool('point');
                setMode('2d');
              }}
              title="2D 取点：点击空白处放自由点；靠近辅助线/曲线会吸附并创建随源曲线变化的线上点"
            >
              取点
            </button>
            <span>{activeTool === 'point' ? '取点工具' : '选择工具'}</span>
          </div>
          <div
            className={`editor-preview ${
              mode === '2d' && showPreview ? 'is-visible' : ''
            }`}
            title="3D 预览：按住拖动旋转，滚轮缩放"
          >
            <canvas ref={previewCanvasRef} className="editor-preview-canvas" />
            <span>{previewReady ? '3D 预览 · 拖动旋转' : '3D 预览初始化中…'}</span>
          </div>
          <div className="editor-view-hint">
            {pointFlowAnchor
              ? `从 ${pointFlowAnchor.label} 拉线：移动/点击确定末端（可吸附点或交点）；按空格输入命令（使用已选对象）；Esc 取消`
              : quickCommandOpen
                ? '快速命令：Enter 执行 · Tab 采用提示 · Esc 关闭'
                : activeTool === 'point'
              ? '取点：点击空白放点；靠近曲线/辅助线会吸附 · Ctrl+点击多选对象 · 双击空格归中'
              : '空格命令（自动使用已选对象） · 双击点连线 · 双击空格归中 · 交叉处显示交点 · 右键：2D 平移 / 3D 旋转 · Ctrl 多选对象 · Shift 多选线段 · Delete 删除 · R 重复 · Ctrl+C/V 复制粘贴 · F11 全屏预览'}
          </div>
          {!engineReady && !fatalError && (
            <div className="editor-veil">
              <span>正在初始化 WebGPU…</span>
            </div>
          )}
          {fatalError && (
            <div className="editor-veil editor-veil-error">
              <strong>WebGPU 初始化失败</strong>
              <span>{fatalError}</span>
            </div>
          )}
        </div>

        {timelineOpen && (
          <TimelinePanel
            timeline={document.timeline}
            time={timelineTime}
            playing={timelinePlaying}
            evaluation={timelineEvaluation}
            onApplyProgram={handleApplyTimelineProgram}
            onDurationChange={handleTimelineDurationChange}
            onLoopChange={handleTimelineLoopChange}
            onSpeedChange={handleTimelineSpeedChange}
            onTogglePlay={toggleTimelinePlayback}
            onReset={resetTimelineToStart}
            onSeek={seekTimelineTo}
            onClose={() => setTimelineOpen(false)}
          />
        )}

        {consoleOpen && (
        <section className="editor-console">
          <div className="editor-console-head">
            <div className="editor-console-tabs" role="tablist" aria-label="脚本与命令记录">
              <button
                className={`editor-console-tab ${consoleTab === 'script' ? 'is-active' : ''}`}
                role="tab"
                aria-selected={consoleTab === 'script'}
                onClick={() => setConsoleTab('script')}
              >
                脚本 / 日志
              </button>
              <button
                className={`editor-console-tab ${consoleTab === 'commands' ? 'is-active' : ''}`}
                role="tab"
                aria-selected={consoleTab === 'commands'}
                onClick={() => setConsoleTab('commands')}
              >
                命令记录（{commandLog.length}）
              </button>
            </div>
            {consoleTab === 'script' ? (
              <div className="editor-console-actions">
                <button
                  className="editor-button editor-button-small"
                  onClick={() => setCommandSource(EXAMPLE_SCRIPT)}
                >
                  示例
                </button>
                <button
                  className="editor-button editor-button-small"
                  onClick={() => appendConsole([COMMAND_HELP])}
                >
                  帮助
                </button>
                <button className="editor-button editor-button-primary editor-button-small" onClick={handleRunCommands}>
                  运行（Ctrl+Enter）
                </button>
              </div>
            ) : (
              <div className="editor-console-actions">
                <button
                  className="editor-button editor-button-small"
                  onClick={copyReplayScriptForPlane}
                  title="生成当前平面的自包含回放命令并复制到系统剪贴板；可在另一个平面运行"
                >
                  复制本面命令
                </button>
                <button
                  className="editor-button editor-button-small"
                  onClick={copyReplayScriptForSelection}
                  disabled={selectedObjectIds.length === 0}
                  title="生成选中对象（含依赖和组）的自包含回放命令并复制"
                >
                  复制选中命令
                </button>
                <button
                  className="editor-button editor-button-small"
                  onClick={copyHistoryForActivePlane}
                  title="复制当前平面已成功命令的原始记录（含选择上下文）"
                >
                  复制本面历史
                </button>
                <button
                  className="editor-button editor-button-small"
                  onClick={() => setCommandLog([])}
                  title="清空命令记录（不会撤销文档修改）"
                >
                  清空
                </button>
              </div>
            )}
          </div>
          {consoleTab === 'script' ? (
            <div className="editor-console-body">
              <textarea
                className="editor-console-input"
                value={commandSource}
                spellCheck={false}
                placeholder={'add circle radius=1.2\n# 支持 add / set / style / segstyle / chain / group / plane hinge ...'}
                onChange={(event) => setCommandSource(event.target.value)}
                onKeyDown={(event) => {
                  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                    event.preventDefault();
                    handleRunCommands();
                  }
                }}
              />
              <div className="editor-console-log" ref={consoleLogRef}>
                {consoleLines.map((line, index) => (
                  <div
                    key={`${index}-${line.slice(0, 24)}`}
                    className={line.startsWith('错误：') ? 'is-error' : undefined}
                  >
                    {line}
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="editor-commandlog" ref={commandLogRef}>
              {commandLog.length === 0 ? (
                <p className="editor-empty">
                  尚无成功命令记录。执行快速命令、按钮操作或复制/粘贴后，这里会记录成功的命令；可复制本面/选中对象的自包含回放命令。
                </p>
              ) : (
                commandLog.map((entry) => (
                  <div
                    key={entry.id}
                    className={`editor-commandlog-entry ${
                      entry.planeId === activePlaneId ? 'is-current' : ''
                    }`}
                  >
                    <div className="editor-commandlog-entry-head">
                      <span className="editor-commandlog-check">✓</span>
                      <span className="editor-commandlog-plane">
                        {document.planes.find((plane) => plane.id === entry.planeId)?.name ??
                          entry.planeName}
                      </span>
                      {entry.summary && (
                        <span className="editor-commandlog-summary">{entry.summary}</span>
                      )}
                      <button
                        className="editor-button editor-button-small"
                        onClick={() => copyCommandText(entry.commands)}
                      >
                        复制
                      </button>
                      <small>
                        {new Date(entry.timestamp).toLocaleTimeString('zh-CN', {
                          hour12: false,
                        })}
                      </small>
                    </div>
                    <pre>{entry.commands}</pre>
                  </div>
                ))
              )}
            </div>
          )}
        </section>
        )}
      </main>

      <aside className="editor-right">
        <section className="editor-panel-section">
          <div className="editor-section-head">
            <span>当前平面</span>
            <small>{activePlane.id}</small>
          </div>
          <label className="editor-param">
            <span>名称</span>
            <input
              type="text"
              value={activePlane.name}
              spellCheck={false}
              onChange={(event) => handlePlaneNameChange(event.target.value)}
            />
          </label>
          <div className="editor-plane-grid">
            {(
              [
                ['x', activePlane.origin[0], 'X'],
                ['y', activePlane.origin[1], 'Y'],
                ['z', activePlane.origin[2], 'Z'],
                ['yawDeg', activePlane.yawDeg, 'Yaw°'],
                ['tiltDeg', activePlane.tiltDeg, 'Tilt°'],
                ['rollDeg', activePlane.rollDeg, 'Roll°'],
              ] as const
            ).map(([key, value, label]) => (
              <label key={key} className="editor-plane-field">
                <span>{label}</span>
                <input
                  type="number"
                  step={0.01}
                  value={value}
                  onChange={(event) => {
                    const parsed = Number(event.target.value);
                    if (Number.isFinite(parsed)) handlePlaneNumberChange(key, parsed);
                  }}
                />
              </label>
            ))}
          </div>
          <p className="editor-hint">2D 视图始终沿当前平面的法线正交观察，因此平面旋转后仍可在平面本地坐标里编辑。</p>
        </section>

        {selectedGroup && groupBaseStyle && (
          <section className="editor-panel-section">
            <div className="editor-section-head">
              <span>组变换</span>
              <small>{selectedGroup.objectIds.length} 个对象</small>
            </div>
            <label className="editor-param">
              <span>组名</span>
              <input
                type="text"
                value={selectedGroup.name}
                spellCheck={false}
                onChange={(event) => handleGroupNameChange(event.target.value)}
              />
            </label>
            <div className="editor-plane-grid">
              {(
                [
                  ['pivotX', selectedGroup.pivotX, '枢轴 X'],
                  ['pivotY', selectedGroup.pivotY, '枢轴 Y'],
                  ['offsetX', selectedGroup.offsetX, '偏移 X'],
                  ['offsetY', selectedGroup.offsetY, '偏移 Y'],
                  ['rotationDeg', selectedGroup.rotationDeg, '旋转°'],
                  ['scale', selectedGroup.scale, '缩放'],
                ] as const
              ).map(([key, value, label]) => (
                <label key={key} className="editor-plane-field">
                  <span>{label}</span>
                  <input
                    type="number"
                    step={0.01}
                    value={value}
                    onChange={(event) => {
                      const parsed = Number(event.target.value);
                      if (Number.isFinite(parsed)) handleGroupNumberChange(key, parsed);
                    }}
                  />
                </label>
              ))}
            </div>
            <p className="editor-hint">
              整组统一平移/旋转/缩放；在对象列表里单独点选对象仍可编辑其自身参数。
            </p>
            <div className="editor-subhead">组内对象默认样式</div>
            <StyleEditor style={groupBaseStyle} onChange={handleGroupStyle} />
            <div className="editor-chain-controls">
              <button className="editor-button editor-button-small" onClick={handleUngroup}>
                解组
              </button>
              <button
                className="editor-button editor-button-small editor-danger"
                onClick={handleDeleteGroup}
              >
                删除组及成员
              </button>
            </div>
          </section>
        )}

        <section className="editor-panel-section">
          <div className="editor-section-head">
            <span>对象编辑</span>
            {primaryObject && (
              <div className="editor-section-actions">
                {(primaryObject.type === 'polygon' || primaryObject.type === 'rectangle') && (
                  <button
                    className="editor-button editor-button-small"
                    onClick={handleSyncCorners}
                    title="为旧对象补齐依赖的拐角点（新多边形已自动生成）"
                  >
                    补齐拐角点
                  </button>
                )}
                <button className="editor-button editor-button-small editor-danger" onClick={handleDeletePrimary}>
                  删除
                </button>
              </div>
            )}
          </div>
          {primaryObject ? (
            <>
              <div className="editor-selected-title">{objectLabel}</div>
              {referenceInfo && <div className="editor-reference">{referenceInfo}</div>}
              <div className="editor-equation" title="对象方程/解析描述">
                {objectEquation(primaryResolvedObject ?? primaryObject, document)}
              </div>
              <div className="editor-params">
                {visibleParamDefinitions(primaryObject).map((definition) => (
                  <ParamEditor
                    key={definition.key}
                    definition={definition}
                    value={primaryObject.params[definition.key] ?? definition.default}
                    timeline={timelineEvaluation}
                    onChange={(value) => handleParamChange(definition.key, value)}
                  />
                ))}
              </div>
              <p className="editor-hint">
                参数表达式：点击数值参数右侧的 <code>fx</code> 后可填写时间程序变量与{' '}
                <code>time</code>（如 <code>a</code>、<code>a*2</code>、<code>sin(time)</code>）。
                时间程序在顶栏“时间轴”中编辑与应用。
              </p>
              <div className="editor-subhead">对象默认样式（线段默认白色细线）</div>
              <StyleEditor style={primaryObject.style} onChange={handleObjectStyle} />
            </>
          ) : selectedObjectIds.length > 1 ? (
            <>
              <p className="editor-empty">
                已选择 {selectedObjectsOnActivePlane.length || selectedObjectIds.length} 个对象。参数编辑需要只选一个对象；可用下方样式统一修改对象默认样式，或点击“成组”统一变换。
              </p>
              {selectedObjectsOnActivePlane[0] && (
                <StyleEditor
                  style={selectedObjectsOnActivePlane[0].style}
                  onChange={handleSelectedObjectsStyle}
                />
              )}
            </>
          ) : (
            <p className="editor-empty">在对象列表中选择一个对象，或在视口左键点击线段。</p>
          )}
        </section>

        <section className="editor-panel-section">
          <div className="editor-section-head">
            <span>线段样式</span>
            <small>{selectedStrokes.length > 0 ? `${selectedStrokes.length} 段已选` : '未选择'}</small>
          </div>
          {selectedStrokes.length > 0 && firstSelectedStrokeStyle ? (
            <>
              <p className="editor-hint">
                线段覆盖优先于对象默认样式。左键选择；Shift+左键多选线段；Ctrl+左键多选对象；多边形、星形、点集连图的每条边都是独立线段。线上/交点对象会把曲线自动切成可选线段。
              </p>
              <StyleEditor
                style={firstSelectedStrokeStyle}
                onChange={handleSegmentStyle}
                onClear={handleClearSegmentStyle}
              />
            </>
          ) : (
            <p className="editor-empty">
              左键点击图案中的线段，即可为这一条线段单独设置颜色、线宽、辉光和不透明度。
            </p>
          )}
        </section>

        {evalInfo.errors.length > 0 && (
          <section className="editor-panel-section editor-error-section">
            <div className="editor-section-head">
              <span>构造错误</span>
              <small>{evalInfo.errors.length}</small>
            </div>
            {evalInfo.errors.map((error, index) => (
              <p key={`${index}-${error}`} className="editor-error-line">
                {error}
              </p>
            ))}
          </section>
        )}
      </aside>
      {fullscreenPreview && (
        <div
          ref={fullscreenOverlayRef}
          className={`editor-fullscreen-overlay${fullscreenDragging ? ' is-dragging' : ''}`}
          onPointerDown={onFullscreenPointerDown}
          onPointerMove={onFullscreenPointerMove}
          onPointerUp={finishFullscreenPointer}
          onPointerCancel={finishFullscreenPointer}
          onContextMenu={onFullscreenContextMenu}
        >
          <div className="editor-fullscreen-hint">
            拖动转向 · WASD 移动 · Q/E 升降 · Shift 加速 · 滚轮前后 · 空格 播放/暂停 · R 重置镜头 · Esc/F11 退出
          </div>
          <div className="editor-fullscreen-toolbar">
            <button
              type="button"
              className="editor-button editor-button-small editor-fullscreen-play"
              onClick={toggleTimelinePlayback}
            >
              {timelinePlaying ? '暂停' : '播放'}
            </button>
            <span className="editor-fullscreen-time">
              {timelineTime.toFixed(2)} / {document.timeline.duration.toFixed(2)}s
            </span>
            <button
              type="button"
              className="editor-button editor-button-ghost editor-button-small editor-fullscreen-reset-camera"
              onClick={resetFullscreenCamera}
              title="重置镜头 (R)"
            >
              重置镜头
            </button>
            <button
              type="button"
              className="editor-button editor-button-ghost editor-button-small editor-fullscreen-exit"
              onClick={exitFullscreenPreview}
              title="退出全屏 (Esc / F11)"
            >
              退出全屏
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function config2DHalfHeight(): number {
  return getCameraFraming('editor').halfHeight2D;
}
