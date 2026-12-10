import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { THEMES } from './themes';
import type { ThemeId } from '../types';

const tokensCss = readFileSync(new URL('../styles/tokens.css', import.meta.url), 'utf8');

const declarations = (selector: string): Map<string, string> => {
  const start = tokensCss.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`missing ${selector} in tokens.css`);
  const open = tokensCss.indexOf('{', start);
  const close = tokensCss.indexOf('}', open);
  const body = tokensCss.slice(open + 1, close);
  const values = new Map<string, string>();
  for (const match of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    values.set(match[1].trim(), match[2].trim());
  }
  return values;
};

const rootTokens = declarations(':root');
const themeTokens = (theme: ThemeId): Map<string, string> => {
  const selector = `[data-theme='${theme}']`;
  const overrides = tokensCss.includes(`${selector} {`) ? declarations(selector) : new Map();
  return new Map([...rootTokens, ...overrides]);
};

const rgb = (value: string): [number, number, number] => {
  const match = value.match(/^#([0-9a-f]{6})$/i);
  if (!match) throw new Error(`expected a hex colour, received ${value}`);
  return [0, 2, 4].map((offset) => Number.parseInt(match[1].slice(offset, offset + 2), 16)) as [
    number,
    number,
    number,
  ];
};

const channel = (value: number): number => {
  const normalized = value / 255;
  return normalized <= 0.04045
    ? normalized / 12.92
    : ((normalized + 0.055) / 1.055) ** 2.4;
};

const luminance = ([red, green, blue]: [number, number, number]): number =>
  0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue);

const contrast = (foreground: string, background: string): number => {
  const a = luminance(rgb(foreground));
  const b = luminance(rgb(background));
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
};

const SECONDARY_TEXT = ['--muted', '--muted-2'];
const READABLE_SURFACES = ['--canvas', '--surface', '--raised'];

describe('theme secondary text contrast', () => {
  for (const theme of THEMES) {
    it(`${theme.id} keeps secondary text at WCAG AA`, () => {
      const tokens = themeTokens(theme.id);
      const failures: string[] = [];
      for (const foreground of SECONDARY_TEXT) {
        for (const background of READABLE_SURFACES) {
          const fg = tokens.get(foreground);
          const bg = tokens.get(background);
          expect(fg, `${theme.id} defines ${foreground}`).toBeTruthy();
          expect(bg, `${theme.id} defines ${background}`).toBeTruthy();
          const ratio = contrast(fg!, bg!);
          if (ratio < 4.5) {
            failures.push(`${foreground} on ${background} is ${ratio.toFixed(2)}:1`);
          }
        }
      }
      expect(failures, `${theme.id}: ${failures.join(', ')}`).toEqual([]);
    });
  }

  it('every theme resolves badge ink against the canvas at WCAG AA', () => {
    for (const theme of THEMES) {
      const tokens = themeTokens(theme.id);
      const ink = tokens.get('--text-2');
      const canvas = tokens.get('--canvas');
      expect(ink, `${theme.id} defines --text-2`).toBeTruthy();
      expect(canvas, `${theme.id} defines --canvas`).toBeTruthy();
      const ratio = contrast(ink!, canvas!);
      expect(ratio, `${theme.id} badge ink contrast ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(
        4.5,
      );
    }
  });
});
