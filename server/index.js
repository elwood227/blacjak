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

function getClientRoom(code, myPlayerId) {
  const room = rooms.get(code);
  if (!room) return null;

  const phase = room.game.phase;
  const handsVisible = phase === 'results';

  const players = Object.values(room.players).map(p => {
    const isMe = p.playerId === myPlayerId;
    return {
      id: p.playerId,           // stable id
      name: p.name,
      hand: (isMe || handsVisible) ? p.hand : [],
      cardsCount: p.hand.length,
      bet: p.bet,
      chips: p.chips,
      status: p.status,
    };
  });

  const sanitizedGame = {
    ...room.game,
    players: players,
    dealer: {
      hand: room.game.dealer.hand,
      revealed: room.game.dealer.revealed,
    }
  };

  return {
    code,
    players,
    game: sanitizedGame,
    isHost: room.hostId === myPlayerId,
    myId: myPlayerId,
  };
}

function broadcastRoom(code) {
  const room = rooms.get(code);
  if (!room) return;

  // Send personalized view to each active socket using stable playerId
  for (const p of Object.values(room.players)) {
    if (p.socketId) {
      const clientRoom = getClientRoom(code, p.playerId);
      if (clientRoom) {
        io.to(p.socketId).emit('room_updated', { room: clientRoom });
      }
    }
  }
}

