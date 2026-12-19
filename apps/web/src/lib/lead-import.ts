import { parseCsv } from './csv';

export type ImportRowStatus = 'CREATED' | 'REPEAT' | 'REJECTED';

export interface ImportRowResult {
  row: number;
  status: ImportRowStatus;
  leadId?: string;
  reason?: string;
}

export interface ImportResult {
  id: string | null;
  dryRun: boolean;
  fileName: string;
  total: number;
  created: number;
  repeated: number;
  rejected: number;
  results: ImportRowResult[];
}

export interface ImportSummary {
  id: string;
  fileName: string;
  total: number;
  created: number;
  repeated: number;
  rejected: number;
  createdAt: string;
}

export interface ImportReport extends ImportSummary {
  results: ImportRowResult[];
}

export interface ImportOwner {
  id: string;
  fullName: string;
  email: string;
}

/** The columns the import understands, in the order shown to the person. */
export const IMPORT_FIELDS = [
  'name',
  'phone',
  'email',
  'city',
  'source',
  'campaign',
  'project',
  'budget',
  'unitType',
  'message',
  'ownerEmail',
  'consent',
] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];
export type ImportRow = Partial<Record<ImportField, string>>;

export const IMPORT_FIELD_LABELS: Record<ImportField, string> = {
  name: 'Name',
  phone: 'Phone',
  email: 'Email',
  city: 'City',
  source: 'Source',
  campaign: 'Campaign',
  project: 'Project',
  budget: 'Budget (e.g. 85 L, 1.1 - 1.25 Cr)',
  unitType: 'Unit type (e.g. 3 BHK)',
  message: 'Requirement / message',
  ownerEmail: 'Owner (email)',
  consent: 'Consent (yes/no)',
};

/** Common header names from spreadsheets and portal exports, squashed to letters and digits. */
const ALIASES: Record<ImportField, string[]> = {
  name: ['name', 'fullname', 'customername', 'clientname', 'leadname', 'contactname', 'buyername'],
  phone: ['phone', 'mobile', 'mobilenumber', 'phonenumber', 'contactnumber', 'mobileno', 'phoneno', 'contact'],
  email: ['email', 'emailid', 'emailaddress', 'mail'],
  city: ['city', 'location'],
  source: ['source', 'leadsource', 'portal', 'channel'],
  campaign: ['campaign', 'campaignname', 'utmcampaign'],
  project: ['project', 'projectname', 'property', 'propertyname'],
  budget: ['budget', 'budgetrange', 'price', 'pricerange', 'expectedprice', 'maxbudget'],
  unitType: ['unittype', 'bhk', 'configuration', 'propertytype', 'flattype', 'bedrooms'],
  message: ['message', 'requirement', 'requirements', 'remarks', 'notes', 'comments', 'query'],
  ownerEmail: ['owner', 'owneremail', 'assignedto', 'salesperson', 'leadowner'],
  consent: ['consent', 'optin', 'whatsappconsent', 'marketingconsent'],
};

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

export interface ParsedFile {
  headers: string[];
  /** Spreadsheet header for each field, or undefined when no column matched. */
  mapping: Partial<Record<ImportField, string>>;
  records: Record<string, string>[];
}

/** Parses CSV text and guesses which column holds which field. */
export function parseImportFile(text: string): ParsedFile {
  const records = parseCsv(text.replace(/^\uFEFF/, ''), { keepHeaders: true });
  const headers = records.length ? Object.keys(records[0]) : [];
  const mapping: Partial<Record<ImportField, string>> = {};
  for (const field of IMPORT_FIELDS) {
    const hit = headers.find((h) => ALIASES[field].includes(squash(h)));
    if (hit && !Object.values(mapping).includes(hit)) mapping[field] = hit;
  }
  return { headers, mapping, records };
}

export function toImportRows(file: ParsedFile, mapping: Partial<Record<ImportField, string>>): ImportRow[] {
  return file.records.map((rec) => {
    const row: ImportRow = {};
    for (const field of IMPORT_FIELDS) {
      const col = mapping[field];
      if (col && rec[col]) row[field] = rec[col];
    }
    return row;
  });
}

export const MAX_IMPORT_ROWS = 2000;

export const ROW_STATUS_TEXT: Record<ImportRowStatus, string> = {
  CREATED: 'New lead',
  REPEAT: 'Repeat inquiry',
  REJECTED: 'Rejected',
};
