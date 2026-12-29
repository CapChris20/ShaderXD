// The ranking written by rank-shaders.ts. Used by: the hosted curator build.

export type RankedShader = { id: string; score: number }
/** paid: the license allows selling. free: non-commercial, best first. */
export type ShaderTiers = { paid: RankedShader[]; free: RankedShader[] }
