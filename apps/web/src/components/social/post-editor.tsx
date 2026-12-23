'use client';

import { useEffect, useMemo, useState } from 'react';
import { useCampaignOptions } from '@/components/campaigns/campaign-picker';
import { useProjects } from '@/components/leads/use-projects';
import { Alert, Button, Card, Field, Input, Select, Spinner } from '@/components/ui';
import { api, ApiError, Page } from '@/lib/api';
import {
  accountLabel,
  captionFor,
  Festival,
  LIMITS,
  MediaAsset,
  PLATFORM_LABEL,
  SocialAccount,
  SocialPlatform,
  SocialPost,
} from '@/lib/social';
import { isoToLocalInput, localInputToIso } from '@/lib/time';
import { MediaThumb } from './media-thumb';

interface Draft {
  caption: string;
  captionFacebook: string;
  captionInstagram: string;
  ownCaptions: boolean;
  hashtags: string;
  projectId: string;
  campaignId: string;
  festivalId: string;
  accountIds: string[];
  mediaIds: string[];
  scheduledAt: string;
}

const fromPost = (p: SocialPost | null, start?: string): Draft => ({
  caption: p?.caption ?? '',
  captionFacebook: p?.captionFacebook ?? '',
  captionInstagram: p?.captionInstagram ?? '',
  ownCaptions: !!(p?.captionFacebook || p?.captionInstagram),
  hashtags: p ? p.hashtags.map((h) => `#${h}`).join(' ') : '',
  projectId: p?.project?.id ?? '',
  campaignId: p?.campaign?.id ?? '',
  festivalId: p?.festival?.id ?? '',
  accountIds: p ? p.targets.map((t) => t.account.id) : [],
  mediaIds: p ? p.media.map((m) => m.id) : [],
  scheduledAt: p ? isoToLocalInput(p.scheduledAt) : (start ?? ''),
});

