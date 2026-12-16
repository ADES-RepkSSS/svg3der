/**
 * Ad-hoc UI smoke test against a running Electron editor launched with
 * --remote-debugging-port=<port>. Not part of the normal benchmark flow.
 */
import fs from 'node:fs';
import path from 'node:path';

const port = Number(process.argv[2] || 9335);
const artifactsDir = path.resolve('artifacts');
fs.mkdirSync(artifactsDir, { recursive: true });

const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const target = targets.find((candidate) => candidate.type === 'page');
if (!target) throw new Error('No page target found.');

const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener('open', resolve, { once: true });
  socket.addEventListener('error', reject, { once: true });
});

let nextId = 1;
const pending = new Map();
socket.addEventListener('message', (event) => {
  const message = JSON.parse(String(event.data));
  if (message.id && pending.has(message.id)) {
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(message.error.message));
    else resolve(message.result);
  }
  if (message.method === 'Page.javascriptDialogOpening') {
    const id = nextId++;
    socket.send(
      JSON.stringify({ id, method: 'Page.handleJavaScriptDialog', params: { accept: true } }),
    );
  }
});

function send(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression) {
  const result = await send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.exceptionDetails) {
    throw new Error(
      result.exceptionDetails.exception?.description ??
        result.exceptionDetails.text ??
        'Evaluation failed.',
    );
  }
  return result.result.value;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function screenshot(name) {
  const result = await send('Page.captureScreenshot', { format: 'png' });
  const targetPath = path.join(artifactsDir, name);
  fs.writeFileSync(targetPath, Buffer.from(result.data, 'base64'));
  console.log('screenshot', targetPath);
}

async function screenshotBuffer() {
  const result = await send('Page.captureScreenshot', { format: 'png' });
  return Buffer.from(result.data, 'base64');
}

async function reload() {
  await send('Page.reload', { ignoreCache: true });
  await sleep(2100);
}

async function waitForEngine() {
  for (let attempt = 0; attempt < 80; attempt++) {
    const ready = await evaluate(`Boolean(document.querySelector('.editor-app') && !document.querySelector('.editor-veil'))`);
    if (ready) return;
    await sleep(250);
  }
  throw new Error('Editor WebGPU engine did not become ready.');
}

async function clickButton(text, scope = 'body') {
  const clicked = await evaluate(`(() => {
    const root = document.querySelector(${JSON.stringify(scope)});
    if (!root) return false;
    const button = [...root.querySelectorAll('button')].find(
      (candidate) => candidate.textContent?.trim() === ${JSON.stringify(text)}
    );
    if (!button) return false;
    button.click();
    return true;
  })()`);
  if (!clicked) throw new Error(`Button not found: ${text} in ${scope}`);
  await sleep(350);
}

