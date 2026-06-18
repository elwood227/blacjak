import express from 'express';
import http from 'http';
import { Server } from 'socket.io';
import path from 'path';
import cors from 'cors';
import { fileURLToPath } from 'url';
import fs from 'fs';

import {
  createDeck,
  shuffle,
  getHandValue,
  isBlackjack,
  isBust,
  canDouble,
  dealCard,
  dealInitial,
  playDealer,
  getOutcome,
} from './game.js';
import * as db from './db.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST'],
  },
});

const PORT = process.env.PORT || 3005;

// In-memory active rooms (source of truth for live games)
const rooms = new Map(); // code -> RoomData

// Helper: generate unique 6 char room code (easy to type)
function generateCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I/O/0/1
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  // ensure unique
  if (rooms.has(code) || db.getRoom(code)) {
    return generateCode();
  }
  return code;
}

function getClientRoom(code, mySocketId) {
  const room = rooms.get(code);
  if (!room) return null;

  const players = Object.values(room.players).map(p => ({
    id: p.id,
    name: p.name,
    hand: p.hand,
    bet: p.bet,
    chips: p.chips,
    status: p.status,
  }));

  return {
    code,
    players,
    game: room.game,
    isHost: room.hostId === mySocketId,
    myId: mySocketId,
  };
}

function broadcastRoom(code) {
  const room = rooms.get(code);
  if (!room) return;

  // Send personalized view (each player sees their own id)
  for (const [socketId] of Object.entries(room.players)) {
    const clientRoom = getClientRoom(code, socketId);
    if (clientRoom) {
      io.to(socketId).emit('room_updated', { room: clientRoom });
    }
  }
}

function createEmptyGame() {
  return {
    phase: 'waiting',
    players: [],
    dealer: { hand: [], revealed: false },
    round: 0,
  };
}

function resetForNewRound(room) {
  // Keep players, reset hands/bets/status, reset dealer
  for (const pid in room.players) {
    const p = room.players[pid];
    p.hand = [];
    p.bet = 0;
    p.status = 'waiting';
  }
  room.game = {
    phase: 'betting',
    players: Object.values(room.players),
    dealer: { hand: [], revealed: false },
    round: (room.game.round || 0) + 1,
    message: 'Сделайте ставки',
  };
}

