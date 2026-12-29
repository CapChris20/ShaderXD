// Runs Shadertoy shaders in WebGL2: Common, Buffers A-D, Image, and image textures.
// Flow: load() compiles every pass → drawFrame() runs buffers, then the Image pass.
// Used by: the thumbnail painter and the live preview.

import { textureUrl } from './curatorApi.ts'
import type { FullShader } from './curatorApi.ts'

// ===== NAMED CONSTANTS =====

const COMPILE_TIMEOUT_MS = 12000
const CHANNELS = [0, 1, 2, 3]
const NOT_SIMULATED: Record<string, string> = {
  music: 'music', musicstream: 'music', mic: 'a microphone', webcam: 'a webcam', video: 'a video',
  volume: 'a 3D texture', cubemap: 'a cube map', keyboard: 'keyboard input',
}

const VERTEX_SOURCE = `#version 300 es
in vec2 corner;
void main() { gl_Position = vec4(corner, 0.0, 1.0); }`

type Input = FullShader['passes'][number]['inputs'][number]
type Pass = {
  program: WebGLProgram
  inputs: Input[]
  bufferIndex: number | null
  locate: (name: string) => WebGLUniformLocation | null
}
type BufferTarget = { textures: [WebGLTexture, WebGLTexture]; frames: [WebGLFramebuffer, WebGLFramebuffer]; front: 0 | 1 }

// ===== HELPER FUNCTIONS =====

function samplerType(input?: Input) {
  if (input?.ctype === 'cubemap') return 'samplerCube'
  return input?.ctype === 'volume' ? 'sampler3D' : 'sampler2D'
}

function fragmentSource(code: string, common: string, inputs: Input[], isBuffer: boolean) {
  const samplers = CHANNELS.map((channel) => `uniform ${samplerType(inputs.find((input) => input.channel === channel))} iChannel${channel};`)
  return `#version 300 es
precision highp float; precision highp int; precision highp sampler2D; precision highp samplerCube; precision highp sampler3D;
uniform vec3 iResolution; uniform float iTime, iTimeDelta, iFrameRate, iSampleRate, iChannelTime[4];
uniform int iFrame; uniform vec4 iMouse, iDate; uniform vec3 iChannelResolution[4];
${samplers.join('\n')}
out vec4 shaderxdColor;
#line 1
${common}
#line 1
${code}
void main() {
  vec4 color = vec4(0.0, 0.0, 0.0, 1.0);
  mainImage(color, gl_FragCoord.xy);
  shaderxdColor = ${isBuffer ? 'color' : 'vec4(color.rgb, 1.0)'};
}`
}

/** "Buffer A" / "Buf A" → 0 … 3 */
function bufferIndexOf(name: string) {
  return 'ABCD'.indexOf(name.trim().slice(-1).toUpperCase())
}

/** Buffer inputs point at /media/previz/buffer00.png … buffer03.png */
function inputBufferIndex(input: Input) {
  const match = /buffer0?(\d)\.png/.exec(input.src)
  return input.ctype === 'buffer' && match ? Number(match[1]) : null
}

// ===== MAIN CLASS =====

export class ShaderPlayer {
  mouse: [number, number, number, number] = [0, 0, 0, 0]
  /** What the preview leaves out, for example "music". */
  missing: string[] = []
  frame = 0