async function setScript(source) {
  const result = await evaluate(`(() => {
    const textarea = document.querySelector('.editor-console-input');
    if (!textarea) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(textarea, ${JSON.stringify(source)});
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  if (!result) throw new Error('Console textarea not found.');
  await sleep(200);
}

async function ensureConsoleOpen() {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const inputOpen = await evaluate(`Boolean(document.querySelector('.editor-console-input'))`);
    if (inputOpen) return;
    const hasConsole = await evaluate(`Boolean(document.querySelector('.editor-console'))`);
    if (!hasConsole) {
      await clickButton('脚本', '.editor-top-actions');
      await sleep(250);
      continue;
    }
    await evaluate(`(() => {
      const tab = [...document.querySelectorAll('.editor-console-tab')].find(
        (candidate) => candidate.textContent?.includes('脚本')
      );
      if (tab) tab.click();
    })()`);
    await sleep(250);
  }
  throw new Error('Script console did not open.');
}

async function openCommandLog() {
  const hasConsole = await evaluate(`Boolean(document.querySelector('.editor-console'))`);
  if (!hasConsole) {
    await clickButton('脚本', '.editor-top-actions');
    await sleep(250);
  }
  await evaluate(`(() => {
    const tab = [...document.querySelectorAll('.editor-console-tab')].find(
      (candidate) => candidate.textContent?.includes('命令记录')
    );
    if (tab) tab.click();
  })()`);
  await sleep(250);
}

async function readClipboard() {
  return evaluate('window.svg3der.readClipboardText()');
}

async function runScript(source) {
  await ensureConsoleOpen();
  await setScript(source);
  await clickButton('运行（Ctrl+Enter）', '.editor-console-actions');
  await sleep(800);
}

async function readSections() {
  return evaluate(`(() => {
    const sections = [...document.querySelectorAll('.editor-left .editor-panel-section')];
    const read = (title) => {
      const section = sections.find((candidate) =>
        [...candidate.querySelectorAll('.editor-section-head span')].some(
          (span) => span.textContent?.trim() === title
        )
      );
      if (!section) return [];
      return [...section.querySelectorAll('.editor-list-row')].map((row) => ({
        text: row.innerText.replace(/\\s+/g, ' ').trim(),
        active: row.classList.contains('is-active'),
      }));
    };
    return {
      planes: read('平面'),
      groups: read('组'),
      objects: read('对象'),
    };
  })()`);
}

async function readPointRows() {
  return evaluate(`[...document.querySelectorAll('.editor-point-row')].map((row) =>
    row.innerText.replace(/\\s+/g, ' ').trim()
  )`);
}

async function readState() {
  return evaluate(`(() => ({
    editor: Boolean(document.querySelector('.editor-app')),
    rightPanel: document.querySelector('.editor-right')?.innerText ?? '',
    consoleLog: document.querySelector('.editor-console-log')?.innerText ?? '',
    title: document.title,
    previewVisible: Boolean(document.querySelector('.editor-preview.is-visible')),
    previewSize: (() => {
      const canvas = document.querySelector('.editor-preview-canvas');
      return canvas ? [canvas.width, canvas.height, canvas.clientWidth, canvas.clientHeight] : null;
    })(),
    undoDisabled: [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === '撤销')?.disabled,
    redoDisabled: [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === '重做')?.disabled,
    cursor: getComputedStyle(document.querySelector('.editor-canvas')).cursor,
    commandOpen: Boolean(document.querySelector('.editor-command-panel')),
    commandUsage: document.querySelector('.editor-command-usage')?.innerText ?? '',
    commandDetail: document.querySelector('.editor-command-detail')?.innerText ?? '',
    commandSelection: document.querySelector('.editor-command-selection')?.innerText ?? '',
    commandChoices: [...document.querySelectorAll('.editor-command-choice')].map((el) =>
      el.innerText.replace(/\\s+/g, ' ').trim()
    ),
    consoleOpen: Boolean(document.querySelector('.editor-console')),
    consoleTab:
      document.querySelector('.editor-console-tab.is-active')?.textContent?.trim() ?? '',
    commandLogEntries: [...document.querySelectorAll('.editor-commandlog-entry')].map((el) =>
      el.innerText.replace(/\\s+/g, ' ').trim()
    ),
    commandLogText: document.querySelector('.editor-commandlog')?.innerText ?? '',
    fullscreenPreview:
      document.querySelector('.editor-app')?.classList.contains('is-fullscreen-preview') ?? false,
    overlayVisible: Boolean(document.querySelector('.editor-fullscreen-overlay')),
    fullscreenHint: document.querySelector('.editor-fullscreen-hint')?.innerText ?? '',
    fullscreenCamera: document.querySelector('.editor-fullscreen-overlay')?.dataset.camera ?? '',
    fullscreenTime: document.querySelector('.editor-fullscreen-time')?.innerText ?? '',
    fullscreenPlayText:
      document.querySelector('.editor-fullscreen-play')?.textContent?.trim() ?? '',
    topbarText: document.querySelector('.editor-topbar')?.innerText ?? '',
    topbarVisible: (() => {
      const bar = document.querySelector('.editor-topbar');
      return bar ? getComputedStyle(bar).display !== 'none' : false;
    })(),
    equation: document.querySelector('.editor-equation')?.innerText ?? '',
    hint: document.querySelector('.editor-view-hint')?.innerText ?? '',
    brandSub: document.querySelector('.editor-brand-sub')?.innerText ?? '',
    hasPointFolder: Boolean(document.querySelector('.editor-points-folder')),
    hasStarPolygonPalette: [...document.querySelectorAll('.editor-palette-button')].some(
      (button) => button.textContent?.trim() === '星形多边形'
    ),
    appErrors: [...document.querySelectorAll('.editor-error-line')].map((el) => el.textContent),
    timelineOpen: Boolean(document.querySelector('.editor-timeline')),
    timelineTime: document.querySelector('.editor-timeline-time')?.innerText ?? '',
    timelinePlaying:
      document.querySelector('.editor-timeline-play')?.textContent?.trim() === '暂停',
    timelineProgramDraft:
      document.querySelector('.editor-timeline-program-input')?.value ?? '',
    timelineVariables: [...document.querySelectorAll('.editor-timeline-variable')].map((el) =>
      el.innerText.replace(/\\s+/g, ' ').trim()
    ),
    timelineIssues: [...document.querySelectorAll('.editor-timeline-issues .editor-timeline-issue')].map(
      (el) => el.innerText.replace(/\\s+/g, ' ').trim()
    ),
    timelineApplyState:
      document.querySelector('.editor-timeline-apply-state')?.innerText ?? '',
    timelineDuration: document.querySelector('.editor-timeline-duration')?.value ?? '',
    timelineLoop: document.querySelector('.editor-timeline-loop')?.checked ?? null,
    timelineSpeed: document.querySelector('.editor-timeline-speed')?.value ?? '',
    paramRows: [...document.querySelectorAll('.editor-param[data-param-key]')].map((row) => ({
      key: row.dataset.paramKey ?? '',
      mode: row.dataset.paramMode ?? '',
      evalText: row.querySelector('.editor-param-eval')?.innerText ?? '',
      inputValue: row.querySelector('input[type=text],input[type=number]')?.value ?? '',
    })),
  }))()`);
}

async function canvasInfo() {
  return evaluate(`(() => {
    const rect = document.querySelector('.editor-canvas').getBoundingClientRect();
    const preview = document.querySelector('.editor-preview');
    return {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
      previewDisplay: preview ? getComputedStyle(preview).display : null,
    };
  })()`);
}

function localToViewport(info, localX, localY) {
  const scale = info.height / (2 * 2.05);
  return {
    x: info.left + info.width / 2 + localX * scale,
    y: info.top + info.height / 2 - localY * scale,
  };
}

async function clickViewport(point, modifiers = 0) {
  const common = {
    x: point.x,
    y: point.y,
    button: 'left',
    modifiers,
  };
  await send('Input.dispatchMouseEvent', {
    ...common,
    type: 'mouseMoved',
    buttons: 0,
  });
  await send('Input.dispatchMouseEvent', {
    ...common,
    type: 'mousePressed',
    buttons: 1,
    clickCount: 1,
  });
  await send('Input.dispatchMouseEvent', {
    ...common,
    type: 'mouseReleased',
    buttons: 0,
    clickCount: 1,
  });
  await sleep(450);
}

async function moveMouse(point) {
  await send('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: point.x,
    y: point.y,
    buttons: 0,
  });
  await sleep(250);
}

async function doubleClickViewport(point) {
  await moveMouse(point);
  for (const clickCount of [1, 2]) {
    await send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: point.x,
      y: point.y,
      button: 'left',
      buttons: 1,
      clickCount,
    });
    await send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: point.x,
      y: point.y,
      button: 'left',
      buttons: 0,
      clickCount,
    });
    await sleep(80);
  }
  await sleep(350);
}

async function dragViewport(from, to) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y, buttons: 0 });
  await send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: from.x,
    y: from.y,
    button: 'left',
    buttons: 1,
    clickCount: 1,
  });
  for (let step = 1; step <= 5; step++) {
    const t = step / 5;
    await send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: from.x + (to.x - from.x) * t,
      y: from.y + (to.y - from.y) * t,
      button: 'left',
      buttons: 1,
    });
    await sleep(40);
  }
  await send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: to.x,
    y: to.y,
    button: 'left',
    buttons: 0,
    clickCount: 1,
  });
  await sleep(550);
}

async function panViewport(from, to) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y, buttons: 0 });
  await send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: from.x,
    y: from.y,
    button: 'middle',
    buttons: 4,
    clickCount: 1,
  });
  for (let step = 1; step <= 5; step++) {
    const t = step / 5;
    await send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: from.x + (to.x - from.x) * t,
      y: from.y + (to.y - from.y) * t,
      button: 'middle',
      buttons: 4,
    });
    await sleep(40);
  }
  await send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: to.x,
    y: to.y,
    button: 'middle',
    buttons: 0,
    clickCount: 1,
  });
  await sleep(500);
}

async function ctrlClickPointRow(name) {
  const clicked = await evaluate(`(() => {
    const row = [...document.querySelectorAll('.editor-point-row')].find(
      (candidate) => candidate.innerText.includes(${JSON.stringify(name)})
    );
    if (!row) return false;
    row.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
    return true;
  })()`);
  if (!clicked) throw new Error(`Point row not found: ${name}`);
  await sleep(250);
}

async function clickPointRow(name) {
  const clicked = await evaluate(`(() => {
    const row = [...document.querySelectorAll('.editor-point-row')].find(
      (candidate) => candidate.innerText.includes(${JSON.stringify(name)})
    );
    if (!row) return false;
    row.click();
    return true;
  })()`);
  if (!clicked) throw new Error(`Point row not found: ${name}`);
  await sleep(300);
}

async function ctrlClickObjectRowByName(name) {
  const clicked = await evaluate(`(() => {
    const row = [...document.querySelectorAll('.editor-object-row')].find(
      (candidate) => candidate.innerText.includes(${JSON.stringify(name)})
    );
    if (!row) return false;
    row.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
    return true;
  })()`);
  if (!clicked) throw new Error(`Object row not found: ${name}`);
  await sleep(250);
}

async function pressKey(key, code, virtualKeyCode) {
  await send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key,
    code,
    windowsVirtualKeyCode: virtualKeyCode,
    nativeVirtualKeyCode: virtualKeyCode,
  });
  await send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key,
    code,
    windowsVirtualKeyCode: virtualKeyCode,
    nativeVirtualKeyCode: virtualKeyCode,
  });
  await sleep(450);
}

async function pressCombo(key, code, virtualKeyCode, modifiers = 2) {
  const common = {
    key,
    code,
    windowsVirtualKeyCode: virtualKeyCode,
    nativeVirtualKeyCode: virtualKeyCode,
    modifiers,
  };
  await send('Input.dispatchKeyEvent', { ...common, type: 'keyDown' });
  await send('Input.dispatchKeyEvent', { ...common, type: 'keyUp' });
  await sleep(450);
}

async function holdKey(key, code, virtualKeyCode, durationMs = 400) {
  const common = {
    key,
    code,
    windowsVirtualKeyCode: virtualKeyCode,
    nativeVirtualKeyCode: virtualKeyCode,
  };
  await send('Input.dispatchKeyEvent', { ...common, type: 'keyDown' });
  await sleep(durationMs);
  await send('Input.dispatchKeyEvent', { ...common, type: 'keyUp' });
  await sleep(250);
}

async function clickTimelineToggle() {
  const clicked = await evaluate(`(() => {
    const button = document.querySelector('.editor-top-timeline');
    if (!button) return false;
    button.click();
    return true;
  })()`);
  if (!clicked) throw new Error('Timeline topbar button not found.');
  await sleep(450);
}

async function setTimelineProgram(source) {
  const set = await evaluate(`(() => {
    const textarea = document.querySelector('.editor-timeline-program-input');
    if (!textarea) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(textarea, ${JSON.stringify(source)});
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  if (!set) throw new Error('Timeline program textarea not found.');
  await sleep(400);
}

async function clickTimelineApply() {
  const clicked = await evaluate(`(() => {
    const button = document.querySelector('.editor-timeline-apply');
    if (!button || button.disabled) return false;
    button.click();
    return true;
  })()`);
  if (!clicked) throw new Error('Timeline apply button not found or disabled.');
  await sleep(750);
}

async function setTimelineScrub(value) {
  const set = await evaluate(`(() => {
    const input = document.querySelector('.editor-timeline-scrub');
    if (!input) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(String(value))});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  if (!set) throw new Error('Timeline scrub input not found.');
  await sleep(600);
}

async function setTimelineDuration(value) {
  const set = await evaluate(`(() => {
    const input = document.querySelector('.editor-timeline-duration');
    if (!input) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(String(value))});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  if (!set) throw new Error('Timeline duration input not found.');
  await sleep(650);
}

async function clickTimelinePlay() {
  const clicked = await evaluate(`(() => {
    const button = document.querySelector('.editor-timeline-play');
    if (!button) return false;
    button.click();
    return true;
  })()`);
  if (!clicked) throw new Error('Timeline play button not found.');
  await sleep(220);
}

async function clickFx(key) {
  const clicked = await evaluate(`(() => {
    const row = document.querySelector('.editor-param[data-param-key=' + JSON.stringify(${JSON.stringify(key)}) + ']');
    const button = row?.querySelector('.editor-param-fx');
    if (!button || button.disabled) return false;
    button.click();
    return true;
  })()`);
  if (!clicked) throw new Error(`Parameter fx button not found for ${key}.`);
  await sleep(400);
}

async function setParamExpression(key, value) {
  const set = await evaluate(`(() => {
    const row = document.querySelector('.editor-param[data-param-key=' + JSON.stringify(${JSON.stringify(key)}) + ']');
    const input = row?.querySelector('.editor-param-expression-input');
    if (!input) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  if (!set) throw new Error(`Expression input not found for ${key}.`);
  await sleep(650);
}

async function addPalette(label) {
  const clicked = await evaluate(`(() => {
    const button = [...document.querySelectorAll('.editor-palette-button')].find(
      (candidate) => candidate.textContent?.trim() === ${JSON.stringify(label)}
    );
    if (!button) return false;
    button.click();
    return true;
  })()`);
  if (!clicked) throw new Error(`Palette button not found: ${label}`);
  await sleep(450);
}

async function clickListRow(sectionTitle, textSubstring) {
  const clicked = await evaluate(`(() => {
    const sections = [...document.querySelectorAll('.editor-left .editor-panel-section')];
    const section = sections.find((candidate) =>
      [...candidate.querySelectorAll('.editor-section-head span')].some(
        (span) => span.textContent?.trim() === ${JSON.stringify(sectionTitle)}
      )
    );
    if (!section) return false;
    const row = [...section.querySelectorAll('.editor-list-row')].find((candidate) =>
      candidate.innerText.includes(${JSON.stringify(textSubstring)})
    );
    if (!row) return false;
    row.click();
    return true;
  })()`);
  if (!clicked) throw new Error(`Row not found: ${sectionTitle} / ${textSubstring}`);
  await sleep(450);
}

async function ensurePointsExpanded() {
  const expanded = await evaluate(`document.querySelectorAll('.editor-point-row').length > 0`);
  if (expanded) return;
  const clicked = await evaluate(`(() => {
    const folder = document.querySelector('.editor-points-folder');
    if (!folder) return false;
    folder.click();
    return true;
  })()`);
  if (clicked) await sleep(300);
}

async function openQuickCommand() {
  await send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    code: 'Space',
    key: ' ',
    windowsVirtualKeyCode: 32,
    nativeVirtualKeyCode: 32,
  });
  await send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    code: 'Space',
    key: ' ',
    windowsVirtualKeyCode: 32,
    nativeVirtualKeyCode: 32,
  });
  await sleep(250);
}

async function setQuickCommand(source) {
  const set = await evaluate(`(() => {
    const input = document.querySelector('.editor-command-input');
    if (!input) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(source)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  if (!set) throw new Error('Quick command input not found.');
  await sleep(150);
}

async function pressEnter() {
  await send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    code: 'Enter',
    key: 'Enter',
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13,
  });
  await send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    code: 'Enter',
    key: 'Enter',
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13,
  });
  await sleep(600);
}

async function numberParamValue(label) {
  return evaluate(`(() => {
    const rows = [...document.querySelectorAll('.editor-right .editor-param')];
    const row = rows.find((candidate) => candidate.querySelector('span')?.textContent?.trim() === ${JSON.stringify(label)});
    return row?.querySelector('input[type=number]')?.value ?? null;
  })()`);
}

function parseLineCount(text) {
  const match = String(text).match(/([\d,]+)\s*线段/);
  return match ? Number(match[1].replace(/,/g, '')) : null;
}

await send('Runtime.enable');
await send('Page.enable');
await reload();
await waitForEngine();

let state = await readState();
if (!state.editor) throw new Error('Editor app did not render.');
if (state.appErrors.length > 0) throw new Error(`Initial errors: ${state.appErrors.join('; ')}`);
if (!state.cursor.includes('url(')) throw new Error('Custom crosshair cursor is not active.');
if (state.hasStarPolygonPalette) throw new Error('Star-polygon constructor should be removed from the palette.');
console.log('initial state OK', { title: state.title, previewVisible: state.previewVisible });

// 1. A new document has one empty plane, and heart parameters are editable.
let sections = await readSections();
if (sections.planes.length !== 1 || sections.objects.length !== 0) {
  throw new Error(`Expected one empty plane; got ${JSON.stringify(sections)}`);
}
await addPalette('心形线');
await sleep(400);
const scaleResult = await evaluate(`(() => {
  const rows = [...document.querySelectorAll('.editor-right .editor-param')];
  const row = rows.find((candidate) => candidate.querySelector('span')?.textContent?.trim() === '缩放');
  if (!row) return { ok: false, reason: 'no scale parameter' };
  const number = row.querySelector('input[type=number]');
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(number, '0.82');
  number.dispatchEvent(new Event('input', { bubbles: true }));
  return { ok: true };
})()`);
if (!scaleResult.ok) throw new Error(`Heart parameter missing: ${scaleResult.reason}`);
await sleep(600);
state = await readState();
const scaleValue = await evaluate(`(() => {
  const rows = [...document.querySelectorAll('.editor-right .editor-param')];
  const row = rows.find((candidate) => candidate.querySelector('span')?.textContent?.trim() === '缩放');
  return row?.querySelector('input[type=number]')?.value;
})()`);
if (scaleValue !== '0.82') throw new Error(`Heart scale did not update: ${scaleValue}`);
if (state.appErrors.length > 0) throw new Error(`Heart evaluation errors: ${state.appErrors.join('; ')}`);
await screenshot('editor-v2-heart.png');
console.log('heart parameter edit OK');

// 2. Two lines -> direct intersection click -> Ctrl multi-select -> group -> undo/redo.
await reload();
await waitForEngine();
await runScript(
  [
    'add line name=lineA x1=-1 y1=-1 x2=1 y2=1',
    'add line name=lineB x1=-1 y1=1 x2=1 y2=-1',
  ].join('\n'),
);
sections = await readSections();
if (sections.objects.length !== 2) throw new Error(`Expected two lines, got ${JSON.stringify(sections.objects)}`);
let info = await canvasInfo();
const center = localToViewport(info, 0, 0);
await clickViewport(center);
await sleep(500);
await ensurePointsExpanded();
sections = await readSections();
if (!sections.objects.some((row) => row.text.includes('交点'))) {
  throw new Error(`Direct intersection click did not create a point: ${JSON.stringify(sections.objects)}`);
}
state = await readState();
if (!state.rightPanel.includes('交点')) throw new Error('Intersection object was not selected.');
await screenshot('editor-v2-intersection.png');
await clickViewport(center);
sections = await readSections();
if (sections.objects.filter((row) => row.text.includes('交点')).length !== 1) {
  throw new Error(`Clicking an existing intersection duplicated it: ${JSON.stringify(sections.objects)}`);
}
console.log('direct intersection click OK');

await clickViewport(localToViewport(info, 0.5, 0.5));
await clickViewport(localToViewport(info, -0.5, 0.5), 2); // Ctrl
await sleep(400);
sections = await readSections();
const activeObjects = sections.objects.filter((row) => row.active);
if (activeObjects.length !== 2) throw new Error(`Ctrl+click did not select two objects: ${JSON.stringify(activeObjects)}`);
const groupEnabled = await evaluate(`(() => {
  const button = [...document.querySelectorAll('button')].find((candidate) => candidate.textContent?.trim() === '成组');
  return Boolean(button && !button.disabled);
})()`);
if (!groupEnabled) throw new Error('Group button is not enabled for two selected objects.');
await clickButton('成组', '.editor-left');
await sleep(500);
sections = await readSections();
if (sections.groups.length !== 1) throw new Error(`Group was not created: ${JSON.stringify(sections.groups)}`);
state = await readState();
if (!state.rightPanel.includes('组变换')) throw new Error('Group transform panel is missing.');
await screenshot('editor-v2-group.png');
console.log('Ctrl multi-select + group OK');

await pressCombo('z', 'KeyZ', 90);
await sleep(300);
sections = await readSections();
if (sections.groups.length !== 0) throw new Error('Undo did not remove the group.');
await pressCombo('y', 'KeyY', 89);
await sleep(300);
sections = await readSections();
if (sections.groups.length !== 1) throw new Error('Redo did not restore the group.');
console.log('undo/redo OK');

await clickListRow('组', 'group');
const groupTransform = await evaluate(`(() => {
  const sections = [...document.querySelectorAll('.editor-right .editor-panel-section')];
  const section = sections.find((candidate) => candidate.querySelector('.editor-section-head')?.textContent?.includes('组变换'));
  if (!section) return { ok: false };
  const field = [...section.querySelectorAll('.editor-plane-field')].find(
    (candidate) => candidate.querySelector('span')?.textContent?.trim() === '偏移 X'
  );
  if (!field) return { ok: false, reason: 'no offset field' };
  const input = field.querySelector('input');
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(input, '0.3');
  input.dispatchEvent(new Event('input', { bubbles: true }));
  return { ok: true };
})()`);
if (!groupTransform.ok) throw new Error('Group offset control missing.');
await sleep(500);
console.log('group transform edit OK');

// 3. Helper guide + point tool snapping + plane from helper line.
await runScript('add guide name=guideA x1=-1.5 y1=0 x2=1.5 y2=0');
await sleep(500);
await clickButton('取点', '.editor-tools');
info = await canvasInfo();
await clickViewport(localToViewport(info, 0.8, 0.05));
await sleep(600);
await ensurePointsExpanded();
sections = await readSections();
if (!sections.objects.some((row) => row.text.includes('线上点'))) {
  throw new Error(`Point tool did not create a point: ${JSON.stringify(sections.objects)}`);
}
state = await readState();
if (!state.rightPanel.includes('线上点 ·')) throw new Error('New curve point was not selected.');
if (!state.rightPanel.includes('依附：guideA')) {
  throw new Error('Point tool did not create a point dependent on the helper line.');
}
const tValue = await evaluate(`(() => {
  const rows = [...document.querySelectorAll('.editor-right .editor-param')];
  const row = rows.find((candidate) => candidate.querySelector('span')?.textContent?.trim() === '沿曲线位置');
  return row?.querySelector('input[type=number]')?.value;
})()`);
if (!tValue) throw new Error('Curve point did not expose its curve parameter.');
await screenshot('editor-v2-point.png');
console.log('point tool snap OK');

await clickListRow('对象', 'guideA');
const hingeEnabled = await evaluate(`(() => {
  const button = [...document.querySelectorAll('button')].find((candidate) => candidate.textContent?.trim() === '由辅助线建平面');
  return Boolean(button && !button.disabled);
})()`);
if (!hingeEnabled) throw new Error('Plane-from-guide button is not enabled.');
await clickButton('由辅助线建平面', '.editor-left');
await sleep(800);
sections = await readSections();
if (sections.planes.length !== 2) throw new Error(`Hinge did not add a plane: ${JSON.stringify(sections.planes)}`);
console.log('plane from helper line OK');

// 4. 3D view, add a plane in 3D, and check the 2D 3D-preview inset.
await clickButton('3D 场景', '.editor-top-actions');
await sleep(700);
await clickButton('+ 新建', '.editor-left');
await sleep(700);
sections = await readSections();
if (sections.planes.length !== 3) throw new Error(`Adding a plane in 3D failed: ${JSON.stringify(sections.planes)}`);
state = await readState();
if (state.previewVisible) throw new Error('3D preview should be hidden in 3D mode.');
await screenshot('editor-v2-3d.png');
console.log('3D add plane OK');

await clickButton('2D 平面', '.editor-top-actions');
await sleep(900);
state = await readState();
if (!state.previewVisible) throw new Error('3D preview is not visible in 2D mode.');
if (!state.previewSize || state.previewSize[0] <= 1 || state.previewSize[1] <= 1) {
  throw new Error(`3D preview canvas was not rendered: ${JSON.stringify(state.previewSize)}`);
}
await screenshot('editor-v2-preview.png');
console.log('3D preview inset OK');

// 5. Space quick command uses selected objects; live hints and equation panel.
await reload();
await waitForEngine();
info = await canvasInfo();
await clickViewport(localToViewport(info, 1.6, -1.6));
await openQuickCommand();
state = await readState();
if (!state.commandOpen) throw new Error('Space did not open the quick command panel.');
await setQuickCommand('point 0.5 0.5 name=qCenter');
await pressEnter();
state = await readState();
if (state.commandOpen) throw new Error('Quick command panel did not close after Enter.');
if (!state.rightPanel.includes('qCenter')) {
  throw new Error(`Quick command did not create/select qCenter: ${state.rightPanel}`);
}
await openQuickCommand();
state = await readState();
if (!state.commandSelection.includes('qCenter')) {
  throw new Error(`Quick command did not show the newly selected point: ${state.commandSelection}`);
}
await setQuickCommand('circle 0.8 name=qCircle');
state = await readState();
if (!state.commandUsage.includes('圆')) {
  throw new Error(`Quick command hints did not update for circle: ${state.commandUsage}`);
}
if (state.commandUsage.includes('radius=') || state.commandDetail.includes('x=')) {
  throw new Error('Quick command hints should use positional arguments, not x=/radius= declarations.');
}
await screenshot('editor-v4-selection-command.png');
await pressEnter();
state = await readState();
if (state.commandOpen) throw new Error('Quick command panel did not close after Enter.');
sections = await readSections();
if (!sections.objects.some((row) => row.text.includes('qCircle'))) {
  throw new Error(`Selection-driven circle command did not create qCircle: ${JSON.stringify(sections.objects)}`);
}
if (!state.equation.includes('以 qCenter 为圆心')) {
  throw new Error(`Equation panel did not describe the point-centred circle: ${state.equation}`);
}
console.log('selection-driven quick command + equation OK');

await addPalette('自由线段');
await sleep(350);
const guideClicked = await evaluate(`(() => {
  const toggle = document.querySelector('.editor-right .editor-guide-toggle input[type=checkbox]');
  if (!toggle) return false;
  toggle.click();
  return true;
})()`);
if (!guideClicked) throw new Error('Guide toggle was not found.');
await sleep(350);
state = await readState();
if (!state.rightPanel.includes('紫色辅助线')) {
  throw new Error('Guide toggle did not switch the style editor to guide mode.');
}
await screenshot('editor-v3-guide.png');
console.log('guide style toggle OK');

// 6. Points are grouped in the object list and use small markers.
await runScript('add point name=ptGroupA x=0.2 y=0.2\nadd point name=ptGroupB x=0.5 y=0.3');
await sleep(500);
state = await readState();
if (!state.hasPointFolder) throw new Error('Point folder was not created in the object list.');
sections = await readSections();
if (sections.objects.some((row) => row.text.includes('ptGroupA'))) {
  throw new Error('Point rows should be collapsed by default.');
}
await ensurePointsExpanded();
sections = await readSections();
if (!sections.objects.some((row) => row.text.includes('ptGroupA'))) {
  throw new Error('Expanding the point folder did not reveal the point rows.');
}
await clickListRow('对象', 'ptGroupA');
const markerRadius = await numberParamValue('标记半径');
if (!markerRadius || Number(markerRadius) > 0.03) {
  throw new Error(`Point marker is still too large: ${markerRadius}`);
}
console.log('point grouping + small markers OK');

// Polygon corners become dependent point objects.
await reload();
await waitForEngine();
await addPalette('正多边形');
await sleep(500);
state = await readState();
if (!state.hasPointFolder) throw new Error('Polygon corners were not exposed as a point folder.');
if (!state.rightPanel.includes('多边形')) {
  throw new Error('Adding a polygon should select the polygon, not an auto-created vertex point.');
}
sections = await readSections();
if (!sections.objects.some((row) => row.text.includes('点（6）'))) {
  throw new Error(`Expected six polygon corner points: ${JSON.stringify(sections.objects)}`);
}
await ensurePointsExpanded();
sections = await readSections();
if (!sections.objects.some((row) => row.text.includes('顶点'))) {
  throw new Error('Vertex point rows were not created for the polygon.');
}
console.log('polygon corner points OK');

// 7. Hover reveals an uncreated intersection; double-click a point and draw to it.
await reload();
await waitForEngine();
await runScript(
  [
    'add point name=flowStart x=-1.5 y=0',
    'add line name=hoverA x1=-1 y1=-1 x2=1 y2=1',
    'add line name=hoverB x1=-1 y1=1 x2=1 y2=-1',
  ].join('\n'),
);
await sleep(500);
info = await canvasInfo();
await moveMouse(localToViewport(info, 0, 0));
const hoverVisible = await evaluate(
  `getComputedStyle(document.querySelector('.editor-hover-marker')).display !== 'none'`,
);
if (!hoverVisible) throw new Error('Hovering an uncreated intersection did not reveal it.');
await screenshot('editor-v3-hover.png');
await doubleClickViewport(localToViewport(info, -1.5, 0));
state = await readState();
if (!state.hint.includes('从 flowStart 拉线')) {
  throw new Error(`Double-clicking a point did not start line flow: ${state.hint}`);
}
await clickViewport(localToViewport(info, 0, 0));
state = await readState();
if (!state.rightPanel.includes('线段 ·')) {
  throw new Error('Point-flow line to an uncreated intersection did not create a line.');
}
if (!state.equation.includes('连接 flowStart')) {
  throw new Error(`Point-flow segment is not point-based/dependent: ${state.equation}`);
}
sections = await readSections();
const pointFolderRow = sections.objects.find((row) => row.text.includes('点（'));
if (!pointFolderRow || !pointFolderRow.text.includes('点（2）')) {
  throw new Error(
    `Connecting to an uncreated intersection should auto-objectify the endpoint: ${pointFolderRow?.text}`,
  );
}
await screenshot('editor-v3-line-flow.png');
console.log('hover intersection + double-click line flow OK');

// 8. Space uses the current selection (the double-clicked point) as the centre.
await reload();
await waitForEngine();
await runScript('add point name=anchorP x=0.6 y=0.4');
await sleep(500);
info = await canvasInfo();
await doubleClickViewport(localToViewport(info, 0.6, 0.4));
await openQuickCommand();
state = await readState();
if (!state.commandOpen) throw new Error('Space after double-clicking a point did not open the command panel.');
if (!state.commandSelection.includes('anchorP')) {
  throw new Error(`Quick command did not use the selected point: ${state.commandSelection}`);
}
const hadCenterChip = await evaluate(`Boolean(document.querySelector('.editor-command-anchor'))`);
if (hadCenterChip) throw new Error('Legacy double-click centre chip should not be present.');
await setQuickCommand('circle 0.4 name=centerCircle');
await pressEnter();
state = await readState();
if (!state.rightPanel.includes('centerCircle')) {
  throw new Error('Selection-driven circle command did not create/select centerCircle.');
}
if (!state.equation.includes('以 anchorP 为圆心') || !state.equation.includes('0.4')) {
  throw new Error(`Circle equation did not use the selected point centre: ${state.equation}`);
}
await screenshot('editor-v4-selection-circle.png');
console.log('selected point + Space circle command OK');

// 8b. Selection-driven three-point circle and dragging a source point must
// update the dependent circle in the live editor.
await reload();
await waitForEngine();
await runScript(
  [
    'add point name=uiA x=-1 y=0',
    'add point name=uiB x=1 y=0',
    'add point name=uiC x=0 y=1',
  ].join('\n'),
);
await sleep(500);
info = await canvasInfo();
await clickViewport(localToViewport(info, 1.7, -1.7));
await ensurePointsExpanded();
await ctrlClickPointRow('uiA');
await ctrlClickPointRow('uiB');
await ctrlClickPointRow('uiC');
await openQuickCommand();
state = await readState();
if (!state.commandSelection.includes('uiA') || !state.commandSelection.includes('uiC')) {
  throw new Error(`Selected points were not passed to the command: ${state.commandSelection}`);
}
await setQuickCommand('circle');
state = await readState();
if (!state.commandUsage.includes('外接圆')) {
  throw new Error(`Three-point hint did not describe the circumcircle: ${state.commandUsage}`);
}
await setQuickCommand('circle name=uiCircum');
await pressEnter();
state = await readState();
if (!state.rightPanel.includes('uiCircum') || !state.equation.includes('外接圆')) {
  throw new Error(`Three-point circle was not created: ${state.rightPanel}`);
}
if (state.appErrors.length > 0) throw new Error(`Three-point circle errors: ${state.appErrors.join('; ')}`);
await clickViewport(localToViewport(info, 1.7, -1.7));
await sleep(300);
state = await readState();
const lineCountBeforeDrag = parseLineCount(state.brandSub);
await dragViewport(
  localToViewport(info, -1, 0),
  localToViewport(info, -2, 1),
);
state = await readState();
const pointX = await numberParamValue('X');
const pointY = await numberParamValue('Y');
if (pointX === null || pointY === null) {
  throw new Error('Dragging a free point did not select/update the point.');
}
if (Math.abs(Number(pointX) + 2) > 0.08 || Math.abs(Number(pointY) - 1) > 0.08) {
  throw new Error(`Point drag ended at unexpected coordinates: ${pointX}, ${pointY}`);
}
if (state.appErrors.length > 0) throw new Error(`Point drag produced errors: ${state.appErrors.join('; ')}`);
await openCommandLog();
await sleep(350);
state = await readState();
if (!state.commandLogText.includes('拖动自由点') || !state.commandLogText.includes('set ui')) {
  throw new Error(`Point drag was not recorded as a command: ${state.commandLogText}`);
}
await ensureConsoleOpen();
await sleep(250);
await screenshot('editor-v4-drag-dependency.png');
await clickViewport(localToViewport(info, 1.7, -1.7));
await sleep(300);
state = await readState();
const lineCountAfterDrag = parseLineCount(state.brandSub);
if (
  lineCountBeforeDrag === null ||
  lineCountAfterDrag === null ||
  lineCountBeforeDrag === lineCountAfterDrag
) {
  throw new Error(
    `Dependent circle did not re-tessellate after moving its source point: ${lineCountBeforeDrag} -> ${lineCountAfterDrag}`,
  );
}
await pressCombo('z', 'KeyZ', 90);
await sleep(500);
state = await readState();
const lineCountAfterUndo = parseLineCount(state.brandSub);
if (lineCountAfterUndo !== lineCountBeforeDrag) {
  throw new Error(
    `Undo after point drag did not restore the dependent geometry: ${lineCountBeforeDrag} -> ${lineCountAfterUndo}`,
  );
}
console.log('selection-driven 3-point circle + dynamic point drag OK');

// 9. Point-chain lines can be intersected by direct clicking again.
await reload();
await waitForEngine();
await runScript(
  [
    'add point name=pcA x=-1 y=-1',
    'add point name=pcB x=0 y=1',
    'add point name=pcC x=1 y=-1',
    'chain pcA pcB pcC mode=polygon name=pcChain',
    'add line name=pcCross x1=-1 y1=0.25 x2=1 y2=0.25',
  ].join('\n'),
);
await sleep(500);
info = await canvasInfo();
await clickViewport(localToViewport(info, -0.375, 0.25));
state = await readState();
if (!state.rightPanel.includes('pcChain')) {
  throw new Error('Direct click on a point-chain line did not create an intersection point.');
}
await ensurePointsExpanded();
sections = await readSections();
if (!sections.objects.some((row) => row.text.includes('交点'))) {
  throw new Error('Point-chain intersection point row was not created.');
}
await screenshot('editor-v3-chain-intersection.png');
console.log('point-chain intersection OK');

// 10. Dragging the 3D preview rotates it.
await reload();
await waitForEngine();
await runScript('circle radius=1.2 name=previewShape');
await sleep(500);
const previewRect = await evaluate(`(() => {
  const canvas = document.querySelector('.editor-preview-canvas');
  if (!canvas) return null;
  const rect = canvas.getBoundingClientRect();
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
})()`);
if (!previewRect) throw new Error('Preview canvas missing.');
const previewCenter = {
  x: previewRect.left + previewRect.width / 2,
  y: previewRect.top + previewRect.height / 2,
};
await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: previewCenter.x, y: previewCenter.y, buttons: 0 });
await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: previewCenter.x, y: previewCenter.y, button: 'left', buttons: 1, clickCount: 1 });
await sleep(80);
const previewDragging = await evaluate(`document.querySelector('.editor-preview').classList.contains('is-dragging')`);
if (!previewDragging) throw new Error('3D preview did not enter drag state.');
await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: previewCenter.x + 28, y: previewCenter.y + 12, button: 'left', buttons: 1 });
await sleep(160);
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: previewCenter.x + 28, y: previewCenter.y + 12, button: 'left', buttons: 0, clickCount: 1 });
await sleep(250);
const previewReleased = await evaluate(`!document.querySelector('.editor-preview').classList.contains('is-dragging')`);
if (!previewReleased) throw new Error('3D preview stuck in drag state.');
await screenshot('editor-v3-preview-drag.png');
console.log('3D preview drag OK');

