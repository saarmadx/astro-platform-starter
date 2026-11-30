import type { LLMProvider } from '../types';

/**
 * Practice-mode "LLM": returns a plausible placeholder script instantly, with no AI installed.
 * Lets you click through the whole app for free.
 */
export class MockLLM implements LLMProvider {
    readonly name = 'mock';
    constructor(private delayMs = 0) {}

    async generateJSON({ user, schema }: { system: string; user: string; schema: object }) {
        if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
        const props = (schema as { properties?: Record<string, unknown> }).properties ?? {};
        if ('lines' in props) {
            return { lines: [] };
        }
        if ('claims' in props) {
            return {
                claims: [
                    { claim: 'Practice mode placeholder fact', status: 'ok', note: 'Practice mode does not check real facts.' },
                    { claim: 'A second placeholder claim', status: 'uncertain', note: 'Example of a flagged claim — switch to a real AI to fact-check.' }
                ]
            };
        }
        const topic = /Topic: (.*)/.exec(user)?.[1]?.trim() || 'your topic';
        const seconds = Number(/Target length: (\d+)/.exec(user)?.[1] || 45);
        const lines = [
            [`What if I told you ${topic} is stranger than you think?`, 'macro'],
            ['Zoom in closer than any camera ever could.', 'push-in'],
            ['Inside, millions of tiny parts are working right now.', 'cutaway'],
            ['Each one moves faster than you can blink.', 'macro'],
            ['And they never, ever stop.', 'orbit'],
            ['But here is the part nobody tells you.', 'pull-out'],
            ['One small change sets off a chain reaction.', 'tracking'],
            ['It spreads through everything in seconds.', 'pan'],
            ['Scientists only discovered this recently.', 'static'],
            ['And it changes how we see everything.', 'tilt'],
            ['So next time you think about it,', 'push-in'],
            ['remember what is really happening inside.', 'cutaway'],
            ['Because the twist? It is happening to you right now.', 'macro'],
            ['Every single second.', 'pull-out'],
            ['You just never noticed.', 'orbit'],
            ['Until today.', 'push-in'],
            ['Now you can never unsee it.', 'macro'],
            ['Watch it again.', 'static'],
            ['You missed something.', 'cutaway'],
            ['Didn’t you?', 'push-in']
        ] as const;
        const count = Math.max(6, Math.min(lines.length, Math.round(seconds / 3)));
        const shots = lines.slice(0, count).map(([narration, camera], i) => ({
            narration,
            visual: `Placeholder visual ${i + 1} for "${topic}": the hero subject shown in detail, soft cinematic light, clean background`,
            action: 'the hero subject slowly turns and glows brighter as tiny particles drift around it',
            camera,
            sfx: ['impact', 'whoosh', 'none', 'pop', 'none', 'riser', 'whoosh', 'shimmer', 'none', 'heartbeat'][i % 10],
            characters: i % 3 === 0 ? ['hero-subject'] : []
        }));
        return {
            title: `The secret of ${topic}`,
            narration: shots.map((s) => s.narration).join(' '),
            characters: [{ id: 'hero-subject', name: 'Hero subject', description: `the main subject of ${topic}, glossy realistic materials, warm accent colors` }],
            shots
        };
    }
}
