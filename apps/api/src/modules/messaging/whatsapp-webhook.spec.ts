import { messageText, readWhatsAppWebhook, statusMovesForward } from './whatsapp-webhook';

const now = new Date('2026-12-12T10:00:00Z');
const wrap = (value: Record<string, unknown>, field = 'messages') => ({
  object: 'whatsapp_business_account',
  entry: [{ id: '1', changes: [{ field, value: { messaging_product: 'whatsapp', metadata: { phone_number_id: '1065' }, ...value } }] }],
});

describe('readWhatsAppWebhook', () => {
  it('reads a text message with the profile name and timestamp', () => {
    const r = readWhatsAppWebhook(
      wrap({
        contacts: [{ wa_id: '919820000001', profile: { name: 'Asha' } }],
        messages: [{ from: '919820000001', id: 'wamid.A', timestamp: '1765533600', type: 'text', text: { body: ' Is the 2BHK free? ' } }],
      }),
      now,
    );
    expect(r.messages).toEqual([
      {
        phoneNumberId: '1065',
        waId: '919820000001',
        profileName: 'Asha',
        wamid: 'wamid.A',
        at: new Date(1765533600 * 1000),
        type: 'text',
        body: 'Is the 2BHK free?',
      },
    ]);
  });

  it('never takes a timestamp from the future (it would keep the reply window open)', () => {
    const r = readWhatsAppWebhook(
      wrap({ messages: [{ from: '1', id: 'w', timestamp: '9999999999', type: 'text', text: { body: 'x' } }] }),
      now,
    );
    expect(r.messages[0].at).toEqual(now);
  });

  it('reads statuses forward and keeps error details', () => {
    const r = readWhatsAppWebhook(
      wrap({
        statuses: [
          { id: 'wamid.B', status: 'delivered', timestamp: '1765533600', recipient_id: '9198' },
          { id: 'wamid.C', status: 'failed', timestamp: '1765533600', errors: [{ code: 131047, title: 'Re-engagement message' }] },
          { id: 'wamid.D', status: 'deleted' },
        ],
      }),
      now,
    );
    expect(r.statuses.map((s) => [s.wamid, s.status, s.error])).toEqual([
      ['wamid.B', 'DELIVERED', null],
      ['wamid.C', 'FAILED', '131047 Re-engagement message'],
    ]);
  });

  it('skips other objects, fields and malformed entries', () => {
    expect(readWhatsAppWebhook({ object: 'page', entry: [] }, now).messages).toHaveLength(0);
    expect(readWhatsAppWebhook(wrap({ messages: [{ from: '1', id: 'w', type: 'text' }] }, 'account_update'), now).messages).toHaveLength(0);
    expect(readWhatsAppWebhook(wrap({ messages: [{ from: '+91 98', id: 'w', type: 'text' }] }), now).messages).toHaveLength(0);
    expect(readWhatsAppWebhook(null, now).messages).toHaveLength(0);
  });
});

describe('messageText', () => {
  it('labels media and keeps captions', () => {
    expect(messageText({ type: 'image', image: { caption: 'floor plan?' } })).toEqual({ type: 'image', body: '[image] floor plan?' });
    expect(messageText({ type: 'audio', audio: {} })).toEqual({ type: 'audio', body: '[audio]' });
    expect(messageText({ type: 'interactive', interactive: { button_reply: { title: 'Call me' } } }).body).toBe('Call me');
    expect(messageText({ type: 'location', location: { latitude: 19.1, longitude: 72.8, name: 'Office' } }).body).toBe(
      '[location] Office 19.1,72.8',
    );
  });
});

describe('statusMovesForward', () => {
  it('only moves forward, and a failure cannot undo a delivery', () => {
    expect(statusMovesForward('SENT', 'DELIVERED')).toBe(true);
    expect(statusMovesForward('READ', 'DELIVERED')).toBe(false);
    expect(statusMovesForward('SENDING', 'READ')).toBe(true);
    expect(statusMovesForward('SENT', 'FAILED')).toBe(true);
    expect(statusMovesForward('DELIVERED', 'FAILED')).toBe(false);
    expect(statusMovesForward('FAILED', 'READ')).toBe(false);
  });
});
