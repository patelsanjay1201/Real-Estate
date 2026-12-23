'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useProjects } from '@/components/leads/use-projects';
import { SocialTabs } from '@/components/social/social-tabs';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, PageHeader, Spinner } from '@/components/ui';
import { api, ApiError, Page } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { ACCOUNT_STATUS_LABEL, accountLabel, PLATFORM_LABEL, SocialAccount, SocialSetup } from '@/lib/social';
import { useOrgTime } from '@/lib/time';

const STEP_LABEL: Record<string, string> = {
  hold_posts: 'Held its queued posts',
  remove_subscription: 'Removed the Page subscription',
  revoke: 'Revoked the app on Facebook',
  delete_token: 'Deleted the saved token',
};

export default function SocialAccountsPage() {
  const { can } = useAuth();
  const { dateTime } = useOrgTime();
  const manage = can('social:connect');
  const [accounts, setAccounts] = useState<SocialAccount[] | null>(null);
  const [setup, setSetup] = useState<SocialSetup | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [pasting, setPasting] = useState(false);
  const [pageToken, setPageToken] = useState('');
  const [includeInstagram, setIncludeInstagram] = useState(true);
  const [editing, setEditing] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api<{ data: SocialAccount[]; setup: SocialSetup }>('/social/accounts');
      setAccounts(r.data);
      setSetup(r.setup);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load accounts');
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set when the fetch this effect starts resolves
    void load();
  }, [load]);

  async function run(key: string, fn: () => Promise<void>) {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong');
    } finally {
      setBusy(null);
    }
  }

  const startLogin = () =>
    run('login', async () => {
      const r = await api<{ data: { url: string } }>('/social/accounts/facebook/start', { method: 'POST' });
      window.location.assign(r.data.url);
    });

  const connectPasted = (e: React.FormEvent) => {
    e.preventDefault();
    void run('paste', async () => {
      const r = await api<{ data: SocialAccount[] }>('/social/accounts/connect', { method: 'POST', json: { pageToken, includeInstagram } });
      setPageToken('');
      setPasting(false);
      setNotice(`Connected ${r.data.map(accountLabel).join(', ')}`);
      await load();
    });
  };

  const ready = !!setup && setup.connected && setup.secretsConfigured;

  return (
    <>
      <PageHeader title="Accounts" description="Facebook Pages and Instagram business accounts the team can publish to." />
      <SocialTabs />
      <div className="space-y-4">
        {error && <Alert>{error}</Alert>}
        {notice && <Alert tone="success">{notice}</Alert>}
        {setup?.simulated && (
          <Alert tone="warning">
            <strong>Simulator.</strong> The server runs a stand-in for Meta (SOCIAL_PROVIDER=simulator). Only test accounts marked Simulated can be
            connected, and nothing is posted to Facebook or Instagram. Each simulated account shows what Meta would have received.
          </Alert>
        )}
        {setup && <SetupChecklist setup={setup} />}

        {manage && ready && (
          <Card>
            <h2 className="mb-2 text-sm font-semibold text-slate-900">{setup.simulated ? 'Connect test accounts' : 'Connect an account'}</h2>
            <p className="mb-3 text-sm text-slate-600">
              {setup.simulated
                ? 'A simulated sign-in offers two test Pages, one with a test Instagram account. No Facebook account is used.'
                : 'Sign in with Facebook as someone who manages the Page, then choose which Pages and their Instagram accounts to connect.'}
            </p>
            <div className="flex flex-wrap gap-2">
              {setup.facebookLogin && (
                <Button busy={busy === 'login'} onClick={() => void startLogin()}>
                  {setup.simulated ? 'Connect test accounts (simulated)' : 'Connect with Facebook'}
                </Button>
              )}
              {!setup.simulated && (
                <Button variant="secondary" onClick={() => setPasting((v) => !v)} aria-expanded={pasting}>
                  Paste a Page token instead
                </Button>
              )}
            </div>
            {pasting && (
              <form onSubmit={connectPasted} className="mt-3 space-y-2">
                <Field label="Page access token" htmlFor="pa-token" hint="From Meta's Graph API Explorer or Business settings. It is stored encrypted and never shown again.">
                  <Input id="pa-token" type="password" autoComplete="off" required value={pageToken} onChange={(e) => setPageToken(e.target.value)} />
                </Field>
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={includeInstagram} onChange={(e) => setIncludeInstagram(e.target.checked)} />
                  Also connect the Instagram account linked to this Page
                </label>
                <Button type="submit" busy={busy === 'paste'}>
                  Connect
                </Button>
              </form>
            )}
          </Card>
        )}

        {accounts === null ? (
          !error && <Spinner />
        ) : accounts.length === 0 ? (
          <EmptyState title="No accounts connected">
            {manage ? 'Finish the setup above, then connect a Facebook Page.' : 'An admin or marketing manager connects accounts here.'}
          </EmptyState>
        ) : (
          <ul className="space-y-3">
            {accounts.map((a) => (
              <li key={a.id}>
                <Card>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <h3 className="font-medium text-slate-900">{accountLabel(a)}</h3>
                      <p className="text-xs text-slate-500">
                        {PLATFORM_LABEL[a.platform]} · connected {dateTime(a.connectedAt)}
                        {a.connectedBy && ` by ${a.connectedBy.fullName}`} · {a.connectMethod === 'FACEBOOK_LOGIN' ? 'Facebook Login' : 'pasted token'}
                      </p>
                      <p className="text-xs text-slate-500">Last checked {dateTime(a.lastCheckedAt)}</p>
                      {a.statusReason && a.status !== 'CONNECTED' && <p className="text-xs text-amber-800">{a.statusReason}</p>}
                      <p className="mt-1 text-xs text-slate-600">
                        Projects: {a.projects.length ? a.projects.map((p) => p.name).join(', ') : 'any'} · Who may publish:{' '}
                        {a.posters.length ? a.posters.map((p) => p?.fullName).join(', ') : 'anyone allowed to publish'}
                      </p>
                    </div>
                    <div className="flex gap-2">
                      {a.simulated && <Badge tone="amber">Simulated</Badge>}
                      <Badge tone={a.status === 'CONNECTED' ? 'green' : a.status === 'NEEDS_RECONNECT' ? 'amber' : 'neutral'}>
                        {ACCOUNT_STATUS_LABEL[a.status]}
                      </Badge>
                    </div>
                  </div>
                  {a.simulated && (
                    <p className="mt-2 text-xs text-amber-800">
                      A test account: posts to it are simulated and never reach {a.platform === 'INSTAGRAM' ? 'Instagram' : 'Facebook'}.{' '}
                      {setup?.simulated && (
                        <Link href={`/social/accounts/${a.id}/simulated`} className="font-medium underline">
                          View simulated posts
                        </Link>
                      )}
                    </p>
                  )}
                  {setup && a.simulated !== setup.simulated && a.status !== 'DISCONNECTED' && (
                    <p className="mt-1 text-xs text-amber-800">
                      {a.simulated
                        ? 'The server now publishes to Meta, so posts for this test account are held. Disconnect it when you are done testing.'
                        : 'The server runs the simulator, so posts for this real account are held until it publishes to Meta again.'}
                    </p>
                  )}
                  {manage && (
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button
                        variant="secondary"
                        busy={busy === `check-${a.id}`}
                        onClick={() =>
                          void run(`check-${a.id}`, async () => {
                            const r = await api<{ data: SocialAccount }>(`/social/accounts/${a.id}/check`, { method: 'POST' });
                            setNotice(`${accountLabel(r.data)}: ${ACCOUNT_STATUS_LABEL[r.data.status]}`);
                            await load();
                          })
                        }
                      >
                        Check connection
                      </Button>
                      <Button variant="secondary" onClick={() => setEditing(editing === a.id ? null : a.id)} aria-expanded={editing === a.id}>
                        Projects and people
                      </Button>
                      <Button
                        variant="danger"
                        busy={busy === `off-${a.id}`}
                        onClick={() =>
                          void run(`off-${a.id}`, async () => {
                            const r = await api<{ data: SocialAccount; steps: { step: string; ok: boolean; error?: string }[] }>(
                              `/social/accounts/${a.id}/disconnect`,
                              { method: 'POST' },
                            );
                            setNotice(
                              `Disconnected ${accountLabel(r.data)}. ${r.steps
                                .map((s) => `${STEP_LABEL[s.step] ?? s.step}: ${s.ok ? (s.error ?? 'done') : `failed (${s.error ?? 'unknown'})`}`)
                                .join('; ')}`,
                            );
                            await load();
                          })
                        }
                      >
                        Disconnect
                      </Button>
                    </div>
                  )}
                  {editing === a.id && (
                    <AccessEditor
                      account={a}
                      onSaved={async () => {
                        setEditing(null);
                        setNotice('Saved');
                        await load();
                      }}
                    />
                  )}
                </Card>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}

function SetupChecklist({ setup }: { setup: SocialSetup }) {
  if (setup.simulated) {
    if (setup.publicUrl.set && setup.secretsConfigured) return null;
    return (
      <Card>
        <h2 className="mb-2 text-sm font-semibold text-slate-900">Setup</h2>
        <ul className="space-y-1 text-sm">
          {!setup.secretsConfigured && <li>○ Encryption key set (SECRETS_KEY), so test tokens are stored like real ones</li>}
          {!setup.publicUrl.set && <li>○ PUBLIC_API_URL set (http://localhost:4000 is fine), so the simulator fetches images the way Meta does</li>}
        </ul>
      </Card>
    );
  }
  const items = [
    { ok: setup.connected, label: 'Meta app set on the server (SOCIAL_PROVIDER=graph, META_APP_ID, META_APP_SECRET)' },
    { ok: setup.secretsConfigured, label: 'Encryption key set (SECRETS_KEY), so Page tokens can be stored safely' },
    { ok: setup.facebookLogin, label: 'Facebook Login available (optional: you can paste a Page token instead)' },
    { ok: setup.publicUrl.set && setup.publicUrl.https, label: 'Public https address for the API (PUBLIC_API_URL), so Instagram can fetch images' },
  ];
  if (items.every((i) => i.ok)) return null;
  return (
    <Card>
      <h2 className="mb-2 text-sm font-semibold text-slate-900">Setup</h2>
      {!setup.connected && <Alert tone="info">Not connected: publishing to Facebook and Instagram is off until the server has a Meta app.</Alert>}
      <ul className="mt-2 space-y-1 text-sm">
        {items.map((i) => (
          <li key={i.label} className="flex gap-2">
            <span aria-hidden="true" className={i.ok ? 'text-green-700' : 'text-slate-400'}>
              {i.ok ? '✓' : '○'}
            </span>
            <span className={i.ok ? 'text-slate-700' : 'text-slate-900'}>
              {i.label}
              <span className="sr-only">{i.ok ? ' (done)' : ' (not done)'}</span>
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-xs text-slate-600">
        In the Meta app, add this as a valid OAuth redirect URI: <code className="break-all rounded bg-slate-100 px-1">{setup.redirectUri}</code>. See
        docs/social-setup.md for the full steps.
      </p>
    </Card>
  );
}

function AccessEditor({ account, onSaved }: { account: SocialAccount; onSaved: () => Promise<void> }) {
  const projects = useProjects();
  const [members, setMembers] = useState<{ id: string; user: { fullName: string } }[] | null>(null);
  const [projectIds, setProjectIds] = useState(account.projects.map((p) => p.id));
  const [posterIds, setPosterIds] = useState(account.posters.map((p) => p!.id));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api<Page<{ id: string; user: { fullName: string } }>>('/members?limit=200&status=ACTIVE')
      .then((r) => live && setMembers(r.data))
      .catch(() => live && setMembers([]));
    return () => {
      live = false;
    };
  }, []);

  const toggle = (list: string[], set: (v: string[]) => void, id: string) => set(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api(`/social/accounts/${account.id}/projects`, { method: 'PUT', json: { projectIds, posterIds } });
      await onSaved();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-4 space-y-3 border-t border-slate-100 pt-3">
      {error && <Alert>{error}</Alert>}
      <fieldset>
        <legend className="text-sm font-medium text-slate-900">Projects this account posts about</legend>
        <p className="text-xs text-slate-500">None chosen means any project.</p>
        <div className="mt-1 grid gap-1 sm:grid-cols-2">
          {projects.map((p) => (
            <label key={p.id} className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={projectIds.includes(p.id)} onChange={() => toggle(projectIds, setProjectIds, p.id)} />
              {p.name}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend className="text-sm font-medium text-slate-900">Who may publish to it</legend>
        <p className="text-xs text-slate-500">None chosen means anyone allowed to publish posts.</p>
        {members === null ? (
          <Spinner small />
        ) : members.length === 0 ? (
          <p className="text-xs text-slate-500">The member list is not available to you.</p>
        ) : (
          <div className="mt-1 grid gap-1 sm:grid-cols-2">
            {members.map((m) => (
              <label key={m.id} className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={posterIds.includes(m.id)} onChange={() => toggle(posterIds, setPosterIds, m.id)} />
                {m.user.fullName}
              </label>
            ))}
          </div>
        )}
      </fieldset>
      <Button busy={busy} onClick={() => void save()}>
        Save
      </Button>
    </div>
  );
}
