export type MessageStatus = 'RECEIVED' | 'SENDING' | 'SENT' | 'DELIVERED' | 'READ' | 'FAILED';

export interface Message {
  id: string;
  channel: 'WHATSAPP';
  direction: 'IN' | 'OUT';
  type: string;
  body: string;
  status: MessageStatus;
  error: string | null;
  at: string;
  statusAt: string | null;
  leadId: string | null;
  sentBy: { id: string; fullName: string | null } | null;
  number: { sourceId: string; name: string; displayPhone: string | null };
}

export interface Conversation {
  windowOpen: boolean;
  windowClosesAt: string | null;
  number: { sourceId: string; name: string; displayPhone: string | null } | null;
  blockedReason: string | null;
  canReply: boolean;
  blockedMessage: string | null;
}

export const DELIVERY_TEXT: Record<MessageStatus, string> = {
  RECEIVED: '',
  SENDING: 'Sending',
  SENT: 'Sent',
  DELIVERED: 'Delivered',
  READ: 'Read',
  FAILED: 'Not delivered',
};
