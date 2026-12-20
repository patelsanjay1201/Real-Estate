'use client';

import { useEffect, useState } from 'react';
import { apiBlobUrl } from '@/lib/api';

/** An image from the media library, loaded with the access token (the files are not public). */
export function MediaThumb({ id, alt, className }: { id: string; alt: string; className?: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    let url: string | null = null;
    apiBlobUrl(`/media/${id}/file?variant=jpeg`)
      .then((u) => {
        url = u;
        if (live) setSrc(u);
        else URL.revokeObjectURL(u);
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [id]);
  if (failed) {
    return (
      <div className={`flex items-center justify-center bg-slate-100 text-xs text-slate-500 ${className ?? ''}`} role="img" aria-label={`${alt} (could not load)`}>
        Not available
      </div>
    );
  }
  if (!src) return <div className={`animate-pulse bg-slate-100 ${className ?? ''}`} role="img" aria-label={`${alt} (loading)`} />;
  // eslint-disable-next-line @next/next/no-img-element -- an object URL, which next/image cannot optimize
  return <img src={src} alt={alt} className={`object-cover ${className ?? ''}`} />;
}
