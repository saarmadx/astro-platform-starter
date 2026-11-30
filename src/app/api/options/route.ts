import { getConfig } from '@/lib/config';
import { listMusic } from '@/lib/media/sfx';
import { VOICES } from '@/lib/providers/tts';
import { SFX_NAMES } from '@/lib/types';

export const dynamic = 'force-dynamic';

/** Choices for the "Final video" settings: voices, music files in storage/music, sound effects. */
export async function GET() {
    return Response.json({ voices: VOICES, music: await listMusic(getConfig().storageDir), sfx: SFX_NAMES });
}
