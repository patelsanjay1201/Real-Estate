'use client';

import { useEffect, useState } from 'react';
import { Alert, Button, Card } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { curlSnippet, formSnippet, googleWebhookUrl, IntakeSource, MetaStatus, VoiceStatus, WhatsAppStatus } from '@/lib/intake';
import { ago } from '@/lib/leads';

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
export function ConnectPanel({
  source,
  revealedKey,
  emailAddress,
}: {
  source: IntakeSource;
  revealedKey?: string;
  emailAddress?: string | null;
}) {
  if (source.kind === 'EMAIL') return <EmailConnectPanel source={source} revealed={!!revealedKey} address={emailAddress ?? null} />;
  if (source.kind === 'GOOGLE_LEAD_FORM') return <GoogleConnectPanel source={source} revealedKey={revealedKey} />;
  if (source.kind === 'META_LEAD_ADS') return <MetaConnectPanel source={source} />;
  if (source.kind === 'WHATSAPP') return <WhatsAppConnectPanel source={source} />;
  if (source.kind === 'VOICE_AGENT') return <VoiceConnectPanel source={source} />;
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
          The key starts with <code className="rounded bg-slate-100 px-1">{source.keyPrefix}</code>. It was shown once when issued. If you
          no longer have it, issue a new key.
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
          Fields: name and phone are required; email, city, message, consent, external_id (your own id, so a resend does not make a second
          lead), utm_source, utm_medium, utm_campaign, utm_content, utm_term and page_url are optional. Other fields are ignored.
        </p>
      </div>
    </Card>
  );
}

/**
 * An email source is connected by forwarding portal alerts to its own address. The address carries
 * the key, so like the key it is shown once.
 */
function EmailConnectPanel({ source, revealed, address }: { source: IntakeSource; revealed: boolean; address: string | null }) {
  return (
    <Card>
      <h2 className="mb-3 font-semibold text-slate-900">Connect</h2>
      {revealed && address ? (
        <div className="mb-4 space-y-2">
          <Alert tone="success">
            Copy this address now. It contains the source&apos;s key, so it will not be shown again; if you lose it, issue a new key to get
            a new address.
          </Alert>
          <CopyBlock label="Forward lead alerts to" text={address} />
        </div>
      ) : revealed ? (
        <div className="mb-4">
          <Alert>
            No mailbox is set up for lead-alert emails yet, so this source has no address. Set INBOUND_EMAIL_PROVIDER, INBOUND_EMAIL_ADDRESS
            and IMAP_URL on the server, then issue a new key here.
          </Alert>
        </div>
      ) : (
        <p className="mb-4 text-sm text-slate-600">
          The forwarding address contains the key starting <code className="rounded bg-slate-100 px-1">{source.keyPrefix}</code>. It was
          shown once. If you no longer have it, issue a new key to get a new address.
        </p>
      )}
      <ol className="list-decimal space-y-1 pl-5 text-sm text-slate-700">
        <li>In the portal account, check which email address receives new-lead alerts.</li>
        <li>
          In that mailbox (Gmail, Outlook, Zoho...), add a filter for the portal&apos;s alert emails that forwards them to the address
          above.
        </li>
        <li>
          Gmail and Outlook first send a confirmation email to that address. It will appear below as rejected, with its text, so you can
          copy the confirmation code or link.
        </li>
        <li>
          Each alert then becomes a lead within about a minute. Alerts where no name or phone number can be found under a label are listed
          below as rejected.
        </li>
      </ol>
      <p className="mt-3 text-xs text-slate-500">
        Only official alert emails are read; nothing is collected from the portal&apos;s website. Labels recognised: Name or Buyer Name,
        Mobile or Phone, Email, City or Location, Message or Requirement.
      </p>
    </Card>
  );
}

/** A Google Ads lead form is connected by pasting the webhook address and this source's key into the form. */
function GoogleConnectPanel({ source, revealedKey }: { source: IntakeSource; revealedKey?: string }) {
  return (
    <Card>
      <h2 className="mb-3 font-semibold text-slate-900">Connect</h2>
      <div className="space-y-4">
        <CopyBlock label="Webhook URL" text={googleWebhookUrl()} />
        {revealedKey ? (
          <div className="space-y-2">
            <Alert tone="success">Copy this key now. For safety it will not be shown again; if you lose it, issue a new key.</Alert>
            <CopyBlock label="Key" text={revealedKey} />
          </div>
        ) : (
          <p className="text-sm text-slate-600">
            The key starts with <code className="rounded bg-slate-100 px-1">{source.keyPrefix}</code>. It was shown once when issued. If you
            no longer have it, issue a new key and update the form in Google Ads.
          </p>
        )}
        <ol className="list-decimal space-y-1 pl-5 text-sm text-slate-700">
          <li>In Google Ads, open the lead form asset and find &quot;Lead delivery options&quot; (webhook integration).</li>
          <li>
            Paste the webhook URL and the key above, then press &quot;Send test data&quot;. The test appears below as &quot;Test (no
            lead)&quot;.
          </li>
          <li>
            Ask for the name and phone number on the form; leads without them are listed below as rejected. Other questions are kept on the
            lead.
          </li>
        </ol>
        <p className="text-xs text-slate-500">
          Google can only reach this address once the app is on a public https address. Leads arrive in seconds; the same lead sent twice is
          kept once.
        </p>
      </div>
    </Card>
  );
}

