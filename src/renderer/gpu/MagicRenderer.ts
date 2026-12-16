import bloomShader from './shaders/bloom.wgsl?raw';
import compositeShader from './shaders/composite.wgsl?raw';
import fillsShader from './shaders/fills.wgsl?raw';
import haloShader from './shaders/halo.wgsl?raw';
import linesShader from './shaders/lines.wgsl?raw';
import {
  FILL_FLOAT_STRIDE,
  GeometryBuffer,
  LINE_FLOAT_STRIDE,
} from '../core/geometry';

const SCENE_FORMAT: GPUTextureFormat = 'rgba16float';
const BLOOM_LEVELS = 5;

export interface GpuEnvironment {
  vendor: string;
  architecture: string;
  device: string;
  description: string;
  fallbackAdapter: boolean;
  canvasFormat: string;
  features: string[];
}

export interface GeometryStats {
  lineInstances: number;
  glowLineInstances: number;
  fillVertices: number;
}

export interface FrameOptions {
  time: number;
  bloom?: boolean;
  bloomStrength?: number;
  exposure?: number;
  vignette?: number;
}

export interface OffscreenFrameOptions extends FrameOptions {
  width: number;
  height: number;
}

interface AdapterDetails {
  vendor?: string;
  architecture?: string;
  device?: string;
  description?: string;
}

const additiveBlend: GPUBlendState = {
  color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
};

async function assertShaderCompiles(device: GPUDevice, label: string, code: string): Promise<GPUShaderModule> {
  const module = device.createShaderModule({ label, code });
  const info = await module.getCompilationInfo();
  const errors = info.messages.filter((message) => message.type === 'error');
  if (errors.length > 0) {
    const text = errors
      .map((message) => `${label}:${message.lineNum}:${message.linePos} ${message.message}`)
      .join('\n');
    throw new Error(`Shader compilation failed:\n${text}`);
  }
  for (const message of info.messages) {
    if (message.type === 'warning') {
      console.warn(`${label}:${message.lineNum}:${message.linePos} ${message.message}`);
    }
  }
  return module;
}

export class MagicRenderer {
  readonly device: GPUDevice;
  readonly environment: GpuEnvironment;
  readonly canvasFormat: GPUTextureFormat;

  private readonly canvas: HTMLCanvasElement | null;
  private readonly context: GPUCanvasContext | null;
  private readonly sampler: GPUSampler;
  private readonly globalsBuffer: GPUBuffer;
  private readonly compositeBuffer: GPUBuffer;
  private readonly globalsScratch = new Float32Array(20);
  private readonly compositeScratch = new Float32Array(4);

  private globalsBindGroup!: GPUBindGroup;
  private linePipeline!: GPURenderPipeline;
  private haloPipeline!: GPURenderPipeline;
  private fillPipeline!: GPURenderPipeline;
  private bloomPrefilterPipeline!: GPURenderPipeline;
  private bloomDownPipeline!: GPURenderPipeline;
  private bloomUpPipeline!: GPURenderPipeline;
  private compositePipeline!: GPURenderPipeline;
  private compositeLayout!: GPUBindGroupLayout;
  private bloomLayout!: GPUBindGroupLayout;

  private blackView!: GPUTextureView;
  private sceneTexture: GPUTexture | null = null;
  private sceneView: GPUTextureView | null = null;
  private bloomTextures: GPUTexture[] = [];
  private bloomViews: GPUTextureView[] = [];
  private sceneBloomBindGroup: GPUBindGroup | null = null;
  private bloomSourceBindGroups: GPUBindGroup[] = [];
  private compositeBloomBindGroup: GPUBindGroup | null = null;
  private compositeNoBloomBindGroup: GPUBindGroup | null = null;

  private offscreenTexture: GPUTexture | null = null;
  private offscreenView: GPUTextureView | null = null;
  private offscreenWidth = 0;
  private offscreenHeight = 0;

