export type TicketCategory = 'PAYMENT' | 'DOCUMENTS' | 'CONSTRUCTION' | 'POSSESSION' | 'MAINTENANCE' | 'OTHER';
export type TicketPriority = 'LOW' | 'NORMAL' | 'HIGH' | 'URGENT';
export type TicketStatus = 'OPEN' | 'IN_PROGRESS' | 'WAITING_ON_CUSTOMER' | 'RESOLVED' | 'CLOSED';
export type TicketView = 'open' | 'mine' | 'unassigned' | 'overdue';
export type MessageKind = 'REPLY' | 'NOTE' | 'RESOLUTION' | 'REOPEN' | 'CLOSURE';

interface Person {
  id: string;
  fullName: string;
  active: boolean;
}

interface TicketBooking {
  id: string;
  number: string;
  project: string;
  unit: string;
}

export interface TicketFile {
  id: string;
  fileName: string;
  sizeBytes: number;
  /** Staff only. NOT_SCANNED: no virus scanner was connected. */
  virusScan?: 'CLEAN' | 'NOT_SCANNED';
}

export interface Ticket {
  id: string;
  number: string;
  subject: string;
  category: TicketCategory;
  priority: TicketPriority;
  status: TicketStatus;
  /** The customer wrote last and nobody has answered yet. */
  needsReply: boolean;
  customer: { name: string; phone: string; email: string | null };
  customerInPortal: boolean;
  leadId: string;
  booking: TicketBooking | null;
  assignee: Person | null;
  raisedBy: { kind: 'MEMBER' | 'CUSTOMER'; fullName: string };
  firstResponseDueAt: string | null;
  firstRespondedAt: string | null;
  resolveDueAt: string | null;
  responseOverdue: boolean;
  resolveOverdue: boolean;
  waitingSince: string | null;
  resolvedAt: string | null;
  resolvedBy: Person | null;
  closedAt: string | null;
  reopenCount: number;
  rating: { stars: number; comment: string | null; at: string } | null;
  createdAt: string;
  version: number;
  allowed: { edit: boolean; reply: boolean; changeStatus: boolean; resolve: boolean; reopen: boolean; close: boolean };
}

export interface TicketMessage {
  id: string;
  author: 'STAFF' | 'CUSTOMER' | 'SYSTEM';
  kind: MessageKind;
  by: string | null;
  body: string;
  customerNotifiedAt: string | null;
  createdAt: string;
  files: TicketFile[];
}

export interface TicketDetail extends Ticket {
  messages: TicketMessage[];
}

export interface FileOptions {
  enabled: boolean;
  maxMegabytes: number;
  maxFiles: number;
}

export interface TicketOptions {
  assignees: { id: string; fullName: string }[];
  files: FileOptions;
}

export interface TicketSettings {
  routes: { category: TicketCategory; assignee: Person | null }[];
  targets: { priority: TicketPriority; firstResponseMinutes: number; resolveMinutes: number }[];
  workday: { startMinute: number; endMinute: number };
  reopenDays: number;
}

export interface PortalTicket {
  id: string;
  number: string;
  subject: string;
  category: TicketCategory;
  status: TicketStatus;
  booking: TicketBooking | null;
  createdAt: string;
  resolvedAt: string | null;
  closedAt: string | null;
  /** Until when a reply reopens a resolved request; null when it cannot. */
  reopenUntil: string | null;
  rating: { stars: number; comment: string | null } | null;
  allowed: { reply: boolean; rate: boolean };
}

export interface PortalTicketDetail extends PortalTicket {
  messages: { id: string; mine: boolean; kind: MessageKind; body: string; createdAt: string; files: TicketFile[] }[];
}

export const TICKET_CATEGORY: Record<TicketCategory, string> = {
  PAYMENT: 'Payment',
  DOCUMENTS: 'Documents',
  CONSTRUCTION: 'Construction',
  POSSESSION: 'Possession',
  MAINTENANCE: 'Maintenance',
  OTHER: 'Other',
};

export const TICKET_PRIORITY: Record<TicketPriority, string> = { LOW: 'Low', NORMAL: 'Normal', HIGH: 'High', URGENT: 'Urgent' };
export const priorityTone = (p: TicketPriority) => (p === 'URGENT' ? 'red' : p === 'HIGH' ? 'amber' : 'neutral');

export const TICKET_STATUS: Record<TicketStatus, string> = {
  OPEN: 'New',
  IN_PROGRESS: 'In progress',
  WAITING_ON_CUSTOMER: 'Waiting on customer',
  RESOLVED: 'Resolved',
  CLOSED: 'Closed',
};
/** The same statuses in the customer's words. */
export const PORTAL_STATUS: Record<TicketStatus, string> = {
  OPEN: 'Received',
  IN_PROGRESS: 'We are working on it',
  WAITING_ON_CUSTOMER: 'Waiting for your reply',
  RESOLVED: 'Resolved',
  CLOSED: 'Closed',
};
export const ticketTone = (s: TicketStatus) => (s === 'RESOLVED' ? 'green' : s === 'WAITING_ON_CUSTOMER' ? 'amber' : 'neutral');

/** Form fields as multipart, without empty text fields and unchosen files. */
export function ticketForm(form: HTMLFormElement): FormData {
  const out = new FormData();
  for (const [key, value] of new FormData(form))
    if (typeof value === 'string' ? value.trim() : value.size > 0 || value.name) out.append(key, value);
  return out;
}

/** What the server would refuse about the chosen files, checked before uploading them. */
export function fileProblem(form: FormData, o: FileOptions): string | null {
  const files = form.getAll('files').filter((f): f is File => f instanceof File);
  if (files.length > o.maxFiles) return `Add at most ${o.maxFiles} files to one message`;
  if (files.some((f) => f.size > o.maxMegabytes * 1024 * 1024)) return `Files can be at most ${o.maxMegabytes} MB`;
  return null;
}
