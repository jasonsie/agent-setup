const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/

export function releaseVersion(name, tag) {
  const prefix = `${name}--v`
  if (typeof tag !== 'string' || !tag.startsWith(prefix)) return null
  const parts = VERSION.exec(tag.slice(prefix.length))
  return parts && parts.slice(1).map(Number)
}

const compare = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]

export const newestFirst = (name, tags) => tags
  .filter(tag => releaseVersion(name, tag))
  .sort((a, b) => compare(releaseVersion(name, b), releaseVersion(name, a)))

export function isNewer(name, tag, than) {
  const [version, other] = [releaseVersion(name, tag), releaseVersion(name, than)]
  return Boolean(version && other) && compare(version, other) > 0
}

export const shownVersion = (name, tag) => releaseVersion(name, tag)?.join('.') ?? tag
