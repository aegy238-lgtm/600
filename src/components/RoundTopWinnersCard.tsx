import React from 'react';
import { Crown, Trophy } from 'lucide-react';
import {
  formatCoins,
  HandRankName,
  SEAT_CONFIG,
  SeatId,
} from '../engine/teenPatti';
import { RoundWinnerEntry } from '../utils/api';

export interface RoundTopWinnersData {
  seat: SeatId;
  handRank: HandRankName;
  winners: RoundWinnerEntry[];
}

interface RoundTopWinnersCardProps {
  data: RoundTopWinnersData | null;
  currentPlayerId: string;
  coinIconUrl: string;
  onDismiss: () => void;
}

const AVATAR_STYLES = [
  'bg-[#7c2d12] text-[#fde68a]',
  'bg-[#1e3a5f] text-[#e0f2fe]',
  'bg-[#4c1d95] text-[#ede9fe]',
];

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'P';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

function getRankMedalClasses(rank: number): string {
  if (rank === 1) {
    return 'bg-gradient-to-b from-[#fde047] via-[#eab308] to-[#b45309] text-[#451a03] shadow-[0_2px_6px_rgba(234,179,8,0.45)]';
  }
  if (rank === 2) {
    return 'bg-gradient-to-b from-[#f1f5f9] via-[#cbd5e1] to-[#64748b] text-[#1e293b]';
  }
  return 'bg-gradient-to-b from-[#fdba74] via-[#d97706] to-[#7c2d12] text-[#fff7ed]';
}

export const RoundTopWinnersCard: React.FC<RoundTopWinnersCardProps> = ({
  data,
  currentPlayerId,
  coinIconUrl,
  onDismiss,
}) => {
  if (!data || data.winners.length === 0) return null;

  const seatInfo = SEAT_CONFIG[data.seat];
  const topThree = data.winners.slice(0, 3);

  return (
    <div
      role="status"
      aria-live="polite"
      onClick={onDismiss}
      className="absolute inset-x-[6.5%] top-[29%] z-45 flex justify-center cursor-pointer animate-win-card"
    >
      <div
        className="relative w-full max-w-[366px] rounded-[16px] p-[2.5px] shadow-[0_14px_38px_rgba(0,0,0,0.72),0_0_24px_rgba(255,212,92,0.5)]"
        style={{
          background:
            'linear-gradient(135deg, #fff3b8 0%, #e5ad3c 32%, #9a6012 68%, #ffea9c 100%)',
        }}
      >
        {/* Top Royal Ribbon */}
        <div
          className="absolute -top-3.5 left-1/2 -translate-x-1/2 px-4 py-0.5 rounded-full border border-[#fff2b2] shadow-[0_3px_10px_rgba(0,0,0,0.45)] flex items-center gap-1.5 whitespace-nowrap"
          style={{
            background:
              'linear-gradient(180deg, #ffe885 0%, #e8a728 55%, #be7b0f 100%)',
          }}
        >
          <Trophy className="w-3.5 h-3.5 text-[#5c3000] stroke-[2.4]" />
          <span className="text-[11px] sm:text-[12px] font-black tracking-wide text-[#472300]">
            Top 3 Round Winners
          </span>
        </div>

        {/* Inner Royal Velvet Panel */}
        <div
          className="relative rounded-[14px] px-3 pt-4 pb-3 text-[#fff6df] overflow-hidden"
          style={{
            background:
              'radial-gradient(ellipse at 50% 0%, #5e310c 0%, #341906 58%, #210e03 100%)',
          }}
        >
          {/* Winning Throne Info Row */}
          <div className="flex items-center justify-center gap-2 pb-2 mb-2 border-b border-[#e5ad3c]/25">
            <div className="w-6 h-6 rounded-full bg-[#fff5db] border border-[#d69b31] flex items-center justify-center p-0.5 shrink-0">
              <img
                src={seatInfo.throneImg}
                alt={`Seat ${data.seat}`}
                referrerPolicy="no-referrer"
                draggable={false}
                className="w-full h-full object-contain"
              />
            </div>
            <span className="text-[12px] font-bold text-[#f7da92] whitespace-nowrap">
              Seat {data.seat} Wins · {data.handRank}
            </span>
          </div>

          {/* Top 3 Real Winners Rows */}
          <div className="space-y-1.5">
            {topThree.map((entry, idx) => {
              const isSelf = entry.playerId === currentPlayerId;
              const avatarStyle = AVATAR_STYLES[idx % AVATAR_STYLES.length];
              return (
                <div
                  key={`${entry.playerId}-${entry.rank}`}
                  className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border ${
                    entry.rank === 1
                      ? 'bg-[#f5c249]/18 border-[#f5c249]/55'
                      : 'bg-black/30 border-[#c89236]/25'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <div className="relative shrink-0">
                      <div
                        className={`w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-black tabular-nums ${getRankMedalClasses(
                          entry.rank
                        )}`}
                      >
                        {entry.rank}
                      </div>
                      {entry.rank === 1 && (
                        <Crown className="w-3 h-3 text-[#facc15] fill-[#fde047] absolute -top-2 left-1/2 -translate-x-1/2" />
                      )}
                    </div>

                    {isSelf ? (
                      <img
                        src="/assets/hd/avatar-player.png"
                        alt={entry.playerName}
                        referrerPolicy="no-referrer"
                        draggable={false}
                        className="w-7 h-7 rounded-full object-cover border border-[#f0c05a] shrink-0"
                      />
                    ) : (
                      <div
                        className={`w-7 h-7 rounded-full flex items-center justify-center text-[10.5px] font-bold border border-[#d4a654]/50 shrink-0 ${avatarStyle}`}
                      >
                        {getInitials(entry.playerName)}
                      </div>
                    )}

                    <div className="min-w-0">
                      <div className="flex items-center gap-1 min-w-0">
                        <span className="text-[12.5px] font-bold text-white truncate leading-tight">
                          {entry.playerName}
                        </span>
                        {isSelf && (
                          <span className="text-[10px] font-bold text-[#ffdf6b] shrink-0">
                            (You)
                          </span>
                        )}
                      </div>
                      <p className="text-[10px] text-[#d9bc82] tabular-nums leading-tight">
                        Bet: {formatCoins(entry.betAmount)}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <img
                      src={coinIconUrl}
                      alt=""
                      referrerPolicy="no-referrer"
                      draggable={false}
                      className="w-3.5 h-3.5 object-contain shrink-0"
                    />
                    <span className="text-[13px] font-black text-[#ffea52] tabular-nums drop-shadow-[0_1px_2px_rgba(0,0,0,0.65)]">
                      +{formatCoins(entry.winAmount)}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          {/* 2-second auto-dismiss indicator bar */}
          <div className="mt-2.5 h-[3px] w-full rounded-full bg-white/10 overflow-hidden">
            <div className="h-full w-full bg-gradient-to-r from-[#fde047] to-[#f59e0b] origin-left animate-top-winners-bar" />
          </div>
        </div>
      </div>
    </div>
  );
};
