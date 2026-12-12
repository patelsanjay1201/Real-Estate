export type CallOutcome = 'ANSWERED' | 'VOICEMAIL' | 'BUSY' | 'NO_ANSWER' | 'FAILED' | 'UNKNOWN';

export interface AgentCall {
  id: string;
  direction: 'INBOUND' | 'OUTBOUND';
  outcome: CallOutcome;
  customerNumber: string;
  agentNumber: string | null;
  startedAt: string;
  durationSeconds: number;
  leadId: string | null;
  agent: { sourceId: string; name: string };
  escalationRequested: boolean;
  /** Written by the AI from the conversation: suggestions, not verified facts. */
  ai: {
    origin: 'AI_SUGGESTED';
    summary: string | null;
    requirements: string | null;
    intent: string | null;
    followUpRecommendation: string | null;
    nextAction: string | null;
    collected: Record<string, { value: unknown; rationale: string | null }> | null;
  };
  transcript: { role: string; message: string; at: number | null }[] | null;
}

export const OUTCOME_TEXT: Record<CallOutcome, string> = {
  ANSWERED: 'Answered',
  VOICEMAIL: 'Voicemail',
  BUSY: 'Busy',
  NO_ANSWER: 'No answer',
  FAILED: 'Failed',
  UNKNOWN: 'Outcome not reported',
};

export const duration = (s: number) => (s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`);
