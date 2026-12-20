'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { PostEditor } from '@/components/social/post-editor';
import { SocialTabs } from '@/components/social/social-tabs';
import { Alert, PageHeader, Spinner } from '@/components/ui';
import { useAuth } from '@/lib/auth';

function NewPost() {
  const router = useRouter();
  const { can } = useAuth();
  const day = useSearchParams().get('day');
  const start = day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? `${day}T10:00` : undefined;
  if (!can('social:manage')) return <Alert>You do not have permission to prepare posts.</Alert>;
  return <PostEditor post={null} start={start} onSaved={(p) => router.push(`/social/posts/${p.id}`)} onCancel={() => router.push('/social')} />;
}

export default function NewPostPage() {
  return (
    <>
      <PageHeader title="New post" description="Saved as a draft. Submit it from the next page when the checks pass." />
      <SocialTabs />
      <Suspense fallback={<Spinner />}>
        <NewPost />
      </Suspense>
    </>
  );
}
