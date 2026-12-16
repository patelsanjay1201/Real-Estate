import { plainAnswer } from './plain';
import { when } from './present';

const stages = [
  { key: 'new_inquiry', name: 'New inquiry' },
  { key: 'site_visit_scheduled', name: 'Site visit scheduled' },
  { key: 'qualified', name: 'Qualified' },
];

describe('plain answers', () => {
  it('turns codes into the names people use and removes ids', () => {
    const r = plainAnswer(
      'Asha (id: 01a26902-8bcb-7751-8574-8b6d840403a6) came from PORTAL_MAGICBRICKS, is in new_inquiry and wants PRE_LAUNCH projects.',
      stages,
    );
    expect(r.text).toBe('Asha came from MagicBricks, is in New inquiry and wants Pre-launch projects.');
    expect(r.changed).toEqual(['id', 'PORTAL_MAGICBRICKS', 'PRE_LAUNCH', 'new_inquiry']);
  });
  it('leaves ordinary words alone', () => {
    expect(plainAnswer('Call her about the qualified lead. Priority is LOW.', stages)).toEqual({
      text: 'Call her about the qualified lead. Priority is LOW.',
      changed: [],
    });
  });
  it('writes dates and times the way people in India read them', () => {
    expect(when('Asia/Kolkata', new Date('2026-12-16T17:08:00Z'))).toBe('16 Dec 2026, 10:38 pm');
    expect(when('Asia/Kolkata', new Date('2026-09-01T03:30:00Z'))).toBe('1 Sep 2026, 9:00 am');
  });
});
