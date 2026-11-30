'use client';

import { useEffect, useState } from 'react';
import type { HealthStatus } from '@/lib/providers/types';

/** Shows whether the free local AI tools (Ollama, ComfyUI) are running. */
export function HealthPanel() {
    const [items, setItems] = useState<HealthStatus[] | null>(null);
    const check = () => {
        setItems(null);
        fetch('/api/health')
            .then((r) => r.json())
            .then(setItems)
            .catch(() => setItems([]));
    };
    useEffect(check, []);
    return (
        <aside className="h-fit rounded-xl border border-white/10 bg-white/[0.02] p-4">
            <div className="mb-3 flex items-center justify-between">
                <h2 className="text-sm font-semibold uppercase tracking-wide text-white/50">AI engines</h2>
                <button onClick={check} className="text-xs text-white/50 hover:text-white">
                    Re-check
                </button>
            </div>
            {!items ? (
                <p className="text-sm text-white/40">Checking…</p>
            ) : (
                <ul className="space-y-3">
                    {items.map((h) => (
                        <li key={h.name} className="text-sm">
                            <div className="flex items-center gap-2 font-medium">
                                <span className={`h-2 w-2 rounded-full ${h.ok ? 'bg-emerald-400' : 'bg-red-400'}`} />
                                {h.name}
                            </div>
                            <div className="ml-4 text-xs text-white/50">{h.detail}</div>
                        </li>
                    ))}
                </ul>
            )}
            <p className="mt-4 text-xs text-white/35">Everything runs on your PC for free. Setup steps are in README.md.</p>
        </aside>
    );
}
