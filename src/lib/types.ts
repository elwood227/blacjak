// Shared types for Ochko (Blackjack 21)

export type Suit = 'hearts' | 'diamonds' | 'clubs' | 'spades';
export type Rank = 'A' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '10' | 'J' | 'Q' | 'K';

export interface Card {
  suit: Suit;
  rank: Rank;
}

export interface Player {
  id: string;           // socket.id
  name: string;
  hand: Card[];
  bet: number;
  chips: number;
  status: 'waiting' | 'playing' | 'stand' | 'bust' | 'blackjack';
}

export interface Dealer {
  hand: Card[];
  revealed: boolean;
}

export type GamePhase = 'waiting' | 'betting' | 'playing' | 'dealer_turn' | 'results';

export interface GameState {
  phase: GamePhase;
  players: Player[];
  dealer: Dealer;
  round: number;
  message?: string;
}

export interface Room {
  code: string;
  players: Record<string, Omit<Player, 'hand'> & { hand: Card[] }>; // stored by id
  game: GameState;
  createdAt: number;
  hostId?: string;
}

export type ClientRoom = {
  code: string;
  players: Player[];
  game: GameState;
  isHost: boolean;
  myId: string;
  hostId?: string;
};

// Socket events
export interface ServerToClientEvents {
  room_updated: (data: { room: ClientRoom }) => void;
  error: (msg: string) => void;
  game_started: () => void;
  round_ended: (results: any) => void;
}

export interface ClientToServerEvents {
  create_room: (data: { name: string }, cb: (res: { code: string } | { error: string }) => void) => void;
  join_room: (data: { code: string; name: string }, cb: (res: { ok: boolean; error?: string }) => void) => void;
  leave_room: () => void;
  start_game: () => void;
  place_bet: (bet: number) => void;
  player_action: (action: 'hit' | 'stand' | 'double') => void;
  next_round: () => void;
}
