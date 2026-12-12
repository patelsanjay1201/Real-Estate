'use client';

import { useState } from 'react';
import { Alert, Button, Card } from '@/components/ui';
import { curlSnippet, formSnippet, IntakeSource } from '@/lib/intake';

function CopyBlock({ label, text }: { label: string; text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div>
      <div className="mb-1 flex items-center justify-between">
        <span className="text-sm font-medium text-slate-700">{label}</span>
        <Button
          type="button"
          variant="secondary"
          onClick={() =>
            void navigator.clipboard.writeText(text).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            })
          }
        >
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
      <pre className="max-h-72 overflow-auto rounded-md bg-slate-900 p-3 text-xs text-slate-100" tabIndex={0} aria-label={label}>
        {text}
      </pre>
    </div>
  );
}

/**
 * How to connect a source. With `revealedKey` (just created or rotated) the snippets carry the real key;
 * otherwise they show a placeholder, because the key is never shown twice.
 */
export function ConnectPanel({ source, revealedKey }: { source: IntakeSource; revealedKey?: string }) {
  const key = revealedKey ?? 'PASTE_YOUR_KEY_HERE';
  return (
    <Card>
      <h2 className="mb-3 font-semibold text-slate-900">Connect</h2>
      {revealedKey ? (
        <div className="mb-4 space-y-2">
          <Alert tone="success">Copy this key now. For safety it will not be shown again; if you lose it, issue a new one.</Alert>
          <CopyBlock label="Key" text={revealedKey} />
        </div>
      ) : (
        <p className="mb-4 text-sm text-slate-600">
          The key starts with <code className="rounded bg-slate-100 px-1">{source.keyPrefix}</code>. It was shown once when issued. If you no longer have it,
          issue a new key.
        </p>
      )}
      <div className="space-y-4">
        {source.kind === 'WEB_FORM' ? (
          <>
            <CopyBlock label="Form for your website (with campaign tracking)" text={formSnippet(key, true)} />
            <details>
              <summary className="cursor-pointer text-sm text-slate-700">Plain HTML form without a script</summary>
              <div className="mt-2">
                <CopyBlock label="Plain HTML form" text={formSnippet(key, false)} />
              </div>
            </details>
          </>
        ) : (
          <CopyBlock label="Example request from your server" text={curlSnippet(key)} />
        )}
        <p className="text-xs text-slate-500">
          Fields: name and phone are required; email, city, message, consent, external_id (your own id, so a resend does not make a second lead), utm_source,
          utm_medium, utm_campaign, utm_content, utm_term and page_url are optional. Other fields are ignored.
        </p>
      </div>
    </Card>
  );
}
