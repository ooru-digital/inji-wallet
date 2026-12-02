import {interpret} from 'xstate';
import {VCItemEvents, VCItemMachine} from './VCItemMachine';
import {VCMetadata} from '../../../shared/VCMetadata';
import {RevocationStatus} from '../../../shared/vcVerifier/VcVerifier';
import {
  MAX_PARALLEL_CHECKS,
  checkCardInBackground,
  holdBackgroundStatusChecks,
  preferBackgroundStatusCheck,
  queueBackgroundStatusCheck,
} from './backgroundStatusChecks';

jest.mock('../../../screens/Home/HomeScreenController', () => ({
  getHomeMachineService: jest.fn(),
}));
jest.mock('./VCItemServices', () => ({VCItemServices: () => ({})}));
jest.mock('../../../shared/openId4VCI/Utils', () => ({
  getVcVerificationDetails: jest.fn(),
}));
jest.mock('../../../shared/keystore/SecureKeystore', () => ({
  getBindingCertificateConstant: jest.fn(),
}));
jest.mock('../../../shared/cryptoutil/cryptoUtil', () => ({
  isHardwareKeystoreExists: false,
}));
jest.mock('../../backupAndRestore/backup/backupMachine', () => ({
  BackupEvents: {DATA_BACKUP: () => ({type: 'DATA_BACKUP'})},
}));

const verified = {
  isVerified: true,
  verificationErrorCode: '',
  isRevoked: RevocationStatus.FALSE,
};

