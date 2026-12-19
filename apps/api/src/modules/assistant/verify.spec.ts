import { money } from './present';
import { numbersIn, unverifiedNumbers, wrongCounts } from './verify';

describe('assistant number checks', () => {
  it('normalises Indian and plain number formats', () => {
    expect(numbersIn('₹4,50,000 or 450000.00 and 45.50 lakh')).toEqual(['450000', '450000', '45.5']);
  });

  it('ignores numbered-list markers but not numbers inside lines', () => {
    expect(numbersIn('1. Asha has 12 leads\n2) Ravi has 3')).toEqual(['12', '3']);
  });

  it('flags numbers that are in no source, once each', () => {
    const sources = [JSON.stringify({ leads: 12, value: money('INR', 4_500_000_00n) }), 'How many leads in 2026?'];
    expect(unverifiedNumbers('You have 12 leads worth ₹45 lakh (₹45,00,000); about 37% convert, 37 in all.', sources)).toEqual(['37']);
  });

  it('treats dates and times as whole values and ignores ids', () => {
    expect(numbersIn('Due 2026-12-12 12:48 for lead 01a26902-8bcb-7751-8574-8b6d840403a6')).toEqual(['2026-12-12', '12:48']);
    const source = JSON.stringify({ id: '01a26902-8bcb-7751-8574-8b6d840403a6', due: '2026-12-07 07:05' });
    expect(unverifiedNumbers('7 tasks, first due 2026-12-07 07:05', [source])).toEqual(['7']);
  });

  it('formats money for people to read', () => {
    expect(money('INR', 4_500_000_00n)).toBe('₹45,00,000 (45 lakh)');
    expect(money('INR', 12_345_678_900n)).toBe('₹12,34,56,789 (12.35 crore)');
    expect(money('INR', 99_950n)).toBe('₹999.50');
    expect(money('USD', 120_050n)).toBe('USD 1,200.50');
  });
});

describe('count claims', () => {
  const counts = [
    { noun: 'leads', n: 10 },
    { noun: 'leads', n: 1, label: 'Website' },
    { noun: 'leads', n: 2, label: 'New inquiry' },
  ];
  it('accepts totals and labelled counts named in the same sentence', () => {
    expect(wrongCounts('10 leads came in. 1 lead came from Website.', counts)).toEqual([]);
    expect(wrongCounts('2 leads are in New inquiry.', counts)).toEqual([]);
  });
  it('flags a count that matches only an unrelated figure', () => {
    // "2" is the New inquiry stage count, not the number of leads that came in.
    expect(wrongCounts('There are 2 new leads this month.', counts)).toEqual(['2 new leads']);
    expect(wrongCounts('12 leads came in.', counts)).toEqual(['12 leads']);
  });
  it('reads "8 units and Tower B" as units, not towers (a real llama3.2 answer)', () => {
    const inventory = [
      { noun: 'towers', n: 2 },
      { noun: 'units', n: 16 },
      { noun: 'units', n: 16, label: 'Available' },
      { noun: 'units', n: 8, label: 'Tower A' },
      { noun: 'units', n: 8, label: 'Tower B' },
    ];
    const answer = 'Skyline Residency has 2 towers, Tower A with 8 units and Tower B with 8 units, for a total of 16 units, all available.';
    expect(wrongCounts(answer, inventory)).toEqual([]);
    // A wrong number next to the same words is still caught.
    expect(wrongCounts('Skyline Residency has 3 towers, Tower A with 9 units and Tower B with 8 units.', inventory)).toEqual([
      '3 towers',
      '9 units',
    ]);
    // Joining words never stand in for the thing counted.
    expect(wrongCounts('8 units in Tower A.', inventory)).toEqual([]);
    expect(wrongCounts('2 available towers.', inventory)).toEqual([]);
  });
  it('leaves kinds of things the tools did not count to the general check', () => {
    expect(wrongCounts('You have 3 tasks.', counts)).toEqual([]);
  });
});
