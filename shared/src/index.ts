export type Suit = 'hearts' | 'diamonds' | 'clubs' | 'spades';
export type Rank = '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '10' | 'J' | 'Q' | 'K' | 'A';

export interface Card {
  suit: Suit;
  rank: Rank;
}

export interface Player {
  id: string;
  nickname: string;
  avatarId: number;
  chips: number;
  isActive: boolean;
  seatIndex: number;
}

export type PlayerAction =
  | { type: 'fold' }
  | { type: 'check' }
  | { type: 'call'; amount: number }
  | { type: 'raise'; amount: number }
  | { type: 'all-in' };

export type GamePhase = 'waiting' | 'preflop' | 'flop' | 'turn' | 'river' | 'showdown';

export interface GameState {
  tableId: string;
  phase: GamePhase;
  players: Player[];
  communityCards: Card[];
  pot: number;
  currentBet: number;
  activePlayerId: string | null;
  dealerSeatIndex: number;
}

export interface TableInfo {
  id: string;
  smallBlind: number;
  bigBlind: number;
  minBuyIn: number;
  maxBuyIn: number;
  playerCount: number;
  maxPlayers: number;
  isPrivate: boolean;
}

export interface ServerToClientEvents {
  gameState: (state: GameState) => void;
  tableList: (tables: TableInfo[]) => void;
  error: (message: string) => void;
}

export interface ClientToServerEvents {
  joinTable: (tableId: string, buyIn: number) => void;
  leaveTable: (tableId: string) => void;
  playerAction: (tableId: string, action: PlayerAction) => void;
  setPendingAction: (tableId: string, action: PlayerAction) => void;
}