const splitTags = (s: string) =>
  s
    .split(/[\s,]+/)
    .map((t) => t.replace(/^#+/, ''))
    .filter(Boolean);

/** Prepares or changes a scheduled post: text, images, accounts and time, with Facebook and Instagram previews. */
export function PostEditor({
  post,
  start,
  onSaved,
  onCancel,
}: {
  post: SocialPost | null;
  start?: string;
  onSaved: (p: SocialPost) => void;
  onCancel?: () => void;
}) {
  const projects = useProjects();
  const campaigns = useCampaignOptions();
  const [d, setD] = useState<Draft>(() => fromPost(post, start));
  const [accounts, setAccounts] = useState<SocialAccount[] | null>(null);
  const [festivals, setFestivals] = useState<Festival[]>([]);
  const [library, setLibrary] = useState<MediaAsset[] | null>(null);
  const [picking, setPicking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const year = new Date().getFullYear();
    api<{ data: SocialAccount[] }>('/social/accounts')
      .then((r) => live && setAccounts(r.data))
      .catch(() => live && setAccounts([]));
    Promise.all([
      api<{ data: Festival[] }>(`/festivals?year=${year}`),
      api<{ data: Festival[] }>(`/festivals?year=${year + 1}`),
    ])
      .then(([a, b]) => live && setFestivals([...a.data, ...b.data]))
      .catch(() => live && setFestivals([]));
    api<Page<MediaAsset>>('/media?limit=200')
      .then((r) => live && setLibrary(r.data))
      .catch(() => live && setLibrary([]));
    return () => {
      live = false;
    };
  }, []);

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));
  const tags = splitTags(d.hashtags);
  const chosen = (accounts ?? []).filter((a) => d.accountIds.includes(a.id));
  const platforms = [...new Set(chosen.map((a) => a.platform))] as SocialPlatform[];
  const preview = {
    caption: d.caption,
    captionFacebook: d.ownCaptions && d.captionFacebook.trim() ? d.captionFacebook : null,
    captionInstagram: d.ownCaptions && d.captionInstagram.trim() ? d.captionInstagram : null,
    hashtags: tags,
  };
  const mediaById = useMemo(() => {
    const m = new Map<string, { id: string; originalName: string; width: number; height: number }>();
    for (const x of post?.media ?? []) m.set(x.id, x);
    for (const x of library ?? []) m.set(x.id, x);
    return m;
  }, [post, library]);
  // An account the post already uses stays listed even if it was disconnected since.
  const accountChoices = [
    ...(accounts ?? []),
    ...(post?.targets.filter((t) => !(accounts ?? []).some((a) => a.id === t.account.id)).map((t) => ({ ...t.account, unavailable: true })) ?? []),
  ];

  function toggleAccount(id: string) {
    set('accountIds', d.accountIds.includes(id) ? d.accountIds.filter((x) => x !== id) : [...d.accountIds, id]);
  }
  function toggleMedia(id: string) {
    if (d.mediaIds.includes(id)) set('mediaIds', d.mediaIds.filter((x) => x !== id));
    else if (d.mediaIds.length < LIMITS.images) set('mediaIds', [...d.mediaIds, id]);
  }
  function move(i: number, by: number) {
    const next = [...d.mediaIds];
    const j = i + by;
    if (j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j], next[i]];
    set('mediaIds', next);
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const scheduledAt = localInputToIso(d.scheduledAt);
    if (!scheduledAt) return setError('Choose when to publish');
    if (!d.caption.trim()) return setError('Write the post text');
    const body = {
      caption: d.caption,
      captionFacebook: d.ownCaptions ? d.captionFacebook : null,
      captionInstagram: d.ownCaptions ? d.captionInstagram : null,
      hashtags: tags,
      projectId: d.projectId || null,
      campaignId: d.campaignId || null,
      festivalId: d.festivalId || null,
      accountIds: d.accountIds,
      mediaIds: d.mediaIds,
      scheduledAt,
    };
    setSaving(true);
    try {
      const r = post
        ? await api<{ data: SocialPost }>(`/social/posts/${post.id}`, { method: 'PATCH', json: body, headers: { 'If-Match': String(post.version) } })
        : await api<{ data: SocialPost }>('/social/posts', { method: 'POST', json: body });
      onSaved(r.data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save the post');
    } finally {
      setSaving(false);
    }
  }

  const igLen = captionFor(preview, 'INSTAGRAM').length;
  const fbLen = captionFor(preview, 'FACEBOOK_PAGE').length;

  return (
    <form onSubmit={save} className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]" aria-label={post ? 'Change post' : 'New post'}>
      <div className="space-y-4">
        {error && <Alert>{error}</Alert>}
        {post && ['SCHEDULED', 'WAITING_APPROVAL'].includes(post.status) && post.needsApproval && (
          <Alert tone="info">Changing the text, images, accounts, time or project sends this post back for approval.</Alert>
        )}
        <Card>
          <Field label="Post text" htmlFor="pe-caption" hint="Used on every account unless you write a separate text for one platform.">
            <textarea
              id="pe-caption"
              value={d.caption}
              onChange={(e) => set('caption', e.target.value)}
              rows={6}
              maxLength={5000}
              required
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-500 focus:outline-none focus:ring-2 focus:ring-slate-200"
            />
          </Field>
          <label className="mt-3 flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={d.ownCaptions} onChange={(e) => set('ownCaptions', e.target.checked)} />
            Write a different text for Facebook or Instagram
          </label>
          {d.ownCaptions && (
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <Field label="Facebook text (optional)" htmlFor="pe-fb">
                <textarea
                  id="pe-fb"
                  value={d.captionFacebook}
                  onChange={(e) => set('captionFacebook', e.target.value)}
                  rows={4}
                  maxLength={5000}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                />
              </Field>
              <Field label="Instagram text (optional)" htmlFor="pe-ig">
                <textarea
                  id="pe-ig"
                  value={d.captionInstagram}
                  onChange={(e) => set('captionInstagram', e.target.value)}
                  rows={4}
                  maxLength={2200}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                />
              </Field>
            </div>
          )}
          <div className="mt-3">
            <Field label="Hashtags" htmlFor="pe-tags" hint={`Separate with spaces. ${tags.length} of ${LIMITS.hashtags}.`}>
              <Input id="pe-tags" value={d.hashtags} onChange={(e) => set('hashtags', e.target.value)} placeholder="#newlaunch #ahmedabad" />
            </Field>
          </div>
          <p className="mt-2 text-xs text-slate-500" aria-live="polite">
            Facebook text {fbLen} of {LIMITS.facebookCaption} characters · Instagram text {igLen} of {LIMITS.instagramCaption} characters
          </p>
        </Card>

        <Card>
          <h2 className="mb-2 text-sm font-semibold text-slate-900">Images</h2>
          <p className="mb-3 text-xs text-slate-500">
            Up to {LIMITS.images} images from the media library. Instagram needs at least one image; more than one makes a carousel.
          </p>
          {d.mediaIds.length > 0 && (
            <ol className="mb-3 flex flex-wrap gap-3" aria-label="Chosen images, in order">
              {d.mediaIds.map((id, i) => {
                const m = mediaById.get(id);
                return (
                  <li key={id} className="w-28">
                    <MediaThumb id={id} alt={m?.originalName ?? 'Image'} className="h-28 w-28 rounded-md" />
                    <div className="mt-1 flex justify-between text-xs">
                      <button type="button" onClick={() => move(i, -1)} disabled={i === 0} className="text-slate-600 hover:underline disabled:opacity-40" aria-label={`Move image ${i + 1} earlier`}>
                        ←
                      </button>
                      <button type="button" onClick={() => toggleMedia(id)} className="text-red-700 hover:underline" aria-label={`Remove image ${i + 1}`}>
                        Remove
                      </button>
                      <button type="button" onClick={() => move(i, 1)} disabled={i === d.mediaIds.length - 1} className="text-slate-600 hover:underline disabled:opacity-40" aria-label={`Move image ${i + 1} later`}>
                        →
                      </button>
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
          <Button type="button" variant="secondary" onClick={() => setPicking((v) => !v)} aria-expanded={picking}>
            {picking ? 'Done choosing' : 'Choose images'}
          </Button>
          {picking && (
            <div className="mt-3">
              {library === null ? (
                <Spinner small />
              ) : library.length === 0 ? (
                <p className="text-sm text-slate-600">The media library is empty. Upload images under Media library first.</p>
              ) : (
                <ul className="grid grid-cols-3 gap-2 sm:grid-cols-5" aria-label="Media library">
                  {library
                    .filter((m) => !m.archived)
                    .map((m) => {
                      const on = d.mediaIds.includes(m.id);
                      return (
                        <li key={m.id}>
                          <button
                            type="button"
                            onClick={() => toggleMedia(m.id)}
                            aria-pressed={on}
                            disabled={!on && d.mediaIds.length >= LIMITS.images}
                            className={`block w-full rounded-md border-2 ${on ? 'border-slate-900' : 'border-transparent'} disabled:opacity-40`}
                          >
                            <MediaThumb id={m.id} alt={m.originalName} className="aspect-square w-full rounded" />
                            <span className="sr-only">{on ? `Remove ${m.originalName}` : `Add ${m.originalName}`}</span>
                          </button>
                          <p className="truncate text-xs text-slate-500">
                            {m.width}×{m.height}
                          </p>
                        </li>
                      );
                    })}
                </ul>
              )}
            </div>
          )}
        </Card>

        <Card>
          <fieldset>
            <legend className="mb-2 text-sm font-semibold text-slate-900">Publish to</legend>
            {accounts === null ? (
              <Spinner small />
            ) : accountChoices.length === 0 ? (
              <p className="text-sm text-slate-600">No accounts are connected. An admin connects Facebook Pages and Instagram accounts under Accounts.</p>
            ) : (
              <div className="space-y-1">
                {accountChoices.map((a) => (
                  <label key={a.id} className="flex items-center gap-2 text-sm text-slate-800">
                    <input type="checkbox" checked={d.accountIds.includes(a.id)} onChange={() => toggleAccount(a.id)} />
                    {accountLabel(a)} <span className="text-slate-500">· {PLATFORM_LABEL[a.platform]}</span>
                    {a.simulated && <span className="rounded bg-amber-100 px-1 text-xs text-amber-800">Simulated</span>}
                    {a.status !== 'CONNECTED' && <span className="text-xs text-amber-700">({a.status === 'NEEDS_RECONNECT' ? 'needs reconnecting' : 'disconnected'})</span>}
                  </label>
                ))}
              </div>
            )}
          </fieldset>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <Field label="Publish at" htmlFor="pe-when">
              <Input id="pe-when" type="datetime-local" value={d.scheduledAt} onChange={(e) => set('scheduledAt', e.target.value)} required />
            </Field>
            <Field label="Project" htmlFor="pe-project" hint="A project post shows the project's RERA number when a rule asks for it.">
              <Select id="pe-project" value={d.projectId} onChange={(e) => set('projectId', e.target.value)}>
                <option value="">Not about one project</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Campaign" htmlFor="pe-campaign">
              <Select id="pe-campaign" value={d.campaignId} onChange={(e) => set('campaignId', e.target.value)}>
                <option value="">No campaign</option>
                {(campaigns ?? []).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.code})
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Festival" htmlFor="pe-festival">
              <Select id="pe-festival" value={d.festivalId} onChange={(e) => set('festivalId', e.target.value)}>
                <option value="">None</option>
                {festivals.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name} ({f.date})
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        </Card>

        <div className="flex gap-2">
          <Button type="submit" busy={saving}>
            {post ? 'Save changes' : 'Save as draft'}
          </Button>
          {onCancel && (
            <Button type="button" variant="secondary" onClick={onCancel}>
              Cancel
            </Button>
          )}
        </div>
      </div>

      <aside className="space-y-4" aria-label="Previews">
        <h2 className="text-sm font-semibold text-slate-900">Preview</h2>
        <p className="text-xs text-slate-500">An approximation of how the post will look. Facebook and Instagram decide the final layout.</p>
        {(platforms.length ? platforms : (['FACEBOOK_PAGE', 'INSTAGRAM'] as SocialPlatform[])).map((pl) => (
          <PostPreview
            key={pl}
            platform={pl}
            name={chosen.find((a) => a.platform === pl) ? accountLabel(chosen.find((a) => a.platform === pl)!) : PLATFORM_LABEL[pl]}
            text={captionFor(preview, pl)}
            mediaIds={d.mediaIds}
          />
        ))}
      </aside>
    </form>
  );
}

/** A plain preview of one platform's post: account name, image and the text it will get. */
export function PostPreview({ platform, name, text, mediaIds }: { platform: SocialPlatform; name: string; text: string; mediaIds: string[] }) {
  const image = mediaIds[0] ? <MediaThumb id={mediaIds[0]} alt="First image" className={platform === 'INSTAGRAM' ? 'aspect-square w-full' : 'max-h-72 w-full'} /> : null;
  return (
    <figure className="overflow-hidden rounded-lg border border-slate-200 bg-white">
      <figcaption className="flex items-center justify-between border-b border-slate-100 px-3 py-2 text-xs">
        <span className="font-semibold text-slate-900">{name}</span>
        <span className="text-slate-500">{PLATFORM_LABEL[platform]}</span>
      </figcaption>
      {platform === 'FACEBOOK_PAGE' && <p className="whitespace-pre-wrap px-3 py-2 text-sm text-slate-800">{text || 'Post text appears here.'}</p>}
      {image ?? (
        <div className="flex aspect-video items-center justify-center bg-slate-50 text-xs text-slate-500">
          {platform === 'INSTAGRAM' ? 'Instagram needs an image' : 'No image'}
        </div>
      )}
      {mediaIds.length > 1 && <p className="px-3 pt-1 text-xs text-slate-500">1 of {mediaIds.length} images</p>}
      {platform === 'INSTAGRAM' && (
        <p className="whitespace-pre-wrap px-3 py-2 text-sm text-slate-800">
          <span className="font-semibold">{name} </span>
          {text || 'Post text appears here.'}
        </p>
      )}
    </figure>
  );
}
