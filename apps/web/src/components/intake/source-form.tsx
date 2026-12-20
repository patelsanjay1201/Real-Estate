'use client';

import { useEffect, useState } from 'react';
import { CampaignPicker, useCampaignOptions } from '@/components/campaigns/campaign-picker';
import { useProjects } from '@/components/leads/use-projects';
import { Alert, Button, Card, Field, Input, Select } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { IntakeSource, INTAKE_CHANNELS, KINDS } from '@/lib/intake';
import { SOURCES } from '@/lib/leads';

/** What a new source's leads are tagged as until the person picks otherwise. */
const DEFAULT_CHANNEL: Record<IntakeSource['kind'], string> = {
  WEB_FORM: 'WEBSITE',
  API: 'CHANNEL_PARTNER',
  EMAIL: 'PORTAL_99ACRES',
  GOOGLE_LEAD_FORM: 'GOOGLE_ADS',
  META_LEAD_ADS: 'FACEBOOK',
  WHATSAPP: 'WHATSAPP',
  VOICE_AGENT: 'VOICE_AGENT',
};

/** Creates a lead source, or edits one when `source` is given. */
export function SourceForm({
  source,
  onSaved,
  onCancel,
}: {
  source?: IntakeSource;
  onSaved: (s: IntakeSource, key?: string, emailAddress?: string | null) => void | Promise<void>;
  onCancel?: () => void;
}) {
  const projects = useProjects();
  const campaigns = useCampaignOptions();
  const [owners, setOwners] = useState<{ id: string; fullName: string }[]>([]);
  const [kind, setKind] = useState<IntakeSource['kind']>(source?.kind ?? 'WEB_FORM');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const p = source ? 'es' : 'ns';
  const meta = (source?.kind ?? kind) === 'META_LEAD_ADS';
  const whatsapp = (source?.kind ?? kind) === 'WHATSAPP';
  const voice = (source?.kind ?? kind) === 'VOICE_AGENT';

  useEffect(() => {
    api<{ data: { id: string; fullName: string }[] }>('/intake-sources/owners')
      .then((r) => setOwners(r.data))
      .catch(() => setOwners([]));
  }, []);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const text = (k: string) => ((f.get(k) as string) ?? '').trim();
    const body = {
      name: text('name'),
      channel: text('channel'),
      projectId: text('projectId') || (source ? null : undefined),
      campaign: text('campaign') || (source ? null : undefined),
      ...(campaigns && campaigns.length > 0 ? { campaignId: text('campaignId') || (source ? null : undefined) } : {}),
      ownerId: text('ownerId') || (source ? null : undefined),
      allowedOrigins: text('allowedOrigins')
        .split(/[\s,]+/)
        .filter(Boolean),
      redirectUrl: text('redirectUrl') || (source ? null : undefined),
      allowedSenders: text('allowedSenders')
        .split(/[\s,]+/)
        .filter(Boolean),
      ...(meta
        ? {
            metaPageId: text('metaPageId'),
            metaFormIds: text('metaFormIds')
              .split(/[\s,]+/)
              .filter(Boolean),
            // Write-only: sent only when typed, so editing other fields keeps the saved token.
            metaPageToken: text('metaPageToken') || undefined,
          }
        : {}),
      ...(whatsapp
        ? {
            whatsappPhoneNumberId: text('whatsappPhoneNumberId'),
            whatsappDisplayPhone: text('whatsappDisplayPhone') || undefined,
            // Write-only, like the Page token.
            whatsappToken: text('whatsappToken') || undefined,
          }
        : {}),
      ...(voice
        ? {
            voiceAgentId: text('voiceAgentId'),
            // Write-only, like the tokens.
            voiceWebhookSecret: text('voiceWebhookSecret') || undefined,
          }
        : {}),
    };
    setBusy(true);
    setError(null);
    try {
      if (source) {
        const r = await api<{ data: IntakeSource }>(`/intake-sources/${source.id}`, {
          method: 'PATCH',
          headers: { 'If-Match': String(source.version) },
          json: body,
        });
        await onSaved(r.data);
      } else {
        const r = await api<{
          data: IntakeSource;
          key: string;
          emailAddress: string | null;
        }>('/intake-sources', { method: 'POST', json: { ...body, kind } });
        await onSaved(r.data, r.key, r.emailAddress);
      }
    } catch (err) {
      setError(
        err instanceof ApiError && err.problem.code === 'STALE_VERSION'
          ? 'Someone else changed this source. Reload the page and try again.'
          : err instanceof ApiError
            ? err.message
            : 'Could not save',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <form onSubmit={onSubmit} className="space-y-4" aria-label={source ? 'Edit lead source' : 'New lead source'}>
        {!source && (
          <div role="radiogroup" aria-label="Where leads come from" className="flex flex-wrap gap-2">
            {(Object.keys(KINDS) as IntakeSource['kind'][]).map((k) => (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={kind === k}
                onClick={() => setKind(k)}
                className={`rounded-full px-3 py-1 text-sm ${kind === k ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700'}`}
              >
                {KINDS[k]}
              </button>
            ))}
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name" htmlFor={`${p}-name`}>
            <Input
              id={`${p}-name`}
              name="name"
              required
              maxLength={120}
              defaultValue={source?.name}
              placeholder="Riverside Heights landing page"
            />
          </Field>
          <Field label="Tag leads as" htmlFor={`${p}-channel`}>
            <Select key={kind} id={`${p}-channel`} name="channel" defaultValue={source?.channel ?? DEFAULT_CHANNEL[kind]}>
              {INTAKE_CHANNELS.map((c) => (
                <option key={c} value={c}>
                  {SOURCES[c] ?? c}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Project (optional)" htmlFor={`${p}-project`}>
            <Select id={`${p}-project`} name="projectId" defaultValue={source?.project?.id ?? ''}>
              <option value="">No project</option>
              {projects.map((pr) => (
                <option key={pr.id} value={pr.id}>
                  {pr.name}
                </option>
              ))}
            </Select>
          </Field>
          {campaigns && campaigns.length > 0 && (
            <Field
              label="Campaign record (optional)"
              htmlFor={`${p}-campaignId`}
              hint="Every lead from here counts for this campaign, unless its ad id or utm_campaign tag names another."
            >
              <CampaignPicker id={`${p}-campaignId`} name="campaignId" options={campaigns} defaultValue={source?.campaignRecord?.id} />
            </Field>
          )}
          <Field label="Campaign text (optional)" htmlFor={`${p}-campaign`} hint="Kept on the lead as written; used when the visit has no utm_campaign tag.">
            <Input id={`${p}-campaign`} name="campaign" maxLength={120} defaultValue={source?.campaign ?? ''} />
          </Field>
          <Field
            label="Give new leads to"
            htmlFor={`${p}-owner`}
            hint="They also get a first-call task. Leave unassigned to let your lead assignment rules decide."
          >
            <Select id={`${p}-owner`} name="ownerId" defaultValue={source?.owner?.id ?? ''}>
              <option value="">Unassigned</option>
              {owners.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.fullName}
                </option>
              ))}
            </Select>
          </Field>
          {(source?.kind ?? kind) === 'WEB_FORM' && (
            <Field
              label="Thank-you page (optional)"
              htmlFor={`${p}-redirect`}
              hint="Where a plain HTML form sends the visitor after submitting."
            >
              <Input
                id={`${p}-redirect`}
                name="redirectUrl"
                type="url"
                maxLength={500}
                defaultValue={source?.redirectUrl ?? ''}
                placeholder="https://www.example.com/thank-you"
              />
            </Field>
          )}
        </div>
        {(source?.kind ?? kind) === 'WEB_FORM' && (
          <Field
            label="Websites allowed to send leads (optional)"
            htmlFor={`${p}-origins`}
            hint="One per line, like https://www.example.com. Leave empty to accept any website."
          >
            <textarea
              id={`${p}-origins`}
              name="allowedOrigins"
              rows={2}
              defaultValue={source?.allowedOrigins.join('\n')}
              className="block w-full rounded-md border border-slate-300 p-2 text-sm"
            />
          </Field>
        )}
        {meta && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Facebook Page id" htmlFor={`${p}-page`} hint="The number in the Page's About section, under Page transparency.">
              <Input
                id={`${p}-page`}
                name="metaPageId"
                required
                inputMode="numeric"
                pattern="[0-9]{1,30}"
                defaultValue={source?.metaPageId ?? ''}
              />
            </Field>
            <Field
              label={source?.hasPageToken ? 'Page access token (leave empty to keep the saved one)' : 'Page access token'}
              htmlFor={`${p}-token`}
              hint="A long-lived Page token with leads_retrieval and pages_manage_metadata. Stored encrypted; it is never shown again."
            >
              <Input id={`${p}-token`} name="metaPageToken" type="password" autoComplete="off" minLength={20} maxLength={1000} />
            </Field>
            <Field
              label="Only these lead form ids (optional)"
              htmlFor={`${p}-forms`}
              hint="One per line. Leave empty to take leads from every form on the Page."
            >
              <textarea
                id={`${p}-forms`}
                name="metaFormIds"
                rows={2}
                defaultValue={source?.metaFormIds.join('\n')}
                className="block w-full rounded-md border border-slate-300 p-2 text-sm"
              />
            </Field>
          </div>
        )}
        {whatsapp && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field
              label="Phone number id"
              htmlFor={`${p}-wa-id`}
              hint="In WhatsApp Manager or the app's WhatsApp > API Setup page. It is a long number, not the phone number."
            >
              <Input
                id={`${p}-wa-id`}
                name="whatsappPhoneNumberId"
                required
                inputMode="numeric"
                pattern="[0-9]{1,30}"
                defaultValue={source?.whatsappPhoneNumberId ?? ''}
              />
            </Field>
            <Field label="Number customers see (optional)" htmlFor={`${p}-wa-phone`} hint="Shown to your team, like +91 98200 00000.">
              <Input id={`${p}-wa-phone`} name="whatsappDisplayPhone" maxLength={24} defaultValue={source?.whatsappDisplayPhone ?? ''} />
            </Field>
            <Field
              label={source?.hasPageToken ? 'Access token (leave empty to keep the saved one)' : 'Access token'}
              htmlFor={`${p}-wa-token`}
              hint="A system user token with whatsapp_business_messaging. Stored encrypted; it is never shown again. Needed to reply."
            >
              <Input id={`${p}-wa-token`} name="whatsappToken" type="password" autoComplete="off" minLength={20} maxLength={1000} />
            </Field>
          </div>
        )}
        {voice && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field
              label="ElevenLabs agent id"
              htmlFor={`${p}-agent`}
              hint="In ElevenLabs Agents, open the agent: the id is under its name."
            >
              <Input
                id={`${p}-agent`}
                name="voiceAgentId"
                required
                pattern="[A-Za-z0-9_\-]{1,100}"
                defaultValue={source?.voiceAgentId ?? ''}
              />
            </Field>
            <Field
              label={source?.hasPageToken ? 'Webhook secret (leave empty to keep the saved one)' : 'Webhook secret'}
              htmlFor={`${p}-wsec`}
              hint="Shown when you create the post-call webhook in ElevenLabs. Stored encrypted; calls cannot be accepted without it."
            >
              <Input id={`${p}-wsec`} name="voiceWebhookSecret" type="password" autoComplete="off" minLength={16} maxLength={500} />
            </Field>
          </div>
        )}
        {(source?.kind ?? kind) === 'EMAIL' && (
          <Field
            label="Senders allowed to deliver alerts (recommended)"
            htmlFor={`${p}-senders`}
            hint="One per line: a full address, or @ and the portal's domain, like @99acres.com. Check the sender on a real alert first. Leave empty to accept any sender."
          >
            <textarea
              id={`${p}-senders`}
              name="allowedSenders"
              rows={2}
              defaultValue={source?.allowedSenders.join('\n')}
              className="block w-full rounded-md border border-slate-300 p-2 text-sm"
            />
          </Field>
        )}
        <div className="flex gap-2">
          <Button type="submit" busy={busy}>
            {source ? 'Save' : 'Create source'}
          </Button>
          {onCancel && (
            <Button type="button" variant="secondary" onClick={onCancel}>
              Cancel
            </Button>
          )}
        </div>
        {error && <Alert>{error}</Alert>}
      </form>
    </Card>
  );
}
