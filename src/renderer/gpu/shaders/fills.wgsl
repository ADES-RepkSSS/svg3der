struct Globals {
  viewProj: mat4x4<f32>,
  resolution: vec2<f32>,
  widthScale: f32,
  time: f32,
};

@group(0) @binding(0) var<uniform> globals: Globals;

struct FillIn {
  @location(0) position: vec3<f32>,
  @location(1) color: vec4<f32>,
};

struct FillOut {
  @builtin(position) position: vec4<f32>,
  @location(0) color: vec4<f32>,
};

@vertex
fn vs_main(input: FillIn) -> FillOut {
  var out: FillOut;
  out.position = globals.viewProj * vec4<f32>(input.position, 1.0);
  out.color = input.color;
  return out;
}

@fragment
fn fs_main(input: FillOut) -> @location(0) vec4<f32> {
  return input.color;
}
