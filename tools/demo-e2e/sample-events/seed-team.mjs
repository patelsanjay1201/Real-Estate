// DEMO ONLY. Builds the demo organization's structure and team through the app's own REST API:
// company, branch, department, team, and one member per role. Invitations are accepted with the
// token from the invitation email caught by Mailpit (EMAIL_PROVIDER=smtp, SMTP_URL=smtp://localhost:1025).
//
//   OWNER_EMAIL=owner@skyline.demo OWNER_PASSWORD=... MEMBER_PASSWORD=... node seed-team.mjs
const API = process.env.API_URL ?? 'http://localhost:4000/api/v1';
const MAILPIT = process.env.MAILPIT_URL ?? 'http://localhost:8025';
const { OWNER_EMAIL, OWNER_PASSWORD, MEMBER_PASSWORD } = process.env;
if (!OWNER_EMAIL || !OWNER_PASSWORD || !MEMBER_PASSWORD) throw new Error('Set OWNER_EMAIL, OWNER_PASSWORD and MEMBER_PASSWORD');

async function call(method, path, body, token) {
  const res = await fetch(API + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function inviteToken(email) {
  for (let i = 0; i < 20; i++) {
    const list = await (await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`)).json();
    const id = list.messages?.[0]?.ID;
    if (id) {
      const msg = await (await fetch(`${MAILPIT}/api/v1/message/${id}`)).json();
      const m = /accept-invitation\?token=([^\s"&<]+)/.exec(`${msg.Text} ${msg.HTML}`);
      if (m) return decodeURIComponent(m[1]);
    }
    await sleep(500);
  }
  throw new Error(`No invitation email for ${email} in Mailpit`);
}

const { accessToken: owner } = await call('POST', '/auth/login', { email: OWNER_EMAIL, password: OWNER_PASSWORD });
await call('PATCH', '/organization', { timezone: 'Asia/Kolkata', currency: 'INR' }, owner).catch((e) => console.warn(e.message));
const company = (await call('POST', '/companies', { name: 'Skyline Developers Pvt Ltd', reraNumber: 'P52100012345' }, owner)).data;
const branch = (await call('POST', '/branches', { companyId: company.id, name: 'Pune Sales Office', city: 'Pune' }, owner)).data;
const dept = (await call('POST', '/departments', { branchId: branch.id, name: 'Sales' }, owner)).data;

const people = [
  { fullName: 'Neha Sharma', email: 'neha.admin@skyline.demo', roleKeys: ['org_admin'] },
  { fullName: 'Vikram Mehta', email: 'vikram.head@skyline.demo', roleKeys: ['sales_head'] },
  { fullName: 'Anjali Iyer', email: 'anjali.manager@skyline.demo', roleKeys: ['sales_manager'] },
  { fullName: 'Rahul Verma', email: 'rahul.sales@skyline.demo', roleKeys: ['sales_executive'] },
  { fullName: 'Pooja Singh', email: 'pooja.sales@skyline.demo', roleKeys: ['sales_executive'] },
  { fullName: 'Karan Joshi', email: 'karan.presales@skyline.demo', roleKeys: ['presales'] },
  { fullName: 'Meera Kapoor', email: 'meera.marketing@skyline.demo', roleKeys: ['marketing_manager'] },
  { fullName: 'Suresh Patil', email: 'suresh.crm@skyline.demo', roleKeys: ['crm_executive'] },
  { fullName: 'Divya Rao', email: 'divya.finance@skyline.demo', roleKeys: ['finance'] },
];
const ids = {};
for (const p of people) {
  const r = await call('POST', '/members', { ...p, branchId: branch.id }, owner);
  const token = await inviteToken(p.email);
  await call('POST', '/invitations/accept', { token, password: MEMBER_PASSWORD });
  ids[p.email] = r.data?.id ?? r.data?.membershipId;
  console.log(`member ready: ${p.fullName} <${p.email}> ${p.roleKeys.join(',')}`);
}
const members = (await call('GET', '/members?limit=100', null, owner)).data;
const idOf = (email) => members.find((m) => (m.email ?? m.user?.email) === email)?.id;
const team = (await call('POST', '/teams', { departmentId: dept.id, name: 'Skyline Residency Sales', managerId: idOf('anjali.manager@skyline.demo') }, owner)).data;
for (const e of ['rahul.sales@skyline.demo', 'pooja.sales@skyline.demo', 'karan.presales@skyline.demo']) {
  await call('POST', `/teams/${team.id}/members`, { membershipId: idOf(e) }, owner);
}
console.log(`Done: company, branch "${branch.name}", team "${team.name}" and ${people.length} members`);
