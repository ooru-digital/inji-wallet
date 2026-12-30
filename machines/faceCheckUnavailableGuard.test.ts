import {ScanGuards} from './bleShare/scan/scanGuards';
import {openID4VPGuards} from './openID4VP/openID4VPGuards';

// A camera (or face check) that never started used to be logged as a failed face verification and
// to use up the retry (credflow-api#5466).
describe('isFaceCheckUnavailable', () => {
  const guards = [
    ['Bluetooth share', ScanGuards().isFaceCheckUnavailable],
    ['OpenID4VP share', openID4VPGuards().isFaceCheckUnavailable],
  ] as const;

  it.each(guards)('%s: true for camera and start-up problems', (_, guard) => {
    expect(guard({}, {type: 'FACE_INVALID', reason: 'cameraUnavailable'})).toBe(
      true,
    );
    expect(guard({}, {type: 'FACE_INVALID', reason: 'checkUnavailable'})).toBe(
      true,
    );
  });

  it.each(guards)('%s: false for a face that failed', (_, guard) => {
    expect(guard({}, {type: 'FACE_INVALID', reason: 'mismatch'})).toBe(false);
    expect(guard({}, {type: 'FACE_INVALID', reason: 'notVerified'})).toBe(
      false,
    );
    expect(guard({}, {type: 'FACE_INVALID'})).toBe(false);
  });
});
