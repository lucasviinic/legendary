import { z } from 'zod';

export const SourceSchema = z.enum(['netflix', 'youtube', 'spotify', 'audio']);
export type Source = z.infer<typeof SourceSchema>;

export const CaptureOriginSchema = z.enum(['browser', 'spotify', 'audio']);
export type CaptureOrigin = z.infer<typeof CaptureOriginSchema>;

export const ProviderSchema = z.enum(['gemini', 'claude', 'deepseek']);
export type Provider = z.infer<typeof ProviderSchema>;

export const LevelSchema = z.enum(['B1', 'B2', 'C1']);
export type Level = z.infer<typeof LevelSchema>;

export const CefrSchema = z.enum(['A1', 'A2', 'B1', 'B2', 'C1', 'C2']);
export type Cefr = z.infer<typeof CefrSchema>;

export const CornerSchema = z.enum(['tl', 'tr', 'bl', 'br']);
export type Corner = z.infer<typeof CornerSchema>;

export const CardPlacementSchema = z.object({
  corner: CornerSchema,
  x: z.number().int().nonnegative(),
  y: z.number().int().nonnegative(),
});
export type CardPlacement = z.infer<typeof CardPlacementSchema>;

export const AccentSchema = z.enum(['us', 'uk', 'au', 'other']);
export type Accent = z.infer<typeof AccentSchema>;
