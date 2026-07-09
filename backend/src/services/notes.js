import { query } from '../db/pool.js';

export async function getNotes(ownerId) {
  const { rows } = await query(
    `SELECT subject_id, note FROM player_notes WHERE owner_id = $1`,
    [ownerId]
  );
  return Object.fromEntries(rows.map((r) => [r.subject_id, r.note]));
}

// Saving an empty note deletes it.
export async function saveNote(ownerId, subjectId, note) {
  const clean = String(note ?? '').trim().slice(0, 500);
  if (!clean) {
    await query(`DELETE FROM player_notes WHERE owner_id = $1 AND subject_id = $2`, [
      ownerId,
      subjectId,
    ]);
    return null;
  }
  await query(
    `INSERT INTO player_notes (owner_id, subject_id, note)
     VALUES ($1, $2, $3)
     ON CONFLICT (owner_id, subject_id) DO UPDATE SET note = $3, updated_at = now()`,
    [ownerId, subjectId, clean]
  );
  return clean;
}
