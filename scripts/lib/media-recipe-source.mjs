// Public evidence contains no job identifiers, hostnames, paths or free text.
export function sharedEvidence(entry) {
  const { channel, engine_version, confirmed, source_kind } = entry;
  if (confirmed !== true || source_kind !== 'native' || !['mivo','mj-web'].includes(channel)
    || typeof engine_version !== 'string' || !/^(?:\d+(?:\.\d+)?|niji\d+)$/.test(engine_version)) return null;
  const evidence = { channel, engine_version, confirmed, source_kind };
  for (const key of ['card_id','kit']) {
    if (typeof entry[key] === 'string' && /^[a-z0-9_-]+$/i.test(entry[key])) evidence[key] = entry[key];
  }
  return evidence;
}

export function verifiedOn(entry, target) {
  return /(?:^|\/)data\/mine\//.test(String(entry._file).replaceAll('\\', '/'))
    && sharedEvidence(entry) !== null && entry.channel + '-' + entry.engine_version === target;
}
