import { budgetFromMessage, parseBedrooms, parseBudget } from './budget-parse';

const L = 100_000n * 100n;
const CR = 10_000_000n * 100n;

describe('parseBudget', () => {
  it.each([
    ['85 L', null, 85n * L],
    ['85 lakh', null, 85n * L],
    ['85Lacs', null, 85n * L],
    ['1.1 Cr', null, 110n * L],
    ['upto 1 crore', null, CR],
    ['₹ 85,00,000', null, 85n * L],
    ['8500000', null, 85n * L],
    ['1.1 - 1.25 Cr', 110n * L, 125n * L],
    ['75L to 90L', 75n * L, 90n * L],
    ['3 BHK, budget 1.1 to 1.25 Cr', 110n * L, 125n * L],
    ['90 L - 1.2 Cr', 90n * L, 120n * L],
    ['2 BHK, budget 85 L', null, 85n * L],
  ])('%s', (text, min, max) => {
    expect(parseBudget(text)).toEqual({ minMinor: min, maxMinor: max });
  });

  it.each(['', 'flexible', 'around 50', '3 BHK', '1.25 - 1.1 Cr', 'call me'])('does not guess from %p', (text) => {
    expect(parseBudget(text)).toBeNull();
  });
});

describe('parseBedrooms', () => {
  it.each([
    ['3 BHK', 3],
    ['2bhk sea facing', 2],
    ['4 bedrooms', 4],
    ['villa', null],
  ])('%s', (text, n) => expect(parseBedrooms(text)).toBe(n));
});

describe('budgetFromMessage', () => {
  it.each([
    ['3 BHK, budget 1.1 to 1.25 Cr', 110n * L, 125n * L],
    ['Looking for 2 BHK around 85 L', null, 85n * L],
    ['2-3 BHK, 75L to 90L', 75n * L, 90n * L],
    ['Name: A\nWhat is your budget?: 80,00,000', null, 80n * L],
  ])('%s', (text, min, max) => {
    expect(budgetFromMessage(text)).toEqual({ minMinor: min, maxMinor: max });
  });
  it.each(['Call me on 9876543210', 'Need 1200 sq ft near the station', 'Budget: flexible', 'Budget flexible, call 9876543210', '', null])(
    'reads nothing from %p',
    (text) => {
      expect(budgetFromMessage(text)).toBeNull();
    },
  );
});
