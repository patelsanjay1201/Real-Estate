export interface ToolCall {
  name: string;
  arguments: unknown;
  ok: boolean;
  /** Arguments the server left out (unknown names, or blanks such as "null"). */
  ignored?: string[];
  result: unknown;
}

export interface AssistantMessage {
  id: string;
  role: 'USER' | 'ASSISTANT';
  content: string;
  status: 'ANSWERED' | 'FAILED' | null;
  origin: 'AI_GENERATED' | 'HUMAN';
  toolCalls: ToolCall[] | null;
  unverified: string[];
  model: string | null;
  createdAt: string;
}

export interface Conversation {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface AssistantStatus {
  connected: boolean;
  provider: string;
  model: string;
  tools: string[];
  questionsPerHour: number;
}

export const TOOL_LABELS: Record<string, string> = {
  find_leads: 'Leads',
  get_lead: 'Lead details',
  list_tasks: 'Tasks',
  list_projects: 'Projects',
  project_inventory: 'Units in a project',
  analytics_overview: 'Sales and marketing report',
};

/** Starter questions, each shown only when the member has the tool it needs. */
export const STARTERS: { tool: string; question: string }[] = [
  { tool: 'list_tasks', question: 'What are my overdue tasks?' },
  { tool: 'find_leads', question: 'Which of my leads have a follow-up due?' },
  {
    tool: 'find_leads',
    question: 'Which new leads have not been called before their deadline?',
  },
  {
    tool: 'analytics_overview',
    question: 'How many leads came in this month, and from which sources?',
  },
  {
    tool: 'project_inventory',
    question: 'How many units are still available in each project?',
  },
];

/** Leads named in tool results (id and name), so the page can link to them. */
export function leadsIn(calls: ToolCall[] | null): { id: string; name: string }[] {
  const out = new Map<string, string>();
  const visit = (v: unknown, key?: string) => {
    if (Array.isArray(v)) v.forEach((x) => visit(x, key));
    else if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      if ((key === 'leads' || key === 'lead' || key === 'otherInquiries') && typeof o.id === 'string' && typeof o.name === 'string')
        out.set(o.id, o.name);
      for (const [k, x] of Object.entries(o)) visit(x, k);
    }
  };
  for (const c of calls ?? []) if (c.ok) visit(c.result);
  return [...out].map(([id, name]) => ({ id, name }));
}
