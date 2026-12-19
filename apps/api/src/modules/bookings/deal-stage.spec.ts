import { dealStageFor, type DealFacts } from './deal-stage';

const inst = (id: string, due: string, amount: number) => ({
  id,
  dueDate: new Date(`${due}T00:00:00Z`),
  position: 0,
  amountMinor: BigInt(amount),
});
const base: DealFacts = { agreementSent: false, agreementConfirmed: false, plan: null, confirmedMinor: 0n };
const plan = { approved: true, installments: [inst('a', '2027-01-01', 100), inst('b', '2027-06-01', 900)] };

describe('dealStageFor', () => {
  it('stays Booked until the agreement is sent', () => {
    expect(dealStageFor(base, '2027-01-10')).toBe('booked');
  });

  it('is Agreement pending while the signing is not confirmed', () => {
    expect(dealStageFor({ ...base, agreementSent: true }, '2027-01-10')).toBe('agreement_pending');
  });

  it('is Agreement completed when signed but the payment plan is missing or not approved', () => {
    const signed = { ...base, agreementSent: true, agreementConfirmed: true };
    expect(dealStageFor(signed, '2027-01-10')).toBe('agreement_completed');
    expect(dealStageFor({ ...signed, plan: { ...plan, approved: false }, confirmedMinor: 1000n }, '2027-01-10')).toBe(
      'agreement_completed',
    );
  });

  it('is Payment pending when an installment due today or earlier is not fully paid', () => {
    const signed = { ...base, agreementSent: true, agreementConfirmed: true, plan };
    expect(dealStageFor({ ...signed, confirmedMinor: 50n }, '2027-01-10')).toBe('payment_pending');
    expect(dealStageFor({ ...signed, confirmedMinor: 0n }, '2027-01-01')).toBe('payment_pending');
  });

  it('is Closed won when every installment due so far is paid', () => {
    const signed = { ...base, agreementSent: true, agreementConfirmed: true, plan };
    expect(dealStageFor({ ...signed, confirmedMinor: 100n }, '2027-01-10')).toBe('closed_won');
    expect(dealStageFor({ ...signed, confirmedMinor: 0n }, '2026-12-31')).toBe('closed_won');
  });
});