/**
 * A Facebook Page is connected through the platform's Meta app: Meta calls one webhook for every
 * organization, and each source reads its leads with its own Page token.
 */
function MetaConnectPanel({ source }: { source: IntakeSource }) {
  const { can } = useAuth();
  const [status, setStatus] = useState<MetaStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    api<{ data: MetaStatus }>('/intake-sources/meta-status')
      .then((r) => setStatus(r.data))
      .catch(() => setStatus(null));
  }, []);

  async function subscribe() {
    setBusy(true);
    setResult(null);
    try {
      await api(`/intake-sources/${source.id}/meta-subscribe`, { method: 'POST' });
      setResult({ ok: true, text: 'Meta will now send this Page’s new leads here.' });
    } catch (e) {
      setResult({ ok: false, text: e instanceof ApiError ? e.message : 'Could not reach Meta' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <h2 className="mb-3 font-semibold text-slate-900">Connect</h2>
      {status && status.provider === 'none' && (
        <div className="mb-3">
          <Alert>
            Not connected: Meta lead ads are not set up on this server (META_LEADS_PROVIDER is none). Leads from this Page will not arrive
            until the server has a Meta app configured.
          </Alert>
        </div>
      )}
      {status && !status.secretsConfigured && (
        <div className="mb-3">
          <Alert>The server has no SECRETS_KEY, so a Page token cannot be saved or used.</Alert>
        </div>
      )}
      <dl className="mb-3 space-y-1 text-sm">
        <div>
          <dt className="inline text-slate-500">Page id: </dt>
          <dd className="inline">{source.metaPageId}</dd>
        </div>
        <div>
          <dt className="inline text-slate-500">Page token: </dt>
          <dd className="inline">
            {source.hasPageToken
              ? `saved${source.pageTokenSetAt ? ` ${ago(source.pageTokenSetAt)} ago` : ''}`
              : 'not saved yet (edit the source to add it)'}
          </dd>
        </div>
        <div>
          <dt className="inline text-slate-500">Lead forms: </dt>
          <dd className="inline">{source.metaFormIds.length ? source.metaFormIds.join(', ') : 'every form on the Page'}</dd>
        </div>
        {status?.lastWebhookAt && (
          <div>
            <dt className="inline text-slate-500">Last call from Meta: </dt>
            <dd className="inline">{ago(status.lastWebhookAt)} ago (any Page)</dd>
          </div>
        )}
      </dl>
      <ol className="list-decimal space-y-1 pl-5 text-sm text-slate-700">
        <li>
          Create a Page access token for this Page with the leads_retrieval and pages_manage_metadata permissions, and save it on this
          source.
        </li>
        <li>Press &quot;Subscribe the Page&quot; so Meta sends this Page&apos;s new leads here.</li>
        <li>
          Submit a test lead with Meta&apos;s Lead Ads Testing Tool. It appears below within a minute, and becomes a lead like any other.
        </li>
      </ol>
      {can('intake:manage') && (
        <div className="mt-3 space-y-2">
          <Button type="button" variant="secondary" busy={busy} disabled={!source.hasPageToken} onClick={() => void subscribe()}>
            Subscribe the Page
          </Button>
          {result && <Alert tone={result.ok ? 'success' : 'error'}>{result.text}</Alert>}
        </div>
      )}
      <p className="mt-3 text-xs text-slate-500">
        Meta sends only a lead&apos;s id; the lead is then read from Meta with this Page&apos;s token. If Meta is unavailable it is retried
        for several hours.
      </p>
    </Card>
  );
}

/** A WhatsApp number is connected in the Meta app: its webhook sends messages here, its token sends replies. */
function WhatsAppConnectPanel({ source }: { source: IntakeSource }) {
  const [status, setStatus] = useState<WhatsAppStatus | null>(null);
  useEffect(() => {
    api<{ data: WhatsAppStatus }>('/whatsapp/status')
      .then((r) => setStatus(r.data))
      .catch(() => setStatus(null));
  }, []);
  const callback = typeof window === 'undefined' ? '' : `${window.location.origin}${status?.callbackPath ?? '/api/v1/ingest/whatsapp'}`;

  return (
    <Card>
      <h2 className="mb-3 font-semibold text-slate-900">Connect</h2>
      {status && status.provider === 'none' && (
        <div className="mb-3">
          <Alert>
            Not connected: WhatsApp is not set up on this server (WHATSAPP_PROVIDER is none). Messages to this number will not arrive and
            replies cannot be sent until the server has a Meta app configured.
          </Alert>
        </div>
      )}
      {status && !status.secretsConfigured && (
        <div className="mb-3">
          <Alert>The server has no SECRETS_KEY, so the access token cannot be saved or used.</Alert>
        </div>
      )}
      <dl className="mb-3 space-y-1 text-sm">
        <div>
          <dt className="inline text-slate-500">Phone number id: </dt>
          <dd className="inline">{source.whatsappPhoneNumberId}</dd>
        </div>
        {source.whatsappDisplayPhone && (
          <div>
            <dt className="inline text-slate-500">Number: </dt>
            <dd className="inline">{source.whatsappDisplayPhone}</dd>
          </div>
        )}
        <div>
          <dt className="inline text-slate-500">Access token: </dt>
          <dd className="inline">
            {source.hasPageToken
              ? `saved${source.pageTokenSetAt ? ` ${ago(source.pageTokenSetAt)} ago` : ''}`
              : 'not saved yet: messages arrive, but replies cannot be sent (edit the source to add it)'}
          </dd>
        </div>
        {status?.lastWebhookAt && (
          <div>
            <dt className="inline text-slate-500">Last call from WhatsApp: </dt>
            <dd className="inline">{ago(status.lastWebhookAt)} ago (any number)</dd>
          </div>
        )}
      </dl>
      <ol className="list-decimal space-y-1 pl-5 text-sm text-slate-700">
        <li>In the Meta app, open WhatsApp &gt; Configuration and set the callback URL below, with the server&apos;s verify token.</li>
        <li>Subscribe the webhook to the &quot;messages&quot; field.</li>
        <li>Send a WhatsApp message to the number. The sender becomes a lead (or the message joins their open lead).</li>
      </ol>
      <div className="mt-3">
        <CopyBlock label="Callback URL" text={callback} />
      </div>
      <p className="mt-3 text-xs text-slate-500">
        Replies are sent from the lead page, only within 24 hours of the customer&apos;s last message, as WhatsApp requires. Starting a
        conversation needs approved message templates, which are not available yet.
      </p>
    </Card>
  );
}

/** A voice agent is connected in ElevenLabs: a post-call webhook sends each finished call here. */
function VoiceConnectPanel({ source }: { source: IntakeSource }) {
  const [status, setStatus] = useState<VoiceStatus | null>(null);
  useEffect(() => {
    api<{ data: VoiceStatus }>('/voice/status')
      .then((r) => setStatus(r.data))
      .catch(() => setStatus(null));
  }, []);
  const callback =
    typeof window === 'undefined' ? '' : `${window.location.origin}${status?.callbackPath ?? '/api/v1/ingest/voice/elevenlabs'}`;

  return (
    <Card>
      <h2 className="mb-3 font-semibold text-slate-900">Connect</h2>
      {status && status.provider === 'none' && (
        <div className="mb-3">
          <Alert>
            Not connected: the voice agent is not set up on this server (VOICE_PROVIDER is none). Calls will not be recorded until it is set
            to elevenlabs.
          </Alert>
        </div>
      )}
      {status && !status.secretsConfigured && (
        <div className="mb-3">
          <Alert>The server has no SECRETS_KEY, so the webhook secret cannot be saved or used.</Alert>
        </div>
      )}
      <dl className="mb-3 space-y-1 text-sm">
        <div>
          <dt className="inline text-slate-500">Agent id: </dt>
          <dd className="inline">{source.voiceAgentId}</dd>
        </div>
        <div>
          <dt className="inline text-slate-500">Webhook secret: </dt>
          <dd className="inline">
            {source.hasPageToken
              ? `saved${source.pageTokenSetAt ? ` ${ago(source.pageTokenSetAt)} ago` : ''}`
              : 'not saved yet: calls are refused until it is (edit the source to add it)'}
          </dd>
        </div>
        {status?.lastWebhookAt && (
          <div>
            <dt className="inline text-slate-500">Last call from ElevenLabs: </dt>
            <dd className="inline">{ago(status.lastWebhookAt)} ago (any agent)</dd>
          </div>
        )}
      </dl>
      <ol className="list-decimal space-y-1 pl-5 text-sm text-slate-700">
        <li>In ElevenLabs, create a post-call webhook (transcription) with the URL below, and save its secret on this source.</li>
        <li>Attach your phone number (Exotel, Twilio or SIP) to the agent in ElevenLabs.</li>
        <li>
          In the agent&apos;s Analysis settings, add data collection items named customer_name, requirements, intent, follow_up, next_action
          and wants_human. They fill the call record.
        </li>
      </ol>
      <div className="mt-3">
        <CopyBlock label="Webhook URL" text={callback} />
      </div>
      <p className="mt-3 text-xs text-slate-500">
        Each finished call is recorded on the caller&apos;s lead; a new caller becomes a lead. The summary and details are written by the AI
        and are shown as suggestions to check.
      </p>
    </Card>
  );
}