  private readonly canvas: HTMLCanvasElement
  private readonly gl: WebGL2RenderingContext
  private readonly parallelCompile: { COMPLETION_STATUS_KHR: number } | null
  private readonly canUseFloat: boolean
  private readonly empty: Record<string, WebGLTexture>
  private passes: Pass[] = []
  private buffers = new Map<number, BufferTarget>()
  private images = new Map<string, { texture: WebGLTexture; width: number; height: number }>()
  private loadCount = 0

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' })
    if (!gl) throw new Error('WebGL2 is turned off in this browser, so shaders cannot run.')
    this.canvas = canvas
    this.gl = gl
    this.parallelCompile = gl.getExtension('KHR_parallel_shader_compile')
    this.canUseFloat = gl.getExtension('EXT_color_buffer_float') !== null
    gl.getExtension('OES_texture_float_linear')
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    this.empty = this.makeEmptyTextures()
  }

  /** Returns an error message, or null when the shader is ready. "cancelled" means a newer load() took over. */
  async load(shader: FullShader): Promise<string | null> {
    // 1. Drop the previous shader.
    const loadNumber = ++this.loadCount
    this.releaseShader()

    if (shader.isIncomplete) return 'The dataset does not include the code of every pass, so this shader cannot run here. Open it on Shadertoy to see it.'

    // 2. Start compiling the buffers and the Image pass.
    const common = shader.passes.filter((pass) => pass.type === 'common').map((pass) => pass.code).join('\n')
    const runnable = shader.passes.filter((pass) => pass.type === 'buffer').sort((a, b) => a.name.localeCompare(b.name))
    const image = shader.passes.find((pass) => pass.type === 'image')
    if (!image?.code.trim()) return 'This shader has no Image code.'
    const jobs = [...runnable, image].map((pass) => ({ pass, ...this.startProgram(fragmentSource(pass.code, common, pass.inputs, pass.type === 'buffer')) }))

    // 3. Wait without freezing the page, then check for errors.
    const isReady = await this.waitForPrograms(jobs.map((job) => job.program), loadNumber)
    const problem = this.compileProblem(jobs, isReady, loadNumber)
    if (problem) {
      for (const job of jobs) this.gl.deleteProgram(job.program)
      return problem
    }
    for (const { pass, program } of jobs) this.addPass(program, pass.inputs, pass.type === 'buffer' ? bufferIndexOf(pass.name) : null)

    // 4. Load bundled textures and note everything the preview cannot supply.
    const inputs = jobs.flatMap((job) => job.pass.inputs)
    const missing = new Set(inputs.map((input) => NOT_SIMULATED[input.ctype]).filter(Boolean))
    if (shader.passes.some((pass) => pass.type === 'sound')) missing.add('sound output')
    if (shader.passes.some((pass) => pass.type === 'cubemap')) missing.add('a cube map pass')
    const textures = inputs.filter((input) => input.ctype === 'texture')
    const loaded = await Promise.all(textures.map((input) => this.loadImage(input, loadNumber)))
    if (loadNumber !== this.loadCount) return 'cancelled'
    if (loaded.includes(false)) missing.add('image textures')
    this.missing = [...missing]
    this.restart()
    return null
  }

  restart() {
    this.frame = 0
    for (const target of this.buffers.values()) this.deleteBuffer(target)
    this.buffers.clear()
    for (const pass of this.passes) {
      if (pass.bufferIndex !== null) this.buffers.set(pass.bufferIndex, this.makeBuffer())
    }
  }

  drawFrame(time: number, timeDelta: number) {
    const { gl } = this
    for (const pass of this.passes) {
      const target = pass.bufferIndex === null ? undefined : this.buffers.get(pass.bufferIndex)
      const back = target?.front === 0 ? 1 : 0
      gl.useProgram(pass.program)
      this.setUniforms(pass, time, timeDelta)
      gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.frames[back] : null)
      gl.viewport(0, 0, this.canvas.width, this.canvas.height)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      if (target) target.front = back
    }
    this.frame++
  }

  /** True when nearly every sampled pixel is black. */
  isBlack() {
    const { gl, canvas } = this
    const pixels = new Uint8Array(canvas.width * canvas.height * 4)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
    let lit = 0
    for (let i = 0; i < pixels.length; i += 4 * 13) if (pixels[i] + pixels[i + 1] + pixels[i + 2] > 30) lit++
    return lit < 20
  }

  destroy() {
    this.loadCount++
    this.releaseShader()
    this.gl.getExtension('WEBGL_lose_context')?.loseContext()
  }

  // ----- compiling -----

  private startProgram(source: string) {
    const { gl } = this
    const program = gl.createProgram()
    const shaders = [[gl.VERTEX_SHADER, VERTEX_SOURCE], [gl.FRAGMENT_SHADER, source]] as const
    const [, fragment] = shaders.map(([type, text]) => {
      const shader = gl.createShader(type)!
      gl.shaderSource(shader, text)
      gl.compileShader(shader)
      gl.attachShader(program, shader)
      gl.deleteShader(shader)
      return shader
    })
    gl.bindAttribLocation(program, 0, 'corner')
    gl.linkProgram(program)
    return { program, fragment }
  }

  private async waitForPrograms(programs: WebGLProgram[], loadNumber: number) {
    if (!this.parallelCompile) return true
    const deadline = performance.now() + COMPILE_TIMEOUT_MS
    const status = this.parallelCompile.COMPLETION_STATUS_KHR
    while (loadNumber === this.loadCount && !this.gl.isContextLost()) {
      if (programs.every((program) => this.gl.getProgramParameter(program, status))) return true
      if (performance.now() > deadline) return false
      await new Promise((resolve) => setTimeout(resolve, 8))
    }
    return true
  }

  private compileProblem(jobs: { pass: { name: string }; program: WebGLProgram; fragment: WebGLShader }[], isReady: boolean, loadNumber: number) {
    const { gl } = this
    if (loadNumber !== this.loadCount) return 'cancelled'
    if (gl.isContextLost()) return 'The graphics card stopped responding. Reload the page to continue.'
    if (!isReady) return 'This shader takes too long to compile on this graphics card.'
    for (const { pass, program, fragment } of jobs) {
      if (gl.getProgramParameter(program, gl.LINK_STATUS)) continue
      return `${pass.name}: ${gl.getShaderInfoLog(fragment) || gl.getProgramInfoLog(program) || 'could not be linked'}`
    }
    return null
  }

  private addPass(program: WebGLProgram, inputs: Input[], bufferIndex: number | null) {
    const known = new Map<string, WebGLUniformLocation | null>()
    const locate = (name: string) => {
      if (!known.has(name)) known.set(name, this.gl.getUniformLocation(program, name))
      return known.get(name)!
    }
    this.passes.push({ program, inputs, bufferIndex, locate })
  }

  // ----- textures -----

  private makeEmptyTextures() {
    const { gl } = this
    const black = new Uint8Array([0, 0, 0, 255])
    const flat = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, flat)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, black)
    const cube = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, cube)
    for (let face = 0; face < 6; face++) gl.texImage2D(gl.TEXTURE_CUBE_MAP_POSITIVE_X + face, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, black)
    const volume = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_3D, volume)
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA, 1, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, black)
    return { sampler2D: flat, samplerCube: cube, sampler3D: volume }
  }

  private async loadImage(input: Input, loadNumber: number) {
    if (this.images.has(input.src)) return true
    const fileName = input.src.split('/').pop() ?? ''
    const response = await fetch(textureUrl(fileName)).catch(() => null)
    if (!response?.ok) return false
    const bitmap = await createImageBitmap(await response.blob(), { imageOrientation: input.vflip ? 'flipY' : 'none', premultiplyAlpha: 'none' }).catch(() => null)
    if (!bitmap || loadNumber !== this.loadCount) return false
    const { gl } = this
    const texture = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap)
    gl.generateMipmap(gl.TEXTURE_2D)
    this.images.set(input.src, { texture, width: bitmap.width, height: bitmap.height })
    return true
  }

  private makeBuffer(): BufferTarget {
    const { gl, canvas } = this
    const make = () => {
      const texture = gl.createTexture()
      gl.bindTexture(gl.TEXTURE_2D, texture)
      const [format, type] = this.canUseFloat ? [gl.RGBA32F, gl.FLOAT] : [gl.RGBA8, gl.UNSIGNED_BYTE]
      gl.texImage2D(gl.TEXTURE_2D, 0, format, canvas.width, canvas.height, 0, gl.RGBA, type, null)
      const frame = gl.createFramebuffer()
      gl.bindFramebuffer(gl.FRAMEBUFFER, frame)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)
      gl.clearColor(0, 0, 0, 0)
      gl.clear(gl.COLOR_BUFFER_BIT)
      return { texture, frame }
    }
    const first = make()
    const second = make()
    return { textures: [first.texture, second.texture], frames: [first.frame, second.frame], front: 0 }
  }

  private bindChannel(pass: Pass, channel: number) {
    const { gl } = this
    const input = pass.inputs.find((item) => item.channel === channel)
    const type = samplerType(input)
    const bufferIndex = input ? inputBufferIndex(input) : null
    const buffer = bufferIndex === null ? undefined : this.buffers.get(bufferIndex)
    const image = input ? this.images.get(input.src) : undefined
    const texture = buffer ? buffer.textures[buffer.front] : image?.texture
    const bindPoint = type === 'samplerCube' ? gl.TEXTURE_CUBE_MAP : type === 'sampler3D' ? gl.TEXTURE_3D : gl.TEXTURE_2D
    gl.activeTexture(gl.TEXTURE0 + channel)
    gl.bindTexture(bindPoint, texture ?? this.empty[type])
    gl.uniform1i(pass.locate(`iChannel${channel}`), channel)

    const wantsMipmap = input?.filter === 'mipmap' && texture !== undefined
    if (wantsMipmap && buffer) gl.generateMipmap(gl.TEXTURE_2D)
    const smooth = input?.filter === 'nearest' ? gl.NEAREST : gl.LINEAR
    gl.texParameteri(bindPoint, gl.TEXTURE_MAG_FILTER, smooth)
    gl.texParameteri(bindPoint, gl.TEXTURE_MIN_FILTER, wantsMipmap ? gl.LINEAR_MIPMAP_LINEAR : smooth)
    const wrap = input?.wrap === 'repeat' ? gl.REPEAT : gl.CLAMP_TO_EDGE
    gl.texParameteri(bindPoint, gl.TEXTURE_WRAP_S, wrap)
    gl.texParameteri(bindPoint, gl.TEXTURE_WRAP_T, wrap)

    const [width, height] = buffer ? [this.canvas.width, this.canvas.height] : [image?.width ?? 1, image?.height ?? 1]
    gl.uniform3f(pass.locate(`iChannelResolution[${channel}]`), width, height, 1)
  }

  // ----- drawing -----

  private setUniforms(pass: Pass, time: number, timeDelta: number) {
    const { gl, canvas } = this
    const now = new Date()
    const secondsToday = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds() + now.getMilliseconds() / 1000
    gl.uniform3f(pass.locate('iResolution'), canvas.width, canvas.height, 1)
    gl.uniform1f(pass.locate('iTime'), time)
    gl.uniform1f(pass.locate('iTimeDelta'), timeDelta)
    gl.uniform1f(pass.locate('iFrameRate'), timeDelta > 0 ? 1 / timeDelta : 60)
    gl.uniform1f(pass.locate('iSampleRate'), 44100)
    gl.uniform1i(pass.locate('iFrame'), this.frame)
    gl.uniform1fv(pass.locate('iChannelTime[0]'), [time, time, time, time])
    gl.uniform4f(pass.locate('iMouse'), ...this.mouse)
    gl.uniform4f(pass.locate('iDate'), now.getFullYear(), now.getMonth(), now.getDate(), secondsToday)
    for (const channel of CHANNELS) this.bindChannel(pass, channel)
  }

  private deleteBuffer(target: BufferTarget) {
    for (const texture of target.textures) this.gl.deleteTexture(texture)
    for (const frame of target.frames) this.gl.deleteFramebuffer(frame)
  }

  private releaseShader() {
    for (const pass of this.passes) this.gl.deleteProgram(pass.program)
    for (const target of this.buffers.values()) this.deleteBuffer(target)
    for (const image of this.images.values()) this.gl.deleteTexture(image.texture)
    this.passes = []
    this.buffers.clear()
    this.images.clear()
    this.missing = []
  }
}
