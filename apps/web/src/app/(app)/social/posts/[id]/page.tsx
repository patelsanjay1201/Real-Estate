'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { PostEditor, PostPreview } from '@/components/social/post-editor';
import { CheckList, TargetList } from '@/components/social/post-status';
import { SocialTabs } from '@/components/social/social-tabs';
import { Alert, Badge, Button, Card, EmptyState, Field, PageHeader, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { accountLabel, captionFor, POST_STATUS_LABEL, postTone, SocialPlatform, SocialPost } from '@/lib/social';
import { useOrgTime } from '@/lib/time';

export default function SocialPostPage() {
  const { id } = useParams<{ id: string }>();
  const { dateTime } = useOrgTime();
  const [post, setPost] = useState<SocialPost | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState('');

  const load = useCallback(async () => {
    try {
      setPost((await api<{ data: SocialPost }>(`/social/posts/${id}`)).data);
      setError(null);
    } catch (e) {
      if (e instanceof ApiError && e.problem.status === 404) setNotFound(true);
      else setError(e instanceof ApiError ? e.message : 'Could not load the post');
    }
  }, [id]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set when the fetch this effect starts resolves
    void load();
  }, [load]);

  async function act(path: 'submit' | 'approve' | 'send-back' | 'cancel', json?: unknown, done?: string) {
    if (!post) return;
    setBusy(path);
    setError(null);
    setNotice(null);
    try {
      const r = await api<{ data: SocialPost }>(`/social/posts/${post.id}/${path}`, {
        method: 'POST',
        json: json ?? {},
        headers: { 'If-Match': String(post.version) },
      });
      setPost(r.data);
      setNote('');
      if (done) setNotice(done);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not update the post');
      if (e instanceof ApiError && e.problem.status === 409) void load();
    } finally {
      setBusy(null);
    }
  }

  if (notFound) {
    return (
      <>
        <SocialTabs />
        <EmptyState title="Post not found">
          <Link href="/social" className="underline">
            Back to the planner
          </Link>
        </EmptyState>
      </>
    );
  }
  if (!post) {
    return (
      <>
        <SocialTabs />
        {error ? <Alert>{error}</Alert> : <Spinner />}
      </>
    );
  }

  const platforms = [...new Set(post.targets.map((t) => t.platform))] as SocialPlatform[];
  const decider = post.allowed.approve || post.allowed.sendBack;

  return (
    <>
      <PageHeader
        title={post.caption.split('\n')[0].slice(0, 80) || 'Post'}
        description={`Publishes ${dateTime(post.scheduledAt)}${post.project ? ` · ${post.project.name}` : ''}${post.campaign ? ` · ${post.campaign.name}` : ''}`}
        actions={
          <div className="flex gap-2">
            {post.targets.some((t) => t.account.simulated) && <Badge tone="amber">Simulated</Badge>}
            <Badge tone={postTone(post.status)}>{POST_STATUS_LABEL[post.status]}</Badge>
          </div>
        }
      />
      <SocialTabs />
      <div className="space-y-4">
        {error && <Alert>{error}</Alert>}
        {notice && <Alert tone="success">{notice}</Alert>}
        {post.decisionNote && post.status === 'DRAFT' && (
          <Alert tone="warning">
            Sent back by {post.decidedBy?.fullName ?? 'a reviewer'}: {post.decisionNote}
          </Alert>
        )}
        {post.offerDetected && <Alert tone="info">This post mentions a price or an offer, so it always needs a second person to approve it.</Alert>}

        {editing ? (
          <PostEditor
            post={post}
            onSaved={(p) => {
              setPost(p);
              setEditing(false);
              setNotice('Saved');
            }}
            onCancel={() => setEditing(false)}
          />
        ) : (
          <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <div className="space-y-4">
              {post.checks && <CheckList checks={post.checks} />}
              <Card>
                <dl className="grid gap-3 text-sm sm:grid-cols-2">
                  <div>
                    <dt className="text-slate-500">Prepared by</dt>
                    <dd>{post.author?.fullName ?? '—'}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Approval</dt>
                    <dd>
                      {!post.needsApproval
                        ? 'Not needed'
                        : post.decidedAt && post.status !== 'DRAFT'
                          ? `Approved by ${post.decidedBy?.fullName ?? '—'} ${dateTime(post.decidedAt)}`
                          : post.submittedAt
                            ? `Submitted by ${post.submittedBy?.fullName ?? '—'} ${dateTime(post.submittedAt)}`
                            : 'Needed before it is scheduled'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Accounts</dt>
                    <dd>{post.targets.map((t) => accountLabel(t.account)).join(', ') || '—'}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Festival</dt>
                    <dd>{post.festival ? `${post.festival.name} (${post.festival.date})` : '—'}</dd>
                  </div>
                </dl>
              </Card>

              <div className="flex flex-wrap gap-2">
                {post.allowed.edit && (
                  <Button variant="secondary" onClick={() => setEditing(true)}>
                    Change
                  </Button>
                )}
                {post.allowed.submit && (
                  <Button busy={busy === 'submit'} onClick={() => void act('submit', undefined, post.needsApproval ? 'Submitted for approval' : 'Scheduled')}>
                    {post.needsApproval ? 'Submit for approval' : 'Schedule'}
                  </Button>
                )}
                {post.allowed.cancel && (
                  <Button variant="danger" busy={busy === 'cancel'} onClick={() => void act('cancel', undefined, 'Cancelled')}>
                    Cancel post
                  </Button>
                )}
              </div>

              {decider && (
                <Card>
                  <h2 className="mb-2 text-sm font-semibold text-slate-900">Your decision</h2>
                  <Field label="Note (needed to send back)" htmlFor="sp-note">
                    <textarea
                      id="sp-note"
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      rows={2}
                      maxLength={1000}
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                    />
                  </Field>
                  <div className="mt-2 flex gap-2">
                    {post.allowed.approve && (
                      <Button busy={busy === 'approve'} onClick={() => void act('approve', note.trim() ? { note } : {}, 'Approved and scheduled')}>
                        Approve
                      </Button>
                    )}
                    {post.allowed.sendBack && (
                      <Button
                        variant="secondary"
                        busy={busy === 'send-back'}
                        disabled={note.trim().length < 3}
                        onClick={() => void act('send-back', { reason: note }, 'Sent back to the author')}
                      >
                        Send back
                      </Button>
                    )}
                  </div>
                </Card>
              )}

              {post.targets.length > 0 && <TargetList post={post} onChanged={setPost} />}
            </div>
            <aside className="space-y-4" aria-label="Previews">
              <h2 className="text-sm font-semibold text-slate-900">Preview</h2>
              {platforms.map((pl) => (
                <PostPreview
                  key={pl}
                  platform={pl}
                  name={accountLabel(post.targets.find((t) => t.platform === pl)!.account)}
                  text={captionFor(post, pl)}
                  mediaIds={post.media.map((m) => m.id)}
                />
              ))}
            </aside>
          </div>
        )}
      </div>
    </>
  );
}
