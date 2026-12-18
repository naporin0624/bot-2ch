// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { botUiPreset } from './preset';

describe('botUiPreset', () => {
  it('has a unique name', () => {
    expect(botUiPreset.name).toBe('bot-2ch-ui');
  });

  it('keeps keyframes under extend', () => {
    expect(Object.keys(botUiPreset.theme?.extend?.keyframes ?? {})).toEqual(expect.arrayContaining(['marchingAnts', 'borderBlink', 'pulse']));
    expect(botUiPreset.theme?.keyframes).toBeUndefined();
  });

  it('ships the ring utility', () => {
    expect(botUiPreset.utilities?.extend?.ringInset?.className).toBe('ring-inset');
  });
});
