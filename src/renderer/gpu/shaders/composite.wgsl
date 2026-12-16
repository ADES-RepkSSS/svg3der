struct CompositeParams {
  exposure: f32,
  bloomStrength: f32,
  vignette: f32,
  padding: f32,
};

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

@group(0) @binding(0) var sceneTex: texture_2d<f32>;
@group(0) @binding(1) var bloomTex: texture_2d<f32>;
@group(0) @binding(2) var texSampler: sampler;
@group(0) @binding(3) var<uniform> params: CompositeParams;

@fragment
fn fs_main(input: FullscreenOut) -> @location(0) vec4<f32> {
  let scene = textureSample(sceneTex, texSampler, input.uv).rgb;
  let bloom = textureSample(bloomTex, texSampler, input.uv).rgb;
  var color = scene + bloom * params.bloomStrength;
  color = color * params.exposure;

  // ACES fitted curve followed by display gamma.
  color = (color * (2.51 * color + 0.03)) / (color * (2.43 * color + 0.59) + 0.14);
  color = pow(max(color, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2));

  let centered = input.uv * 2.0 - 1.0;
  let radius = length(centered * vec2<f32>(0.88, 1.0));
  let vignette = 1.0 - params.vignette * smoothstep(0.42, 1.22, radius);
  color *= vignette;
  return vec4<f32>(color, 1.0);
}