  private targetWidth = 0;
  private targetHeight = 0;
  private lineBuffer: GPUBuffer | null = null;
  private glowLineBuffer: GPUBuffer | null = null;
  private fillBuffer: GPUBuffer | null = null;
  private lineBufferCapacity = 0;
  private glowLineBufferCapacity = 0;
  private fillBufferCapacity = 0;
  private lineInstances = 0;
  private glowLineInstances = 0;
  private fillVertices = 0;

  private constructor(
    device: GPUDevice,
    canvas: HTMLCanvasElement | null,
    context: GPUCanvasContext | null,
    canvasFormat: GPUTextureFormat,
    environment: GpuEnvironment,
  ) {
    this.device = device;
    this.canvas = canvas;
    this.context = context;
    this.canvasFormat = canvasFormat;
    this.environment = environment;
    this.sampler = device.createSampler({
      label: 'linear-clamp-sampler',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
    });
    this.globalsBuffer = device.createBuffer({
      label: 'globals',
      size: 80,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.compositeBuffer = device.createBuffer({
      label: 'composite-params',
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
  }

  static async create(canvas?: HTMLCanvasElement): Promise<MagicRenderer> {
    if (!navigator.gpu) {
      throw new Error('WebGPU is not available in this Chromium build.');
    }
    // On Windows Chromium ignores powerPreference; Electron's
    // force_high_performance_gpu switch (set in main.ts) selects the dGPU.
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) {
      throw new Error('No compatible WebGPU adapter was found.');
    }
    const device = await adapter.requestDevice();
    const canvasFormat = navigator.gpu.getPreferredCanvasFormat();
    let context: GPUCanvasContext | null = null;
    if (canvas) {
      const candidate = canvas.getContext('webgpu');
      if (!candidate) throw new Error('Failed to create a WebGPU canvas context.');
      candidate.configure({ device, format: canvasFormat, alphaMode: 'premultiplied' });
      context = candidate;
    }

    const rawAdapter = adapter as unknown as {
      info?: AdapterDetails;
      requestAdapterInfo?: () => Promise<AdapterDetails>;
      isFallbackAdapter?: boolean;
    };
    let details: AdapterDetails = rawAdapter.info ?? {};
    if (!details.vendor && rawAdapter.requestAdapterInfo) {
      try {
        details = await rawAdapter.requestAdapterInfo();
      } catch {
        details = {};
      }
    }
    const environment: GpuEnvironment = {
      vendor: details.vendor ?? 'unknown',
      architecture: details.architecture ?? 'unknown',
      device: details.device ?? 'unknown',
      description: details.description ?? 'unknown',
      fallbackAdapter: rawAdapter.isFallbackAdapter ?? false,
      canvasFormat,
      features: [...device.features].sort(),
    };

    const renderer = new MagicRenderer(device, canvas ?? null, context, canvasFormat, environment);
    await renderer.initPipelines();
    return renderer;
  }

  private async initPipelines(): Promise<void> {
    const device = this.device;
    const linesModule = await assertShaderCompiles(device, 'lines.wgsl', linesShader);
    const haloModule = await assertShaderCompiles(device, 'halo.wgsl', haloShader);
    const fillsModule = await assertShaderCompiles(device, 'fills.wgsl', fillsShader);
    const bloomModule = await assertShaderCompiles(device, 'bloom.wgsl', bloomShader);
    const compositeModule = await assertShaderCompiles(device, 'composite.wgsl', compositeShader);

    const globalsLayout = device.createBindGroupLayout({
      label: 'globals-layout',
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX,
          buffer: { type: 'uniform' },
        },
      ],
    });
    this.globalsBindGroup = device.createBindGroup({
      label: 'globals-bind-group',
      layout: globalsLayout,
      entries: [{ binding: 0, resource: { buffer: this.globalsBuffer } }],
    });
    this.bloomLayout = device.createBindGroupLayout({
      label: 'bloom-layout',
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'float', viewDimension: '2d' },
        },
        {
          binding: 1,
          visibility: GPUShaderStage.FRAGMENT,
          sampler: { type: 'filtering' },
        },
      ],
    });
    this.compositeLayout = device.createBindGroupLayout({
      label: 'composite-layout',
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'float', viewDimension: '2d' },
        },
        {
          binding: 1,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'float', viewDimension: '2d' },
        },
        {
          binding: 2,
          visibility: GPUShaderStage.FRAGMENT,
          sampler: { type: 'filtering' },
        },
        {
          binding: 3,
          visibility: GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
      ],
    });

    const scenePipelineLayout = device.createPipelineLayout({
      label: 'scene-pipeline-layout',
      bindGroupLayouts: [globalsLayout],
    });
    const bloomPipelineLayout = device.createPipelineLayout({
      label: 'bloom-pipeline-layout',
      bindGroupLayouts: [this.bloomLayout],
    });
    const compositePipelineLayout = device.createPipelineLayout({
      label: 'composite-pipeline-layout',
      bindGroupLayouts: [this.compositeLayout],
    });

    this.linePipeline = await device.createRenderPipelineAsync({
      label: 'additive-lines',
      layout: scenePipelineLayout,
      vertex: {
        module: linesModule,
        entryPoint: 'vs_main',
        buffers: [
          {
            arrayStride: 48,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x3' },
              { shaderLocation: 2, offset: 24, format: 'float32x4' },
              { shaderLocation: 3, offset: 40, format: 'float32' },
            ],
          },
        ],
      },
      fragment: {
        module: linesModule,
        entryPoint: 'fs_main',
        targets: [{ format: SCENE_FORMAT, blend: additiveBlend }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });

    this.fillPipeline = await device.createRenderPipelineAsync({
      label: 'additive-fills',
      layout: scenePipelineLayout,
      vertex: {
        module: fillsModule,
        entryPoint: 'vs_main',
        buffers: [
          {
            arrayStride: 28,
            stepMode: 'vertex',
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x4' },
            ],
          },
        ],
      },
      fragment: {
        module: fillsModule,
        entryPoint: 'fs_main',
        targets: [{ format: SCENE_FORMAT, blend: additiveBlend }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });

    this.haloPipeline = await device.createRenderPipelineAsync({
      label: 'additive-halos',
      layout: scenePipelineLayout,
      vertex: {
        module: haloModule,
        entryPoint: 'vs_main',
        buffers: [
          {
            arrayStride: 48,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x3' },
              { shaderLocation: 2, offset: 24, format: 'float32x4' },
              { shaderLocation: 3, offset: 40, format: 'float32' },
            ],
          },
        ],
      },
      fragment: {
        module: haloModule,
        entryPoint: 'fs_main',
        targets: [{ format: SCENE_FORMAT, blend: additiveBlend }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });

    const bloomFullscreenVertex = {
      module: bloomModule,
      entryPoint: 'vs_main',
    };
    this.bloomPrefilterPipeline = await device.createRenderPipelineAsync({
      label: 'bloom-prefilter',
      layout: bloomPipelineLayout,
      vertex: bloomFullscreenVertex,
      fragment: {
        module: bloomModule,
        entryPoint: 'prefilter_fs',
        targets: [{ format: SCENE_FORMAT }],
      },
      primitive: { topology: 'triangle-list' },
    });
    this.bloomDownPipeline = await device.createRenderPipelineAsync({
      label: 'bloom-down',
      layout: bloomPipelineLayout,
      vertex: bloomFullscreenVertex,
      fragment: {
        module: bloomModule,
        entryPoint: 'downsample_fs',
        targets: [{ format: SCENE_FORMAT }],
      },
      primitive: { topology: 'triangle-list' },
    });
    this.bloomUpPipeline = await device.createRenderPipelineAsync({
      label: 'bloom-up',
      layout: bloomPipelineLayout,
      vertex: bloomFullscreenVertex,
      fragment: {
        module: bloomModule,
        entryPoint: 'upsample_fs',
        targets: [{ format: SCENE_FORMAT, blend: additiveBlend }],
      },
      primitive: { topology: 'triangle-list' },
    });
    this.compositePipeline = await device.createRenderPipelineAsync({
      label: 'composite',
      layout: compositePipelineLayout,
      vertex: { module: compositeModule, entryPoint: 'vs_main' },
      fragment: {
        module: compositeModule,
        entryPoint: 'fs_main',
        targets: [{ format: this.canvasFormat }],
      },
      primitive: { topology: 'triangle-list' },
    });

    this.blackView = this.createBlackTextureView();
  }

  private createBlackTextureView(): GPUTextureView {
    const texture = this.device.createTexture({
      label: 'black',
      size: [1, 1, 1],
      format: SCENE_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    const encoder = this.device.createCommandEncoder({ label: 'black-clear' });
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: texture.createView(),
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
    });
    pass.end();
    this.device.queue.submit([encoder.finish()]);
    return texture.createView();
  }

  setGeometry(geometry: GeometryBuffer): GeometryStats {
    const lineFloats = geometry.lineFloatCount;
    const glowLineFloats = geometry.glowLineFloatCount;
    const fillFloats = geometry.fillFloatCount;

    if (lineFloats > 0) {
      const bytes = lineFloats * 4;
      if (!this.lineBuffer || this.lineBufferCapacity < bytes) {
        this.lineBuffer?.destroy();
        let capacity = Math.max(4096, this.lineBufferCapacity || 0);
        while (capacity < bytes) capacity *= 2;
        this.lineBuffer = this.device.createBuffer({
          label: 'line-instances',
          size: capacity,
          usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
        });
        this.lineBufferCapacity = capacity;
      }
      this.device.queue.writeBuffer(this.lineBuffer, 0, geometry.lineData, 0, lineFloats);
    }
    if (glowLineFloats > 0) {
      const bytes = glowLineFloats * 4;
      if (!this.glowLineBuffer || this.glowLineBufferCapacity < bytes) {
        this.glowLineBuffer?.destroy();
        let capacity = Math.max(4096, this.glowLineBufferCapacity || 0);
        while (capacity < bytes) capacity *= 2;
        this.glowLineBuffer = this.device.createBuffer({
          label: 'glow-line-instances',
          size: capacity,
          usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
        });
        this.glowLineBufferCapacity = capacity;
      }
      this.device.queue.writeBuffer(
        this.glowLineBuffer,
        0,
        geometry.glowLineData,
        0,
        glowLineFloats,
      );
    }
    if (fillFloats > 0) {
      const bytes = fillFloats * 4;
      if (!this.fillBuffer || this.fillBufferCapacity < bytes) {
        this.fillBuffer?.destroy();
        let capacity = Math.max(4096, this.fillBufferCapacity || 0);
        while (capacity < bytes) capacity *= 2;
        this.fillBuffer = this.device.createBuffer({
          label: 'fill-vertices',
          size: capacity,
          usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
        });
        this.fillBufferCapacity = capacity;
      }
      this.device.queue.writeBuffer(this.fillBuffer, 0, geometry.fillData, 0, fillFloats);
    }

    this.lineInstances = lineFloats / LINE_FLOAT_STRIDE;
    this.glowLineInstances = glowLineFloats / LINE_FLOAT_STRIDE;
    this.fillVertices = fillFloats / FILL_FLOAT_STRIDE;
    return {
      lineInstances: this.lineInstances,
      glowLineInstances: this.glowLineInstances,
      fillVertices: this.fillVertices,
    };
  }

  private ensureTargets(width: number, height: number): void {
    if (width === this.targetWidth && height === this.targetHeight && this.sceneTexture) return;
    if (width <= 0 || height <= 0) return;

    this.sceneTexture?.destroy();
    for (const texture of this.bloomTextures) texture.destroy();
    this.bloomTextures = [];
    this.bloomViews = [];
    this.bloomSourceBindGroups = [];
    this.compositeBloomBindGroup = null;
    this.compositeNoBloomBindGroup = null;
    this.sceneBloomBindGroup = null;

    this.sceneTexture = this.device.createTexture({
      label: 'scene-hdr',
      size: [width, height, 1],
      format: SCENE_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.sceneView = this.sceneTexture.createView();

    let bw = Math.max(1, Math.floor(width / 2));
    let bh = Math.max(1, Math.floor(height / 2));
    for (let i = 0; i < BLOOM_LEVELS; i++) {
      const texture = this.device.createTexture({
        label: `bloom-${i}`,
        size: [bw, bh, 1],
        format: SCENE_FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      this.bloomTextures.push(texture);
      this.bloomViews.push(texture.createView());
      bw = Math.max(1, Math.floor(bw / 2));
      bh = Math.max(1, Math.floor(bh / 2));
    }

    const makeBloomBindGroup = (view: GPUTextureView, label: string): GPUBindGroup =>
      this.device.createBindGroup({
        label,
        layout: this.bloomLayout,
        entries: [
          { binding: 0, resource: view },
          { binding: 1, resource: this.sampler },
        ],
      });

    this.sceneBloomBindGroup = makeBloomBindGroup(this.sceneView, 'scene-bloom-source');
    this.bloomSourceBindGroups = this.bloomViews.map((view, index) =>
      makeBloomBindGroup(view, `bloom-source-${index}`),
    );
    this.compositeBloomBindGroup = this.device.createBindGroup({
      label: 'composite-with-bloom',
      layout: this.compositeLayout,
      entries: [
        { binding: 0, resource: this.sceneView },
        { binding: 1, resource: this.bloomViews[0] },
        { binding: 2, resource: this.sampler },
        { binding: 3, resource: { buffer: this.compositeBuffer } },
      ],
    });
    this.compositeNoBloomBindGroup = this.device.createBindGroup({
      label: 'composite-no-bloom',
      layout: this.compositeLayout,
      entries: [
        { binding: 0, resource: this.sceneView },
        { binding: 1, resource: this.blackView },
        { binding: 2, resource: this.sampler },
        { binding: 3, resource: { buffer: this.compositeBuffer } },
      ],
    });
    this.targetWidth = width;
    this.targetHeight = height;
  }

  private ensureOffscreenOutput(width: number, height: number): GPUTextureView {
    if (
      this.offscreenTexture &&
      this.offscreenWidth === width &&
      this.offscreenHeight === height
    ) {
      return this.offscreenView!;
    }
    this.offscreenTexture?.destroy();
    this.offscreenTexture = this.device.createTexture({
      label: 'offscreen-output',
      size: [width, height, 1],
      format: this.canvasFormat,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    this.offscreenWidth = width;
    this.offscreenHeight = height;
    this.offscreenView = this.offscreenTexture.createView();
    return this.offscreenView;
  }

  private writeGlobals(width: number, height: number, time: number, viewProj: Float32Array): void {
    const data = this.globalsScratch;
    data.fill(0);
    data.set(viewProj, 0);
    data[16] = width;
    data[17] = height;
    data[18] = height / 1000;
    data[19] = time;
    this.device.queue.writeBuffer(this.globalsBuffer, 0, data, 0, 20);
  }

  private encodeFrame(
    outputView: GPUTextureView,
    width: number,
    height: number,
    viewProj: Float32Array,
    options: FrameOptions,
  ): void {
    this.writeGlobals(width, height, options.time, viewProj);
    this.compositeScratch[0] = options.exposure ?? 0.84;
    this.compositeScratch[1] = options.bloomStrength ?? 0.55;
    this.compositeScratch[2] = options.vignette ?? 0.32;
    this.compositeScratch[3] = 0;
    this.device.queue.writeBuffer(this.compositeBuffer, 0, this.compositeScratch, 0, 4);
    const bloomEnabled = options.bloom ?? true;
    const encoder = this.device.createCommandEncoder({ label: 'magic-frame' });

    const scenePass = encoder.beginRenderPass({
      label: 'scene',
      colorAttachments: [
        {
          view: this.sceneView!,
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
    });
    if (this.fillVertices > 0 && this.fillBuffer) {
      scenePass.setPipeline(this.fillPipeline);
      scenePass.setBindGroup(0, this.globalsBindGroup);
      scenePass.setVertexBuffer(0, this.fillBuffer);
      scenePass.draw(this.fillVertices);
    }
    if (this.glowLineInstances > 0 && this.glowLineBuffer) {
      scenePass.setPipeline(this.haloPipeline);
      scenePass.setBindGroup(0, this.globalsBindGroup);
      scenePass.setVertexBuffer(0, this.glowLineBuffer);
      scenePass.draw(6, this.glowLineInstances);
    }
    if (this.lineInstances > 0 && this.lineBuffer) {
      scenePass.setPipeline(this.linePipeline);
      scenePass.setBindGroup(0, this.globalsBindGroup);
      scenePass.setVertexBuffer(0, this.lineBuffer);
      scenePass.draw(6, this.lineInstances);
    }
    scenePass.end();

    if (bloomEnabled) {
      const prefilterPass = encoder.beginRenderPass({
        label: 'bloom-prefilter',
        colorAttachments: [
          {
            view: this.bloomViews[0],
            clearValue: { r: 0, g: 0, b: 0, a: 1 },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
      });
      prefilterPass.setPipeline(this.bloomPrefilterPipeline);
      prefilterPass.setBindGroup(0, this.sceneBloomBindGroup!);
      prefilterPass.draw(3);
      prefilterPass.end();

      for (let level = 0; level < this.bloomViews.length - 1; level++) {
        const downPass = encoder.beginRenderPass({
          label: `bloom-down-${level}`,
          colorAttachments: [
            {
              view: this.bloomViews[level + 1],
              clearValue: { r: 0, g: 0, b: 0, a: 1 },
              loadOp: 'clear',
              storeOp: 'store',
            },
          ],
        });
        downPass.setPipeline(this.bloomDownPipeline);
        downPass.setBindGroup(0, this.bloomSourceBindGroups[level]);
        downPass.draw(3);
        downPass.end();
      }

      for (let level = this.bloomViews.length - 2; level >= 0; level--) {
        const upPass = encoder.beginRenderPass({
          label: `bloom-up-${level}`,
          colorAttachments: [
            {
              view: this.bloomViews[level],
              loadOp: 'load',
              storeOp: 'store',
            },
          ],
        });
        upPass.setPipeline(this.bloomUpPipeline);
        upPass.setBindGroup(0, this.bloomSourceBindGroups[level + 1]);
        upPass.draw(3);
        upPass.end();
      }
    }

    const compositePass = encoder.beginRenderPass({
      label: 'composite',
      colorAttachments: [
        {
          view: outputView,
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
    });
    compositePass.setPipeline(this.compositePipeline);
    compositePass.setBindGroup(
      0,
      bloomEnabled ? this.compositeBloomBindGroup! : this.compositeNoBloomBindGroup!,
    );
    compositePass.draw(3);
    compositePass.end();

    this.device.queue.submit([encoder.finish()]);
  }

  renderToCanvas(viewProj: Float32Array, options: FrameOptions): void {
    if (!this.canvas || !this.context) {
      throw new Error('This renderer was created without a canvas.');
    }
    const width = this.canvas.width;
    const height = this.canvas.height;
    if (width <= 0 || height <= 0) return;
    this.ensureTargets(width, height);
    const outputView = this.context.getCurrentTexture().createView();
    this.encodeFrame(outputView, width, height, viewProj, options);
  }

  renderOffscreen(viewProj: Float32Array, options: OffscreenFrameOptions): void {
    const { width, height, ...frameOptions } = options;
    if (width <= 0 || height <= 0) return;
    this.ensureTargets(width, height);
    const outputView = this.ensureOffscreenOutput(width, height);
    this.encodeFrame(outputView, width, height, viewProj, frameOptions);
  }

  async waitForGpu(): Promise<void> {
    await this.device.queue.onSubmittedWorkDone();
  }

  get resolutionLabel(): string {
    return this.canvas ? `${this.canvas.width}×${this.canvas.height}` : 'offscreen';
  }

  getPresentedSize(): { width: number; height: number } | null {
    if (!this.canvas) return null;
    return { width: this.canvas.width, height: this.canvas.height };
  }
}
