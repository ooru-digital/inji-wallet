// Storage outlives the reload, as it does on a phone.
const mockRecords: Record<string, string> = {};

describe('languageRestartPass', () => {
  const load = (takeResult: unknown) => {
    jest.resetModules();
    const native = {
      setLanguageRestartPass: jest.fn(),
      takeLanguageRestartPass: jest.fn(() => Promise.resolve(takeResult)),
    };
    jest.doMock('react-native', () => ({
      NativeModules: {DeepLinkIntent: native},
    }));
    jest.doMock('./storage', () => ({
      MMKV: {
        getString: (key: string) => mockRecords[key],
        setString: (key: string, value: string) => {
          mockRecords[key] = value;
        },
        removeItem: (key: string) => {
          delete mockRecords[key];
        },
      },
    }));
    return {native, pass: require('./languageRestartPass')};
  };

  it('sets the pass in native memory before the reload', () => {
    const {native, pass} = load(false);
    pass.grantLanguageRestartPass();
    expect(native.setLanguageRestartPass).toHaveBeenCalledTimes(1);
  });

  it('reads the native pass only once and keeps the answer', async () => {
    const {native, pass} = load(true);
    await expect(pass.takeLanguageRestartPass()).resolves.toBe(true);
    await expect(pass.takeLanguageRestartPass()).resolves.toBe(true);
    expect(native.takeLanguageRestartPass).toHaveBeenCalledTimes(1);
  });

  // The reload keeps the same JavaScript runtime, so the answer from the first start was reused
  // and the switch to Arabic landed on the lock screen.
  it('reads the native pass again after a new one is granted', async () => {
    const {native, pass} = load(false);
    await expect(pass.takeLanguageRestartPass()).resolves.toBe(false);
    native.takeLanguageRestartPass.mockImplementation(() =>
      Promise.resolve(true),
    );
    pass.grantLanguageRestartPass();
    await expect(pass.takeLanguageRestartPass()).resolves.toBe(true);
    expect(native.takeLanguageRestartPass).toHaveBeenCalledTimes(2);
  });

  // Review on #104: a valid pass alone doesn't reopen the list; only a skipped lock does.
  it('opens the language list once, only after the lock was skipped', async () => {
    const {pass} = load(true);
    await pass.takeLanguageRestartPass();
    expect(pass.consumeReopenLanguageList()).toBe(false);
    pass.markLanguageListToReopen();
    expect(pass.consumeReopenLanguageList()).toBe(true);
    expect(pass.consumeReopenLanguageList()).toBe(false);
  });

  it('clears the native pass when the reload did not happen', () => {
    const {native, pass} = load(true);
    pass.discardLanguageRestartPass();
    expect(native.takeLanguageRestartPass).toHaveBeenCalledTimes(1);
  });

  it('keeps the lock when there is no pass', async () => {
    const {pass} = load(false);
    await expect(pass.takeLanguageRestartPass()).resolves.toBe(false);
    expect(pass.consumeReopenLanguageList()).toBe(false);
  });

  it('keeps the lock when the native module fails', async () => {
    jest.resetModules();
    jest.doMock('react-native', () => ({
      NativeModules: {
        DeepLinkIntent: {
          takeLanguageRestartPass: () => Promise.reject(new Error('boom')),
        },
      },
    }));
    const pass = require('./languageRestartPass');
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(pass.takeLanguageRestartPass()).resolves.toBe(false);
  });

  // The storage key move reloads from Settings too, but it isn't about the language.
  it('leaves the language list closed after a reload for something else', () => {
    const {pass} = load(true);
    pass.grantLanguageRestartPass({reopenLanguageList: false});
    pass.markLanguageListToReopen();
    expect(pass.consumeReopenLanguageList()).toBe(false);
    // The next language switch reopens it again.
    pass.grantLanguageRestartPass();
    pass.markLanguageListToReopen();
    expect(pass.consumeReopenLanguageList()).toBe(true);
  });

  // CodeRabbit on #120: on iOS the reload starts a new JavaScript instance, so a choice kept only in
  // JavaScript was lost and the language list opened after the storage key move.
  it('remembers not to reopen the language list across a fresh JavaScript start', () => {
    load(true).pass.grantLanguageRestartPass({reopenLanguageList: false});
    const afterReload = load(true).pass;
    afterReload.markLanguageListToReopen();
    expect(afterReload.consumeReopenLanguageList()).toBe(false);
  });
});
