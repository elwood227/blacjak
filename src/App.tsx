import { useState, useEffect, useCallback } from 'react';
import { io, Socket } from 'socket.io-client';
import { motion, AnimatePresence } from 'framer-motion';
import { Users, Copy, LogOut, Play, RefreshCw, Crown, Coins } from 'lucide-react';
import { toast } from 'sonner';
import confetti from 'canvas-confetti';

import { PlayingCard } from './components/PlayingCard';
import { Hand } from './components/Hand';
import type { ClientRoom, Player, Card, GamePhase } from './lib/types';

// Socket connection target:
// - In production (npm start): same origin (backend serves frontend on same port)
// - In dev: '' = connect to the Vite dev server (which proxies /socket.io → backend via vite.config)
//   This works even when accessing over network (http://vps-ip:5173) because the page origin is the VPS.
const SOCKET_URL = import.meta.env.DEV 
  ? (import.meta.env.VITE_SOCKET_URL || '') 
  : (window.location.origin);

const PLAYER_ID_KEY = 'ochko_playerId';
const LAST_ROOM_KEY = 'ochko_lastRoom';
const LAST_NAME_KEY = 'ochko_lastName';

function getOrCreatePlayerId(): string {
  let id = localStorage.getItem(PLAYER_ID_KEY);
  if (!id) {
    id = (typeof crypto !== 'undefined' && crypto.randomUUID)
      ? crypto.randomUUID()
      : 'pid_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
    localStorage.setItem(PLAYER_ID_KEY, id);
  }
  return id;
}

function saveName(n: string) {
  if (n) localStorage.setItem(LAST_NAME_KEY, n);
}

interface BetButton { label: string; value: number }

const BET_AMOUNTS: BetButton[] = [
  { label: '10', value: 10 },
  { label: '25', value: 25 },
  { label: '50', value: 50 },
  { label: '100', value: 100 },
  { label: '250', value: 250 },
];

function getHandValue(cards: Card[]): number {
  if (!cards.length) return 0;
  let sum = 0, aces = 0;
  for (const c of cards) {
    const v = c.rank === 'A' ? 11 : ['J','Q','K'].includes(c.rank) ? 10 : parseInt(c.rank);
    sum += v;
    if (c.rank === 'A') aces++;
  }
  while (sum > 21 && aces) { sum -= 10; aces--; }
  return sum;
}

let socket: Socket | null = null;

function getSocket(): Socket {
  if (!socket) {
    socket = io(SOCKET_URL, { transports: ['websocket', 'polling'] });
  }
  return socket;
}

