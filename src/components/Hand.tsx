import { PlayingCard } from './PlayingCard';
import type { Card } from '../lib/types';

interface HandProps {
  cards: Card[];
  hideFirst?: boolean; // dealer hole card
  label?: string;
  value?: number;
  className?: string;
}

export function Hand({ cards, hideFirst = false, label, value, className = '' }: HandProps) {
  return (
    <div className={`flex flex-col items-center gap-2 ${className}`}>
      {label && (
        <div className="label flex items-center gap-2">
          {label}
          {typeof value === 'number' && value > 0 && (
            <span className="text-xs px-2 py-0.5 rounded bg-black/30 text-[var(--gold)] tabular-nums">
              {value}
            </span>
          )}
        </div>
      )}

      <div className="flex gap-2 min-h-[120px] items-center justify-center">
        {cards.length === 0 && (
          <div className="w-[78px] h-[110px] rounded-xl border border-white/10 bg-white/5" />
        )}

        {cards.map((card, idx) => {
          const showBack = hideFirst && idx === 0 && cards.length > 1;
          return (
            <PlayingCard
              key={`${card.suit}-${card.rank}-${idx}`}
              card={showBack ? undefined : card}
              isBack={showBack}
              delay={idx}
            />
          );
        })}
      </div>
    </div>
  );
}
