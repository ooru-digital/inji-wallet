import {matchesFilter} from './presentationFilter';

describe('matchesFilter', () => {
  const types = ['VerifiableCredential', 'NationalIDCredential'];

  it('matches anything when there is no filter', () => {
    expect(matchesFilter(types)).toBe(true);
  });

  it('applies a string pattern to the items of an array such as $.type', () => {
    const filter = {type: 'string', pattern: 'NationalID'};
    expect(matchesFilter(types, filter)).toBe(true);
    expect(
      matchesFilter(['VerifiableCredential', 'HealthIDCredential'], filter),
    ).toBe(false);
  });

  it('applies const and enum', () => {
    expect(matchesFilter(types, {const: 'NationalIDCredential'})).toBe(true);
    expect(matchesFilter(types, {const: 'BirthIDCredential'})).toBe(false);
    expect(
      matchesFilter('NationalIDCredential', {
        enum: ['BirthIDCredential', 'NationalIDCredential'],
      }),
    ).toBe(true);
    expect(matchesFilter('HealthIDCredential', {enum: ['NationalID']})).toBe(
      false,
    );
  });

  it('rejects a value of the right type that fails const', () => {
    const filter = {type: 'string', const: 'Engineering'};
    expect(matchesFilter('Engineering', filter)).toBe(true);
    expect(matchesFilter('History', filter)).toBe(false);
  });

  it('applies contains to arrays', () => {
    const filter = {type: 'array', contains: {const: 'NationalIDCredential'}};
    expect(matchesFilter(types, filter)).toBe(true);
    expect(matchesFilter(['VerifiableCredential'], filter)).toBe(false);
  });

  it('checks the type', () => {
    expect(matchesFilter('x', {type: 'string'})).toBe(true);
    expect(matchesFilter(3, {type: 'string'})).toBe(false);
    expect(matchesFilter({a: 1}, {type: 'object'})).toBe(true);
    expect(matchesFilter(18, {type: 'integer', minimum: 18})).toBe(true);
    expect(matchesFilter(17, {type: 'integer', minimum: 18})).toBe(false);
  });

  it("doesn't throw on a pattern it can't compile", () => {
    expect(matchesFilter('abc', {pattern: '('})).toBe(false);
  });
});
