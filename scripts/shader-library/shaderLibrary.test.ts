import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { findShaders, prepareForSearch } from '../../tools/shader-curator/shaderSearch.ts'
import { caseSafeFolder } from '../download-shadertoy.ts'
import { allowsCommercialUse, licenseFamily } from './licenses.ts'
import { externalInputsOf, readSample } from './readSample.ts'
import { listTarFiles, pickThumbnail } from './sampleFiles.ts'
import { readSelected, writeSelected } from './selectedFile.ts'
import type { ShaderIndexEntry } from './types.ts'

const newFolder = () => mkdtempSync(path.join(tmpdir(), 'shaderxd-'))
const png = (size: number) => Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(size, 7)])

test('licenses: only plainly permissive ones allow commercial use', () => {
  for (const license of ['MIT', 'CC0-1.0', 'CC-BY-4.0', 'Apache-2.0']) assert.equal(allowsCommercialUse(license), true, license)
  for (const license of ['CC-BY-NC-SA-3.0', 'CC-BY-NC-4.0', 'CC-BY-SA-4.0', 'GPL-3.0-only', 'unknown', '', 'MIT AND CC-BY-NC-SA-3.0']) {
    assert.equal(allowsCommercialUse(license), false, license)
  }
  assert.equal(licenseFamily('CC-BY-4.0'), 'CC BY')
  assert.equal(licenseFamily('CC-BY-NC-SA-3.0'), 'CC BY-NC-SA')
  assert.equal(licenseFamily('CC-BY-NC-4.0'), 'Other')
})

test('folders that differ only by case get different names', () => {
  assert.notEqual(caseSafeFolder('Ms').toLowerCase(), caseSafeFolder('ms').toLowerCase())
  assert.notEqual(caseSafeFolder('WX').toLowerCase(), caseSafeFolder('wX').toLowerCase())
})

test('code of every pass comes from shader.json, and media inputs are found', () => {
  const shader = readSample({
    meta: { shader_id: 'abc' },
    shaderJson: { renderpass: [
      { name: 'Image', type: 'image', code: 'image code', inputs: [{ channel: 0, ctype: 'buffer' }, { channel: 1, ctype: 'texture' }] },
      { name: 'Buffer A', type: 'buffer', code: 'buffer code', inputs: [{ channel: 0, ctype: 'keyboard' }] },
    ] },
    captions: null,
    code: 'image code',
  })
  assert.deepEqual(shader.passes.map((pass) => pass.code), ['image code', 'buffer code'])
  assert.deepEqual(externalInputsOf(shader.passes), ['texture'])
  assert.equal(shader.license, 'unknown')
})

test('a sample without meta.json falls back to the Shadertoy record', () => {
  const shaderJson = { info: { id: 'xyz', name: 'Ombres', username: 'someone', likes: 3 }, renderpass: [{ name: 'Image', type: 'image', code: 'x' }] }
  const shader = readSample({ meta: {}, shaderJson, captions: null, code: '' })
  assert.deepEqual([shader.id, shader.title, shader.author, shader.likes, shader.license], ['xyz', 'Ombres', 'someone', 3, 'unknown'])
})

test('a multi-pass sample without shader.json is marked incomplete', () => {
  const passes = [{ name: 'Image', type: 'image', code_chars: 1 }, { name: 'Buffer A', type: 'buffer', code_chars: 90 }]
  const read = (list: typeof passes) => readSample({ meta: { shader_id: 'abc', passes: list }, shaderJson: null, captions: null, code: 'x' }).isIncomplete
  assert.equal(read(passes), true)
  assert.equal(read(passes.slice(0, 1)), false)
})

test('tar: finds files with long names and picks the first usable image', () => {
  const folder = newFolder()
  const long = `renders/inputs/${'x'.repeat(120)}.jpg`
  mkdirSync(path.join(folder, 'abc/renders/inputs'), { recursive: true })
  writeFileSync(path.join(folder, 'abc', long), 'texture')
  writeFileSync(path.join(folder, 'abc/renders/grid00.png'), png(100))
  writeFileSync(path.join(folder, 'abc/renders/grid01.png'), png(9000))
  writeFileSync(path.join(folder, 'abc/renders/grid02.png'), Buffer.alloc(9000))
  writeFileSync(path.join(folder, 'abc/renders/grid03.png'), png(9001))
  const names = [long, ...[0, 1, 2, 3].map((n) => `renders/grid0${n}.png`)].map((name) => `abc/${name}`)
  execFileSync('tar', ['--format=pax', '-cf', 'a.tar', ...names], { cwd: folder })
  const file = path.join(folder, 'a.tar')
  assert.deepEqual([...listTarFiles(file, 0, statSync(file).size)].map((entry) => entry.name), names)

  // 00 is under 5 KB, 01 is reported black, 02 is not a PNG.
  const picked = pickThumbnail({ kind: 'tar', file: 'a.tar', start: 0, length: statSync(file).size }, 'abc', folder, new Set(['grid01.png']))
  assert.equal(picked?.name, 'grid03.png')
  const bytes = readFileSync(file).subarray(picked!.start, picked!.start + picked!.length)
  assert.deepEqual(bytes, png(9001))
  const loose = pickThumbnail({ kind: 'folder', path: 'abc/renders' }, 'abc', folder, new Set())
  assert.equal(loose?.name, 'grid01.png')
})

test('search: every word must match, together with the filters', () => {
  const entry = (id: string, license: string, detailed: string) => prepareForSearch({
    id, license, title: id, author: '', tags: [], description: '', externalInputs: [], isIncomplete: false, passType: 'image',
    captions: { detailed, instruction: '', factory: '' },
  } as unknown as ShaderIndexEntry)
  const shaders = [entry('one', 'MIT', 'A Neon tunnel'), entry('two', 'CC-BY-NC-SA-3.0', 'neon ocean')]
  const find = (part: object) => findShaders(shaders, { query: '', licenses: [], passTypes: [], runsHere: false, status: 'all', ...part }, new Map([['one', 'keep']])).map((item) => item.entry.id)
  assert.deepEqual(find({ query: 'neon' }), ['one', 'two'])
  assert.deepEqual(find({ query: 'TUNNEL neon' }), ['one'])
  assert.deepEqual(find({ query: 'neon', licenses: ['MIT'] }), ['one'])
  assert.deepEqual(find({ status: 'undecided' }), ['two'])
})

test('decisions survive a save, and a damaged file is not silently replaced', () => {
  const file = path.join(newFolder(), 'selected.json')
  writeSelected(file, new Map([['a', 'keep'], ['b', 'reject']]))
  assert.deepEqual([readSelected(file).selected, readSelected(file).rejected], [['a'], ['b']])
  writeFileSync(file, '{}')
  assert.throws(() => readSelected(file), /no "selected" list/)
})
