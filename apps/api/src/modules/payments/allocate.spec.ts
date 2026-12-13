import { allocate, today } from './payments.service';

const inst = (id: string, due: string, amount: number, position = 0) => ({
  id,
  dueDate: new Date(`${due}T00:00:00Z`),
  position,
  amountMinor: BigInt(amount),
});

describe('allocate', () => {
  const plan = [inst('c', '2027-03-01', 300, 2), inst('a', '2027-01-01', 100, 0), inst('b', '2027-02-01', 200, 1)];

  it('applies money to the oldest due installment first', () => {
    const r = allocate(plan, 150n, '2026-12-13');
    expect(r.map((x) => [x.id, x.paidMinor, x.outstandingMinor, x.state])).toEqual([
      ['a', 100n, 0n, 'PAID'],
      ['b', 50n, 150n, 'PART_PAID'],
      ['c', 0n, 300n, 'DUE'],
    ]);
  });

  it('marks unpaid and part-paid installments past their due date as overdue', () => {
    const r = allocate(plan, 150n, '2027-02-02');
    expect(r.map((x) => x.state)).toEqual(['PAID', 'OVERDUE', 'DUE']);
  });

  it('is due, not overdue, on the due date itself', () => {
    expect(allocate(plan, 0n, '2027-01-01')[0].state).toBe('DUE');
  });

  it('pays everything when the total is reached, and never allocates more than an installment', () => {
    const r = allocate(plan, 600n, '2028-01-01');
    expect(r.every((x) => x.state === 'PAID' && x.outstandingMinor === 0n)).toBe(true);
  });

  it('breaks ties on the same due date by position', () => {
    const r = allocate([inst('second', '2027-01-01', 100, 1), inst('first', '2027-01-01', 100, 0)], 100n, '2026-12-13');
    expect(r.map((x) => [x.id, x.state])).toEqual([
      ['first', 'PAID'],
      ['second', 'DUE'],
    ]);
  });
});

describe('today', () => {
  it('uses the organization timezone', () => {
    const now = new Date('2026-12-13T20:00:00Z');
    expect(today('Asia/Kolkata', now)).toBe('2026-12-14');
    expect(today('UTC', now)).toBe('2026-12-13');
  });
});
