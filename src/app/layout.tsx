import type { Metadata } from 'next';
import Link from 'next/link';
import './globals.css';

export const metadata: Metadata = {
    title: 'StoryForge',
    description: 'Turn a topic into a 3D animated explainer short'
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
    return (
        <html lang="en">
            <body className="min-h-screen font-sans antialiased">
                <header className="border-b border-white/10 bg-black/30">
                    <div className="mx-auto flex max-w-7xl items-center gap-3 px-4 py-3">
                        <Link href="/" className="text-lg font-bold tracking-tight">
                            <span className="text-amber-400">Story</span>Forge
                        </Link>
                        <span className="text-xs text-white/40">topic → 3D explainer short</span>
                    </div>
                </header>
                <main className="mx-auto max-w-7xl px-4 py-6">{children}</main>
            </body>
        </html>
    );
}
