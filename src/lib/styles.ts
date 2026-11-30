/**
 * STYLE LOCK: one master style prompt is prepended to every image so all shots look like the same video.
 * Inspired by the 3D-explainer genre in general — no creator names, characters or branding.
 */
export interface StylePreset {
    id: string;
    name: string;
    description: string;
    prompt: string;
    negative: string;
}

const BASE_NEGATIVE =
    'text, letters, words, caption, subtitles, watermark, logo, signature, cartoon, anime, 2d, flat illustration, sketch, painting, low quality, lowres, blurry, jpeg artifacts, deformed, distorted, extra limbs, extra fingers, bad anatomy, cropped, frame, border';

export const STYLE_PRESETS: StylePreset[] = [
    {
        id: 'cinematic-3d',
        name: 'Cinematic 3D',
        description: 'The default: realistic high-end CGI, soft cinematic light, shallow depth of field.',
        prompt: 'hyper-detailed realistic 3D render, high-end CGI, Unreal Engine 5 and Octane render look, soft cinematic lighting, gentle rim light, shallow depth of field, clean uncluttered background, physically based materials, subsurface scattering, crisp micro detail, vertical composition',
        negative: BASE_NEGATIVE
    },
    {
        id: 'story-characters',
        name: 'Story 3D (characters)',
        description: 'Stories with people: stylized-realistic 3D characters like a high-end animated film, soft skin, detailed hair and fabric.',
        prompt: 'stylized realistic 3D animated film still, high-end CGI character render, expressive lifelike face, soft subsurface scattering skin, detailed individual hair strands, detailed fabric with visible weave, cinematic soft lighting with cool blue fill and warm key light, shallow depth of field, clean composition, emotional storytelling moment, vertical composition',
        negative: BASE_NEGATIVE + ', uncanny, plastic skin, doll, mannequin, bad eyes, cross-eyed, asymmetrical eyes, extra fingers, mutated hands, photo, photograph'
    },
    {
        id: 'inside-the-body',
        name: 'Inside the Body',
        description: 'Anatomy and medical topics: translucent tissue, glowing x-ray cutaways, warm interior light.',
        prompt: 'hyper-detailed realistic 3D medical render, translucent skin and tissue, glowing x-ray cutaway revealing anatomy inside, wet glossy organic surfaces, subsurface scattering, warm soft internal lighting, dark clean background, shallow depth of field, high-end CGI, vertical composition',
        negative: BASE_NEGATIVE + ', gore, blood splatter'
    },
    {
        id: 'engineered-object',
        name: 'How Things Work',
        description: 'Machines and objects: clean studio light, exploded / cross-section views.',
        prompt: 'hyper-detailed realistic 3D product render, clean studio lighting, soft reflections, cross-section and exploded-view style, precise mechanical detail, brushed metal and glass materials, neutral gradient background, shallow depth of field, high-end CGI, vertical composition',
        negative: BASE_NEGATIVE
    },
    {
        id: 'dark-dramatic',
        name: 'Dark & Dramatic',
        description: 'History, disasters and mysteries: moody low-key light, volumetric haze.',
        prompt: 'hyper-detailed realistic 3D render, dramatic low-key cinematic lighting, volumetric haze and god rays, deep shadows, rich contrast, film grain, shallow depth of field, high-end CGI, vertical composition',
        negative: BASE_NEGATIVE
    }
];

export function getStylePreset(id: string): StylePreset {
    return STYLE_PRESETS.find((s) => s.id === id) ?? STYLE_PRESETS[0];
}