// 11. Double-tap Space recenters the view; double-clicking empty canvas must not.
await reload();
await waitForEngine();
await addPalette('自由圆');
await sleep(500);
info = await canvasInfo();
await clickViewport(localToViewport(info, 1.7, -1.7));
await sleep(300);
const outsidePoint = { x: 20, y: 20 };
await send('Input.dispatchMouseEvent', {
  type: 'mouseMoved',
  x: outsidePoint.x,
  y: outsidePoint.y,
  buttons: 0,
});
await sleep(400);
const beforeScreenshot = await screenshotBuffer();
const viewCenter = localToViewport(info, 0, 0);
await panViewport(viewCenter, { x: viewCenter.x + 90, y: viewCenter.y + 40 });
await send('Input.dispatchMouseEvent', {
  type: 'mouseMoved',
  x: outsidePoint.x,
  y: outsidePoint.y,
  buttons: 0,
});
await sleep(400);
const pannedScreenshot = await screenshotBuffer();
if (pannedScreenshot.equals(beforeScreenshot)) {
  throw new Error('Middle-button pan did not change the rendered view.');
}
const blankViewportPoint = {
  x: info.left + info.width * 0.1,
  y: info.top + info.height * 0.9,
};
const blankTarget = await evaluate(`(() => {
  const el = document.elementFromPoint(${blankViewportPoint.x}, ${blankViewportPoint.y});
  return el ? el.className : null;
})()`);
if (blankTarget !== 'editor-canvas') {
  throw new Error(`The "blank" double-click target is not the canvas: ${blankTarget}`);
}
await doubleClickViewport(blankViewportPoint);
await send('Input.dispatchMouseEvent', {
  type: 'mouseMoved',
  x: outsidePoint.x,
  y: outsidePoint.y,
  buttons: 0,
});
await sleep(400);
const afterBlankDoubleClick = await screenshotBuffer();
if (!afterBlankDoubleClick.equals(pannedScreenshot)) {
  throw new Error('Double-clicking empty canvas must not recenter the view.');
}
await send('Input.dispatchKeyEvent', {
  type: 'keyDown',
  code: 'Space',
  key: ' ',
  windowsVirtualKeyCode: 32,
  nativeVirtualKeyCode: 32,
});
await send('Input.dispatchKeyEvent', {
  type: 'keyUp',
  code: 'Space',
  key: ' ',
  windowsVirtualKeyCode: 32,
  nativeVirtualKeyCode: 32,
});
await sleep(140);
await send('Input.dispatchKeyEvent', {
  type: 'keyDown',
  code: 'Space',
  key: ' ',
  windowsVirtualKeyCode: 32,
  nativeVirtualKeyCode: 32,
});
await send('Input.dispatchKeyEvent', {
  type: 'keyUp',
  code: 'Space',
  key: ' ',
  windowsVirtualKeyCode: 32,
  nativeVirtualKeyCode: 32,
});
await sleep(700);
state = await readState();
if (state.commandOpen) throw new Error('Double-tap Space did not close the command panel.');
await send('Input.dispatchMouseEvent', {
  type: 'mouseMoved',
  x: outsidePoint.x,
  y: outsidePoint.y,
  buttons: 0,
});
await sleep(400);
const afterRecenterScreenshot = await screenshotBuffer();
if (!afterRecenterScreenshot.equals(beforeScreenshot)) {
  throw new Error('Double-tap Space did not restore the recentered view.');
}
console.log('double-tap Space recenter + blank double-click no recenter OK');

