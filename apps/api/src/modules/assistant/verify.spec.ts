import { money } from './present';
import { numbersIn, unverifiedNumbers } from './verify';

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
