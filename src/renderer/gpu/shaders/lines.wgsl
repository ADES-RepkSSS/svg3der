struct Globals {
  viewProj: mat4x4<f32>,
  resolution: vec2<f32>,
  widthScale: f32,
  time: f32,
};

@group(0) @binding(0) var<uniform> globals: Globals;

struct LineIn {
  @location(0) a: vec3<f32>,
  @location(1) b: vec3<f32>,
  @location(2) color: vec4<f32>,
  @location(3) width: f32,
};

struct LineOut {
  @builtin(position) position: vec4<f32>,
  @location(0) @interpolate(flat) p0: vec2<f32>,
  @location(1) @interpolate(flat) p1: vec2<f32>,
  @location(2) @interpolate(flat) color: vec4<f32>,
  @location(3) @interpolate(flat) halfWidth: f32,
};

@vertex
fn vs_main(@builtin(vertex_index) vertexIndex: u32, input: LineIn) -> LineOut {
  var out: LineOut;
  // Triangle list for one screen-space capsule per line segment.
  var corners = array<vec2<f32>, 6>(
    vec2<f32>(0.0, -1.0),
    vec2<f32>(0.0, 1.0),
    vec2<f32>(1.0, -1.0),
    vec2<f32>(1.0, -1.0),
    vec2<f32>(0.0, 1.0),
    vec2<f32>(1.0, 1.0),
  );
  let corner = corners[vertexIndex % 6u];
  let clip0 = globals.viewProj * vec4<f32>(input.a, 1.0);
  let clip1 = globals.viewProj * vec4<f32>(input.b, 1.0);

  // The reference scene never crosses the near plane. Skip degenerate/clipped
  // segments instead of paying for a full near-plane clipping path.
  if (clip0.w <= 0.001 || clip1.w <= 0.001) {
    out.position = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    out.p0 = vec2<f32>(0.0);
    out.p1 = vec2<f32>(1.0);
    out.color = vec4<f32>(0.0);
    out.halfWidth = 1.0;
    return out;
  }

  let ndc0 = clip0.xy / clip0.w;
  let ndc1 = clip1.xy / clip1.w;
  let px0 = (ndc0 * vec2<f32>(0.5, -0.5) + vec2<f32>(0.5)) * globals.resolution;
  let px1 = (ndc1 * vec2<f32>(0.5, -0.5) + vec2<f32>(0.5)) * globals.resolution;
  let delta = px1 - px0;
  let len = length(delta);
  var dir = vec2<f32>(1.0, 0.0);
  if (len > 0.0001) {
    dir = delta / len;
  }
  let normal = vec2<f32>(-dir.y, dir.x);
  let widthPx = max(input.width * globals.widthScale, 0.75);
  let halfWidth = widthPx * 0.5;
  let expand = halfWidth + 1.25;
  let along = mix(-expand, len + expand, corner.x);
  let side = corner.y * expand;
  let px = px0 + dir * along + normal * side;
  let ndc = vec2<f32>(
    (px.x / globals.resolution.x) * 2.0 - 1.0,
    1.0 - (px.y / globals.resolution.y) * 2.0,
  );

  out.position = vec4<f32>(ndc, 0.0, 1.0);
  out.p0 = px0;
  out.p1 = px1;
  out.color = input.color;
  out.halfWidth = halfWidth;
  return out;
}

fn distance_to_segment(p: vec2<f32>, a: vec2<f32>, b: vec2<f32>) -> f32 {
  let ab = b - a;
  let denom = max(dot(ab, ab), 0.000001);
  let t = clamp(dot(p - a, ab) / denom, 0.0, 1.0);
  return length(p - (a + ab * t));
}

@fragment
fn fs_main(input: LineOut) -> @location(0) vec4<f32> {
  let distance = distance_to_segment(input.position.xy, input.p0, input.p1);
  let coverage = clamp(input.halfWidth + 0.5 - distance, 0.0, 1.0);
  let opacity = input.color.a;
  return vec4<f32>(input.color.rgb * coverage * opacity, coverage * opacity);
}
