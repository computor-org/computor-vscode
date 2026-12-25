import type { Memento } from 'vscode';
import { say } from './uiLanguage';

/**
 * Colors for course content types: a fixed palette to pick from, plus the
 * lecturer's own colors kept between sessions.
 *
 * Picking a type color used to mean either a bare free-text prompt or the
 * browser's color picker, with no list of colors to choose from, and no way
 * to reuse a color you had settled on for another type
 * (computor-org/issues#154).
 */

export interface PresetColor {
  /** Always `#rrggbb`, lowercase. */
  hex: string;
  en: string;
  de: string;
}

/**
 * Mid-tone shades, so a swatch stays visible on both light and dark themes
 * and the tree icons of neighbouring types are still told apart at 16px.
 */
export const PRESET_CONTENT_TYPE_COLORS: readonly PresetColor[] = [
  { hex: '#e53935', en: 'Red', de: 'Rot' },
  { hex: '#fb8c00', en: 'Orange', de: 'Orange' },
  { hex: '#ffb300', en: 'Amber', de: 'Bernstein' },
  { hex: '#fdd835', en: 'Yellow', de: 'Gelb' },
  { hex: '#c0ca33', en: 'Lime', de: 'Limette' },
  { hex: '#43a047', en: 'Green', de: 'Grün' },
  { hex: '#00897b', en: 'Teal', de: 'Petrol' },
  { hex: '#00acc1', en: 'Cyan', de: 'Cyan' },
  { hex: '#039be5', en: 'Light Blue', de: 'Hellblau' },
  { hex: '#1e88e5', en: 'Blue', de: 'Blau' },
  { hex: '#3949ab', en: 'Indigo', de: 'Indigo' },
  { hex: '#8e24aa', en: 'Purple', de: 'Lila' },
  { hex: '#d81b60', en: 'Pink', de: 'Pink' },
  { hex: '#6d4c41', en: 'Brown', de: 'Braun' },
  { hex: '#757575', en: 'Grey', de: 'Grau' },
  { hex: '#546e7a', en: 'Blue Grey', de: 'Blaugrau' }
];

/** What a new content type gets unless the lecturer picks something else. */
export const DEFAULT_CONTENT_TYPE_COLOR = '#43a047';

/** globalState key: the user's own colors, in the order they were added. */
export const CUSTOM_COLORS_STATE_KEY = 'computor.contentTypeColors.custom';

/** Keeps the "My colors" row to a size that still reads as a palette. */
export const MAX_CUSTOM_COLORS = 24;

export function presetColorLabel(preset: PresetColor): string {
  return say(preset.en, preset.de);
}

/**
 * The shapes the backend's color validator accepts (computor-types
 * `utils/color_validation.py`): hex with 3, 4, 6 or 8 digits, `rgb()`,
 * `rgba()`, `hsl()`, `hsla()`, or a color name. Names are only checked for
 * being a single word here; the backend owns the list and says no to the rest.
 */
export function isPlausibleColor(value: string | undefined | null): boolean {
  const color = (value ?? '').trim().toLowerCase();
  if (!color) {
    return false;
  }
  if (color.startsWith('#')) {
    return /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/.test(color);
  }
  return /^rgba?\s*\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(?:,\s*(?:\d*\.)?\d+\s*)?\)$/.test(color)
    || /^hsla?\s*\(\s*\d+\s*,\s*\d+%\s*,\s*\d+%\s*(?:,\s*(?:\d*\.)?\d+\s*)?\)$/.test(color)
    || /^[a-z]+$/.test(color);
}

/**
 * A comparison key for two spellings of one color: case and whitespace
 * dropped, `#abc` widened to `#aabbcc`. Names are not resolved, so `green`
 * and `#008000` stay different; that only costs a duplicate, never a wrong
 * color.
 */
export function colorKey(color: string): string {
  const key = color.trim().toLowerCase().replace(/\s+/g, '');
  const short = key.match(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/);
  return short ? `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}` : key;
}

export function sameColor(a: string | undefined | null, b: string | undefined | null): boolean {
  return !!a && !!b && colorKey(a) === colorKey(b);
}

export function findPresetColor(color: string | undefined | null): PresetColor | undefined {
  return PRESET_CONTENT_TYPE_COLORS.find(preset => sameColor(preset.hex, color));
}

/**
 * Clean a stored list: anything that is not a plausible color, a preset or
 * a repeat is dropped. globalState is not ours alone to write (Settings
 * Sync, an older build), so nothing read from it is trusted as-is.
 */
export function sanitizeCustomColors(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const result: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'string' || !isPlausibleColor(entry)) {
      continue;
    }
    const color = entry.trim();
    if (findPresetColor(color) || result.some(existing => sameColor(existing, color))) {
      continue;
    }
    result.push(color);
  }
  return result.slice(-MAX_CUSTOM_COLORS);
}

/**
 * The list with `color` appended. A preset or a color already in the list
 * leaves it unchanged; past the cap the oldest entry goes.
 */
export function withCustomColor(colors: string[], color: string): string[] {
  const value = color.trim();
  if (!isPlausibleColor(value) || findPresetColor(value) || colors.some(existing => sameColor(existing, value))) {
    return colors;
  }
  return [...colors, value].slice(-MAX_CUSTOM_COLORS);
}

export function withoutCustomColor(colors: string[], color: string): string[] {
  return colors.filter(existing => !sameColor(existing, color));
}

export function readCustomColors(state: Pick<Memento, 'get'>): string[] {
  return sanitizeCustomColors(state.get<unknown>(CUSTOM_COLORS_STATE_KEY));
}

/** Add a color to "My colors" and return the new list. */
export async function saveCustomColor(state: Pick<Memento, 'get' | 'update'>, color: string): Promise<string[]> {
  const current = readCustomColors(state);
  const next = withCustomColor(current, color);
  if (next !== current) {
    await state.update(CUSTOM_COLORS_STATE_KEY, next);
  }
  return next;
}

/** Drop a color from "My colors" and return the new list. */
export async function removeCustomColor(state: Pick<Memento, 'get' | 'update'>, color: string): Promise<string[]> {
  const current = readCustomColors(state);
  const next = withoutCustomColor(current, color);
  if (next.length !== current.length) {
    await state.update(CUSTOM_COLORS_STATE_KEY, next);
  }
  return next;
}
