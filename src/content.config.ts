import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';

const courses = defineCollection({
  loader: glob({ pattern: '*/course.yaml', base: './src/content/courses' }),
  schema: z.object({
    title: z.string(),
    tagline: z.string(),
    description: z.string(),
    order: z.number().int(),
    icon: z.string(),
    accent: z.string(),
    status: z.enum(['available', 'coming-soon']).default('available'),
  }),
});

const modules = defineCollection({
  loader: glob({ pattern: '*/*/module.yaml', base: './src/content/courses' }),
  schema: z.object({
    title: z.string(),
    description: z.string(),
    order: z.number().int(),
  }),
});

const chapters = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/courses' }),
  schema: z.object({
    title: z.string(),
    description: z.string(),
    order: z.number().int(),
    status: z.enum(['complete', 'stub']).default('stub'),
    draft: z.boolean().default(false),
    chapterType: z.enum(['problem', 'concept', 'hands-on', 'pattern']),
    difficulty: z.enum(['beginner', 'intermediate', 'advanced']),
    tags: z.array(z.string()).default([]),
    companies: z.array(z.string()).default([]),
    estMinutes: z.number().optional(),
    updated: z.coerce.date().optional(),
  }),
});

export const collections = { courses, modules, chapters };
