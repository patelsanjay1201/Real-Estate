import { envKeys, strayDbKeys } from './load-env';

describe('load-env', () => {
  it('reads variable names from a .env file, skipping comments and blanks', () => {
    expect(envKeys('# comment\n\nA=1\nexport B="x"\n  C = 2\n#D=3\n')).toEqual(['A', 'B', 'C']);
  });

  it('reports every key in packages/db/.env except MIGRATION_DATABASE_URL', () => {
    const text = 'MIGRATION_DATABASE_URL=postgresql://x\nWHATSAPP_PROVIDER=none\nAPP_DATABASE_URL=postgresql://y\n';
    expect(strayDbKeys(text)).toEqual(['WHATSAPP_PROVIDER', 'APP_DATABASE_URL']);
    expect(strayDbKeys('MIGRATION_DATABASE_URL=postgresql://x\n')).toEqual([]);
  });
});