// 12. Circle two-solution chooser, then rectangle/ellipse construction commands.
await reload();
await waitForEngine();
await runScript(
  ['add point name=chA x=0 y=0', 'add point name=chB x=1 y=0'].join('\n'),
);
await sleep(400);
info = await canvasInfo();
await clickViewport(localToViewport(info, 1.7, -1.7));
await ensurePointsExpanded();
await ctrlClickPointRow('chA');
await ctrlClickPointRow('chB');
await openQuickCommand();
state = await readState();
if (!state.commandSelection.includes('chA') || !state.commandSelection.includes('chB')) {
  throw new Error(`Two-point selection was not passed to circle: ${state.commandSelection}`);
}
await setQuickCommand('circle 1.2');
await pressEnter();
state = await readState();
if (!state.commandOpen) {
  throw new Error('Two-point circle with radius should keep the panel open for a solution choice.');
}
if (state.commandChoices.length !== 2) {
  throw new Error(`Expected two circle solutions, got: ${JSON.stringify(state.commandChoices)}`);
}
if (!state.commandChoices[0].includes('上') || !state.commandChoices[1].includes('下')) {
  throw new Error(`Horizontal circle solution labels should be above/below: ${JSON.stringify(state.commandChoices)}`);
}
sections = await readSections();
if (sections.objects.some((row) => row.text.includes('圆'))) {
  throw new Error('A circle was created before choosing a solution.');
}
await screenshot('editor-v5-circle-choice.png');
const circleChoiceClicked = await evaluate(`(() => {
  const button = document.querySelector('.editor-command-choice');
  if (!button) return false;
  button.click();
  return true;
})()`);
if (!circleChoiceClicked) throw new Error('Circle solution button was not found.');
await sleep(700);
state = await readState();
if (state.commandOpen) throw new Error('Circle command panel did not close after choosing a solution.');
if (!state.equation.includes('过 chA') || !state.equation.includes('1.2')) {
  throw new Error(`Chosen circle was not created as expected: ${state.equation}`);
}
console.log('circle two-solution chooser OK');

