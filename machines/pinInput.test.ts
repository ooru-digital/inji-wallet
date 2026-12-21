import {interpret} from 'xstate';
import {pinInputMachine} from './pinInput';

describe('pinInputMachine CLEAR', () => {
  const start = () => {
    const inputRefs = Array.from({length: 6}, () => ({
      current: {focus: jest.fn()},
    }));
    const service = interpret(
      pinInputMachine.withContext({
        ...pinInputMachine.context,
        inputRefs: inputRefs as any,
      }),
    ).start();
    return {service, inputRefs};
  };

  it('empties every box and goes back to the first one', () => {
    const {service, inputRefs} = start();
    '123456'
      .split('')
      .forEach((digit, index) =>
        service.send({type: 'UPDATE_INPUT', value: digit, index}),
      );
    expect(service.getSnapshot().context.values.join('')).toBe('123456');

    service.send({type: 'CLEAR'});

    const {context} = service.getSnapshot();
    expect(context.values).toEqual([]);
    expect(context.selectedIndex).toBe(0);
    expect(inputRefs[0].current.focus).toHaveBeenCalled();
  });
});

describe('pinInputMachine delayed focus', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const start = () => {
    const inputRefs = Array.from({length: 6}, () => ({
      current: {focus: jest.fn()},
    }));
    const service = interpret(
      pinInputMachine.withContext({
        ...pinInputMachine.context,
        inputRefs: inputRefs as any,
      }),
    ).start();
    return {service, inputRefs};
  };

  it('does not focus the last box again once the code is complete', () => {
    const {service, inputRefs} = start();
    jest.advanceTimersByTime(100);
    '12345'
      .split('')
      .forEach((digit, index) =>
        service.send({type: 'UPDATE_INPUT', value: digit, index}),
      );
    const focusesBeforeLastDigit = inputRefs[5].current.focus.mock.calls.length;

    // The last digit arrives within 100 ms of focus moving to the last box.
    service.send({type: 'UPDATE_INPUT', value: '6', index: 5});
    jest.advanceTimersByTime(100);

    expect(inputRefs[5].current.focus).toHaveBeenCalledTimes(
      focusesBeforeLastDigit,
    );
  });

  it('still focuses the selected box while the code is incomplete', () => {
    const {inputRefs} = start();

    jest.advanceTimersByTime(100);

    expect(inputRefs[0].current.focus).toHaveBeenCalledTimes(1);
  });

  it('focuses the first box after the code is cleared', () => {
    const {service, inputRefs} = start();
    '123456'
      .split('')
      .forEach((digit, index) =>
        service.send({type: 'UPDATE_INPUT', value: digit, index}),
      );
    inputRefs[0].current.focus.mockClear();

    service.send({type: 'CLEAR'});
    jest.advanceTimersByTime(100);

    expect(inputRefs[0].current.focus).toHaveBeenCalled();
  });
});
