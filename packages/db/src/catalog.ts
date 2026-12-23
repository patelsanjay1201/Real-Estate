/**
 * Permission keys and seeded system roles for Milestone 1.1.
 * Later modules append their own keys here; the seed job upserts them.
 * Source of truth for the matrix: design package, section 4.
 */
export const PERMISSIONS = {
  'org:read': 'View organization settings and hierarchy',
  'org:update': 'Change organization settings and hierarchy',
  'member:read': 'View members',
  'member:manage': 'Invite, update and deactivate members',
  'role:read': 'View roles and permissions',
  'role:manage': 'Create and change roles',
  'audit:read': 'Read the audit log',
  'project:read': 'View projects, towers and unit types',
  'project:manage': 'Create and change projects, towers and unit types',
  'unit:read': 'View units and inventory',
  'unit:manage': 'Create, import, change and block units; release any hold',
  'unit:hold': 'Place a time-limited hold on an available unit',
  'price:read': 'View approved prices and price lists',
  'price:manage': 'Draft and submit price lists',
  'price:approve': 'Approve or reject price lists submitted by someone else',
  'lead:read': 'View leads and contacts within the data scope of your roles',
  'lead:create': 'Enter new leads',
  'lead:update': 'Update leads, log notes and calls, and move leads between pipeline stages',
  'lead:assign': 'Assign leads to members within your data scope',
  'lead:merge': 'Merge two leads for the same person into one, keeping both histories and sources',
  'lead:import': 'Import leads from a CSV file (past leads, portal exports) and see import reports',
  'customer:pii:read': "See customers' full phone numbers and email addresses; without it they are masked (for example +91******678)",
  'message:send': 'Send WhatsApp messages to leads you can see (replies within the customer service window)',
  'pipeline:manage': 'Rename pipeline stages and change required fields and allowed moves',
  'task:read': 'View your tasks, and tasks of people within your data scope',
  'task:create': 'Create tasks for yourself',
  'task:update': 'Edit, complete, cancel and reopen tasks you can see',
  'task:assign': 'Give tasks to other members within your data scope',
  'assignment:read': 'View the rules that share out new leads',
  'assignment:manage': 'Create and change the rules that share out new leads',
  'intake:read': 'View lead sources (website forms, partner feeds, lead-alert emails, ad forms, WhatsApp numbers) and what they received',
  'intake:manage': 'Create lead sources, issue and rotate their keys, and choose where their leads go',
  'visit:read': 'View site visits for leads you can see, and visits you host',
  'visit:manage': 'Schedule, reschedule, complete and cancel site visits for leads you can see',
  'booking:read': 'View bookings for leads you can see, and bookings you requested',
  'booking:create': 'Request a booking of a unit for a lead, withdraw your own request, and ask to cancel a confirmed booking',
  'booking:approve': 'Approve or reject bookings and booking cancellations requested by someone else',
  'agreement:manage': 'Record that the agreement for sale was sent to the customer and when it was signed',
  'onboarding:read': 'View onboarding checklists of confirmed bookings you can see',
  'onboarding:manage': 'Mark onboarding steps done, skip optional steps and reopen steps',
  'onboarding:configure': "Change the organization's onboarding checklist for new bookings",
  'document:read': 'View and download customer documents on leads you can see',
  'document:upload': 'Upload customer documents to leads you can see',
  'document:verify': 'Verify, reject or archive customer documents uploaded by someone else',
  'payment:read': 'View payment plans, payments and refunds of bookings you can see',
  'payment:record': 'Draft payment plans, record payments received and request refunds',
  'payment:approve': 'Approve payment plans, confirm or reject payments and decide refunds recorded by someone else',
  'portal:manage': 'Give a customer access to the customer portal, or take it away',
  'analytics:read': 'See sales and marketing reports for the leads in their data scope',
  'assistant:use': 'Ask the AI assistant questions; it reads only what your other permissions allow',
  'scoring:manage': 'Train the booking-likelihood model on past leads and see how well it predicts',
  'workflow:manage': 'Build, switch on and pause automations (workflows) and see their runs',
  'approval_rule:manage': 'Set how much each role may approve (for example campaign budgets); every change is a new version',
  'campaign:read': 'View marketing campaigns within your data scope, their ad ids, channels and attribution settings',
  'campaign:manage': 'Create, edit, start, pause and archive campaigns, add ad ids and change channels and attribution settings (with Own scope: only your own drafts)',
  'marketing_reports:read': "See each campaign's leads, site visits, bookings and collections by first, last or assisted touch, for leads in your data scope",
  'budget:request': 'Ask for a campaign budget, or more of it, for campaigns you can see; withdraw your own request',
  'budget:approve': "Approve, reject or send back budget requests up to your role's approval limit; never your own request",
  'budget:change': 'Lower an approved budget or bring its end date forward (applies at once), and confirm the change was made in Ads Manager',
  'spend:manage': "Enter each day's ad spend for a campaign, replacing the day's earlier figure",
  'social:read': 'View the social planner: scheduled posts, their results, connected Facebook Pages and Instagram accounts, and the festival calendar',
  'social:manage': 'Prepare posts and submit them for approval, cancel them, and change festivals and compliance rules (with Own scope: only your own posts)',
  'social:approve': 'Approve posts, or send them back with a reason; never a post you wrote or last changed',
  'social:publish': 'Choose the accounts a post goes to, try a failed account again and mark a post made by hand as published',
  'social:connect': 'Connect and disconnect Facebook Pages and Instagram accounts, and choose which projects and people use them',
  'media:manage': 'Upload images to the media library and change their tags and usage rights',
  'partner:read': 'View channel partners, the customers they registered (for leads you can see) and their commissions',
  'partner:manage': 'Add and change channel partners and their commission terms, activate or suspend them, and give their people portal access',
  'partner:release': "End a channel partner's protection on a customer before it runs out, with a reason",
  'partner:commission:manage': 'Send partner commissions for approval, record their payment, and see full PAN and GST numbers of partners',
  'partner:commission:approve': 'Approve partner commissions, or send them back; never one you sent yourself',
  'ticket:read': 'View support tickets of leads you can see, and tickets assigned to you',
  'ticket:manage': 'Raise support tickets for customers, answer, assign, resolve and close them',
  'ticket:configure': 'Choose who gets new support tickets and how fast each priority must be answered and resolved',
} as const;

