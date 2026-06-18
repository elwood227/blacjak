import { motion } from 'framer-motion';
import type { Card } from '../lib/types';

interface PlayingCardProps {
  card?: Card;
  isBack?: boolean;
  delay?: number;
  className?: string;
}

const suitSymbols: Record<Card['suit'], string> = {
  hearts: '♥',
  diamonds: '♦',
  clubs: '♣',
  spades: '♠',
};

const rankDisplay = (rank: Card['rank']) => (rank === '10' ? '10' : rank);

export function PlayingCard({ card, isBack = false, delay = 0, className = '' }: PlayingCardProps) {
  if (isBack || !card) {
    return (
      <motion.div
        initial={{ y: -50, rotate: -8, opacity: 0, scale: 0.8 }}
        animate={{ y: 0, rotate: 0, opacity: 1, scale: 1 }}
        transition={{ delay: delay * 0.035, type: 'spring', stiffness: 260, damping: 22 }}
        className={`card card-back ${className}`}
      />
    );
  }

  const isRed = card.suit === 'hearts' || card.suit === 'diamonds';
  const suit = suitSymbols[card.suit];
  const rank = rankDisplay(card.rank);

  // For number cards (2-10) draw small pips
  const isNumber = !['A', 'J', 'Q', 'K', '10'].includes(card.rank) || card.rank === '10';
  const numPips = card.rank === '10' ? 10 : parseInt(card.rank, 10);

  const renderPips = () => {
    if (!isNumber || card.rank === 'A') return null;

    const positions: React.ReactNode[] = [];
    // Simplified nice pip layout
    const pip = <div className="text-lg leading-none select-none">{suit}</div>;

    if (numPips === 2) {
      positions.push(<div key="t" className="col-start-2 row-start-1">{pip}</div>);
      positions.push(<div key="b" className="col-start-2 row-start-3">{pip}</div>);
    } else if (numPips === 3) {
      positions.push(<div key="t" className="col-start-2 row-start-1">{pip}</div>);
      positions.push(<div key="m" className="col-start-2 row-start-2">{pip}</div>);
      positions.push(<div key="b" className="col-start-2 row-start-3">{pip}</div>);
    } else if (numPips <= 10) {
      // Good enough grid for others
      const cols = numPips <= 7 ? 1 : 3;
      for (let i = 0; i < numPips; i++) {
        positions.push(
          <div key={i} style={{ gridColumn: (i % cols) + 1 }}>{pip}</div>
        );
      }
    }

    return <div className="pips" style={{ gridTemplateColumns: `repeat(${numPips <= 7 ? 1 : 3}, 1fr)` }}>{positions}</div>;
  };

  return (
    <motion.div
      initial={{ y: -70, rotate: -15, opacity: 0, scale: 0.75 }}
      animate={{ y: 0, rotate: 0, opacity: 1, scale: 1 }}
      transition={{ delay: delay * 0.04, type: 'spring', stiffness: 280, damping: 26 }}
      className={`card ${isRed ? 'red' : ''} ${className}`}
    >
      <div className="card-face">
        {/* Top left */}
        <div className="card-corner text-left">
          <div className="rank">{rank}</div>
          <div className="suit">{suit}</div>
        </div>

        {/* Center */}
        <div className="card-center">
          {card.rank === 'A' && <span className="suit-large">{suit}</span>}
          {['J', 'Q', 'K'].includes(card.rank) && (
            <span className="face-card">{card.rank}</span>
          )}
          {isNumber && renderPips()}
        </div>

        {/* Bottom right mirrored */}
        <div className="card-corner text-right mt-auto" style={{ transform: 'rotate(180deg)' }}>
          <div className="rank">{rank}</div>
          <div className="suit">{suit}</div>
        </div>
      </div>
    </motion.div>
  );
}