// Find player by current socket id
function getPlayerBySocket(socketId) {
  for (const [code, room] of rooms.entries()) {
    for (const [playerId, player] of Object.entries(room.players)) {
      if (player.socketId === socketId) {
        return { code, room, playerId, player };
      }
    }
  }
  return null;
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
  socket.on('create_room', ({ name, playerId }, callback) => {
    try {
      if (!name || name.trim().length < 1) {
        return callback({ error: 'Введите имя' });
      }
      if (!playerId) {
        return callback({ error: 'Ошибка идентификации' });
      }
      const cleanName = name.trim().slice(0, 16);

      const code = generateCode();

      // Create in DB
      db.createRoom(code, playerId);
      db.addPlayerToRoom(code, playerId, cleanName, 1000);

      // Create in memory - keyed by stable playerId
      const initialPlayer = {
        playerId,
        socketId: socket.id,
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
      callback({ code, playerId });
      broadcastRoom(code);
    } catch (e) {
      console.error('create_room error', e);
      callback({ error: 'Не удалось создать комнату' });
    }
  });

  // Join room (supports rejoin with stable playerId)
  socket.on('join_room', ({ code, name, playerId }, callback) => {
    try {
      const upperCode = (code || '').toUpperCase().trim();
      if (!upperCode || upperCode.length !== 6) {
        return callback({ ok: false, error: 'Неверный код комнаты' });
      }
      if (!name || name.trim().length < 1) {
        return callback({ ok: false, error: 'Введите имя' });
      }
      if (!playerId) {
        return callback({ ok: false, error: 'Ошибка идентификации игрока' });
      }

      const cleanName = name.trim().slice(0, 16);
      let room = rooms.get(upperCode);

      // Try load from DB if not in memory
      if (!room) {
        const dbRoom = db.getRoom(upperCode);
        if (!dbRoom) {
          return callback({ ok: false, error: 'Комната не найдена или истекла' });
        }
        room = {
          code: upperCode,
          players: {},
          game: dbRoom.game_state || createEmptyGame(),
          createdAt: dbRoom.created_at,
          hostId: dbRoom.host_id,
        };
        rooms.set(upperCode, room);
      }

      // Strict check: if this playerId already exists in room, re-attach (refresh case)
      let existingPlayer = room.players[playerId];

      if (existingPlayer) {
        // Re-attach to existing seat - IMPORTANT for refresh
        existingPlayer.socketId = socket.id;
        existingPlayer.name = cleanName; // allow name update
      } else {
        // New player
        if (Object.keys(room.players).length >= 5) {
          return callback({ ok: false, error: 'Комната заполнена (макс 5 игроков)' });
        }

        const chips = 1000;
        room.players[playerId] = {
          playerId,
          socketId: socket.id,
          name: cleanName,
          hand: [],
          bet: 0,
          chips,
          status: 'waiting',
        };
        db.addPlayerToRoom(upperCode, playerId, cleanName, chips);
      }

      socket.join(upperCode);

      // Auto reset only if the room was abandoned
      const activePlayers = Object.keys(room.players).length;
      if (room.game.phase !== 'waiting' && activePlayers === 1) {
        room.game = createEmptyGame();
      }

      room.game.players = Object.values(room.players);

      callback({ ok: true, playerId });
      broadcastRoom(upperCode);
    } catch (e) {
      console.error('join error', e);
      callback({ ok: false, error: 'Ошибка входа в комнату' });
    }
  });

  socket.on('leave_room', () => {
    try {
      const found = getPlayerBySocket(socket.id);
      if (!found) return;

      const { code, room, playerId } = found;
      const wasHost = room.hostId === playerId;

      // On explicit leave — remove the player
      delete room.players[playerId];
      db.removePlayerFromRoom(code, playerId);

      room.game.players = Object.values(room.players);

      if (Object.keys(room.players).length === 0) {
        rooms.delete(code);
      } else {
        if (wasHost) {
          room.hostId = Object.keys(room.players)[0];
        }
        broadcastRoom(code);
      }
      socket.leave(code);
    } catch (e) {
      console.error(e);
    }
  });

  // Start game (host only)
  socket.on('start_game', () => {
    const found = getPlayerBySocket(socket.id);
    if (!found) return;

    const { room } = found;
    const num = Object.keys(room.players).length;
    if (num < 1) return;

    resetForNewRound(room);

    room.game.phase = 'betting';
    room.game.message = 'Все игроки должны сделать ставку';

    db.saveGameState(room.code, room.game, 'playing');

    io.to(room.code).emit('game_started');
    broadcastRoom(room.code);
  });

  // Place bet
  socket.on('place_bet', (betAmount) => {
    const found = getPlayerBySocket(socket.id);
    if (!found || found.room.game.phase !== 'betting') return;

    const { room, player } = found;

    const amount = Math.max(10, Math.min(500, Math.floor(betAmount)));
    if (amount > player.chips) return;

    player.bet = amount;
    player.status = 'playing';

    const allBet = Object.values(room.players).every(p => p.bet > 0);
    if (allBet && Object.keys(room.players).length > 0) {
      startDealing(room);
    }

    db.saveGameState(room.code, room.game);
    broadcastRoom(room.code);
  });

  function startDealing(room) {
    const playerEntries = Object.entries(room.players);
    const numPlayers = playerEntries.length;

    let deck = shuffle(createDeck(1));
    const { deck: remaining, playerHands, dealerHand } = dealInitial(deck, numPlayers);
    deck = remaining;

    room._deck = deck;

    playerEntries.forEach(([playerId, p], idx) => {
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
    for (const [playerId, p] of Object.entries(room.players)) {
      const outcome = getOutcome(p.hand, room.game.dealer.hand);
      outcomes[playerId] = outcome;

      if (outcome.payout > 0) {
        const winAmount = Math.floor(p.bet * (outcome.payout - 1));
        p.chips += winAmount + p.bet;
      } else if (outcome.result !== 'push') {
        // lost
      } else {
        p.chips += p.bet;
      }

      db.updatePlayerChips(room.code, playerId, p.chips);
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
    const found = getPlayerBySocket(socket.id);
    if (!found || found.room.game.phase !== 'playing') return;

    const { room, player } = found;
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

    checkIfAllDone(room, room._deck);
    if (room.game.phase === 'results') {
      delete room._deck;
    }

    db.saveGameState(room.code, room.game);
    broadcastRoom(room.code);
  });

  socket.on('next_round', () => {
    const found = getPlayerBySocket(socket.id);
    if (!found) return;

    const { room } = found;
    resetForNewRound(room);
    db.saveGameState(room.code, room.game, 'playing');

    broadcastRoom(room.code);
  });

  socket.on('disconnect', () => {
    const found = getPlayerBySocket(socket.id);
    if (found) {
      // IMPORTANT: Do NOT delete the player on disconnect.
      // This allows refresh/reconnect to keep the same seat, hand, chips etc.
      found.player.socketId = null;
      // We do not call db.remove here — player stays in room
      broadcastRoom(found.code);
    }
    console.log('🔌 Client disconnected (kept in game):', socket.id);
  });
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
