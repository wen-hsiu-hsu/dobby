/**
 * Regenerate docs/notion/schemas/*.json from the live Notion API. Read-only: only GET /v1/databases/{id}.
 *
 *   node scripts/dump-notion-schema.mjs
 *
 * Reads NOTION_API_KEY and NOTION_DB_* from .env. Starts from the 5 databases the bot uses and
 * follows every relation, so databases the bot never queries (收支明細) are included too.
 * Hand-written fields in the existing JSON (`purpose`, `name_en`, `known_pages`, each property's `description`) are kept;
 * property order follows the existing file, new properties go last.
 * Options of `groups`, `multi-chat` (LINE IDs) and `零打` (guest names) are never written.
 */
import 'dotenv/config';
import * as fs from 'node:fs';

const OUT_DIR = new URL('../docs/notion/schemas/', import.meta.url);
const NOTION_VERSION = '2022-06-28';

const SEEDS = [
  { env: 'NOTION_DB_USERS', file: 'users.json', key: 'USERS' },
  { env: 'NOTION_DB_CALENDAR', file: 'calendar.json', key: 'Calendar' },
  { env: 'NOTION_DB_PEOPLE', file: 'people-list.json', key: 'People List' },
  { env: 'NOTION_DB_SEASON', file: 'season-rental-record.json', key: 'Season Rental Record' },
  { env: 'NOTION_DB_ANNOUNCEMENT', file: 'all-announcements.json', key: 'All Announcements' },
];
// Databases reached only through relations. An unknown one is written as db-<id>.json and needs an entry here.
const EXTRA = {
  '4573dc24ef104241971faf4ed8a986d1': { file: 'income-expense.json', key: 'Income Expense' },
};
const OMIT_OPTIONS = {
  groups: '選項是 LINE 群組 ID，不寫進 repo',
  'multi-chat': '選項是 LINE 聊天室 ID，不寫進 repo',
  零打: '選項是來賓姓名，不寫進 repo',
};

const apiKey = process.env['NOTION_API_KEY'];
if (!apiKey) {
  console.error('Missing NOTION_API_KEY in .env');
  process.exit(1);
}

const norm = (id) => id.replace(/-/g, '');
const targets = new Map();
for (const seed of SEEDS) {
  const id = process.env[seed.env];
  if (!id) {
    console.error(`Missing ${seed.env} in .env`);
    process.exit(1);
  }
  targets.set(norm(id), seed);
}

function configOf(name, p) {
  if (OMIT_OPTIONS[name]) return { options_omitted: OMIT_OPTIONS[name] };
  switch (p.type) {
    case 'select':
    case 'multi_select':
    case 'status':
      return { options: p[p.type].options.map((o) => ({ name: o.name, color: o.color })) };
    case 'formula':
      return { expression: p.formula.expression };
    case 'relation': {
      const r = p.relation;
      const out = { database_id: r.database_id, type: r.type };
      if (r.type === 'dual_property') out.synced_property_name = r.dual_property.synced_property_name;
      return out;
    }
    case 'rollup':
      return {
        relation_property_name: p.rollup.relation_property_name,
        rollup_property_name: p.rollup.rollup_property_name,
        function: p.rollup.function,
      };
    case 'number':
      return { format: p.number.format };
    default:
      return null;
  }
}

function readExisting(file) {
  try {
    return JSON.parse(fs.readFileSync(new URL(file, OUT_DIR), 'utf8'));
  } catch {
    return null;
  }
}

const index = {};
const queue = [...targets.keys()];
const seen = new Set();
while (queue.length) {
  const id = queue.shift();
  if (seen.has(id)) continue;
  seen.add(id);

  const res = await fetch(`https://api.notion.com/v1/databases/${id}`, {
    headers: { Authorization: `Bearer ${apiKey}`, 'Notion-Version': NOTION_VERSION },
  });
  const db = await res.json();
  if (!res.ok) {
    console.error(`${id}: HTTP ${res.status} ${db.code}`);
    process.exitCode = 1;
    continue;
  }

  const meta = targets.get(id) ?? EXTRA[id] ?? { file: `db-${id}.json`, key: id };
  const existing = readExisting(meta.file);
  const oldProps = existing?.properties ?? {};
  const names = Object.keys(db.properties);
  const ordered = [...Object.keys(oldProps).filter((n) => names.includes(n)), ...names.filter((n) => !(n in oldProps))];

  const properties = {};
  for (const name of ordered) {
    const p = db.properties[name];
    properties[name] = { type: p.type, description: oldProps[name]?.description ?? '', config: configOf(name, p) };
    if (p.type === 'relation') queue.push(norm(p.relation.database_id));
  }

  const title = db.title.map((t) => t.plain_text).join('');
  const { last_updated: _dropped, ...handWritten } = existing ?? {}; // git history replaces the timestamp
  const doc = { id: '', name: '', name_en: '', purpose: '', ...handWritten };
  Object.assign(doc, { id: db.id, name: title, properties });
  fs.writeFileSync(new URL(meta.file, OUT_DIR), JSON.stringify(doc, null, 2) + '\n');
  index[meta.key] = {
    id: db.id,
    name: title,
    name_en: doc.name_en,
    purpose: doc.purpose,
    env_var: meta.env ?? null,
    filename: meta.file,
    path: `docs/notion/schemas/${meta.file}`,
  };
  console.log(`${meta.file}: ${title} (${names.length} properties)`);
  if (!targets.has(id) && !EXTRA[id]) console.warn(`  unknown database ${id}: add it to EXTRA in this script`);

  await new Promise((r) => setTimeout(r, 400)); // Notion rate limit ~3 req/s
}

const indexDoc = { docs_reference: 'docs/notion/databases.md', generated_by: 'node scripts/dump-notion-schema.mjs', databases: index };
fs.writeFileSync(new URL('index.json', OUT_DIR), JSON.stringify(indexDoc, null, 2) + '\n');
