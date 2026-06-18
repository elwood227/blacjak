// Game logic for Очко (Blackjack 21) - ESM

export const SUITS = ['hearts', 'diamonds', 'clubs', 'spades'];
export const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

function createDeck(numDecks = 1) {
  const deck = [];
  for (let d = 0; d < numDecks; d++) {
    for (const suit of SUITS) {
      for (const rank of RANKS) {
        deck.push({ suit, rank });
      }
    }
  }
  return deck;
}

function shuffle(deck) {
  const d = [...deck];
  for (let i = d.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d;
}

function getCardValue(card) {
  if (card.rank === 'A') return 11;
  if (['J', 'Q', 'K'].includes(card.rank)) return 10;
  return parseInt(card.rank, 10);
}

function getHandValue(hand) {
  if (!hand || hand.length === 0) return 0;
  let sum = 0;
  let aces = 0;

  for (const card of hand) {
    const val = getCardValue(card);
    sum += val;
    if (card.rank === 'A') aces++;
  }

  while (sum > 21 && aces > 0) {
    sum -= 10;
    aces--;
  }
  return sum;
}

function isBlackjack(hand) {
  return hand.length === 2 && getHandValue(hand) === 21;
}

function isBust(hand) {
  return getHandValue(hand) > 21;
}

function canDouble(hand, chips, bet) {
  return hand.length === 2 && chips >= bet;
}

// Deal one card from deck, return {card, remainingDeck}
function dealCard(deck) {
  if (!deck.length) {
    // reshuffle if needed - rare
    const newDeck = shuffle(createDeck(1));
    return { card: newDeck.pop(), deck: newDeck };
  }
  const card = deck.pop();
  return { card, deck };
}

function dealInitial(deck, numPlayers) {
  // returns newDeck, playersHands: Card[][], dealerHand: Card[]
  let currentDeck = [...deck];
  const playerHands = Array.from({ length: numPlayers }, () => []);
  const dealerHand = [];

  // Deal 2 cards to each player and dealer (alternating like real)
  for (let i = 0; i < 2; i++) {
    for (let p = 0; p < numPlayers; p++) {
      const res = dealCard(currentDeck);
      playerHands[p].push(res.card);
      currentDeck = res.deck;
    }
    const resD = dealCard(currentDeck);
    dealerHand.push(resD.card);
    currentDeck = resD.deck;
  }

  return { deck: currentDeck, playerHands, dealerHand };
}

// Dealer plays according to rules: hit until >=17
function playDealer(deck, dealerHand) {
  let currentDeck = [...deck];
  let hand = [...dealerHand];

  while (getHandValue(hand) < 17) {
    const res = dealCard(currentDeck);
    hand.push(res.card);
    currentDeck = res.deck;
  }

  return { hand, deck: currentDeck };
}

// Determine outcome for a player vs dealer
function getOutcome(playerHand, dealerHand) {
  const pVal = getHandValue(playerHand);
  const dVal = getHandValue(dealerHand);
  const pBJ = isBlackjack(playerHand);
  const dBJ = isBlackjack(dealerHand);

  if (pBJ && !dBJ) return { result: 'blackjack', payout: 2.5 }; // 3:2 = bet*1.5 + original => 2.5 total
  if (dBJ && !pBJ) return { result: 'lose', payout: 0 };
  if (pBJ && dBJ) return { result: 'push', payout: 1 };

  if (pVal > 21) return { result: 'bust', payout: 0 };
  if (dVal > 21) return { result: 'win', payout: 2 };
  if (pVal > dVal) return { result: 'win', payout: 2 };
  if (pVal < dVal) return { result: 'lose', payout: 0 };
  return { result: 'push', payout: 1 };
}

export {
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
};
