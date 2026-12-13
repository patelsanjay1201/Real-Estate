import { TestApp } from './harness';

const bearer = { type: 'bearer' as const };
const api = '/api/v1';
let seq = 0;
export const uniq = (p: string) => `${p}-${++seq}-${Date.now() % 100000}`;
export const PRICE = '850000000'; // ₹85,00,000 in paise

/** A project with one tower and unit type; `units(n)` adds units with an approved price. */
export async function inventory(t: TestApp, owner: string, checker: string) {
  const co = await t
    .http()
    .post(`${api}/companies`)
    .auth(owner, bearer)
    .send({ name: uniq('Co') })
    .expect(201);
  const p = await t
    .http()
    .post(`${api}/projects`)
    .auth(owner, bearer)
    .send({ companyId: co.body.data.id, name: uniq('Skyline'), city: 'Pune' })
    .expect(201);
  const projectId = p.body.data.id as string;
  const tower = await t.http().post(`${api}/projects/${projectId}/towers`).auth(owner, bearer).send({ name: 'A', floors: 20 }).expect(201);
  const ut = await t
    .http()
    .post(`${api}/projects/${projectId}/unit-types`)
    .auth(owner, bearer)
    .send({ name: '2 BHK', category: 'APARTMENT' })
    .expect(201);
  const unit = async () =>
    (
      await t
        .http()
        .post(`${api}/projects/${projectId}/units`)
        .auth(owner, bearer)
        .send({ unitNumber: uniq('U'), unitTypeId: ut.body.data.id, towerId: tower.body.data.id, floor: 5, carpetAreaSqft: '850' })
        .expect(201)
    ).body.data.id as string;
  return {
    projectId,
    unpriced: unit,
    /** Units with an approved list price (owner drafts and submits, the checker approves). */
    async units(n: number) {
      const ids: string[] = [];
      for (let i = 0; i < n; i++) ids.push(await unit());
      const pl = await t
        .http()
        .post(`${api}/projects/${projectId}/price-lists`)
        .auth(owner, bearer)
        .send({ name: uniq('Prices'), items: ids.map((unitId) => ({ unitId, priceMinor: PRICE })) })
        .expect(201);
      await t.http().post(`${api}/price-lists/${pl.body.data.id}/submit`).auth(owner, bearer).expect(200);
      await t.http().post(`${api}/price-lists/${pl.body.data.id}/approve`).auth(checker, bearer).expect(200);
      return ids;
    },
  };
}
