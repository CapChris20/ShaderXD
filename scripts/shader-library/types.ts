// Shared shapes for the shader library scripts and the curator app.

export type ShaderInput = {
  channel: number
  ctype: string
  src: string
  filter: string
  wrap: string
  vflip: boolean
}

export type ShaderPass = { name: string; type: string; code: string; inputs: ShaderInput[] }

export type Captions = { instruction: string; detailed: string; factory: string }

export type PassType = 'image' | 'multipass'

/** Where the PNGs and textures live, when they were downloaded. Relative to shader-index.json. */
export type RendersLocation =
  | { kind: 'tar'; file: string; start: number; length: number }
  | { kind: 'folder'; path: string }

export type ShaderIndexEntry = {
  id: string
  subset: string
  folderPath: string
  title: string
  author: string
  description: string
  tags: string[]
  license: string
  /** "declared" in the code, or "default" when the author stated nothing. */
  licenseSource: string
  compiles: boolean | null
  passType: PassType
  hasCommon: boolean
  /** The dataset lists passes whose code it does not include. */
  isIncomplete: boolean
  /** Media the shader needs from outside: texture, music, webcam, … */
  externalInputs: string[]
  captions: Captions
  thumbnailPath: string | null
  thumbnailBytes: { start: number; length: number } | null
  glslPreview: string
  likes: number
  views: number
  sourceUrl: string
  /** Byte range of the full shader in the code file. */
  code: { start: number; length: number }
  renders: RendersLocation | null
}

export type FullShader = {
  id: string
  title: string
  author: string
  description: string
  tags: string[]
  license: string
  licenseSource: string
  likes: number
  views: number
  sourceUrl: string
  compiles: boolean | null
  captions: Captions
  isIncomplete: boolean
  passes: ShaderPass[]
}
