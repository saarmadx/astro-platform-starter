import Link from 'next/link';
import { HealthPanel } from '@/components/HealthPanel';
import { NewProjectForm } from '@/components/NewProjectForm';
import { listProjects } from '@/lib/storage';
import { STYLE_PRESETS } from '@/lib/styles';

export const dynamic = 'force-dynamic';

export default async function Home() {
    const projects = await listProjects();
    return (
        <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
            <div className="space-y-6">
                <NewProjectForm styles={STYLE_PRESETS.map(({ id, name, description }) => ({ id, name, description }))} />
                <section>
                    <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-white/50">Your videos</h2>
                    {projects.length === 0 ? (
                        <p className="text-sm text-white/40">Nothing yet — type a topic above to make your first video.</p>
                    ) : (
                        <ul className="divide-y divide-white/5 rounded-xl border border-white/10">
                            {projects.map((p) => {
                                const done = p.shots.filter((s) => s.keyframes.length > 0).length;
                                return (
                                    <li key={p.id}>
                                        <Link href={`/projects/${p.id}`} className="flex items-center justify-between gap-4 px-4 py-3 hover:bg-white/5">
                                            <div className="min-w-0">
                                                <div className="truncate font-medium">{p.script?.title ?? p.topic}</div>
                                                <div className="truncate text-xs text-white/40">{p.topic}</div>
                                            </div>
                                            <div className="shrink-0 text-right text-xs text-white/50">
                                                {p.shots.length ? `${done}/${p.shots.length} images` : 'writing script…'}
                                                {p.settings.practice && <div className="text-amber-400/80">practice</div>}
                                            </div>
                                        </Link>
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                </section>
            </div>
            <HealthPanel />
        </div>
    );
}
