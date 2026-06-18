import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Ensure data dir
const dataDir = path.join(__dirname, '..', 'data');
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const dbPath = path.join(dataDir, 'ochko.db');
const db = new Database(dbPath);

// Enable WAL for better perf
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS rooms (
    code TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    last_activity INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'waiting',
    host_id TEXT,
    game_state TEXT
  );

  CREATE TABLE IF NOT EXISTS room_players (
    room_code TEXT NOT NULL,
    player_id TEXT NOT NULL,
    name TEXT NOT NULL,
    chips INTEGER NOT NULL DEFAULT 1000,
    joined_at INTEGER NOT NULL,
    PRIMARY KEY (room_code, player_id),
    FOREIGN KEY (room_code) REFERENCES rooms(code) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_rooms_activity ON rooms(last_activity);
`);

function createRoom(code, hostId) {
  const now = Date.now();
  const stmt = db.prepare(`
    INSERT OR REPLACE INTO rooms (code, created_at, last_activity, status, host_id, game_state)
    VALUES (?, ?, ?, 'waiting', ?, NULL)
  `);
  stmt.run(code, now, now, hostId);
  return { code, createdAt: now };
}

function getRoom(code) {
  const room = db.prepare('SELECT * FROM rooms WHERE code = ?').get(code);
  if (!room) return null;

  const players = db.prepare('SELECT * FROM room_players WHERE room_code = ?').all(code);
  return {
    ...room,
    game_state: room.game_state ? JSON.parse(room.game_state) : null,
    players,
  };
}

function updateRoomActivity(code) {
  const now = Date.now();
  db.prepare('UPDATE rooms SET last_activity = ? WHERE code = ?').run(now, code);
}

function saveGameState(code, gameState, status = 'playing') {
  const json = JSON.stringify(gameState);
  db.prepare(`
    UPDATE rooms SET game_state = ?, status = ?, last_activity = ?
    WHERE code = ?
  `).run(json, status, Date.now(), code);
}

function addPlayerToRoom(roomCode, playerId, name, chips = 1000) {
  const now = Date.now();
  db.prepare(`
    INSERT OR REPLACE INTO room_players (room_code, player_id, name, chips, joined_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(roomCode, playerId, name, chips, now);
  updateRoomActivity(roomCode);
}

function removePlayerFromRoom(roomCode, playerId) {
  db.prepare('DELETE FROM room_players WHERE room_code = ? AND player_id = ?').run(roomCode, playerId);
  updateRoomActivity(roomCode);

  // If no players left, delete room
  const remaining = db.prepare('SELECT COUNT(*) as cnt FROM room_players WHERE room_code = ?').get(roomCode);
  if (remaining.cnt === 0) {
    db.prepare('DELETE FROM rooms WHERE code = ?').run(roomCode);
  }
}

function getActiveRooms() {
  // Return rooms active in last 2 hours
  const cutoff = Date.now() - 1000 * 60 * 60 * 2;
  return db.prepare(`
    SELECT r.code, r.status, r.last_activity,
           (SELECT COUNT(*) FROM room_players rp WHERE rp.room_code = r.code) as player_count
    FROM rooms r
    WHERE r.last_activity > ?
    ORDER BY r.last_activity DESC
    LIMIT 50
  `).all(cutoff);
}

function updatePlayerChips(roomCode, playerId, newChips) {
  db.prepare('UPDATE room_players SET chips = ? WHERE room_code = ? AND player_id = ?')
    .run(Math.max(0, Math.floor(newChips)), roomCode, playerId);
}

function cleanupOldRooms() {
  const cutoff = Date.now() - 1000 * 60 * 60 * 6; // 6 hours
  const oldRooms = db.prepare('SELECT code FROM rooms WHERE last_activity < ?').all(cutoff);
  for (const { code } of oldRooms) {
    db.prepare('DELETE FROM room_players WHERE room_code = ?').run(code);
    db.prepare('DELETE FROM rooms WHERE code = ?').run(code);
  }
  return oldRooms.length;
}

// Run cleanup on load
cleanupOldRooms();

export {
  db,
  createRoom,
  getRoom,
  saveGameState,
  addPlayerToRoom,
  removePlayerFromRoom,
  getActiveRooms,
  updatePlayerChips,
  updateRoomActivity,
  cleanupOldRooms,
};
