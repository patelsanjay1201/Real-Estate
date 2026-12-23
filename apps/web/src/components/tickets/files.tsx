'use client';

import { useState } from 'react';
import { Alert, Field } from '@/components/ui';
import { ApiError } from '@/lib/api';
import { ACCEPT, fileSize } from '@/lib/documents';
import type { FileOptions, TicketFile } from '@/lib/tickets';

/** File picker for a ticket message; nothing when file storage is not connected. */
export function FilesField({ id, options }: { id: string; options: FileOptions | null }) {
  if (!options?.enabled) return null;
  return (
    <Field
      label="Files (optional)"
      htmlFor={id}
      hint={`Up to ${options.maxFiles} files: PDF, JPEG, PNG or WebP, ${options.maxMegabytes} MB each.`}
    >
      <input
        id={id}
        name="files"
        type="file"
        multiple
        accept={ACCEPT}
        className="block w-full text-sm text-slate-700 file:mr-2 file:rounded file:border-0 file:bg-slate-100 file:px-2 file:py-1"
      />
    </Field>
  );
}

/** The files of one message; `download` is the staff or the portal client. */
export function FileLinks({ files, download }: { files: TicketFile[]; download: (path: string, name: string) => Promise<void> }) {
  const [error, setError] = useState<string | null>(null);
  if (!files.length) return null;
  return (
    <div className="mt-2 space-y-1">
      <ul className="space-y-1 text-sm">
        {files.map((f) => (
          <li key={f.id}>
            <button
              type="button"
              className="break-all text-left underline"
              onClick={() => {
                setError(null);
                download(`/tickets/files/${f.id}/content`, f.fileName).catch((e) =>
                  setError(e instanceof ApiError ? e.message : 'Could not download the file'),
                );
              }}
            >
              {f.fileName}
            </button>{' '}
            <span className="text-xs text-slate-500">({fileSize(f.sizeBytes)})</span>
            {f.virusScan === 'NOT_SCANNED' && <span className="ml-1 text-xs text-amber-700">Not virus-scanned</span>}
          </li>
        ))}
      </ul>
      {error && <Alert>{error}</Alert>}
    </div>
  );
}
