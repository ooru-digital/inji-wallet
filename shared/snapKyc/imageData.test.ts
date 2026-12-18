import {hasJpeg2000Portrait} from './imageData';

// CodeRabbit on #114: a JPEG 2000 portrait counts as present but the match can't decode it, so the
// face check must stop instead of accepting liveness alone.
describe('hasJpeg2000Portrait', () => {
  it('finds a JPEG 2000 portrait', () => {
    expect(
      hasJpeg2000Portrait([
        'data:image/png;base64,AA',
        'data:image/jp2;base64,AA',
      ]),
    ).toBe(true);
  });

  it('ignores other photos', () => {
    expect(
      hasJpeg2000Portrait(['data:image/jpeg;base64,AA', 'https://x/p.jp2']),
    ).toBe(false);
    expect(hasJpeg2000Portrait([])).toBe(false);
  });
});
