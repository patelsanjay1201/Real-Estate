import type { DataScope } from '@reos/db';

const ORDER: DataScope[] = ['OWN', 'TEAM', 'BRANCH', 'COMPANY', 'ORGANIZATION'];

/** Widest scope wins when a member holds several roles. */
export function widestScope(scopes: DataScope[]): DataScope {
  return scopes.reduce<DataScope>((best, s) => (ORDER.indexOf(s) > ORDER.indexOf(best) ? s : best), 'OWN');
}