export type PermissionKey = keyof typeof PERMISSIONS;
export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as PermissionKey[];

export interface SystemRoleDef {
  key: string;
  name: string;
  scope: 'OWN' | 'TEAM' | 'BRANCH' | 'COMPANY' | 'ORGANIZATION';
  permissions: PermissionKey[];
}

const VIEW_INVENTORY: PermissionKey[] = ['project:read', 'unit:read'];
const WORK_LEADS: PermissionKey[] = ['lead:read', 'lead:create', 'lead:update', 'message:send', 'visit:read', 'visit:manage'];
const OWN_TASKS: PermissionKey[] = ['task:read', 'task:create', 'task:update'];
const BOOK: PermissionKey[] = ['booking:read', 'booking:create'];
const ONBOARD: PermissionKey[] = ['onboarding:read', 'onboarding:manage'];
const DOCS: PermissionKey[] = ['document:read', 'document:upload'];
const PAY: PermissionKey[] = ['payment:read', 'payment:record'];
const CAMPAIGNS: PermissionKey[] = ['campaign:read', 'campaign:manage', 'marketing_reports:read'];
const BUDGETS: PermissionKey[] = ['budget:request', 'budget:approve', 'budget:change', 'spend:manage'];
const SOCIAL: PermissionKey[] = ['social:read', 'social:manage', 'social:approve', 'social:publish', 'social:connect', 'media:manage'];
/** Prepare and submit posts; approving and connecting accounts stay with managers. */
const SOCIAL_PREPARE: PermissionKey[] = ['social:read', 'social:manage', 'social:publish', 'media:manage'];

const PARTNERS: PermissionKey[] = ['partner:read', 'partner:manage', 'partner:commission:manage', 'partner:commission:approve'];
const SUPPORT: PermissionKey[] = ['ticket:read', 'ticket:manage'];

