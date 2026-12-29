// Groups license names for filters and commercial-use checks.
// Used by: curator filters, card badges, and the PostgreSQL export.

export const LICENSE_FAMILIES = ['MIT', 'CC0', 'CC BY', 'CC BY-NC-SA', 'Other'] as const
export type LicenseFamily = (typeof LICENSE_FAMILIES)[number]

const PERMISSIVE = /^(MIT(-0)?|CC0-1\.0|CC-BY-\d\.\d|Apache-2\.0|BSD-\d-Clause|0BSD|ISC|Zlib|Unlicense|WTFPL)$/i

export function licenseFamily(license: string): LicenseFamily {
  if (/^MIT(-0)?$/i.test(license)) return 'MIT'
  if (/^CC0/i.test(license)) return 'CC0'
  if (/^CC-BY-NC-SA/i.test(license)) return 'CC BY-NC-SA'
  if (/^CC-BY-\d/i.test(license)) return 'CC BY'
  return 'Other'
}

/** True only for licenses that plainly allow commercial use. Unknown means false. */
export function allowsCommercialUse(license: string) {
  return PERMISSIVE.test(license.trim())
}