// R repeats the last command with the new selection and the same radius/side.
await runScript(
  ['add point name=chC x=0 y=2', 'add point name=chD x=1 y=2'].join('\n'),
);
await sleep(500);
info = await canvasInfo();
await clickViewport(localToViewport(info, 1.7, -1.7));
await ensurePointsExpanded();
await ctrlClickPointRow('chC');
await ctrlClickPointRow('chD');
await pressKey('r', 'KeyR', 82);
await sleep(500);
state = await readState();
if (!state.consoleLog.includes('已重复上一次操作：circle 1.2')) {
  throw new Error(`R did not repeat the last circle command: ${state.consoleLog}`);
}
if (!state.equation.includes('过 chC') || !state.equation.includes('1.2')) {
  throw new Error(`R did not apply the same radius to the new points: ${state.equation}`);
}
console.log('R repeat (new selection, same values/choice) OK');

await reload();
await waitForEngine();
await runScript(
  [
    'add point name=q1 x=-2 y=0',
    'add point name=q2 x=2 y=0',
    'add point name=q3 x=0 y=1',
  ].join('\n'),
);
await sleep(400);
info = await canvasInfo();
await clickViewport(localToViewport(info, 1.7, -1.7));
await ensurePointsExpanded();
await ctrlClickPointRow('q1');
await ctrlClickPointRow('q2');
await ctrlClickPointRow('q3');
await openQuickCommand();
await setQuickCommand('rectangle');
state = await readState();
if (!state.commandUsage.includes('第三点')) {
  throw new Error(`Three-point rectangle hint was not shown: ${state.commandUsage}`);
}
await pressEnter();
state = await readState();
if (!state.rightPanel.includes('矩形') || !state.equation.includes('由 q3 决定另一边')) {
  throw new Error(`Three-point rectangle was not created correctly: ${state.equation}`);
}
await clickViewport(localToViewport(info, 1.7, -1.7));
await ensurePointsExpanded();
await ctrlClickPointRow('q1');
await ctrlClickPointRow('q2');
await ctrlClickPointRow('q3');
await openQuickCommand();
await setQuickCommand('ellipse');
state = await readState();
if (!state.commandUsage.includes('焦点')) {
  throw new Error(`Three-point ellipse hint was not shown: ${state.commandUsage}`);
}
await pressEnter();
state = await readState();
if (!state.rightPanel.includes('椭圆') || !state.equation.includes('焦点')) {
  throw new Error(`Three-point ellipse was not created correctly: ${state.equation}`);
}
if (state.appErrors.length > 0) throw new Error(`Rectangle/ellipse errors: ${state.appErrors.join('; ')}`);
await screenshot('editor-v5-rectangle-ellipse.png');
console.log('rectangle + ellipse commands OK');

// 13. New plane creation from an intersection line and a point.
await reload();
await waitForEngine();
await runScript(
  [
    'add guide name=planeLine x1=-1.5 y1=0 x2=1.5 y2=0',
    'add point name=planePoint x=0.5 y=0',
  ].join('\n'),
);
await sleep(400);
info = await canvasInfo();
await clickViewport(localToViewport(info, 1.7, -1.7));
await ensurePointsExpanded();
await clickListRow('对象', 'planeLine');
await ctrlClickPointRow('planePoint');
const newPlaneEnabled = await evaluate(`(() => {
  const button = [...document.querySelectorAll('button')].find(
    (candidate) => candidate.textContent?.trim() === '由交线与点建平面'
  );
  return Boolean(button && !button.disabled);
})()`);
if (!newPlaneEnabled) throw new Error('Plane-from-line-and-point button is not enabled.');
const dihedralDefault = await evaluate(`(() => {
  const label = [...document.querySelectorAll('.editor-left .editor-plane-field, .editor-left .editor-inline-field')].find(
    (candidate) => candidate.querySelector('span')?.textContent?.trim() === '二面角°'
  );
  return label?.querySelector('input[type=number]')?.value ?? null;
})()`);
if (String(dihedralDefault) !== '90') {
  throw new Error(`Default dihedral angle should be 90°, got ${dihedralDefault}`);
}
await screenshot('editor-v5-plane-selection.png');
await clickButton('由交线与点建平面', '.editor-left');
await sleep(900);
sections = await readSections();
if (sections.planes.length !== 2) {
  throw new Error(`Plane from line+point did not create a plane: ${JSON.stringify(sections.planes)}`);
}
state = await readState();
if (!state.consoleLog.includes('由交线 planeLine 和点 planePoint 创建新平面（二面角 90°')) {
  throw new Error(`Plane creation message missing: ${state.consoleLog}`);
}
if (!state.consoleLog.includes('中心为所选点')) {
  throw new Error('Point on the intersection line should become the plane centre exactly.');
}
if (!sections.objects.some((row) => row.text.includes('交线'))) {
  throw new Error('The new plane should contain its auto plane-intersection line.');
}
await clickListRow('对象', '交线');
state = await readState();
if (!state.rightPanel.includes('交线') || !state.rightPanel.includes('#ff4d4f')) {
  throw new Error(`Auto intersection line should default to red: ${state.rightPanel}`);
}
const intersectionGuideClicked = await evaluate(`(() => {
  const toggle = document.querySelector('.editor-right .editor-guide-toggle input[type=checkbox]');
  if (!toggle) return false;
  toggle.click();
  return true;
})()`);
if (!intersectionGuideClicked) throw new Error('Intersection-line guide toggle was not found.');
await sleep(500);
state = await readState();
if (!state.rightPanel.includes('紫色辅助线')) {
  throw new Error(`Intersection line did not switch to the purple guide style: ${state.rightPanel}`);
}
await screenshot('editor-v7-intersection-guide.png');
await evaluate(`(() => {
  const toggle = document.querySelector('.editor-right .editor-guide-toggle input[type=checkbox]');
  if (toggle) toggle.click();
})()`);
await sleep(500);
state = await readState();
if (!state.rightPanel.includes('#ff4d4f')) {
  throw new Error(`Turning guide off did not restore the red intersection line: ${state.rightPanel}`);
}
const planeRenamed = await evaluate(`(() => {
  const section = [...document.querySelectorAll('.editor-right .editor-panel-section')].find(
    (candidate) => candidate.querySelector('.editor-section-head')?.textContent?.includes('当前平面')
  );
  const input = section?.querySelector('.editor-param input[type=text]');
  if (!input) return false;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(input, 'planeRenamed');
  input.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
})()`);
if (!planeRenamed) throw new Error('Plane name input was not found.');
await sleep(600);
sections = await readSections();
if (!sections.planes.some((row) => row.text.includes('planeRenamed'))) {
  throw new Error(`Plane rename did not apply: ${JSON.stringify(sections.planes)}`);
}
state = await readState();
if (!state.equation.includes('planeRenamed')) {
  throw new Error(`Intersection equation did not follow the plane rename: ${state.equation}`);
}
const planeOriginEdited = await evaluate(`(() => {
  const field = [...document.querySelectorAll('.editor-right .editor-plane-field')].find(
    (candidate) => candidate.querySelector('span')?.textContent?.trim() === 'X'
  );
  const input = field?.querySelector('input');
  if (!input) return false;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(input, '0.75');
  input.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
})()`);
if (!planeOriginEdited) throw new Error('Plane X field was not found.');
await sleep(600);
const planeOriginValue = await evaluate(`(() => {
  const field = [...document.querySelectorAll('.editor-right .editor-plane-field')].find(
    (candidate) => candidate.querySelector('span')?.textContent?.trim() === 'X'
  );
  return field?.querySelector('input')?.value ?? null;
})()`);
if (planeOriginValue !== '0.75') {
  throw new Error(`Plane origin edit did not persist: ${planeOriginValue}`);
}
state = await readState();
if (state.appErrors.length > 0) {
  throw new Error(`Plane transform edit produced errors: ${state.appErrors.join('; ')}`);
}
await screenshot('editor-v5-plane-from-line-point.png');
console.log('plane from line + point UI OK');

