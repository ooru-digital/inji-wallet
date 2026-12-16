import {HEADING_MAX_SCALE, fontCap} from './ScaledText';

describe('fontCap', () => {
  it('leaves body text uncapped', () => {
    expect(fontCap(21)).toBeUndefined();
  });

  it('caps display text', () => {
    expect(fontCap(22)).toBe(HEADING_MAX_SCALE);
  });

  it('uses an explicit cap over the display-text one', () => {
    expect(fontCap(28, 2)).toBe(2);
  });

  it('leaves text without a size uncapped', () => {
    expect(fontCap(undefined)).toBeUndefined();
  });
});
