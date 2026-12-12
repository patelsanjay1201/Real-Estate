'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Card, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Conversation as Conv, DELIVERY_TEXT, Message } from '@/lib/messages';
import { useOrgTime } from '@/lib/time';

/**
 * The person's WhatsApp conversation on the lead page. Replies are possible only while WhatsApp's
 * 24-hour customer service window is open; otherwise the reason is shown instead of the composer.
 * Nothing is shown when there are no messages and WhatsApp is not connected.
 */
export function WhatsAppConversation({ leadId, onSent }: { leadId: string; onSent: () => Promise<void> }) {
  const { can } = useAuth();
  const time = useOrgTime();
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [conv, setConv] = useState<Conv | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      const r = await api<{ data: Message[]; conversation: Conv }>(`/leads/${leadId}/messages?limit=100`);
      setMessages([...r.data].reverse());
      setConv(r.conversation);
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load the conversation');
    }
  }, [leadId]);

  useEffect(() => {
    // Fetch on mount and when the lead changes; state is set only after the request resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'nearest' });
  }, [messages]);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    setSendError(null);
    try {
      const r = await api<{ data: Message }>(`/leads/${leadId}/messages`, { method: 'POST', json: { text } });
      if (r.data.status === 'FAILED') setSendError(`WhatsApp did not accept the message: ${r.data.error ?? 'unknown reason'}`);
      else setText('');
      await Promise.all([load(), onSent()]);
    } catch (err) {
      setSendError(err instanceof ApiError ? err.message : 'Could not send');
      await load();
    } finally {
      setBusy(false);
    }
  }

  if (error)
    return (
      <Card>
        <h2 className="mb-3 font-semibold text-slate-900">WhatsApp</h2>
        <Alert>{error}</Alert>
      </Card>
    );
  if (!messages || !conv)
    return (
      <Card>
        <h2 className="mb-3 font-semibold text-slate-900">WhatsApp</h2>
        <div className="flex justify-center p-4">
          <Spinner small />
        </div>
      </Card>
    );
  if (!messages.length && conv.blockedReason === 'WHATSAPP_NOT_CONNECTED') return null;

  return (
    <Card>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-semibold text-slate-900">WhatsApp</h2>
        {conv.number && (
          <span className="text-xs text-slate-500">
            via {conv.number.displayPhone ?? conv.number.name}
            {conv.windowOpen && conv.windowClosesAt && <> · replies possible for {left(conv.windowClosesAt)}</>}
          </span>
        )}
      </div>
      {messages.length === 0 ? (
        <p className="text-sm text-slate-500">No WhatsApp messages with this person yet.</p>
      ) : (
        <ol className="max-h-96 space-y-2 overflow-y-auto pr-1" aria-label="WhatsApp messages, oldest first" tabIndex={0}>
          {messages.map((m) => (
            <li key={m.id} className={`flex ${m.direction === 'OUT' ? 'justify-end' : 'justify-start'}`}>
              <div
                className={`max-w-[85%] rounded-lg px-3 py-2 text-sm ${
                  m.direction === 'OUT'
                    ? m.status === 'FAILED'
                      ? 'border border-red-300 bg-red-50 text-slate-900'
                      : 'bg-emerald-100 text-slate-900'
                    : 'bg-slate-100 text-slate-900'
                }`}
              >
                <span className="sr-only">{m.direction === 'IN' ? 'Customer: ' : `${m.sentBy?.fullName ?? 'Your team'}: `}</span>
                <p className="whitespace-pre-wrap">{m.body}</p>
                <p className="mt-1 text-xs text-slate-500">
                  {time.dateTime(m.at)}
                  {m.direction === 'OUT' && (
                    <>
                      {m.sentBy?.fullName && ` · ${m.sentBy.fullName}`} · {DELIVERY_TEXT[m.status]}
                    </>
                  )}
                </p>
                {m.status === 'FAILED' && m.error && <p className="mt-1 text-xs text-red-700">{m.error}</p>}
              </div>
            </li>
          ))}
          <div ref={bottom} />
        </ol>
      )}
      {can('message:send') &&
        (conv.canReply ? (
          <form onSubmit={(e) => void send(e)} className="mt-3 space-y-2" aria-label="Reply on WhatsApp">
            <label htmlFor="wa-reply" className="sr-only">
              Reply on WhatsApp
            </label>
            <textarea
              id="wa-reply"
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={3}
              maxLength={4096}
              required
              placeholder="Type a reply"
              className="block w-full rounded-md border border-slate-300 p-2 text-sm"
            />
            <div className="flex items-center gap-2">
              <Button type="submit" busy={busy} disabled={!text.trim()}>
                Send on WhatsApp
              </Button>
              <span className="text-xs text-slate-500">{text.length}/4096</span>
            </div>
          </form>
        ) : (
          conv.blockedMessage && (
            <p className="mt-3 rounded-md bg-slate-50 p-2 text-sm text-slate-600" role="note">
              Replies are not possible now. {conv.blockedMessage}.
            </p>
          )
        ))}
      {sendError && (
        <div className="mt-2">
          <Alert>{sendError}</Alert>
        </div>
      )}
    </Card>
  );
}

/** Time left until an ISO time, like 23h or 40m. */
function left(iso: string) {
  const mins = Math.max(0, Math.round((new Date(iso).getTime() - Date.now()) / 60000));
  return mins < 60 ? `${mins}m` : `${Math.floor(mins / 60)}h`;
}
