import { amountsIn, validateQualification } from './qualification';

const good = {
  qualification: 'QUALIFIED',
  score: 72,
  reasons: ['Wants a 3BHK', 'Budget up to 1.5 crore'],
  missingInfo: ['Timeline'],
  nextStep: 'Offer a site visit',
};

describe('validateQualification', () => {
  const ctx = 'Requirements: 3BHK. Budget up to 1.5 crore (₹1,50,00,000).';
  it('accepts a well-formed answer', () => {
    expect(validateQualification(good, ctx)).toEqual({ ok: true, value: good });
  });
  it('rejects values outside the schema', () => {
    expect(validateQualification({ ...good, qualification: 'HOT' }, ctx)).toMatchObject({ ok: false });
    expect(validateQualification({ ...good, score: 101 }, ctx)).toMatchObject({ ok: false });
    expect(validateQualification({ ...good, score: 50.5 }, ctx)).toMatchObject({ ok: false });
    expect(validateQualification({ ...good, reasons: [] }, ctx)).toMatchObject({ ok: false });
    expect(validateQualification({ ...good, nextStep: '' }, ctx)).toMatchObject({ ok: false });
    expect(validateQualification('QUALIFIED', ctx)).toMatchObject({ ok: false });
  });
  it('rejects amounts that are not in the lead data (invented prices)', () => {
    const r = validateQualification({ ...good, nextStep: 'Offer the 3BHK at ₹1,20,00,000 with 5 lakh off' }, ctx);
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining('amount') });
    expect(validateQualification({ ...good, reasons: ['Budget ₹1,50,00,000'] }, ctx)).toMatchObject({ ok: true });
  });
});

describe('amountsIn', () => {
  it('normalises common ways of writing money', () => {
    expect(amountsIn('Rs 1,20,000 or ₹120000, 1.5 Cr, 20 lakhs')).toEqual(['₹120000', '₹120000', '1.5crore', '20lakh']);
  });
});
