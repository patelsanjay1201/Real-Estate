'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Alert, Badge, Button, Card, Field, Input } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { accountLabel, CheckResult, PLATFORM_LABEL, PostTarget, SocialPost, TARGET_STATUS_LABEL, targetTone } from '@/lib/social';
import { useOrgTime } from '@/lib/time';

/** The result of the server's checks: errors stop submitting and approving; warnings are for the reviewer. */
export function CheckList({ checks }: { checks: CheckResult[] }) {
  if (checks.length === 0) return <Alert tone="success">All checks pass.</Alert>;
  const errors = checks.filter((c) => c.level === 'error');
  const warnings = checks.filter((c) => c.level === 'warning');
  return (
    <div className="space-y-2" aria-live="polite">
      {errors.length > 0 && (
        <Alert>
          <p className="font-medium">Fix before submitting:</p>
          <ul className="ml-4 list-disc">
            {errors.map((c, i) => (
              <li key={`${c.code}-${i}`}>
                {c.platform && <span className="font-medium">{PLATFORM_LABEL[c.platform]}: </span>}
                {c.message}
              </li>
            ))}
          </ul>
        </Alert>
      )}
      {warnings.length > 0 && (
        <Alert tone="warning">
          <ul className="ml-4 list-disc">
            {warnings.map((c, i) => (
              <li key={`${c.code}-${i}`}>
                {c.platform && <span className="font-medium">{PLATFORM_LABEL[c.platform]}: </span>}
                {c.message}
              </li>
            ))}
          </ul>
        </Alert>
      )}
    </div>
  );
}

/** Where the post goes and how each account is doing, with retry and "mark as published" for failed ones. */
export function TargetList({ post, onChanged }: { post: SocialPost; onChanged: (p: SocialPost) => void }) {
  const { dateTime } = useOrgTime();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [marking, setMarking] = useState<PostTarget | null>(null);
  const [permalink, setPermalink] = useState('');

  async function act(t: PostTarget, path: string, json?: unknown) {
    setBusy(t.id);
    setError(null);
    try {
      onChanged((await api<{ data: SocialPost }>(`/social/targets/${t.id}/${path}`, { method: 'POST', json: json ?? {} })).data);
      setMarking(null);
      setPermalink('');
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not update the account');
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card>
      <h2 className="mb-3 text-sm font-semibold text-slate-900">Accounts</h2>
      {error && <Alert>{error}</Alert>}
      <ul className="divide-y divide-slate-100">
        {post.targets.map((t) => (
          <li key={t.id} className="py-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <span className="font-medium text-slate-900">{accountLabel(t.account)}</span>
                <span className="text-slate-500"> · {PLATFORM_LABEL[t.platform]}</span>
              </div>
              <div className="flex gap-2">
                {t.account.simulated && <Badge tone="amber">Simulated</Badge>}
                <Badge tone={targetTone(t.status)}>{TARGET_STATUS_LABEL[t.status]}</Badge>
              </div>
            </div>
            {t.account.simulated && t.status === 'PUBLISHED' && (
              <p className="text-xs text-amber-800">
                Simulated: not on {PLATFORM_LABEL[t.platform]}.{' '}
                <Link href={`/social/accounts/${t.account.id}/simulated`} className="underline">
                  See what Meta would have received
                </Link>
              </p>
            )}
            {t.permalink && (
              <a href={t.permalink} target="_blank" rel="noopener noreferrer" className="text-xs text-slate-700 underline">
                View on {PLATFORM_LABEL[t.platform]}
                {t.manual && ' (marked by hand)'}
              </a>
            )}
            {t.publishedAt && <p className="text-xs text-slate-500">Published {dateTime(t.publishedAt)}</p>}
            {t.lastError && t.status !== 'PUBLISHED' && <p className="text-xs text-red-700">{t.lastError}</p>}
            {t.nextAttemptAt && ['QUEUED'].includes(t.status) && t.attempts > 0 && (
              <p className="text-xs text-slate-500">
                Try {t.attempts + 1} at {dateTime(t.nextAttemptAt)}
              </p>
            )}
            {t.status === 'CHECK_NEEDED' && (
              <p className="text-xs text-amber-800">
                Meta may have published this. Look at the account first: mark it as published if the post is there, or retry if it is not.
              </p>
            )}
            {(t.allowed.retry || t.allowed.markPublished) && (
              <div className="mt-2 flex gap-2">
                {t.allowed.retry && (
                  <Button variant="secondary" busy={busy === t.id && !marking} onClick={() => void act(t, 'retry')}>
                    Retry
                  </Button>
                )}
                {t.allowed.markPublished && (
                  <Button variant="secondary" onClick={() => setMarking(marking?.id === t.id ? null : t)} aria-expanded={marking?.id === t.id}>
                    Mark as published
                  </Button>
                )}
              </div>
            )}
            {marking?.id === t.id && (
              <form
                className="mt-2 flex flex-wrap items-end gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void act(t, 'mark-published', { permalink });
                }}
              >
                <Field label="Link to the post on Facebook or Instagram" htmlFor={`pl-${t.id}`}>
                  <Input id={`pl-${t.id}`} type="url" required value={permalink} onChange={(e) => setPermalink(e.target.value)} placeholder="https://" />
                </Field>
                <Button type="submit" busy={busy === t.id}>
                  Save
                </Button>
              </form>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}