/** Seeded per organization; kept in sync on every API start. Matrix: design package, section 4. */
export const SYSTEM_ROLES: SystemRoleDef[] = [
  { key: 'org_owner', name: 'Org Owner', scope: 'ORGANIZATION', permissions: ALL_PERMISSIONS },
  {
    key: 'org_admin',
    name: 'Org Admin',
    scope: 'ORGANIZATION',
    permissions: [...SUPPORT, 'ticket:configure', ...PARTNERS, 'partner:release', ...CAMPAIGNS, ...BUDGETS, ...SOCIAL, 'approval_rule:manage', 'workflow:manage', 'scoring:manage', 'assistant:use', 
      'org:read', 'org:update', 'member:read', 'member:manage', 'role:read', 'role:manage', 'audit:read',
      'project:read', 'project:manage', 'unit:read', 'unit:manage', 'unit:hold', 'price:read', 'price:manage',
      ...WORK_LEADS, ...BOOK, 'agreement:manage', ...ONBOARD, 'onboarding:configure', ...DOCS, 'document:verify', ...PAY, 'payment:approve', 'portal:manage', 'analytics:read', 'lead:assign', 'lead:merge', 'pipeline:manage', ...OWN_TASKS, 'task:assign', 'intake:read', 'intake:manage', 'lead:import', 'assignment:read', 'assignment:manage',
    ],
  },
  {
    key: 'sales_head',
    name: 'Sales Head',
    scope: 'COMPANY',
    permissions: ['ticket:read', 'partner:read', 'partner:release', 'partner:commission:approve', 'scoring:manage', 'assistant:use', 'org:read', 'member:read', 'role:read', ...VIEW_INVENTORY, 'unit:hold', 'price:read', 'price:approve', ...WORK_LEADS, ...BOOK, 'booking:approve', 'agreement:manage', ...ONBOARD, ...DOCS, 'document:verify', ...PAY, 'portal:manage', 'analytics:read', 'lead:assign', 'lead:merge', ...OWN_TASKS, 'task:assign', 'intake:read', 'lead:import', 'assignment:read', 'assignment:manage'],
  },
  {
    key: 'sales_manager',
    name: 'Sales Manager',
    scope: 'TEAM',
    permissions: ['ticket:read', 'partner:read', 'assistant:use', 'org:read', 'member:read', ...VIEW_INVENTORY, 'unit:hold', 'price:read', ...WORK_LEADS, ...BOOK, 'booking:approve', 'agreement:manage', ...ONBOARD, ...DOCS, 'document:verify', ...PAY, 'portal:manage', 'analytics:read', 'lead:assign', 'lead:merge', ...OWN_TASKS, 'task:assign', 'assignment:read'],
  },
  { key: 'sales_executive', name: 'Sales Executive', scope: 'OWN', permissions: ['ticket:read', 'assistant:use', 'org:read', ...VIEW_INVENTORY, 'unit:hold', 'price:read', ...WORK_LEADS, ...BOOK, ...ONBOARD, ...DOCS, ...PAY, ...OWN_TASKS] },
  { key: 'presales', name: 'Presales / Tele-caller', scope: 'OWN', permissions: ['assistant:use', 'org:read', ...VIEW_INVENTORY, 'price:read', ...WORK_LEADS, ...OWN_TASKS] },
  { key: 'marketing_manager', name: 'Marketing Manager', scope: 'COMPANY', permissions: ['assistant:use', 'org:read', ...VIEW_INVENTORY, 'lead:read', ...OWN_TASKS, 'intake:read', 'intake:manage', 'lead:import', 'analytics:read', 'partner:read', ...CAMPAIGNS, ...BUDGETS, ...SOCIAL] },
  {
    key: 'marketing_executive',
    name: 'Marketing Executive',
    scope: 'OWN',
    permissions: ['org:read', 'project:read', 'task:read', 'task:create', 'task:update', ...CAMPAIGNS, 'budget:request', ...SOCIAL_PREPARE],
  },
  { key: 'crm_executive', name: 'CRM / Post-sales Executive', scope: 'BRANCH', permissions: [...SUPPORT, 'assistant:use', 'org:read', ...VIEW_INVENTORY, 'price:read', 'lead:read', 'visit:read', 'booking:read', 'agreement:manage', ...ONBOARD, ...DOCS, 'document:verify', ...PAY, 'portal:manage', ...OWN_TASKS] },
  { key: 'finance', name: 'Finance', scope: 'COMPANY', permissions: ['ticket:read', 'assistant:use', 'org:read', ...VIEW_INVENTORY, 'price:read', 'booking:read', 'onboarding:read', 'document:read', ...PAY, 'payment:approve', ...OWN_TASKS, 'campaign:read', 'marketing_reports:read', 'budget:approve', ...PARTNERS] },
];

/** Lead fields a stage can require before a lead may enter it. */
export const STAGE_REQUIRED_FIELDS = ['projectId', 'preferredUnitTypeId', 'budgetMaxMinor', 'nextFollowUpAt', 'email', 'lostReason'] as const;
export type StageRequiredField = (typeof STAGE_REQUIRED_FIELDS)[number];

export interface StageDef {
  key: string;
  name: string;
  category: 'OPEN' | 'WON' | 'LOST';
  systemControlled?: boolean;
  requiredFields?: StageRequiredField[];
  next?: string[];
}

