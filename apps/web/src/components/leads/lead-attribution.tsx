'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Card, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { MATCH_LABEL } from '@/lib/campaigns';
import { SOURCES } from '@/lib/leads';
import { useOrgTime } from '@/lib/time';

interface Touch {
  id: string;
  kind: 'NEW_LEAD' | 'REPEAT_INQUIRY' | 'IMPORTED';
  occurredAt: string;
  source: string;
  sourceDetail: string | null;
  intakeSource: { id: string; name: string } | null;
  campaign: { id: string | null; code: string | null; name: string | null; text: string | null; match: string | null };
  utm: { source: string | null; medium: string | null; campaign: string | null; content: string | null; term: string | null };
  ad: { platform: 'GOOGLE' | 'META'; campaignId: string | null; adSetId: string | null; adId: string | null; formId: string | null } | null;
  landingPage: string | null;
  isFirst: boolean;
  mergedFromLeadId: string | null;
}
interface Touches {
  data: Touch[];
  firstTouchId: string | null;
  lastTouchId: string | null;
}

const KIND: Record<Touch['kind'], string> = { NEW_LEAD: 'New inquiry', REPEAT_INQUIRY: 'Repeat inquiry', IMPORTED: 'From history' };

/** Where this lead's inquiries came from (ADR 0033): every touch, with the first and the latest marked. */
export function LeadAttribution({ leadId }: { leadId: string }) {
  const canSeeCampaigns = useAuth().can('campaign:read');
  const time = useOrgTime();
  const [state, setState] = useState<Touches | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setState(await api<Touches>(`/leads/${leadId}/touches`));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load where this lead came from');
    }
  }, [leadId]);

  useEffect(() => {
    // Fetch on mount and when the lead changes; state is set only after the request resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  return (
    <Card>
      <h2 className="mb-2 font-semibold text-slate-900">Attribution</h2>
      {error && <Alert>{error}</Alert>}
      {!state && !error && <Spinner small />}
      {state && state.data.length === 0 && (
        <p className="text-sm text-slate-500">No inquiries recorded yet. Leads from before attribution history show up once it is filled in.</p>
      )}
      {state && state.data.length > 0 && (
        <ol className="space-y-3 text-sm" aria-label="Inquiries, oldest first">
          {state.data.map((t) => {
            const tags = [t.utm.source, t.utm.medium, t.utm.campaign].filter(Boolean).join(' / ');
            return (
              <li key={t.id} className="border-l-2 border-slate-200 pl-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-medium text-slate-900">{SOURCES[t.source] ?? t.source}</span>
                  {t.id === state.firstTouchId && <Badge tone="green">First touch</Badge>}
                  {t.id === state.lastTouchId && t.id !== state.firstTouchId && <Badge>Latest</Badge>}
                  {t.mergedFromLeadId && (
                    <Link href={`/leads/${t.mergedFromLeadId}`} className="text-xs text-slate-500 underline">
                      from a merged lead
                    </Link>
                  )}
                </div>
                <dl className="mt-0.5 space-y-0.5 text-slate-600">
                  <div>
                    <dt className="sr-only">When</dt>
                    <dd>
                      {KIND[t.kind]} · {time.dateTime(t.occurredAt)}
                    </dd>
                  </div>
                  {(t.intakeSource || t.sourceDetail) && (
                    <div>
                      <dt className="inline">Via: </dt>
                      <dd className="inline">{t.intakeSource?.name ?? t.sourceDetail}</dd>
                    </div>
                  )}
                  {t.campaign.id ? (
                    <div>
                      <dt className="inline">Campaign: </dt>
                      <dd className="inline">
                        {canSeeCampaigns ? (
                          <Link href={`/campaigns/${t.campaign.id}`} className="underline">
                            {t.campaign.name}
                          </Link>
                        ) : (
                          t.campaign.name
                        )}{' '}
                        ({t.campaign.code}){t.campaign.match ? `, matched ${MATCH_LABEL[t.campaign.match] ?? t.campaign.match}` : ''}
                      </dd>
                    </div>
                  ) : (
                    <div>
                      <dt className="inline">Campaign: </dt>
                      <dd className="inline">Not attributed{t.campaign.text ? ` (text: ${t.campaign.text})` : ''}</dd>
                    </div>
                  )}
                  {tags && (
                    <div>
                      <dt className="inline">UTM: </dt>
                      <dd className="inline break-all">{tags}</dd>
                    </div>
                  )}
                  {t.ad && (
                    <div>
                      <dt className="inline">{t.ad.platform === 'GOOGLE' ? 'Google Ads' : 'Meta'}: </dt>
                      <dd className="inline break-all text-xs">
                        {[t.ad.campaignId && `campaign ${t.ad.campaignId}`, t.ad.adSetId && `ad group ${t.ad.adSetId}`, t.ad.adId && `ad ${t.ad.adId}`, t.ad.formId && `form ${t.ad.formId}`]
                          .filter(Boolean)
                          .join(', ') || 'ids not sent'}
                      </dd>
                    </div>
                  )}
                  {t.landingPage && (
                    <div>
                      <dt className="inline">Page: </dt>
                      <dd className="inline break-all text-xs">{t.landingPage}</dd>
                    </div>
                  )}
                </dl>
              </li>
            );
          })}
        </ol>
      )}
    </Card>
  );
}
