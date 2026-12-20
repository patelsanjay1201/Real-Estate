'use client';

import { useState } from 'react';
import { Button, Card, Field, Input } from '@/components/ui';
import { buildUtmLink, Campaign } from '@/lib/campaigns';

/** Builds a link with the campaign's UTM tags. utm_campaign is always the code, which links leads to the campaign. */
export function UtmBuilder({ campaign }: { campaign: Campaign }) {
  const [page, setPage] = useState(campaign.landingPage ?? '');
  const [source, setSource] = useState(campaign.utmSource ?? '');
  const [medium, setMedium] = useState(campaign.utmMedium ?? '');
  const [content, setContent] = useState('');
  const [term, setTerm] = useState('');
  const [copied, setCopied] = useState(false);
  const link = page ? buildUtmLink(page, { code: campaign.code, source, medium, content, term }) : null;

  return (
    <Card>
      <h2 className="font-semibold text-slate-900">Tracking link</h2>
      <p className="mt-1 text-xs text-slate-500">
        Use this link in ads and posts. Inquiries from forms that keep the utm_campaign tag ({campaign.code}) count for this campaign.
      </p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <div className="lg:col-span-2">
          <Field label="Page" htmlFor="utm-page">
            <Input id="utm-page" type="url" value={page} onChange={(e) => setPage(e.target.value)} placeholder="https://" />
          </Field>
        </div>
        <Field label="utm_source" htmlFor="utm-source">
          <Input id="utm-source" value={source} onChange={(e) => setSource(e.target.value)} placeholder="facebook" />
        </Field>
        <Field label="utm_medium" htmlFor="utm-medium">
          <Input id="utm-medium" value={medium} onChange={(e) => setMedium(e.target.value)} placeholder="paid_social" />
        </Field>
        <Field label="utm_content" htmlFor="utm-content">
          <Input id="utm-content" value={content} onChange={(e) => setContent(e.target.value)} placeholder="carousel_1" />
        </Field>
        <Field label="utm_term" htmlFor="utm-term">
          <Input id="utm-term" value={term} onChange={(e) => setTerm(e.target.value)} />
        </Field>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <output className="min-w-0 flex-1 break-all rounded bg-slate-50 px-3 py-2 font-mono text-xs" aria-live="polite">
          {link ?? (page ? 'Enter a full web address starting with https://' : 'Enter a page address')}
        </output>
        <Button
          variant="secondary"
          disabled={!link}
          onClick={() => {
            if (!link) return;
            void navigator.clipboard.writeText(link).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            });
          }}
        >
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
    </Card>
  );
}
