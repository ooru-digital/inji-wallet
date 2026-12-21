import {
  selectedDisclosuresByRequest,
  toDcqlDisclosuresByRequest,
} from './vpDisclosures';

const claim = (name: string) => ({
  id: undefined,
  path: [name],
  values: undefined,
});
const vcMatch = (vcKey: string, ...claims: string[]) => ({
  matchingVcInfo: {vcKey} as any,
  matchedClaims: claims.map(claim),
});

// q1 asks for a name and is matched by A and B; q2 asks for an address and is matched by A and C.
const dcqlResult = {
  matchingVCs: {
    q1: {
      allowMultipleCredentials: false,
      matchingVcs: [vcMatch('A', 'name'), vcMatch('B', 'name')],
    },
    q2: {
      allowMultipleCredentials: false,
      matchingVcs: [vcMatch('A', 'address'), vcMatch('C', 'address')],
    },
  },
} as any;

describe('toDcqlDisclosuresByRequest', () => {
  it('keeps each query’s claims apart for a card both queries matched', () => {
    expect(toDcqlDisclosuresByRequest(dcqlResult)).toEqual({
      q1: {A: [['name']], B: [['name']]},
      q2: {A: [['address']], C: [['address']]},
    });
  });

  it('is undefined for a presentation-definition request', () => {
    expect(
      toDcqlDisclosuresByRequest({
        matchingVCs: {descriptor: [{vcKey: 'A'}]},
      } as any),
    ).toBeUndefined();
  });
});

describe('selectedDisclosuresByRequest', () => {
  it('shares only the selecting query’s claims for each selected card', () => {
    const dcql = toDcqlDisclosuresByRequest(dcqlResult);

    expect(
      selectedDisclosuresByRequest({q1: ['A'], q2: ['C']}, dcql, {}),
    ).toEqual({q1: {A: [['name']]}, q2: {C: [['address']]}});
  });

  it('shares a card selected for both queries with each query’s own claims', () => {
    const dcql = toDcqlDisclosuresByRequest(dcqlResult);

    expect(
      selectedDisclosuresByRequest({q1: ['A'], q2: ['A']}, dcql, {}),
    ).toEqual({q1: {A: [['name']]}, q2: {A: [['address']]}});
  });

  it('uses the claims the holder picked when the request is not DCQL', () => {
    expect(
      selectedDisclosuresByRequest({descriptor: ['A']}, undefined, {
        A: ['given_name'],
        B: ['address'],
      }),
    ).toEqual({descriptor: {A: ['given_name']}});
  });
});