// 14. Mirrored line segments are individually selectable and guidable;
// central symmetry is available from the symmetry buttons.
await reload();
await waitForEngine();
await runScript(
  [
    'add line name=mgLine x1=1 y1=0 x2=3 y2=0',
    'add line name=mgAxis x1=0 y1=-2 x2=0 y2=2',
    'add point name=mgSplit x=2 y=0',
    'add point name=mgCenter x=0 y=0',
    'add point name=mgSource x=1 y=1',
  ].join('\n'),
);
await sleep(400);
info = await canvasInfo();
await clickViewport(localToViewport(info, 1.7, -1.7));
await clickListRow('对象', 'mgAxis');
await ctrlClickObjectRowByName('mgLine');
const mirrorEnabled = await evaluate(`(() => {
  const button = [...document.querySelectorAll('button')].find(
    (candidate) => candidate.textContent?.trim() === '线对称（镜像）'
  );
  return Boolean(button && !button.disabled);
})()`);
if (!mirrorEnabled) throw new Error('Line symmetry button is not enabled for axis + line.');
await clickButton('线对称（镜像）', '.editor-left');
await sleep(500);
state = await readState();
if (!state.commandOpen || state.commandChoices.length !== 2) {
  throw new Error(
    `Multiple selected lines should prompt for an axis: ${JSON.stringify(state.commandChoices)}`,
  );
}
const mirrorChoiceClicked = await evaluate(`(() => {
  const buttons = [...document.querySelectorAll('.editor-command-choice')];
  const button = buttons.find((candidate) => candidate.innerText.includes('mgAxis'));
  if (!button) return false;
  button.click();
  return true;
})()`);
if (!mirrorChoiceClicked) throw new Error('Mirror axis choice for mgAxis was not found.');
await sleep(800);
state = await readState();
if (!state.consoleLog.includes('已关于 mgAxis 创建镜像')) {
  throw new Error(`Mirror action did not run: ${state.consoleLog}`);
}
sections = await readSections();
if (!sections.objects.some((row) => row.text.includes('镜像'))) {
  throw new Error(`Mirrored object row missing: ${JSON.stringify(sections.objects)}`);
}
await clickViewport(localToViewport(info, -1.5, 0));
await sleep(550);
state = await readState();
if (!state.rightPanel.includes('1 段已选')) {
  throw new Error('A single segment of the mirrored line could not be selected.');
}
const segmentGuideBefore = await evaluate(`(() => {
  const section = [...document.querySelectorAll('.editor-right .editor-panel-section')].find(
    (candidate) => candidate.querySelector('.editor-section-head span')?.textContent?.trim() === '线段样式'
  );
  const toggle = section?.querySelector('.editor-guide-toggle input[type=checkbox]');
  return toggle ? toggle.checked : null;
})()`);
if (segmentGuideBefore !== false) {
  throw new Error(`Mirrored segment should not be a guide before toggling: ${segmentGuideBefore}`);
}
const segmentGuideClicked = await evaluate(`(() => {
  const section = [...document.querySelectorAll('.editor-right .editor-panel-section')].find(
    (candidate) => candidate.querySelector('.editor-section-head span')?.textContent?.trim() === '线段样式'
  );
  const toggle = section?.querySelector('.editor-guide-toggle input[type=checkbox]');
  if (!toggle) return false;
  toggle.click();
  return true;
})()`);
if (!segmentGuideClicked) throw new Error('Segment guide toggle was not found.');
await sleep(400);
const segmentGuideAfter = await evaluate(`(() => {
  const section = [...document.querySelectorAll('.editor-right .editor-panel-section')].find(
    (candidate) => candidate.querySelector('.editor-section-head span')?.textContent?.trim() === '线段样式'
  );
  const toggle = section?.querySelector('.editor-guide-toggle input[type=checkbox]');
  return { checked: toggle ? toggle.checked : null, text: section?.innerText ?? '' };
})()`);
if (segmentGuideAfter.checked !== true || !segmentGuideAfter.text.includes('紫色辅助线')) {
  throw new Error(`Segment guide toggling failed: ${JSON.stringify(segmentGuideAfter)}`);
}
await screenshot('editor-v5-mirror-segment-guide.png');
console.log('mirror + single segment guide OK');

await ensurePointsExpanded();
await clickListRow('对象', 'mgCenter');
await ctrlClickPointRow('mgSource');
const centralEnabled = await evaluate(`(() => {
  const button = [...document.querySelectorAll('button')].find(
    (candidate) => candidate.textContent?.trim() === '中心对称'
  );
  return Boolean(button && !button.disabled);
})()`);
if (!centralEnabled) throw new Error('Central symmetry button is not enabled for center + point.');
await clickButton('中心对称', '.editor-left');
await sleep(500);
state = await readState();
if (!state.commandOpen || state.commandChoices.length !== 2) {
  throw new Error(
    `Multiple selected points should prompt for a centre: ${JSON.stringify(state.commandChoices)}`,
  );
}
const centralChoiceClicked = await evaluate(`(() => {
  const buttons = [...document.querySelectorAll('.editor-command-choice')];
  const button = buttons.find((candidate) => candidate.innerText.includes('mgCenter'));
  if (!button) return false;
  button.click();
  return true;
})()`);
if (!centralChoiceClicked) throw new Error('Central symmetry centre choice for mgCenter was not found.');
await sleep(800);
state = await readState();
if (!state.consoleLog.includes('已关于 mgCenter 创建中心对称')) {
  throw new Error(`Central symmetry action did not run: ${state.consoleLog}`);
}
sections = await readSections();
if (!sections.objects.some((row) => row.text.includes('中心对称点'))) {
  throw new Error(`Central mirror point row missing: ${JSON.stringify(sections.objects)}`);
}
await screenshot('editor-v5-central-symmetry.png');
console.log('central symmetry button OK');

// 15. Rotation once, R repeat with a changed selection, and full rotational symmetry.
await reload();
await waitForEngine();
await runScript(
  [
    'add point name=rotCenter x=0 y=0',
    'add point name=rotPointSource x=0 y=2',
    'add guide name=rotSource x1=1 y1=0 x2=2 y2=0',
    'add guide name=rotSource2 x1=0 y1=2 x2=0 y2=3',
  ].join('\n'),
);
await sleep(500);
info = await canvasInfo();
await clickViewport(localToViewport(info, 1.7, -1.7));
await ensurePointsExpanded();
await clickListRow('对象', 'rotSource');
await ctrlClickPointRow('rotCenter');
const rotationDefault = await evaluate(`(() => {
  const field = [...document.querySelectorAll('.editor-left .editor-inline-field')].find(
    (candidate) => candidate.querySelector('span')?.textContent?.trim() === '旋转角°'
  );
  return field?.querySelector('input[type=number]')?.value ?? null;
})()`);
if (String(rotationDefault) !== '90') {
  throw new Error(`Default rotation angle should be 90°, got ${rotationDefault}`);
}
const rotateOnceEnabled = await evaluate(`(() => {
  const button = [...document.querySelectorAll('button')].find(
    (candidate) => candidate.textContent?.trim() === '旋转一次'
  );
  return Boolean(button && !button.disabled);
})()`);
if (!rotateOnceEnabled) throw new Error('Rotate-once button is not enabled.');
await clickButton('旋转一次', '.editor-left');
await sleep(800);
state = await readState();
if (!state.consoleLog.includes('已围绕 rotCenter 旋转 90°')) {
  throw new Error(`Rotate-once action did not run: ${state.consoleLog}`);
}
if (!state.equation.includes('绕 rotCenter 旋转 90°')) {
  throw new Error(`Rotated copy equation is wrong: ${state.equation}`);
}
// Select a different source only; R reuses the remembered center and angle.
await clickListRow('对象', 'rotSource2');
await pressKey('r', 'KeyR', 82);
await sleep(600);
state = await readState();
if (!state.consoleLog.includes('已重复上一次操作：rotate 90')) {
  throw new Error(`R did not repeat rotate 90: ${state.consoleLog}`);
}
if (!state.equation.includes('rotSource2') || !state.equation.includes('绕 rotCenter 旋转 90°')) {
  throw new Error(`R did not reuse center/angle on the new source: ${state.equation}`);
}
sections = await readSections();
if (sections.objects.filter((row) => row.text.includes('旋转')).length < 2) {
  throw new Error(`R did not create a second rotated copy: ${JSON.stringify(sections.objects)}`);
}
await screenshot('editor-v6-rotate-once-repeat.png');

// Point sources are role candidates too; when only sources are selected, R
// must keep the remembered centre instead of treating the source as a centre.
await clickPointRow('rotPointSource');
await pressKey('r', 'KeyR', 82);
await sleep(600);
state = await readState();
if (!state.equation.includes('rotPointSource') || !state.equation.includes('绕 rotCenter 旋转 90°')) {
  throw new Error(`R with a point source did not reuse the remembered centre: ${state.equation}`);
}
console.log('R repeat with point source + remembered centre OK');

await ensurePointsExpanded();
await clickListRow('对象', 'rotSource');
await ctrlClickPointRow('rotCenter');
const orbitEnabled = await evaluate(`(() => {
  const button = [...document.querySelectorAll('button')].find(
    (candidate) => candidate.textContent?.trim() === '旋转对称（整圈）'
  );
  return Boolean(button && !button.disabled);
})()`);
if (!orbitEnabled) throw new Error('Full rotational symmetry button is not enabled.');
await clickButton('旋转对称（整圈）', '.editor-left');
await sleep(1000);
state = await readState();
if (!state.consoleLog.includes('整圈旋转对称（4 等分，共 3 个副本）')) {
  throw new Error(`Full rotational symmetry did not run: ${state.consoleLog}`);
}
sections = await readSections();
if (sections.objects.filter((row) => row.text.includes('旋转对称')).length < 3) {
  throw new Error(`Expected three rotational symmetry copies: ${JSON.stringify(sections.objects)}`);
}
if (state.appErrors.length > 0) {
  throw new Error(`Rotational symmetry produced errors: ${state.appErrors.join('; ')}`);
}
await screenshot('editor-v6-rotational-symmetry.png');
console.log('rotation once + R repeat + full rotational symmetry OK');

