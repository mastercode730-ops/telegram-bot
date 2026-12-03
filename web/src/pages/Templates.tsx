import { useQuery } from '@tanstack/react-query';
import { MessageSquareText, Plus } from 'lucide-react';
import { motion } from 'motion/react';
import { Link } from 'react-router-dom';
import { formatMessage } from '../components/MessagePreview';
import { Badge, Button, EmptyState, ErrorBox, PageHeader, Skeleton } from '../components/ui';
import { api, apiUrl } from '../lib/api';
import { timeAgo } from '../lib/format';
import type { Template } from '../lib/types';

export default function Templates() {
  const { data, error, isPending, refetch } = useQuery({ queryKey: ['templates'], queryFn: () => api<Template[]>('/templates') });
  const create = (
    <Link to="/templates/new" tabIndex={-1}>
      <Button icon={Plus}>New template</Button>
    </Link>
  );

  return (
    <>
      <PageHeader title="Templates" subtitle="The welcome messages your bot sends" actions={create} />
      {error && !data && <ErrorBox error={error} onRetry={() => refetch()} />}
      {isPending && (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-72" />
          ))}
        </div>
      )}
      {data?.length === 0 && (
        <EmptyState icon={MessageSquareText} title="Create your first welcome message" text="Add an image, a friendly message and buttons. You can preview it as you type." action={create} />
      )}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {data?.map((t, i) => (
          <motion.div key={t.id} initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.06 }} whileHover={{ y: -4 }}>
            <Link to={`/templates/${t.id}`} className="card group flex h-full flex-col overflow-hidden transition-shadow hover:shadow-lg">
              <div className="h-36 overflow-hidden bg-linear-to-br from-blue-500/15 to-indigo-500/15">
                {t.image_id ? (
                  <img src={apiUrl(`/images/${t.image_id}`)} alt="" loading="lazy" className="size-full object-cover transition-transform duration-500 group-hover:scale-105" />
                ) : (
                  <div className="grid size-full place-items-center text-accent">
                    <MessageSquareText className="size-9 opacity-50" />
                  </div>
                )}
              </div>
              <div className="flex flex-1 flex-col p-4">
                <div className="flex items-start justify-between gap-2">
                  <h2 className="min-w-0 truncate font-semibold">{t.name}</h2>
                  <Badge tone={t.is_active ? 'green' : 'gray'} dot>
                    {t.is_active ? 'Active' : 'Off'}
                  </Badge>
                </div>
                <p className="mt-2 line-clamp-3 flex-1 text-sm break-words whitespace-pre-line text-muted">{formatMessage(t.body)}</p>
                <p className="mt-4 border-t border-line pt-3 text-xs text-muted">
                  {t.group_count} {t.group_count === 1 ? 'group' : 'groups'} · {t.sent_count} sent · edited {timeAgo(t.updated_at)}
                  {t.created_by_username ? ` · by ${t.created_by_username}` : ''}
                </p>
              </div>
            </Link>
          </motion.div>
        ))}
      </div>
    </>
  );
}
