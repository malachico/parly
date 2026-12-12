import { KnowledgeExplorer } from '@/components/Knowledge';
import { PanelPage } from '@/components/PanelPage';
import { PageHeader } from '@/components/ui';
import { listGraphEntries } from '@/lib/actions/graph';
import { meOrLogin } from '@/lib/hub';
import { listOpts, parseKnowledgeParams } from '@/lib/knowledge';
import { notFound } from 'next/navigation';

type Props = { params: Promise<{ ws: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

/** Knowledge: what the workspace's conversations decided, and the people, topics and docs they were about. `?entry=`, `q`, `kind`, `time` and `sort` live in the URL. */
export default async function KnowledgePage({ params, searchParams }: Props) {
  const [{ ws }, raw] = await Promise.all([params, searchParams]);
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(raw)) if (v !== undefined) search.set(k, Array.isArray(v) ? (v[0] ?? '') : v);
  const [me, initial] = await Promise.all([meOrLogin(), listGraphEntries(ws, listOpts(parseKnowledgeParams(search)))]);
  if (!me.graph) notFound();
  return (
    <PanelPage ws={ws}>
      <div className="mx-auto max-w-6xl space-y-6">
        <PageHeader title="Knowledge" sub="What your conversations decided, and the people, topics and docs they were about." />
        <KnowledgeExplorer ws={ws} initial={initial} />
      </div>
    </PanelPage>
  );
}
