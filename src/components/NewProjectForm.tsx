'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

type StyleOption = { id: string; name: string; description: string };

export function NewProjectForm({ styles }: { styles: StyleOption[] }) {
    const router = useRouter();
    const [topic, setTopic] = useState('');
    const [targetSeconds, setTargetSeconds] = useState(45);
    const [kind, setKind] = useState<'facts' | 'story'>('facts');
    const [stylePresetId, setStyle] = useState(styles[0]?.id);
    const [practice, setPractice] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    async function submit(e: React.FormEvent) {
        e.preventDefault();
        setBusy(true);
        setError('');
        const res = await fetch('/api/projects', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ topic, targetSeconds, kind, stylePresetId, practice })
        });
        const data = await res.json();
        if (!res.ok) {
            setError(data.error ?? 'Something went wrong');
            setBusy(false);
            return;
        }
        router.push(`/projects/${data.id}`);
    }

    const style = styles.find((s) => s.id === stylePresetId);
    return (
        <form onSubmit={submit} className="space-y-4 rounded-xl border border-white/10 bg-white/[0.02] p-5">
            <div>
                <label htmlFor="topic" className="mb-1 block text-sm font-semibold">
                    What&apos;s the video about?
                </label>
                <textarea
                    id="topic"
                    value={topic}
                    onChange={(e) => setTopic(e.target.value)}
                    rows={3}
                    placeholder="e.g. What happens inside your body when you crack your knuckles"
                    className="w-full rounded-lg border border-white/10 bg-black/40 p-3 text-sm outline-none focus:border-amber-400/60"
                />
            </div>
            <div className="grid gap-4 sm:grid-cols-3">
                <label className="text-sm">
                    <span className="mb-1 block text-white/60">Length</span>
                    <select value={targetSeconds} onChange={(e) => setTargetSeconds(Number(e.target.value))} className="w-full rounded-lg border border-white/10 bg-black/40 p-2">
                        <option value={30}>~30 seconds</option>
                        <option value={45}>~45 seconds</option>
                        <option value={60}>~60 seconds</option>
                    </select>
                </label>
                <label className="text-sm">
                    <span className="mb-1 block text-white/60">Type</span>
                    <select
                        value={kind}
                        onChange={(e) => {
                            const k = e.target.value as 'facts' | 'story';
                            setKind(k);
                            // Stories are usually about people: switch to the character look (you can still change it).
                            if (k === 'story' && styles.some((x) => x.id === 'story-characters')) setStyle('story-characters');
                            if (k === 'facts' && stylePresetId === 'story-characters') setStyle(styles[0]?.id);
                        }} className="w-full rounded-lg border border-white/10 bg-black/40 p-2">
                        <option value="facts">Facts (fact-checked)</option>
                        <option value="story">Story / fiction</option>
                    </select>
                </label>
                <label className="text-sm">
                    <span className="mb-1 block text-white/60">Look</span>
                    <select value={stylePresetId} onChange={(e) => setStyle(e.target.value)} className="w-full rounded-lg border border-white/10 bg-black/40 p-2">
                        {styles.map((s) => (
                            <option key={s.id} value={s.id}>
                                {s.name}
                            </option>
                        ))}
                    </select>
                </label>
            </div>
            {style && <p className="text-xs text-white/40">{style.description}</p>}
            <div className="flex flex-wrap items-center justify-between gap-3">
                <label className="flex items-center gap-2 text-sm text-white/70">
                    <input type="checkbox" checked={practice} onChange={(e) => setPractice(e.target.checked)} />
                    Practice mode <span className="text-white/40">(placeholder script &amp; images, no AI needed)</span>
                </label>
                <button disabled={busy || !topic.trim()} className="rounded-lg bg-amber-400 px-5 py-2 font-semibold text-black disabled:opacity-40">
                    {busy ? 'Starting…' : 'Create video'}
                </button>
            </div>
            {error && <p className="text-sm text-red-400">{error}</p>}
        </form>
    );
}