// ================== SOCKET LOGIC ==================
io.on('connection', (socket) => {
  console.log('🔌 Client connected:', socket.id);

  // Create room
  socket.on('create_room', ({ name }, callback) => {
    try {
      if (!name || name.trim().length < 1) {
        return callback({ error: 'Введите имя' });
      }
      const cleanName = name.trim().slice(0, 16);

      const code = generateCode();
      const playerId = socket.id;

      // Create in DB
      db.createRoom(code, playerId);
      db.addPlayerToRoom(code, playerId, cleanName, 1000);

      // Create in memory
      const initialPlayer = {
        id: playerId,
        name: cleanName,
        hand: [],
        bet: 0,
        chips: 1000,
        status: 'waiting',
      };

      const roomData = {
        code,
        players: { [playerId]: initialPlayer },
        game: createEmptyGame(),
        createdAt: Date.now(),
        hostId: playerId,
      };
      roomData.game.players = [initialPlayer];

      rooms.set(code, roomData);

      socket.join(code);
      callback({ code });
      broadcastRoom(code);
    } catch (e) {
      console.error('create_room error', e);
      callback({ error: 'Не удалось создать комнату' });
    }
  });

  // Join room
  socket.on('join_room', ({ code, name }, callback) => {
    try {
      const upperCode = (code || '').toUpperCase().trim();
      if (!upperCode || upperCode.length !== 6) {
        return callback({ ok: false, error: 'Неверный код комнаты' });
      }
      if (!name || name.trim().length < 1) {
        return callback({ ok: false, error: 'Введите имя' });
      }

      const cleanName = name.trim().slice(0, 16);
      let room = rooms.get(upperCode);

      // Try load from DB if not in memory
      if (!room) {
        const dbRoom = db.getRoom(upperCode);
        if (!dbRoom) {
          return callback({ ok: false, error: 'Комната не найдена или истекла' });
        }
        // Rehydrate minimal (no live hands - will reset if needed)
        room = {
          code: upperCode,
          players: {},
          game: dbRoom.game_state || createEmptyGame(),
          createdAt: dbRoom.created_at,
          hostId: dbRoom.host_id,
        };
        rooms.set(upperCode, room);
      }

      const playerId = socket.id;

      // Prevent too many
      if (Object.keys(room.players).length >= 5) {
        return callback({ ok: false, error: 'Комната заполнена (макс 5 игроков)' });
      }

      // Add / rejoin
      if (!room.players[playerId]) {
        const chips = 1000; // fresh stack for simplicity
        room.players[playerId] = {
          id: playerId,
          name: cleanName,
          hand: [],
          bet: 0,
          chips,
          status: 'waiting',
        };
        db.addPlayerToRoom(upperCode, playerId, cleanName, chips);
      }

      socket.join(upperCode);

      // If game was in progress and everyone left etc, reset appropriately
      const numPlayers = Object.keys(room.players).length;
      if (room.game.phase !== 'waiting' && numPlayers === 1) {
        room.game = createEmptyGame();
      }

      room.game.players = Object.values(room.players);

      callback({ ok: true });
      broadcastRoom(upperCode);
    } catch (e) {
      console.error('join error', e);
      callback({ ok: false, error: 'Ошибка входа в комнату' });
    }
  });

  socket.on('leave_room', () => {
    try {
      for (const [code, room] of rooms.entries()) {
        if (room.players[socket.id]) {
          const wasHost = room.hostId === socket.id;
          delete room.players[socket.id];
          db.removePlayerFromRoom(code, socket.id);

          room.game.players = Object.values(room.players);

          if (Object.keys(room.players).length === 0) {
            rooms.delete(code);
          } else {
            if (wasHost) {
              // transfer host to first remaining
              room.hostId = Object.keys(room.players)[0];
            }
            broadcastRoom(code);
          }
          socket.leave(code);
          break;
        }
      }
    } catch (e) {
      console.error(e);
    }
  });

  // Start game (host only)
  socket.on('start_game', () => {
    const room = findRoomBySocket(socket.id);
    if (!room) return;

    const num = Object.keys(room.players).length;
    if (num < 1) return;

    // Reset everything for new round
    resetForNewRound(room);

    // Give initial bets of 0, waiting for players to place
    room.game.phase = 'betting';
    room.game.message = 'Все игроки должны сделать ставку';

    db.saveGameState(room.code, room.game, 'playing');

    io.to(room.code).emit('game_started');
    broadcastRoom(room.code);
  });

  // Place bet
  socket.on('place_bet', (betAmount) => {
    const room = findRoomBySocket(socket.id);
    if (!room || room.game.phase !== 'betting') return;

    const player = room.players[socket.id];
    if (!player) return;

    const amount = Math.max(10, Math.min(500, Math.floor(betAmount)));
    if (amount > player.chips) return;

    player.bet = amount;
    player.status = 'playing';

    // Check if all have bet
    const allBet = Object.values(room.players).every(p => p.bet > 0);
    if (allBet && Object.keys(room.players).length > 0) {
      // Deal cards!
      startDealing(room);
    }

    db.saveGameState(room.code, room.game);
    broadcastRoom(room.code);
  });

  function startDealing(room) {
    const numPlayers = Object.keys(room.players).length;
    const playerIds = Object.keys(room.players);

    // Fresh deck for round
    let deck = shuffle(createDeck(1));

    const { deck: remaining, playerHands, dealerHand } = dealInitial(deck, numPlayers);
    deck = remaining;

    // Store deck in room for subsequent hits/doubles
    room._deck = deck;

    // Assign hands + determine initial status
    playerIds.forEach((pid, idx) => {
      const p = room.players[pid];
      p.hand = playerHands[idx];
      const val = getHandValue(p.hand);

      if (isBlackjack(p.hand)) {
        p.status = 'blackjack';
      } else if (isBust(p.hand)) {
        p.status = 'bust';
      } else {
        p.status = 'playing';
      }
    });

    room.game.dealer = { hand: dealerHand, revealed: false };
    room.game.phase = 'playing';
    room.game.message = 'Ваш ход — берите карту или остановитесь';

    checkIfAllDone(room, room._deck);
    db.saveGameState(room.code, room.game);
  }

  function checkIfAllDone(room, deck = null) {
    const stillPlaying = Object.values(room.players).some(p => p.status === 'playing');
    if (!stillPlaying) {
      finishRound(room, deck);
    }
  }

  function finishRound(room, currentDeck = null) {
    let deck = currentDeck;

    // Reveal dealer + play
    const dealerResult = playDealer(deck || shuffle(createDeck(1)), room.game.dealer.hand);
    room.game.dealer.hand = dealerResult.hand;
    room.game.dealer.revealed = true;

    // Compute outcomes & payouts
    const outcomes = {};
    for (const [pid, p] of Object.entries(room.players)) {
      const outcome = getOutcome(p.hand, room.game.dealer.hand);
      outcomes[pid] = outcome;

      if (outcome.payout > 0) {
        const winAmount = Math.floor(p.bet * (outcome.payout - 1)); // profit
        p.chips += winAmount + p.bet; // return bet + profit
      } else if (outcome.result !== 'push') {
        // lost bet already removed
      } else {
        // push: return bet
        p.chips += p.bet;
      }

      // Update db chips
      db.updatePlayerChips(room.code, pid, p.chips);
    }

    room.game.phase = 'results';
    room.game.message = 'Раунд завершён';

    db.saveGameState(room.code, room.game, 'playing');

    // Broadcast with results
    const clientResults = {};
    Object.keys(outcomes).forEach(pid => {
      clientResults[pid] = {
        ...outcomes[pid],
        handValue: getHandValue(room.players[pid].hand),
        dealerValue: getHandValue(room.game.dealer.hand),
      };
    });

    delete room._deck;
    io.to(room.code).emit('round_ended', { results: clientResults });
    broadcastRoom(room.code);
  }

  // Player actions: hit / stand / double
  socket.on('player_action', (action) => {
    const room = findRoomBySocket(socket.id);
    if (!room || room.game.phase !== 'playing') return;

    const player = room.players[socket.id];
    if (!player || player.status !== 'playing') return;

    if (!room._deck) room._deck = shuffle(createDeck(1));

    if (action === 'hit') {
      const dealRes = dealCard(room._deck);
      player.hand.push(dealRes.card);

      const val = getHandValue(player.hand);
      if (isBust(player.hand)) {
        player.status = 'bust';
      } else if (val === 21) {
        player.status = 'stand';
      }
    } else if (action === 'stand') {
      player.status = 'stand';
    } else if (action === 'double') {
      if (!canDouble(player.hand, player.chips, player.bet)) return;

      // Double bet
      const addBet = player.bet;
      player.bet += addBet;
      player.chips -= addBet;

      const dealRes = dealCard(room._deck);
      player.hand.push(dealRes.card);

      if (isBust(player.hand)) {
        player.status = 'bust';
      } else {
        player.status = 'stand';
      }
    }

    // Remove temp deck ref if everyone done
    checkIfAllDone(room, room._deck);
    if (room.game.phase === 'results') {
      delete room._deck;
    }

    db.saveGameState(room.code, room.game);
    broadcastRoom(room.code);
  });

  socket.on('next_round', () => {
    const room = findRoomBySocket(socket.id);
    if (!room) return;

    resetForNewRound(room);
    db.saveGameState(room.code, room.game, 'playing');

    broadcastRoom(room.code);
  });

  socket.on('disconnect', () => {
    // Same as leave
    for (const [code, room] of rooms.entries()) {
      if (room.players[socket.id]) {
        const wasHost = room.hostId === socket.id;
        delete room.players[socket.id];
        db.removePlayerFromRoom(code, socket.id);

        room.game.players = Object.values(room.players);

        if (Object.keys(room.players).length === 0) {
          rooms.delete(code);
        } else {
          if (wasHost) room.hostId = Object.keys(room.players)[0];
          broadcastRoom(code);
        }
        break;
      }
    }
    console.log('🔌 Client disconnected:', socket.id);
  });

  function findRoomBySocket(socketId) {
    for (const r of rooms.values()) {
      if (r.players[socketId]) return r;
    }
    return null;
  }
});

// ================== REST + STATIC ==================
app.use(cors());
app.use(express.json());

// Health
app.get('/api/health', (req, res) => {
  res.json({ ok: true, time: Date.now() });
});

// Active rooms (for debug / future lobby)
app.get('/api/rooms', (req, res) => {
  const list = Array.from(rooms.values()).map(r => ({
    code: r.code,
    playerCount: Object.keys(r.players).length,
    phase: r.game.phase,
  }));
  res.json(list);
});

// Serve built frontend in production
const distPath = path.join(__dirname, '..', 'dist');
if (fs.existsSync(distPath)) {
  app.use(express.static(distPath));
  app.get(/.*/, (req, res) => {
    res.sendFile(path.join(distPath, 'index.html'));
  });
}

server.listen(PORT, '0.0.0.0', () => {
  console.log(`🎰 Ochko server running on http://0.0.0.0:${PORT}`);
  console.log(`   → Access over network: http://YOUR_VPS_IP:${PORT}`);
  console.log('SQLite DB at ./data/ochko.db');
});
