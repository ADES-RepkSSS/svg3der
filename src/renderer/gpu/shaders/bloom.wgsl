struct FullscreenOut {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vertexIndex: u32) -> FullscreenOut {
  var positions = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0),
  );
  var out: FullscreenOut;
  let p = positions[vertexIndex];
  out.position = vec4<f32>(p, 0.0, 1.0);
  out.uv = vec2<f32>(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  return out;
}

@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var srcSampler: sampler;

fn bright_pass(c: vec3<f32>) -> vec3<f32> {
  let brightness = max(c.r, max(c.g, c.b));
  let threshold = 0.75;
  let knee = 0.5;
  let soft = clamp((brightness - threshold + knee) / (2.0 * knee), 0.0, 1.0);
  let contribution = max(soft * soft * knee, brightness - threshold) / max(brightness, 0.0001);
  return c * contribution;
}

fn four_tap(uv: vec2<f32>, halfTexel: vec2<f32>) -> vec3<f32> {
  let a = textureSample(srcTex, srcSampler, uv + vec2<f32>(-halfTexel.x, -halfTexel.y)).rgb;
  let b = textureSample(srcTex, srcSampler, uv + vec2<f32>(halfTexel.x, -halfTexel.y)).rgb;
  let c = textureSample(srcTex, srcSampler, uv + vec2<f32>(-halfTexel.x, halfTexel.y)).rgb;
  let d = textureSample(srcTex, srcSampler, uv + vec2<f32>(halfTexel.x, halfTexel.y)).rgb;
  return (a + b + c + d) * 0.25;
}

@fragment
fn prefilter_fs(input: FullscreenOut) -> @location(0) vec4<f32> {
  let dims = vec2<f32>(textureDimensions(srcTex));
  let halfTexel = 0.5 / dims;
  let c = four_tap(input.uv, halfTexel);
  return vec4<f32>(bright_pass(c), 1.0);
}

@fragment
fn downsample_fs(input: FullscreenOut) -> @location(0) vec4<f32> {
  let dims = vec2<f32>(textureDimensions(srcTex));
  let halfTexel = 0.5 / dims;
  return vec4<f32>(four_tap(input.uv, halfTexel), 1.0);
}

@fragment
fn upsample_fs(input: FullscreenOut) -> @location(0) vec4<f32> {
  let dims = vec2<f32>(textureDimensions(srcTex));
  let halfTexel = 0.5 / dims;
  let center = textureSample(srcTex, srcSampler, input.uv).rgb * 0.5;
  return vec4<f32>(center + four_tap(input.uv, halfTexel) * 0.5, 1.0);
}