export default function App() {
  const [name, setName] = useState('');
  const [roomCode, setRoomCode] = useState('');
  const [joinCode, setJoinCode] = useState('');
  const [room, setRoom] = useState<ClientRoom | null>(null);
  const [isConnecting, setIsConnecting] = useState(false);
  const [, setBetInput] = useState(50);

  const myPlayer: Player | undefined = room?.players.find(p => p.id === room.myId);
  const isHost = room?.isHost ?? false;
  const phase: GamePhase = room?.game.phase ?? 'waiting';

  // Prefill name from current player if we don't have one
  useEffect(() => {
    if (room && myPlayer && !name) {
      setName(myPlayer.name);
    }
  }, [room, myPlayer]);

  // Connect & listeners + auto-rejoin on refresh / reconnect
  useEffect(() => {
    const s = getSocket();

    const tryAutoRejoin = () => {
      const savedRoom = localStorage.getItem(LAST_ROOM_KEY);
      const savedPid = localStorage.getItem(PLAYER_ID_KEY);
      const savedName = localStorage.getItem(LAST_NAME_KEY) || name.trim() || 'Игрок';

      if (savedRoom && savedPid && !room) {
        s.emit('join_room', { code: savedRoom, name: savedName, playerId: savedPid }, (res: any) => {
          if (res?.ok) {
            setRoomCode(savedRoom);
            setName(savedName);
          } else {
            localStorage.removeItem(LAST_ROOM_KEY);
          }
        });
      }
    };

    s.on('room_updated', ({ room: newRoom }: { room: ClientRoom }) => {
      setRoom(newRoom);
      // If we have a room, make sure storage is updated
      if (newRoom?.code) {
        localStorage.setItem(LAST_ROOM_KEY, newRoom.code);
      }
    });

    s.on('error', (msg: string) => {
      toast.error(msg);
    });

    s.on('game_started', () => {
      toast.success('Игра началась!');
    });

    s.on('round_ended', ({ results }: any) => {
      if (room) {
        const myResult = results?.[room.myId];
        if (myResult?.result === 'win' || myResult?.result === 'blackjack') {
          confetti({ particleCount: 180, spread: 70, origin: { y: 0.6 } });
          setTimeout(() => confetti({ particleCount: 90, angle: 60, spread: 55, origin: { x: 0.1 } }), 180);
        }
      }
    });

    // Try auto rejoin when socket connects (including reconnects)
    s.on('connect', () => {
      // Small delay to allow state
      setTimeout(tryAutoRejoin, 150);
    });

    // Initial attempt (in case already connected)
    if (s.connected) {
      setTimeout(tryAutoRejoin, 300);
    }

    return () => {
      s.off('room_updated');
      s.off('error');
      s.off('game_started');
      s.off('round_ended');
      s.off('connect');
    };
  }, [room?.myId, name]);

  const createRoom = useCallback(() => {
    const cleanName = name.trim();
    if (!cleanName) {
      toast.error('Введите ваше имя');
      return;
    }
    setIsConnecting(true);

    const pid = getOrCreatePlayerId();
    const s = getSocket();

    s.emit('create_room', { name: cleanName, playerId: pid }, (res: any) => {
      setIsConnecting(false);
      if (res?.error) {
        toast.error(res.error);
        return;
      }
      if (res?.code) {
        const finalPid = res.playerId || pid;
        localStorage.setItem(PLAYER_ID_KEY, finalPid);
        localStorage.setItem(LAST_ROOM_KEY, res.code);
        saveName(cleanName);
        setRoomCode(res.code);
        toast.success(`Комната создана: ${res.code}`);
      }
    });
  }, [name]);

  const joinRoom = useCallback((codeOverride?: string, nameOverride?: string) => {
    const code = (codeOverride || joinCode || '').toUpperCase().trim();
    const cleanName = (nameOverride || name).trim();
    if (!code || code.length !== 6) {
      toast.error('Код комнаты должен быть 6 символов');
      return;
    }
    if (!cleanName) {
      toast.error('Введите ваше имя');
      return;
    }
    setIsConnecting(true);

    const pid = getOrCreatePlayerId();
    const s = getSocket();

    s.emit('join_room', { code, name: cleanName, playerId: pid }, (res: any) => {
      setIsConnecting(false);
      if (!res?.ok) {
        toast.error(res?.error || 'Не удалось войти');
        // Clear bad storage
        localStorage.removeItem(LAST_ROOM_KEY);
        return;
      }

      const finalPid = res.playerId || pid;
      localStorage.setItem(PLAYER_ID_KEY, finalPid);
      localStorage.setItem(LAST_ROOM_KEY, code);
      saveName(cleanName);
      setRoomCode(code);
      toast.success('Вы вошли в комнату');
    });
  }, [joinCode, name]);

  const leaveRoom = () => {
    const s = getSocket();
    s.emit('leave_room');
    localStorage.removeItem(LAST_ROOM_KEY);
    setRoom(null);
    setRoomCode('');
    setJoinCode('');
  };

  const copyCode = () => {
    if (!roomCode) return;
    navigator.clipboard.writeText(roomCode);
    toast.success('Код скопирован — отправьте другу');
  };

  const startGame = () => {
    if (!isHost) return;
    const s = getSocket();
    s.emit('start_game');
  };

  const placeBet = (amount: number) => {
    if (!myPlayer || phase !== 'betting') return;
    if (amount > myPlayer.chips) {
      toast.error('Недостаточно фишек');
      return;
    }
    const s = getSocket();
    s.emit('place_bet', amount);
    setBetInput(amount);
  };

  const playerAction = (action: 'hit' | 'stand' | 'double') => {
    const s = getSocket();
    s.emit('player_action', action);
  };

  const nextRound = () => {
    const s = getSocket();
    s.emit('next_round');
  };

  // Compute values
  const dealerValue = room ? getHandValue(room.game.dealer.hand) : 0;

  const canAct = phase === 'playing' && myPlayer?.status === 'playing';

  const showResults = phase === 'results';

  // Results per player
  const getResultLabel = (p: Player) => {
    if (!showResults || !room) return null;
    const isMe = p.id === room.myId;
    const dVal = getHandValue(room.game.dealer.hand);
    const pVal = getHandValue(p.hand);

    if (p.status === 'bust') return { text: 'Перебор', cls: 'result-lose' };

    let won = false;
    if (dVal > 21) won = true;
    else if (pVal > dVal) won = true;
    else if (pVal < dVal) won = false;
    else return { text: 'Ничья', cls: 'result-push' };

    if (won) {
      return { text: isMe ? 'Вы выиграли' : 'Выиграл', cls: 'result-win' };
    } else {
      return { text: isMe ? 'Проиграли' : 'Проиграл', cls: 'result-lose' };
    }
  };

  return (
    <div className="min-h-screen bg-[#0a0f1a] text-[#e2e8f0] overflow-hidden">
      {/* Top nav */}
      <div className="border-b border-white/10 bg-black/30">
        <div className="max-w-6xl mx-auto px-6 h-16 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded bg-[var(--gold)] text-[#0a0f1a] flex items-center justify-center font-bold text-xl tracking-[-1.5px]">21</div>
            <div>
              <div className="font-semibold text-xl tracking-tight">ОЧКО</div>
              <div className="text-[10px] text-[var(--text-muted)] -mt-1">БЛЭКДЖЕК 21</div>
            </div>
          </div>

          {room && (
            <div className="flex items-center gap-3 text-sm">
              <div className="flex items-center gap-2 px-4 py-1.5 bg-black/40 rounded-full border border-white/10">
                <Users className="w-4 h-4" />
                <span>{room.players.length} игроков</span>
              </div>
              <button onClick={copyCode} className="flex items-center gap-2 px-4 py-1.5 bg-[var(--bg-elev)] hover:bg-white/5 rounded-full border border-white/10 active:scale-[0.985] transition">
                <span className="font-mono tracking-[4px] text-[var(--gold)]">{room.code}</span>
                <Copy className="w-3.5 h-3.5" />
              </button>
              <button onClick={leaveRoom} className="flex items-center gap-1.5 px-3 py-1.5 text-red-400 hover:bg-red-950/40 rounded-full text-xs border border-red-900/50">
                <LogOut className="w-3.5 h-3.5" /> Выйти
              </button>
            </div>
          )}
        </div>
      </div>

      {/* MAIN CONTENT */}
      <div className="max-w-6xl mx-auto px-4 pb-12 pt-8">
        {!room ? (
          /* ============ LOBBY / HOME ============ */
          <div className="flex flex-col items-center pt-10">
            <div className="mb-6 flex justify-center gap-2">
              {[0,1,2,3].map(i => (
                <PlayingCard key={i} isBack delay={i * 0.6} />
              ))}
            </div>

            <h1 className="text-7xl font-semibold tracking-[-3.6px] mb-2 text-center">ОЧКО</h1>
            <p className="text-2xl text-[var(--gold)] tracking-tight mb-3">Блэкджек онлайн</p>
            <p className="text-lg text-[var(--text-muted)] max-w-md text-center mb-10">
              Создайте комнату, пригласите друзей по коду и играйте в классический 21.<br />Карты как в казино.
            </p>

            <div className="grid md:grid-cols-2 gap-6 w-full max-w-[780px]">
              {/* Create */}
              <div className="bg-[#121a2a] border border-white/10 rounded-3xl p-8">
                <div className="flex items-center gap-3 mb-6">
                  <Crown className="text-[var(--gold)]" />
                  <div className="uppercase tracking-[2px] text-xs text-[var(--gold)]">ХОЗЯИН СТОЛА</div>
                </div>
                <div className="space-y-4">
                  <input
                    className="input w-full"
                    placeholder="Ваше имя"
                    value={name}
                    onChange={(e) => { setName(e.target.value); saveName(e.target.value); }}
                    onKeyDown={(e) => e.key === 'Enter' && createRoom()}
                    maxLength={16}
                  />
                  <button
                    onClick={createRoom}
                    disabled={isConnecting || !name.trim()}
                    className="btn btn-primary w-full text-lg py-4 disabled:opacity-60"
                  >
                    {isConnecting ? 'Создаём...' : 'Создать комнату'}
                  </button>
                </div>
                <p className="mt-4 text-xs text-[var(--text-muted)]">После создания вы получите код. Отправьте друзьям.</p>
              </div>

              {/* Join */}
              <div className="bg-[#121a2a] border border-white/10 rounded-3xl p-8">
                <div className="flex items-center gap-3 mb-6">
                  <Users />
                  <div className="uppercase tracking-[2px] text-xs text-[var(--text-muted)]">ПРИСОЕДИНИТЬСЯ</div>
                </div>
                <div className="space-y-4">
                  <input
                    className="input w-full font-mono tracking-[6px] text-center text-xl"
                    placeholder="ABC123"
                    value={joinCode}
                    onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                    maxLength={6}
                    onKeyDown={(e) => e.key === 'Enter' && joinRoom()}
                  />
                  <input
                    className="input w-full"
                    placeholder="Ваше имя"
                    value={name}
                    onChange={(e) => { setName(e.target.value); saveName(e.target.value); }}
                    onKeyDown={(e) => e.key === 'Enter' && joinRoom()}
                    maxLength={16}
                  />
                  <button
                    onClick={() => joinRoom()}
                    disabled={isConnecting || !name.trim() || joinCode.length !== 6}
                    className="btn btn-secondary w-full text-lg py-4 disabled:opacity-60"
                  >
                    {isConnecting ? 'Входим...' : 'Войти в комнату'}
                  </button>
                </div>
              </div>
            </div>

            <div className="mt-16 text-center text-xs text-[var(--text-muted)] max-w-xs">
              Правила простые: наберите 21 или ближе к нему, чем дилер. Туз = 1 или 11. Карты рисуются как в настоящем казино.
            </div>
          </div>
        ) : (
          /* ============ GAME ROOM ============ */
          <div>
            {/* Header */}
            <div className="flex items-center justify-between mb-5">
              <div>
                <div className="text-xs tracking-[2px] text-[var(--gold)]">КОМНАТА</div>
                <div onClick={copyCode} className="code-display cursor-pointer active:opacity-70 inline-block">{room.code}</div>
              </div>
              <div className="text-right text-sm">
                <div className="text-[var(--text-muted)]">Раунд {room.game.round || 1}</div>
                <div className="text-[var(--gold)] font-medium">{phase === 'waiting' ? 'Ожидание' : phase === 'betting' ? 'Ставки' : phase === 'playing' ? 'Играем' : phase === 'dealer_turn' ? 'Дилер играет' : 'Итоги'}</div>
              </div>
            </div>

            {/* TABLE */}
            <div className="table p-8 md:p-10 mb-6 min-h-[460px] flex flex-col">
              {/* DEALER */}
              <div className="flex justify-center mb-8">
                <Hand
                  cards={room.game.dealer.hand}
                  hideFirst={!room.game.dealer.revealed && phase !== 'results'}
                  label="ДИЛЕР"
                  value={room.game.dealer.revealed || phase === 'results' ? dealerValue : undefined}
                />
              </div>

              {/* Players hands */}
              <div className="flex-1 flex flex-wrap justify-center gap-x-10 gap-y-8 pt-4">
                <AnimatePresence>
                  {room.players.map((p) => {
                    const isMe = p.id === room.myId;
                    const isHandVisible = isMe || phase === 'results';
                    const val = isHandVisible ? getHandValue(p.hand) : 0;
                    const result = getResultLabel(p);
                    const canThisPlayerAct = isMe && canAct;
                    const displayCount = p.cardsCount ?? p.hand.length;

                    return (
                      <motion.div
                        key={p.id}
                        layout
                        className={`flex flex-col items-center gap-2 min-w-[220px] ${isMe ? 'order-first md:order-none' : ''}`}
                      >
                        <div className="flex items-center gap-2">
                          <div className={`px-3 py-1 rounded-full text-sm font-medium flex items-center gap-1.5 ${isMe ? 'bg-[var(--gold)] text-[#0a0f1a]' : 'bg-white/10'}`}>
                            {isMe && <span className="font-semibold">ВЫ</span>}
                            {p.name}
                            {room.hostId === p.id && <Crown className="w-3.5 h-3.5" />}
                          </div>

                          <div className="flex items-center gap-1 text-xs bg-black/30 px-2.5 rounded-full py-px tabular-nums">
                            <Coins className="w-3 h-3" /> {p.chips}
                          </div>
                        </div>

                        {/* Hands - private for other players until results */}
                        {isHandVisible ? (
                          <Hand 
                            cards={p.hand} 
                            label={p.bet > 0 ? `СТАВКА ${p.bet}` : undefined} 
                            value={val > 0 ? val : undefined} 
                          />
                        ) : (
                          <div className="flex gap-2 min-h-[120px] items-center justify-center">
                            {displayCount > 0 ? (
                              Array.from({ length: displayCount }).map((_, i) => (
                                <PlayingCard key={i} isBack delay={i} />
                              ))
                            ) : (
                              <div className="w-[78px] h-[110px] rounded-xl border border-white/10 bg-white/5" />
                            )}
                          </div>
                        )}

                        {/* Status badges */}
                        <div className="h-5 text-xs">
                          {p.status === 'blackjack' && <span className="text-emerald-400 font-medium">БЛЭКДЖЕК!</span>}
                          {p.status === 'bust' && <span className="text-red-400">ПЕРЕБОР</span>}
                          {p.status === 'stand' && <span className="text-blue-400">СТОП</span>}
                          {result && <span className={`font-medium ${result.cls}`}>{result.text}</span>}
                        </div>

                        {/* MY ACTIONS */}
                        {isMe && phase === 'betting' && (
                          <div className="flex flex-wrap gap-2 mt-1 justify-center">
                            {BET_AMOUNTS.map(b => (
                              <button key={b.value} onClick={() => placeBet(b.value)} disabled={b.value > p.chips}
                                className="btn btn-action px-4 py-1 text-sm disabled:opacity-50">
                                {b.label}
                              </button>
                            ))}
                            <button onClick={() => placeBet(Math.min(500, p.chips))} className="btn btn-action px-4 py-1 text-sm">ALL-IN</button>
                          </div>
                        )}

                        {canThisPlayerAct && (
                          <div className="flex gap-3 mt-1">
                            <button onClick={() => playerAction('hit')} className="btn btn-hit px-7 py-2">ВЗЯТЬ</button>
                            <button onClick={() => playerAction('stand')} className="btn btn-stand px-7 py-2">СТОП</button>
                            {p.hand.length === 2 && p.chips >= p.bet && (
                              <button onClick={() => playerAction('double')} className="btn btn-action px-5 py-2">ДАБЛ</button>
                            )}
                          </div>
                        )}
                      </motion.div>
                    );
                  })}
                </AnimatePresence>
              </div>

              {/* Table message */}
              <div className="text-center mt-auto pt-6 text-sm text-[var(--text-muted)] min-h-[22px]">
                {room.game.message || (phase === 'betting' ? 'Сделайте вашу ставку' : '')}
              </div>
            </div>

            {/* CONTROLS BAR */}
            <div className="flex flex-wrap gap-3 items-center justify-center">
              {/* Betting / Start controls */}
              {phase === 'waiting' && (
                <button onClick={startGame} disabled={!isHost || room.players.length < 1} className="btn btn-primary px-10 text-base">
                  <Play className="w-4 h-4" /> НАЧАТЬ ИГРУ
                </button>
              )}

              {phase === 'betting' && myPlayer && (
                <>
                  <div className="text-sm text-[var(--text-muted)] mr-2">Выберите ставку или используйте кнопки под вашими картами</div>
                  <button onClick={() => placeBet(Math.min(100, myPlayer.chips))} className="btn btn-secondary">Поставить 100</button>
                </>
              )}

              {phase === 'results' && (
                <button onClick={nextRound} className="btn btn-primary px-8 flex items-center gap-2">
                  <RefreshCw className="w-4 h-4" /> СЛЕДУЮЩИЙ РАУНД
                </button>
              )}

              {phase === 'playing' && !canAct && myPlayer?.status === 'stand' && (
                <div className="text-xs px-4 py-2 rounded bg-white/5 border border-white/10">Вы остановились. Ждём остальных...</div>
              )}
            </div>

            {/* Players sidebar list */}
            <div className="mt-8 grid grid-cols-1 md:grid-cols-3 gap-3 text-sm">
              {room.players.map(p => (
                <div key={p.id} className="flex justify-between items-center bg-[#121a2a] border border-white/10 px-4 py-3 rounded-2xl">
                  <div className="flex items-center gap-2">
                    {p.id === room.hostId && <Crown className="text-[var(--gold)] w-4 h-4" />}
                    <span className={p.id === room.myId ? 'text-[var(--gold)]' : ''}>{p.name}</span>
                  </div>
                  <div className="tabular-nums text-right">
                    <span className="text-[var(--text-muted)]">{p.chips}</span> <span className="text-xs">ф</span>
                    {p.bet > 0 && <span className="ml-3 text-[var(--gold)]">+{p.bet}</span>}
                  </div>
                </div>
              ))}
            </div>

            {/* Rules hint */}
            <div className="text-center text-[10px] text-[var(--text-muted)]/60 mt-8">
              Дилер останавливается на 17. Блэкджек платит 3:2. Удачи за столом.
            </div>
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="text-center py-6 text-[10px] text-[var(--text-muted)]/50 border-t border-white/5">
        Очко • Настоящие карты • Реал-тайм мультиплеер • SQLite
      </div>
    </div>
  );
}