function startCard(id: string, verifyCredential: () => Promise<unknown>) {
  const machine = VCItemMachine.withConfig({
    services: {verifyCredential} as any,
    actions: {
      storeContext: jest.fn(),
      updateVcMetadata: jest.fn(),
      logStatusChangedOnReverification: jest.fn(),
      requestVcContext: jest.fn(),
      setPinCard: jest.fn(),
    } as any,
  }).withContext({
    ...VCItemMachine.context,
    vcMetadata: new VCMetadata({id, timestamp: '1', isVerified: true}),
  });
  return interpret(machine).start({
    vcUtilitiesState: 'idle',
    verifyState: 'idle',
  } as any);
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

describe('background card status checks', () => {
  it('checks a few cards at a time, leaving the rest idle and responsive', async () => {
    // Fill every slot but one, so `first` takes the last and `second` has to wait.
    const finishOthers: (() => void)[] = [];
    for (let i = 1; i < MAX_PARALLEL_CHECKS; i++) {
      queueBackgroundStatusCheck(
        () => new Promise<void>(resolve => finishOthers.push(resolve)),
      );
    }
    let finishFirst: (value: unknown) => void = () => undefined;
    const first = startCard(
      'first',
      () => new Promise(resolve => (finishFirst = resolve)),
    );
    const secondCheck = jest.fn(() => Promise.resolve(verified));
    const second = startCard('second', secondCheck);

    queueBackgroundStatusCheck(async () => {
      await checkCardInBackground(first as any, 60_000);
    });
    queueBackgroundStatusCheck(async () => {
      await checkCardInBackground(second as any, 60_000);
    });
    await flush();

    expect(
      first.getSnapshot().matches('vcUtilitiesState.reverificationState'),
    ).toBe(true);
    expect(second.getSnapshot().matches('vcUtilitiesState.idle')).toBe(true);
    expect(secondCheck).not.toHaveBeenCalled();

    second.send(VCItemEvents.KEBAB_POPUP());
    expect(second.getSnapshot().matches('vcUtilitiesState.kebabPopUp')).toBe(
      true,
    );
    second.send(VCItemEvents.DISMISS());

    finishFirst(verified);
    await flush();
    await flush();

    expect(first.getSnapshot().matches('vcUtilitiesState.idle')).toBe(true);
    expect(secondCheck).toHaveBeenCalledTimes(1);
    finishOthers.forEach(finish => finish());
    await flush();
  });

  it('runs up to the limit at once', async () => {
    const finishes: (() => void)[] = [];
    const started = jest.fn();
    for (let i = 0; i <= MAX_PARALLEL_CHECKS; i++) {
      queueBackgroundStatusCheck(() => {
        started();
        return new Promise<void>(resolve => finishes.push(resolve));
      });
    }
    await flush();
    expect(started).toHaveBeenCalledTimes(MAX_PARALLEL_CHECKS);

    finishes[0]();
    await flush();
    expect(started).toHaveBeenCalledTimes(MAX_PARALLEL_CHECKS + 1);
    finishes.forEach(finish => finish());
    await flush();
  });

  it('checks the card on screen before the others still waiting', async () => {
    const finishes: (() => void)[] = [];
    for (let i = 0; i < MAX_PARALLEL_CHECKS; i++) {
      queueBackgroundStatusCheck(
        () => new Promise<void>(resolve => finishes.push(resolve)),
      );
    }
    const order: string[] = [];
    queueBackgroundStatusCheck(async () => {
      order.push('other');
    }, 'other');
    queueBackgroundStatusCheck(async () => {
      order.push('front');
    }, 'front');

    preferBackgroundStatusCheck('front');
    finishes[0]();
    await flush();
    finishes.slice(1).forEach(finish => finish());
    await flush();

    expect(order).toEqual(['front', 'other']);
  });

  it('skips a card that is busy when its turn comes', async () => {
    const check = jest.fn(() => Promise.resolve(verified));
    const card = startCard('busy', check);
    card.send(VCItemEvents.KEBAB_POPUP());
    const onStart = jest.fn();

    const checked = await checkCardInBackground(card as any, 60_000, onStart);

    expect(checked).toBe(false);
    expect(onStart).not.toHaveBeenCalled();
    expect(check).not.toHaveBeenCalled();
  });

  it('drops a queued check that is cancelled before its turn', async () => {
    const finishes: (() => void)[] = [];
    for (let i = 0; i < MAX_PARALLEL_CHECKS; i++) {
      queueBackgroundStatusCheck(
        () => new Promise<void>(resolve => finishes.push(resolve)),
      );
    }
    const cancelled = jest.fn(() => Promise.resolve());
    const cancel = queueBackgroundStatusCheck(cancelled);

    cancel();
    finishes.forEach(finish => finish());
    await flush();

    expect(cancelled).not.toHaveBeenCalled();
  });

  it('lets go of a card that never finishes, so the next one gets its turn', async () => {
    jest.useFakeTimers();
    try {
      const stuck = startCard(
        'stuck',
        () => new Promise<never>(() => undefined),
      );
      const run = checkCardInBackground(stuck as any, 1000);

      jest.advanceTimersByTime(1000);

      await expect(run).resolves.toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('a held queue starts nothing until it is released', async () => {
    const release = holdBackgroundStatusChecks(60_000);
    const run = jest.fn(() => Promise.resolve());
    queueBackgroundStatusCheck(run);
    await flush();
    expect(run).not.toHaveBeenCalled();

    release();
    await flush();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('waits for every hold to be released', async () => {
    const releaseFirst = holdBackgroundStatusChecks(60_000);
    const releaseSecond = holdBackgroundStatusChecks(60_000);
    const run = jest.fn(() => Promise.resolve());
    queueBackgroundStatusCheck(run);

    releaseFirst();
    await flush();
    expect(run).not.toHaveBeenCalled();

    releaseSecond();
    await flush();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('a hold that is never released lets go after its time limit', async () => {
    jest.useFakeTimers();
    try {
      holdBackgroundStatusChecks(1000);
      const run = jest.fn(() => Promise.resolve());
      queueBackgroundStatusCheck(run);
      await Promise.resolve();
      expect(run).not.toHaveBeenCalled();

      jest.advanceTimersByTime(1000);
      await Promise.resolve();
      await Promise.resolve();
      expect(run).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('the card on screen', () => {
  it('goes first even when its check is queued after it was preferred', async () => {
    const finishes: (() => void)[] = [];
    for (let i = 0; i < MAX_PARALLEL_CHECKS; i++) {
      queueBackgroundStatusCheck(
        () => new Promise<void>(resolve => finishes.push(resolve)),
      );
    }
    const order: string[] = [];
    queueBackgroundStatusCheck(async () => {
      order.push('other');
    }, 'other');
    preferBackgroundStatusCheck('later');
    queueBackgroundStatusCheck(async () => {
      order.push('later');
    }, 'later');

    finishes.forEach(finish => finish());
    await flush();
    await flush();

    expect(order).toEqual(['later', 'other']);
  });
});
