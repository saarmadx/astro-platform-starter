import { notFound } from 'next/navigation';
import { ProjectBoard } from '@/components/ProjectBoard';
import { getProject } from '@/lib/storage';
import { STYLE_PRESETS } from '@/lib/styles';

export const dynamic = 'force-dynamic';

export default async function ProjectPage({ params }: { params: Promise<{ id: string }> }) {
    const { id } = await params;
    if (!(await getProject(id))) notFound();
    return <ProjectBoard id={id} styles={STYLE_PRESETS.map(({ id, name }) => ({ id, name }))} />;
}
