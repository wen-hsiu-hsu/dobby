// Spike: bot (TS) reads/writes the Filament-managed tables with plain SQL.
// Question: can a transaction + row lock replace withMutex for sign-up capacity?
import pg from 'pg';

const pool = new pg.Pool({ connectionString: 'postgres://dobby:dobby@localhost:5433/dobby', max: 40 });

type Mode = 'naive' | 'row-lock';

async function signUp(mode: Mode, activityId: number, name: string): Promise<'ok' | 'full' | 'dup'> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const lock = mode === 'row-lock' ? 'FOR UPDATE' : '';
    const { rows: [a] } = await c.query(`SELECT courts FROM activities WHERE id = $1 ${lock}`, [activityId]);
    const { rows: [{ n }] } = await c.query('SELECT count(*)::int AS n FROM registrations WHERE activity_id = $1', [activityId]);
    await c.query('SELECT pg_sleep(0.02)'); // widen the race, like a slow round trip
    if (n >= a.courts * 7) { await c.query('ROLLBACK'); return 'full'; }
    const r = await c.query(
      'INSERT INTO registrations (activity_id, name) VALUES ($1, $2) ON CONFLICT (activity_id, name) DO NOTHING',
      [activityId, name],
    );
    await c.query('COMMIT');
    return r.rowCount === 1 ? 'ok' : 'dup';
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}

async function freshActivity(date: string): Promise<number> {
  await pool.query('DELETE FROM activities WHERE date = $1', [date]);
  const { rows: [{ id }] } = await pool.query(
    `INSERT INTO activities (type, date, start_time, end_time, courts, created_at, updated_at)
     VALUES ('打球', $1, '20:00', '22:00', 1, now(), now()) RETURNING id`, [date]);
  return id;
}

async function race(mode: Mode, rounds: number) {
  const counts: number[] = [];
  const t0 = performance.now();
  for (let i = 0; i < rounds; i++) {
    const id = await freshActivity('2099-01-03');
    const names = Array.from({ length: 30 }, (_, k) => `來賓${k}`);
    await Promise.all(names.map((n) => signUp(mode, id, n)));
    const { rows: [{ n }] } = await pool.query('SELECT count(*)::int AS n FROM registrations WHERE activity_id = $1', [id]);
    counts.push(n);
  }
  const ms = (performance.now() - t0) / rounds;
  console.log(`${mode.padEnd(8)} 30 人同時報名 1 面場（上限 7），${rounds} 輪：最終人數 min=${Math.min(...counts)} max=${Math.max(...counts)}，每輪 ${ms.toFixed(0)} ms`);
}

async function main() {
  // 1. Read a row the admin created/edited in Filament.
  const { rows: [a] } = await pool.query(
    `SELECT id, type, to_char(date, 'YYYY-MM-DD') AS date, start_time, end_time, courts FROM activities WHERE date = '2027-01-09'`);
  console.log('讀到後台建立／修改的活動：', a);

  // 2. Concurrency: without lock vs with row lock.
  await race('naive', 20);
  await race('row-lock', 20);

  // 3. Same person double-tapping: 5 concurrent sign-ups with the same name.
  const id = await freshActivity('2099-01-03');
  const res = await Promise.all(Array.from({ length: 5 }, () => signUp('row-lock', id, '阿明')));
  console.log('同名 5 次同時報名：', res.join(','));
  await pool.query('DELETE FROM activities WHERE date = $1', ['2099-01-03']);

  // 4. Write to the admin-created activity so Filament's list shows it.
  const one = await signUp('row-lock', a.id, '從 bot 報名');
  const t = performance.now();
  for (let i = 0; i < 50; i++) await signUp('row-lock', a.id, `延遲測試${i}`);
  const perCall = (performance.now() - t) / 50 - 20; // minus the deliberate pg_sleep
  await pool.query(`DELETE FROM registrations WHERE name LIKE '延遲測試%'`);
  console.log(`bot 寫入 2027-01-09：${one}；單次報名 transaction（扣掉刻意的 20ms sleep）約 ${perCall.toFixed(1)} ms`);
  await pool.end();
}

main().catch((e) => { console.error(e); process.exit(1); });
