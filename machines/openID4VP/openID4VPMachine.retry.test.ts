import {OpenID4VPEvents, openID4VPMachine} from './openID4VPMachine';

// Only the machine's transitions are under test: nothing here calls a service or native module.
jest.mock('./openID4VPServices', () => ({openID4VPServices: () => ({})}));
jest.mock('../../shared/openID4VP/OpenID4VP', () => ({
  __esModule: true,
  default: {},
}));

const context = (selectedVCs: Record<string, unknown[]>) => ({
  ...openID4VPMachine.context,
  selectedVCs,
});

describe('OpenID4VP retry from the error screen', () => {
  it('sends again what the holder picked for this request', () => {
    const next = openID4VPMachine.transition(
      'showError',
      OpenID4VPEvents.RETRY(),
      context({'input-1': [{vcMetadata: {id: 'card'}}]}) as any,
    );
    expect(next.matches('sendingVP')).toBe(true);
  });

  it('does nothing when nothing was picked, e.g. no card matched', () => {
    const next = openID4VPMachine.transition(
      'showError',
      OpenID4VPEvents.RETRY(),
      context({}) as any,
    );
    expect(next.value).toBe('showError');
    expect(next.changed).toBe(false);
  });

  it('forgets the earlier selection when a new request starts', () => {
    const next = openID4VPMachine.transition(
      'waitingForData',
      OpenID4VPEvents.AUTHENTICATE('request', 'flow', null, false),
      context({'input-1': [{vcMetadata: {id: 'old-card'}}]}) as any,
    );
    expect(next.context.selectedVCs).toEqual({});
  });
});
