'use client';

export type Act = (body: Record<string, unknown>) => Promise<void>;

export const fileUrl = (path: string) => `/api/files/${path}`;

export function Btn({ children, onClick, danger, disabled }: { children: React.ReactNode; onClick: () => unknown; danger?: boolean; disabled?: boolean }) {
    return (
        <button
            onClick={onClick}
            disabled={disabled}
            className={`rounded-lg border px-3 py-2 text-sm disabled:opacity-40 ${danger ? 'border-red-400/30 text-red-300 hover:bg-red-400/10' : 'border-white/15 hover:bg-white/10'}`}
        >
            {children}
        </button>
    );
}

export function SmallBtn({ children, onClick, disabled, title }: { children: React.ReactNode; onClick: () => unknown; disabled?: boolean; title?: string }) {
    return (
        <button onClick={onClick} disabled={disabled} title={title} className="rounded-md border border-white/15 px-2 py-1 hover:bg-white/10 disabled:opacity-40">
            {children}
        </button>
    );
}
