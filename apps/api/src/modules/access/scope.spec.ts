import { widestScope } from './scope';

describe('widestScope', () => {
  it('picks the widest scope across roles', () => {
    expect(widestScope(['OWN', 'BRANCH', 'TEAM'])).toBe('BRANCH');
    expect(widestScope(['ORGANIZATION', 'OWN'])).toBe('ORGANIZATION');
  });
  it('defaults to OWN when the member has no roles', () => {
    expect(widestScope([])).toBe('OWN');
  });
});
