import type { RGBA } from '../core/geometry';
import type { StrokeStyle } from './model';

export function normalizeHexColor(value: string): string | null {
  const trimmed = value.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(trimmed)) return trimmed;
  if (/^#[0-9a-f]{3}$/.test(trimmed)) {
    return `#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}`;
  }
  return null;
}

/**
 * Editor colors are emission-like rather than strictly color-managed: the
 * picked #rrggbb is fed into the HDR scene buffer and the existing ACES
 * composite produces the final look. This keeps white thin lines readable
 * while still letting bright per-segment colors feed bloom.
 */
export function colorToEmission(color: string, opacity: number): RGBA {
  const normalized = normalizeHexColor(color) ?? '#ffffff';
  return [
    parseInt(normalized.slice(1, 3), 16) / 255,
    parseInt(normalized.slice(3, 5), 16) / 255,
    parseInt(normalized.slice(5, 7), 16) / 255,
    Math.max(0, Math.min(1, opacity)),
  ];
}

export function resolveStrokeStyle(
  base: StrokeStyle,
  override: Partial<StrokeStyle> | undefined,
): StrokeStyle {
  return override ? { ...base, ...override } : base;
}