// 16. Copy/paste (same plane, cross-plane, whole plane), command journal,
// command replay, New File and fullscreen preview.
await reload();
await waitForEngine();
state = await readState();
if (
  state.topbarText.includes('打开') ||
  state.topbarText.includes('保存') ||
  state.topbarText.includes('撤销') ||
  state.topbarText.includes('重做')
) {
  throw new Error(
    `Open/save/undo buttons should be in the native menu, not the topbar: ${state.topbarText}`,
  );
}
await runScript(
  [
    'add point name=cpA x=-1 y=0',
    'add point name=cpB x=1 y=0',
    'add guide name=cpAxis x1=0 y1=-1 x2=0 y2=1',
    'add circle name=cpCircle cx=0 cy=0 radius=0.8',
  ].join('\n'),
);
await sleep(500);
await runScript('select cpA cpB\ncircle 1.2 left name=cpDep');
await sleep(700);
sections = await readSections();
for (const expected of ['cpAxis', 'cpCircle', 'cpDep']) {
  if (!sections.objects.some((row) => row.text.includes(expected))) {
    throw new Error(`Copy setup did not create ${expected}: ${JSON.stringify(sections.objects)}`);
  }
}
state = await readState();
if (state.appErrors.length > 0) {
  throw new Error(`Copy setup produced errors: ${state.appErrors.join('; ')}`);
}
await clickListRow('对象', 'cpDep');
await evaluate('document.activeElement?.blur?.()');
await pressCombo('c', 'KeyC', 67);
await sleep(600);
const selectionScript = await readClipboard();
if (
  !selectionScript.includes('object add type=geoCircle name=cpDep') ||
  !selectionScript.includes('object add type=point name=cpA') ||
  !selectionScript.includes('object add type=point name=cpB')
) {
  throw new Error(`Copy did not include dependencies in the clipboard script: ${selectionScript}`);
}
await pressCombo('v', 'KeyV', 86);
await sleep(1000);
sections = await readSections();
await ensurePointsExpanded();
const samePlanePointRows = await readPointRows();
for (const expected of ['cpA_copy', 'cpB_copy']) {
  if (!samePlanePointRows.some((row) => row.includes(expected))) {
    throw new Error(`Same-plane paste did not create point ${expected}: ${JSON.stringify(samePlanePointRows)}`);
  }
}
if (!sections.objects.some((row) => row.text.includes('cpDep_copy'))) {
  throw new Error(`Same-plane paste did not create cpDep_copy: ${JSON.stringify(sections.objects)}`);
}
console.log('same-plane copy/paste + dependency closure OK');

await runScript('plane add name=cpPlane');
await sleep(800);
await evaluate('document.activeElement?.blur?.()');
await pressCombo('v', 'KeyV', 86);
await sleep(1000);
sections = await readSections();
await ensurePointsExpanded();
const crossPlanePointRows = await readPointRows();
for (const expected of ['cpA', 'cpB']) {
  if (!crossPlanePointRows.some((row) => row.includes(expected))) {
    throw new Error(`Cross-plane paste did not create point ${expected}: ${JSON.stringify(crossPlanePointRows)}`);
  }
}
if (!sections.objects.some((row) => row.text.includes('cpDep'))) {
  throw new Error(`Cross-plane paste did not create cpDep: ${JSON.stringify(sections.objects)}`);
}
state = await readState();
if (state.appErrors.length > 0) {
  throw new Error(`Cross-plane paste produced errors: ${state.appErrors.join('; ')}`);
}
await screenshot('editor-v7-cross-plane-paste.png');
console.log('cross-plane copy/paste OK');

await clickListRow('平面', 'main');
await sleep(400);
await evaluate('document.activeElement?.blur?.()');
await pressCombo('c', 'KeyC', 67, 10);
await sleep(600);
const planeContentScript = await readClipboard();
if (!planeContentScript.includes('object add type=geoCircle name=cpDep')) {
  throw new Error(`Whole-plane content copy did not build a command script: ${planeContentScript}`);
}
await runScript('plane add name=cpTarget');
await sleep(800);
await evaluate('document.activeElement?.blur?.()');
await pressCombo('v', 'KeyV', 86, 10);
await sleep(1200);
sections = await readSections();
await ensurePointsExpanded();
const planePastePointRows = await readPointRows();
for (const expected of ['cpA', 'cpB', 'cpA_copy']) {
  if (!planePastePointRows.some((row) => row.includes(expected))) {
    throw new Error(`Whole-plane content paste did not create point ${expected}: ${JSON.stringify(planePastePointRows)}`);
  }
}
for (const expected of ['cpDep', 'cpCircle', 'cpDep_copy']) {
  if (!sections.objects.some((row) => row.text.includes(expected))) {
    throw new Error(`Whole-plane content paste did not create ${expected}: ${JSON.stringify(sections.objects)}`);
  }
}
console.log('whole-plane content copy/paste OK');

await clickListRow('平面', 'main');
await sleep(400);
await runScript('copyplane');
await sleep(1300);
sections = await readSections();
const copiedPlaneRow = sections.planes.find((row) => row.active);
if (!copiedPlaneRow || !copiedPlaneRow.text.includes('main_copy')) {
  throw new Error(`Copying a plane as a new plane failed: ${JSON.stringify(sections.planes)}`);
}
if (!sections.objects.some((row) => row.text.includes('cpDep'))) {
  throw new Error(`New copied plane is missing objects: ${JSON.stringify(sections.objects)}`);
}
if (!sections.objects.some((row) => row.text.includes('cpDep_copy'))) {
  throw new Error(`New copied plane is missing copied objects: ${JSON.stringify(sections.objects)}`);
}
console.log('whole-plane copy as new plane OK');

await openCommandLog();
await sleep(500);
state = await readState();
if (!state.consoleTab.includes('命令记录')) {
  throw new Error(`Command journal tab did not open: ${state.consoleTab}`);
}
if (state.commandLogEntries.length < 5) {
  throw new Error(`Command journal is missing entries: ${JSON.stringify(state.commandLogEntries)}`);
}
if (!state.commandLogText.includes('circle 1.2 left name=cpDep')) {
  throw new Error(`Command journal did not record the quick/script construction: ${state.commandLogText}`);
}
if (!state.commandLogText.includes('object add type=geoCircle name=cpDep')) {
  throw new Error(`Command journal did not record the copy/paste replay commands: ${state.commandLogText}`);
}
await screenshot('editor-v7-command-journal.png');
console.log('command journal OK');

// Copy the current plane's self-contained replay script, then execute it in a
// brand new plane.
await clickListRow('平面', 'main');
await sleep(400);
await clickButton('复制本面命令', '.editor-console-actions');
await sleep(500);
const replayScript = await readClipboard();
if (
  !replayScript.includes('object add type=geoCircle name=cpDep') ||
  !replayScript.includes('object add type=point name=cpA')
) {
  throw new Error(`Copy-plane replay script is incomplete: ${replayScript}`);
}
await runScript('plane add name=replayPlane');
await sleep(800);
await setScript(replayScript);
await clickButton('运行（Ctrl+Enter）', '.editor-console-actions');
await sleep(1600);
sections = await readSections();
await ensurePointsExpanded();
const replayPointRows = await readPointRows();
for (const expected of ['cpA', 'cpB', 'cpA_copy']) {
  if (!replayPointRows.some((row) => row.includes(expected))) {
    throw new Error(`Replaying commands in another plane did not create point ${expected}: ${JSON.stringify(replayPointRows)}`);
  }
}
for (const expected of ['cpDep', 'cpCircle', 'cpDep_copy']) {
  if (!sections.objects.some((row) => row.text.includes(expected))) {
    throw new Error(`Replaying commands in another plane did not create ${expected}: ${JSON.stringify(sections.objects)}`);
  }
}
state = await readState();
if (state.appErrors.length > 0) {
  throw new Error(`Command replay produced errors: ${state.appErrors.join('; ')}`);
}
await screenshot('editor-v7-replayed-plane.png');
console.log('command replay in another plane OK');

// New File via Ctrl+N (accept the unsaved-changes confirmation automatically).
await evaluate('document.activeElement?.blur?.()');
await pressCombo('n', 'KeyN', 78);
await sleep(1100);
state = await readState();
sections = await readSections();
if (sections.planes.length !== 1 || sections.objects.length !== 0) {
  throw new Error(`New File did not reset the document: ${JSON.stringify(sections)}`);
}
if (state.consoleOpen) throw new Error('New File should close the console panel.');
if (state.commandLogEntries.length !== 0) {
  throw new Error(`New File should clear command history: ${JSON.stringify(state.commandLogEntries)}`);
}
if (!state.title.includes('未命名工程')) {
  throw new Error(`New File title is unexpected: ${state.title}`);
}
console.log('New File OK');

// Timeline: program editing, variables, fx parameter expressions and playback.
await runScript('add circle name=tlCircle cx=0 cy=0 radius=0.8');
await sleep(500);
await clickTimelineToggle();
await sleep(300);
state = await readState();
if (!state.timelineOpen) throw new Error('Timeline panel did not open.');
if (state.timelineTime !== '0.00 / 10.00s') {
  throw new Error(`Timeline initial time is unexpected: ${state.timelineTime}`);
}
if (state.timelineLoop !== false) throw new Error('Timeline should not loop by default.');

// An invalid draft shows errors and cannot be applied.
await setTimelineProgram('if time > {');
state = await readState();
if (!state.timelineIssues.some((issue) => issue.includes('程序草稿'))) {
  throw new Error(`Timeline draft errors were not shown: ${JSON.stringify(state.timelineIssues)}`);
}
const applyDisabled = await evaluate(`Boolean(document.querySelector('.editor-timeline-apply')?.disabled)`);
if (!applyDisabled) throw new Error('Apply must be disabled for an invalid timeline program.');

const timelineProgram = [
  '# animated radius',
  'amp = 0.7 + 0.4 * sin(time)',
  'if time > 3 {',
  '  amp = 1.3',
  '}',
].join('\n');
await setTimelineProgram(timelineProgram);
await clickTimelineApply();
await sleep(400);
state = await readState();
if (state.timelineIssues.length > 0) {
  throw new Error(`Timeline program issues after apply: ${JSON.stringify(state.timelineIssues)}`);
}
if (!state.timelineVariables.some((row) => row.includes('amp') && row.includes('0.7'))) {
  throw new Error(`Timeline variables were not computed: ${JSON.stringify(state.timelineVariables)}`);
}
if (!state.timelineProgramDraft.includes('amp = 0.7')) {
  throw new Error('Timeline program draft was not applied.');
}

// Ctrl+Enter applies the draft as well (with a harmless comment edit).
const programWithComment = `${timelineProgram}\n# applied with ctrl+enter`;
await setTimelineProgram(programWithComment);
await evaluate(`document.querySelector('.editor-timeline-program-input')?.focus()`);
await pressCombo('Enter', 'Enter', 13, 2);
await sleep(700);
state = await readState();
if (!state.timelineProgramDraft.includes('# applied with ctrl+enter')) {
  throw new Error('Ctrl+Enter did not apply the timeline program.');
}
if (state.timelineIssues.length > 0) {
  throw new Error(`Ctrl+Enter timeline issues: ${JSON.stringify(state.timelineIssues)}`);
}