/**
 * Default pipeline, seeded for each organization that has none. Stages from
 * "Booking initiated" on are entered only by the booking, agreement and payment
 * modules (Phase 4), so no one can mark a lead booked without a booking.
 */
export const DEFAULT_PIPELINE: StageDef[] = [
  { key: 'new_inquiry', name: 'New inquiry', category: 'OPEN', next: ['contact_pending', 'contacted', 'closed_lost'] },
  { key: 'contact_pending', name: 'Contact pending', category: 'OPEN', next: ['contacted', 'closed_lost'] },
  { key: 'contacted', name: 'Contacted', category: 'OPEN', next: ['qualified', 'contact_pending', 'closed_lost'] },
  { key: 'qualified', name: 'Qualified', category: 'OPEN', requiredFields: ['projectId', 'budgetMaxMinor'], next: ['property_shortlisted', 'site_visit_scheduled', 'closed_lost'] },
  { key: 'property_shortlisted', name: 'Property shortlisted', category: 'OPEN', next: ['site_visit_scheduled', 'qualified', 'closed_lost'] },
  { key: 'site_visit_scheduled', name: 'Site visit scheduled', category: 'OPEN', requiredFields: ['projectId', 'nextFollowUpAt'], next: ['site_visit_completed', 'property_shortlisted', 'closed_lost'] },
  { key: 'site_visit_completed', name: 'Site visit completed', category: 'OPEN', next: ['negotiation', 'site_visit_scheduled', 'closed_lost'] },
  { key: 'negotiation', name: 'Negotiation', category: 'OPEN', next: ['site_visit_scheduled', 'closed_lost'] },
  { key: 'booking_initiated', name: 'Booking initiated', category: 'OPEN', systemControlled: true },
  { key: 'booked', name: 'Booked', category: 'OPEN', systemControlled: true },
  { key: 'agreement_pending', name: 'Agreement pending', category: 'OPEN', systemControlled: true },
  { key: 'agreement_completed', name: 'Agreement completed', category: 'OPEN', systemControlled: true },
  { key: 'payment_pending', name: 'Payment pending', category: 'OPEN', systemControlled: true },
  { key: 'closed_won', name: 'Closed won', category: 'WON', systemControlled: true },
  { key: 'closed_lost', name: 'Closed lost', category: 'LOST', requiredFields: ['lostReason'], next: ['contact_pending'] },
  { key: 'cancelled', name: 'Cancelled', category: 'LOST', systemControlled: true },
];

/**
 * Who sees customers' phone numbers and emails unmasked (design section 4): every system role except
 * Marketing Manager, which works with leads for attribution and sees them masked. Kept apart from the
 * role list above so each role's line stays as it is. Org Owner already holds every permission.
 */
const PII_MASKED_ROLES = new Set(['marketing_manager', 'marketing_executive']);
for (const role of SYSTEM_ROLES) {
  if (role.permissions !== ALL_PERMISSIONS && !PII_MASKED_ROLES.has(role.key)) role.permissions.push('customer:pii:read');
}

/** Campaign channels and objectives every organization starts with (ADR 0034); each can add its own and switch any off. */
export const DEFAULT_CAMPAIGN_CHANNELS: { key: string; label: string }[] = [
  { key: 'meta_ads', label: 'Meta Ads' },
  { key: 'google_ads', label: 'Google Ads' },
  { key: 'facebook_organic', label: 'Facebook (organic)' },
  { key: 'instagram_organic', label: 'Instagram (organic)' },
  { key: 'whatsapp', label: 'WhatsApp' },
  { key: 'website', label: 'Website' },
  { key: 'property_portals', label: 'Property portals' },
  { key: 'referral', label: 'Referral' },
  { key: 'events', label: 'Events' },
  { key: 'print', label: 'Print' },
  { key: 'hoardings', label: 'Hoardings' },
  { key: 'other', label: 'Other' },
];

export const DEFAULT_CAMPAIGN_OBJECTIVES: { key: string; label: string }[] = [
  { key: 'lead_generation', label: 'Lead generation' },
  { key: 'website_traffic', label: 'Website traffic' },
  { key: 'brand_awareness', label: 'Brand awareness' },
  { key: 'messages_and_calls', label: 'Messages and calls' },
  { key: 'project_launch', label: 'Project launch' },
  { key: 'site_visits', label: 'Site visits' },
  { key: 'inventory_promotion', label: 'Inventory promotion' },
  { key: 'booking_conversion', label: 'Booking conversion' },
];
