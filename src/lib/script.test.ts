import { describe, expect, it } from 'vitest';
import { estimateDuration, normalizeFactCheck, normalizeScript } from './script';
import { fillWorkflow } from './providers/image/workflows';
import { parseJSONLoose } from './providers/llm/ollama';
import { describeComfyError } from './providers/image/comfyui';
import { keyframePrompt } from './prompts';
import type { Project } from './types';

describe('estimateDuration', () => {
    it('clamps to the 1.5–4 s shot range', () => {
        expect(estimateDuration('Hi')).toBe(1.5);
        expect(estimateDuration('one two three four five six seven')).toBeCloseTo(2.6, 1);
        expect(estimateDuration('word '.repeat(40))).toBe(4);
    });
});

describe('normalizeScript', () => {
    it('fixes camera names, character ids and unknown references', () => {
        const out = normalizeScript(
            {
                title: 'Knuckles',
                narration: 'ignored',
                characters: [{ id: 'Hand Model', name: 'Hand', description: 'a realistic human hand' }, { name: '', description: '' }],
                shots: [
                    { narration: 'Crack!', visual: 'a knuckle', action: 'the finger bends and the joint pops', camera: 'Extreme Close-Up', characters: ['Hand Model', 'ghost'] },
                    { narration: 'Inside the joint', visual: 'x-ray joint', camera: 'X-Ray cutaway', characters: ['hand'] },
                    { narration: 'Bubbles pop', visual: 'bubbles', camera: 'zoom in', characters: [] },
                    { narration: '', visual: '' }
                ]
            },
            'knuckles'
        );
        expect(out.characters).toEqual([{ id: 'hand-model', name: 'Hand', description: 'a realistic human hand' }]);
        expect(out.shots.map((s) => s.camera)).toEqual(['macro', 'cutaway', 'push-in']);
        expect(out.shots[0].characterIds).toEqual(['hand-model']);
        expect(out.shots[1].characterIds).toEqual(['hand-model']);
        expect(out.narration).toBe('Crack! Inside the joint Bubbles pop');
        expect(out.shots[0].action).toBe('the finger bends and the joint pops');
        expect(out.shots[1].action).toBe('');
    });

    it('throws a readable error when there are no shots', () => {
        expect(() => normalizeScript({ shots: [] }, 't')).toThrow(/no usable shots/);
        expect(() => normalizeScript(null, 't')).toThrow(/no usable shots/);
    });
});

describe('normalizeFactCheck', () => {
    it('maps unknown statuses to uncertain and drops empty claims', () => {
        expect(normalizeFactCheck({ claims: [{ claim: 'a', status: 'OK', note: '' }, { claim: 'b', status: 'maybe' }, { claim: '' }] })).toEqual([
            { claim: 'a', status: 'ok', note: '' },
            { claim: 'b', status: 'uncertain', note: '' }
        ]);
    });
});

describe('fillWorkflow', () => {
    it('keeps numbers as numbers and substitutes inside strings', () => {
        const wf = { a: { inputs: { seed: '__SEED__', text: 'style, __PROMPT__', w: '__WIDTH__', link: ['4', 0] } } };
        expect(fillWorkflow(wf, { __SEED__: 42, __PROMPT__: 'a "quoted" cat', __WIDTH__: 768 })).toEqual({
            a: { inputs: { seed: 42, text: 'style, a "quoted" cat', w: 768, link: ['4', 0] } }
        });
    });
});

describe('parseJSONLoose', () => {
    it('strips think blocks and surrounding text', () => {
        expect(parseJSONLoose('<think>hmm</think>\nHere you go: {"a": 1} thanks')).toEqual({ a: 1 });
        expect(() => parseJSONLoose('no json here')).toThrow(/valid JSON/);
    });
});

describe('describeComfyError', () => {
    it('explains a missing model file', () => {
        const body = JSON.stringify({
            error: { message: 'Prompt outputs failed validation' },
            node_errors: { '4': { class_type: 'CheckpointLoaderSimple', errors: [{ message: 'Value not in list', details: "ckpt_name: 'x.safetensors' not in []" }] } }
        });
        expect(describeComfyError(body)).toMatch(/CheckpointLoaderSimple: Value not in list.*model file is probably missing/);
    });
});

describe('keyframePrompt', () => {
    it('combines visual, camera framing, character descriptions and the style lock', () => {
        const project = {
            settings: { stylePresetId: 'cinematic-3d' },
            characters: [{ id: 'cell', name: 'Red cell', description: 'glossy red disc' }]
        } as unknown as Project;
        const { prompt, negative } = keyframePrompt(project, {
            id: 's',
            narration: '',
            visual: 'a blood cell squeezing through a capillary',
            camera: 'macro',
            durationSec: 2,
            action: 'the cell tumbles forward',
            characterIds: ['cell', 'missing'],
            keyframes: [],
            clips: [],
            sfx: 'none'
        });
        expect(prompt).toMatch(/^a blood cell squeezing through a capillary\. extreme macro close-up/);
        expect(prompt).toContain('Red cell: glossy red disc');
        expect(prompt).toContain('hyper-detailed realistic 3D render');
        expect(negative).toContain('watermark');
    });
});

describe('applyFactFixes', () => {
    it('replaces only valid lines and rejects runaway rewrites', async () => {
        const { applyFactFixes } = await import('./script');
        const shots = normalizeScript({ shots: [{ narration: 'Humans use 10% of the brain.', visual: 'a brain', camera: 'macro', characters: [] }, { narration: 'Neurons fire fast.', visual: 'x', camera: 'macro', characters: [] }] }, 't').shots;
        const changed = applyFactFixes(shots, {
            lines: [
                { index: 0, narration: 'You use virtually all of your brain.' },
                { index: 1, narration: 'word '.repeat(30) },
                { index: 7, narration: 'nope' }
            ]
        });
        expect(changed).toEqual([0]);
        expect(shots[0].narration).toBe('You use virtually all of your brain.');
        expect(shots[1].narration).toBe('Neurons fire fast.');
    });
});

describe('motionPrompt', () => {
    it('puts the action first, then the scene and camera motion', async () => {
        const { motionPrompt } = await import('./prompts');
        const project = { settings: { stylePresetId: 'cinematic-3d' }, characters: [] } as unknown as Project;
        const base = { id: 's', narration: '', visual: 'a hand on a table', camera: 'macro' as const, durationSec: 2, characterIds: [], keyframes: [], clips: [], sfx: 'none' as const };
        const { prompt } = motionPrompt(project, { ...base, action: 'the fingers bend and the knuckle cracks' });
        expect(prompt).toMatch(/^the fingers bend and the knuckle cracks\. a hand on a table\. slow macro push-in/);
        expect(motionPrompt(project, { ...base, action: '' }).prompt).toMatch(/^a hand on a table\. slow macro/);
    });
});
