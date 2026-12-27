// 仅处理已经解析的 JSON 数据，不解释正文或访问外部来源。
const textFields = ['title', 'summary', 'domain', 'action', 'check', 'counterexample'];
const conditions = ['stage', 'goal', 'requires', 'excludes'];
const optionalLists = ['aliases', 'channels', 'models', 'related'];
const fields = new Set([
  'schema', 'id', 'revision', 'supersedes', 'source', 'license', 'state', 'updated_at',
  ...textFields, ...conditions, ...optionalLists,
]);
const states = new Set(['draft', 'active', 'paused', 'retired']);
const text = value => typeof value === 'string' && value.trim().length > 0;
const reject = reason => ({ ok: false, reason });

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value);
}

export function validateMethod(card, previous = null) {
  if (!card || typeof card !== 'object' || Array.isArray(card)) return reject('card');
  if (card.schema !== 1) return reject('schema');
  if (!text(card.id) || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(card.id)) return reject('id');
  for (const key of Object.keys(card)) if (!fields.has(key)) return reject('unknown field: ' + key);
  for (const key of textFields) if (!text(card[key])) return reject(key);
  for (const key of [...conditions, ...optionalLists]) {
    if (optionalLists.includes(key) && !Object.hasOwn(card, key)) continue;
    const list = card[key];
    if (!Array.isArray(list) || !list.every(text)) return reject(key);
    if ((key === 'stage' || key === 'goal') && !list.length) return reject(key);
  }
  if (card.source !== 'iris-original') return reject('source');
  if (card.license !== 'iris-self-use') return reject('license');
  if (!states.has(card.state)) return reject('state');
  if (!validDate(card.updated_at)) return reject('updated_at');
  if (!Number.isSafeInteger(card.revision) || card.revision < 1) return reject('revision');
  if (previous === null) {
    if (Object.hasOwn(card, 'supersedes')) return reject('supersedes');
  } else {
    if (previous.id !== card.id || !Number.isSafeInteger(previous.revision)
      || previous.revision < 1 || card.revision <= previous.revision) return reject('revision');
    if (card.supersedes !== previous.revision) return reject('supersedes');
  }
  return { ok: true, card, available: card.state === 'active' };
}

export function validateMethods(rows) {
  if (!Array.isArray(rows)) return reject('rows');
  const latest = new Map();
  for (const [index, card] of rows.entries()) {
    const result = validateMethod(card, latest.get(card?.id));
    if (!result.ok) return { ...result, index };
    latest.set(card.id, result.card);
  }
  const cards = [...latest.values()];
  return { ok: true, cards, available: cards.filter(card => card.state === 'active') };
}

// 仅用于 validateMethods 已校验的最新卡。
export function appliesTo(card, { stage, facts }) {
  return card.state === 'active' && card.stage.includes(stage) && Array.isArray(facts)
    && card.requires.every(item => facts.includes(item))
    && !card.excludes.some(item => facts.includes(item));
}