// Use a timeline variable in a numeric parameter via fx.
await clickListRow('对象', 'tlCircle');
await sleep(400);
await clickFx('radius');
await setParamExpression('radius', 'amp');
state = await readState();
let radiusRow = state.paramRows.find((row) => row.key === 'radius');
if (!radiusRow || radiusRow.mode !== 'expression') {
  throw new Error(`Radius fx mode did not activate: ${JSON.stringify(state.paramRows)}`);
}
if (!radiusRow.evalText.includes('= 0.7')) {
  throw new Error(`Radius expression did not evaluate at t=0: ${JSON.stringify(radiusRow)}`);
}
await setTimelineScrub(4);
state = await readState();
radiusRow = state.paramRows.find((row) => row.key === 'radius');
if (!state.timelineTime.includes('4.00')) {
  throw new Error(`Scrubbing to 4s failed: ${state.timelineTime}`);
}
if (!radiusRow || !radiusRow.evalText.includes('= 1.3')) {
  throw new Error(`Radius expression did not follow the program at t=4: ${JSON.stringify(radiusRow)}`);
}

// Play / pause and time advance.
await setTimelineScrub(0);
await clickTimelinePlay();
await sleep(850);
state = await readState();
if (!state.timelinePlaying) throw new Error('Timeline did not start playing.');
const playingTime = Number.parseFloat(state.timelineTime);
if (!(playingTime > 0.25)) {
  throw new Error(`Timeline time did not advance while playing: ${state.timelineTime}`);
}
await clickTimelinePlay();
await sleep(400);
state = await readState();
if (state.timelinePlaying) throw new Error('Timeline did not pause.');
const pausedTime = Number.parseFloat(state.timelineTime);
await sleep(400);
state = await readState();
if (Math.abs(Number.parseFloat(state.timelineTime) - pausedTime) > 0.05) {
  throw new Error('Timeline kept advancing after pause.');
}

await setTimelineDuration(6);
state = await readState();
if (state.timelineDuration !== '6') {
  throw new Error(`Timeline duration edit did not apply: ${state.timelineDuration}`);
}
if (state.timelineLoop !== false) throw new Error('Timeline loop default changed unexpectedly.');
await screenshot('editor-v8-timeline.png');

await openCommandLog();
await sleep(350);
state = await readState();
if (!state.commandLogText.includes('timeline program')) {
  throw new Error(`Command journal missing timeline program: ${state.commandLogText}`);
}
if (!state.commandLogText.includes('timeline set duration=6')) {
  throw new Error(`Command journal missing timeline settings: ${state.commandLogText}`);
}
if (
  !state.commandLogText.includes('set tlCircle radius=amp') &&
  !state.commandLogText.includes('set tlCircle radius="amp"')
) {
  throw new Error(`Command journal missing fx parameter command: ${state.commandLogText}`);
}
console.log('timeline program + fx params + playback OK');

// Fullscreen 3D preview: drag-to-look + WASD fly camera, Space playback,
// R camera reset, Esc exit, and editing chrome hidden.
await ensureConsoleOpen();
await runScript('add guide name=fsAxis x1=-1.5 y1=0 x2=1.5 y2=0');
await sleep(500);
await runScript('plane hinge fsAxis angle=60');
await sleep(900);
await setTimelineScrub(0);
await evaluate('document.activeElement?.blur?.()');
await pressKey('F11', 'F11', 122);
await sleep(1600);
state = await readState();
if (!state.fullscreenPreview || !state.overlayVisible || state.topbarVisible) {
  throw new Error(
    `F11 did not enter fullscreen preview: ${JSON.stringify({
      fullscreenPreview: state.fullscreenPreview,
      overlayVisible: state.overlayVisible,
      topbarVisible: state.topbarVisible,
    })}`,
  );
}
if (!state.fullscreenHint.includes('WASD') || !state.fullscreenHint.includes('空格')) {
  throw new Error(`Fullscreen control hint is missing: ${state.fullscreenHint}`);
}
const fullscreenLayout = await evaluate(`(() => ({
  left: getComputedStyle(document.querySelector('.editor-left')).display,
  right: getComputedStyle(document.querySelector('.editor-right')).display,
  timeline: getComputedStyle(document.querySelector('.editor-timeline')).display,
  canvasWidth: document.querySelector('.editor-canvas').clientWidth,
  canvasHeight: document.querySelector('.editor-canvas').clientHeight,
  viewportWidth: window.innerWidth,
  viewportHeight: window.innerHeight,
}))()`);
if (
  fullscreenLayout.left !== 'none' ||
  fullscreenLayout.right !== 'none' ||
  fullscreenLayout.timeline !== 'none' ||
  fullscreenLayout.canvasWidth < fullscreenLayout.viewportWidth - 4
) {
  throw new Error(`Fullscreen preview did not fill the window: ${JSON.stringify(fullscreenLayout)}`);
}
const initialCamera = state.fullscreenCamera;
if (!initialCamera) throw new Error('Fullscreen camera debug state is missing.');
await screenshot('editor-v8-fullscreen-preview.png');
const fsInfo = await evaluate('({ width: window.innerWidth, height: window.innerHeight })');
await dragViewport(
  { x: fsInfo.width * 0.46, y: fsInfo.height * 0.4 },
  { x: fsInfo.width * 0.52, y: fsInfo.height * 0.45 },
);
await sleep(500);
state = await readState();
if (!state.overlayVisible) throw new Error('Dragging in fullscreen preview exited the preview.');
if (!state.fullscreenCamera || state.fullscreenCamera === initialCamera) {
  throw new Error(`Mouse drag did not rotate the fullscreen camera: ${state.fullscreenCamera}`);
}
const afterDragCamera = state.fullscreenCamera;
await holdKey('w', 'KeyW', 87, 300);
state = await readState();
if (!state.fullscreenCamera || state.fullscreenCamera === afterDragCamera) {
  throw new Error(`W did not move the fullscreen camera: ${state.fullscreenCamera}`);
}
await screenshot('editor-v8-fullscreen-camera.png');
await pressKey('r', 'KeyR', 82);
await sleep(500);
state = await readState();
if (state.fullscreenCamera !== initialCamera) {
  throw new Error(`R did not reset the fullscreen camera: ${state.fullscreenCamera}`);
}

// Space toggles timeline playback while remaining in fullscreen.
await pressKey(' ', 'Space', 32);
await sleep(850);
state = await readState();
if (!state.timelinePlaying || !state.overlayVisible) {
  throw new Error('Space did not start timeline playback in fullscreen.');
}
const fsPlayingTime = Number.parseFloat(state.fullscreenTime);
if (!(fsPlayingTime > 0.25)) {
  throw new Error(`Fullscreen timeline time did not advance: ${state.fullscreenTime}`);
}
await pressKey(' ', 'Space', 32);
await sleep(450);
state = await readState();
if (state.timelinePlaying) throw new Error('Space did not pause fullscreen playback.');
const fsPausedTime = Number.parseFloat(state.fullscreenTime);
const cameraWhilePaused = state.fullscreenCamera;
await sleep(450);
state = await readState();
if (Math.abs(Number.parseFloat(state.fullscreenTime) - fsPausedTime) > 0.06) {
  throw new Error('Fullscreen timeline kept advancing after Space pause.');
}
if (!state.overlayVisible || state.fullscreenCamera !== cameraWhilePaused) {
  throw new Error('Fullscreen preview changed while paused.');
}
await pressKey(' ', 'Space', 32);
await sleep(650);
state = await readState();
if (!state.timelinePlaying) throw new Error('Space did not resume fullscreen playback.');
const fsResumedTime = Number.parseFloat(state.fullscreenTime);
if (!(fsResumedTime > fsPausedTime + 0.2)) {
  throw new Error(`Fullscreen playback did not resume from the paused time: ${state.fullscreenTime}`);
}
await pressKey(' ', 'Space', 32);
await sleep(300);
await pressKey('Escape', 'Escape', 27);
await sleep(1300);
state = await readState();
if (state.fullscreenPreview || state.overlayVisible || !state.topbarVisible) {
  throw new Error('Escape did not exit fullscreen preview.');
}
console.log('fullscreen preview camera + Space playback OK');

// Non-looping playback that reaches its end in fullscreen exits fullscreen.
await setTimelineScrub(0);
await setTimelineDuration(1.2);
state = await readState();
if (state.timelineDuration !== '1.2') {
  throw new Error(`Short timeline duration did not apply: ${state.timelineDuration}`);
}
await clickTimelinePlay();
await sleep(300);
state = await readState();
if (!state.timelinePlaying) throw new Error('Timeline did not start before auto-exit test.');
await pressKey('F11', 'F11', 122);
await sleep(2500);
state = await readState();
if (state.fullscreenPreview || state.overlayVisible) {
  throw new Error('Reaching the timeline end did not exit fullscreen preview.');
}
if (state.timelinePlaying) throw new Error('Timeline still reports playing after reaching its end.');
const endedTime = Number.parseFloat(state.timelineTime);
if (Math.abs(endedTime - 1.2) > 0.1) {
  throw new Error(`Timeline did not stop at its end: ${state.timelineTime}`);
}
if (!state.timelineOpen || state.topbarVisible !== true) {
  throw new Error('Editor chrome did not return after timeline auto-exit.');
}
console.log('timeline end auto-exit fullscreen OK');

// 17. Delete / Backspace removes the current selection.
await reload();
await waitForEngine();
await runScript(
  [
    'add circle name=delA cx=-1 cy=0 radius=0.5',
    'add circle name=delB cx=1 cy=0 radius=0.5',
  ].join('\n'),
);
await sleep(500);
await clickListRow('对象', 'delA');
await pressKey('Delete', 'Delete', 46);
sections = await readSections();
if (sections.objects.some((row) => row.text.includes('delA'))) {
  throw new Error('Delete key did not remove the selected object.');
}
if (!sections.objects.some((row) => row.text.includes('delB'))) {
  throw new Error('Delete key removed an unrelated object.');
}
state = await readState();
if (!state.consoleLog.includes('已删除 delA')) {
  throw new Error(`Delete console message missing: ${state.consoleLog}`);
}
await clickListRow('对象', 'delB');
await pressKey('Backspace', 'Backspace', 8);
sections = await readSections();
if (sections.objects.some((row) => row.text.includes('delB'))) {
  throw new Error('Backspace key did not remove the selected object.');
}
console.log('Delete/Backspace selection deletion OK');

// 18. Native save bridge accepts an explicit path (the UI uses dialogs on first save).
const savePath = path.join(artifactsDir, 'editor-save-test.json');
const bridgeSaved = await evaluate(`window.svg3der.saveProject(
  JSON.stringify({ format: 'svg3der-project', version: 1, document: { planes: [] }, activePlaneId: 'x', mode: '2d' }),
  ${JSON.stringify(savePath)}
)`);
if (!bridgeSaved || !bridgeSaved.path) throw new Error('Save bridge did not return a path.');
if (!fs.existsSync(savePath)) throw new Error('Save bridge did not write the file.');
console.log('save bridge OK');

socket.close();
