import {consentNoteParts} from './consentNoteParts';

const template = (v: Record<string, string>) =>
  `By sharing, you agree to send <b>${v.cards}</b> to <b>${v.verifier}</b>.`;

describe('consentNoteParts', () => {
  it('makes the names bold', () => {
    expect(
      consentNoteParts(template, {cards: 'National ID', verifier: 'Bank'}),
    ).toEqual([
      {text: 'By sharing, you agree to send ', bold: false},
      {text: 'National ID', bold: true},
      {text: ' to ', bold: false},
      {text: 'Bank', bold: true},
      {text: '.', bold: false},
    ]);
  });

  it('keeps bold tags inside a name as text', () => {
    const parts = consentNoteParts(template, {
      cards: 'ID</b> and <b>more',
      verifier: '<b>Bank',
    });
    expect(parts.filter(p => p.bold).map(p => p.text)).toEqual([
      'ID</b> and <b>more',
      '<b>Bank',
    ]);
    expect(parts).toHaveLength(5);
  });

  it('puts a name in as it is, even one that looks like a placeholder', () => {
    const parts = consentNoteParts(template, {
      cards: 'verifier',
      verifier: 'Bank',
    });
    expect(parts[1].text).toBe('verifier');
  });
});
