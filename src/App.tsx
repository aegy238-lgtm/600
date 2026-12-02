/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Trophy } from 'lucide-react';
import {
  dealRoundHands,
  DEFAULT_COIN_ICON,
  DEFAULT_GAME_CONFIG,
  formatCoins,
  GameControlConfig,
  HandEvaluation,
  INITIAL_HISTORY,
  isSafeCoinIconUrl,
  RoundHistoryItem,
  SEAT_CONFIG,
  SeatId,
} from './engine/teenPatti';
import { soundFX } from './utils/sound';
import {
  fetchLiveRound,
  getInitialApiBase,
  LiveRoundSnapshot,
  placeLiveBet,
  requestPlayerReset,
  requestTopUp,
  resolveCoinIconSrc,
  sendPlayerHeartbeat,
  ServerStats,
  skipLiveRound,
} from './utils/api';
import { PlayingCardSet } from './components/PlayingCardSet';
import { GameHistoryModal } from './components/GameHistoryModal';
import { RulesModal } from './components/RulesModal';
import { TopUpModal } from './components/TopUpModal';
import { MenuModal } from './components/MenuModal';
import { AdminDashboard } from './components/AdminDashboard';
import { WinBannerData, WinResultCard } from './components/WinResultCard';
import {
  RoundTopWinnersCard,
  RoundTopWinnersData,
} from './components/RoundTopWinnersCard';
import { LeaderboardModal } from './components/LeaderboardModal';
import { HistoryClockSvg, SilverChipSvg } from './components/HdIcons';

type GamePhase = 'CONNECTING' | 'BETTING' | 'FLIPPING' | 'REVEAL';
type AppMode = 'all' | 'game' | 'admin';

interface FlyingChip {
  id: number;
  value: number;
  startX: number;
  startY: number;
  tx: number;
  ty: number;
}

const SEATS: SeatId[] = ['A', 'B', 'C'];
const DEFAULT_STARTING_BALANCE = 100_000;
const INITIAL_ROUND_NUMBER = 1511;
const CONFIG_STORAGE_KEY = 'teen_patti_royal_config_v5';
const PLAYER_ID_STORAGE_KEY = 'teen_patti_player_id_v1';

const APP_MODE: AppMode = (() => {
  const raw = (import.meta.env.VITE_APP_MODE as string | undefined)?.trim().toLowerCase();
  if (raw === 'admin' || raw === 'game') return raw;
  return 'all';
})();

function isAdminRouteActive(): boolean {
  if (APP_MODE === 'admin') return true;
  if (APP_MODE === 'game') return false;
  if (typeof window === 'undefined') return false;
  return (
    window.location.pathname === '/admin' ||
    window.location.pathname.startsWith('/admin/') ||
    window.location.hash === '#/admin'
  );
}

function getOrCreatePlayerId(): string {
  try {
    const existing = localStorage.getItem(PLAYER_ID_STORAGE_KEY);
    if (existing && /^[a-zA-Z0-9_-]{3,48}$/.test(existing)) {
      return existing;
    }
    const generated = `tp_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
    localStorage.setItem(PLAYER_ID_STORAGE_KEY, generated);
    return generated;
  } catch {
    return `tp_${Math.random().toString(36).slice(2, 10)}`;
  }
}

function loadSavedConfig(): GameControlConfig {
  try {
    const raw = localStorage.getItem(CONFIG_STORAGE_KEY);
    if (!raw) return DEFAULT_GAME_CONFIG;
    const parsed = JSON.parse(raw) as Partial<GameControlConfig>;
    const coinUrl =
      typeof parsed.coinIconUrl === 'string' && isSafeCoinIconUrl(parsed.coinIconUrl)
        ? parsed.coinIconUrl
        : DEFAULT_COIN_ICON;
    const forced =
      parsed.forceNextWinner === 'A' ||
      parsed.forceNextWinner === 'B' ||
      parsed.forceNextWinner === 'C'
        ? parsed.forceNextWinner
        : null;
    const globalRate =
      typeof parsed.globalWinRate === 'number' && Number.isFinite(parsed.globalWinRate)
        ? Math.min(100, Math.max(0, parsed.globalWinRate))
        : DEFAULT_GAME_CONFIG.globalWinRate;
    return {
      ...DEFAULT_GAME_CONFIG,
      ...parsed,
      botsEnabled: false,
      globalWinRate: globalRate,
      forceNextWinner: forced,
      coinIconUrl: coinUrl,
      winRates: {
        A: globalRate,
        B: globalRate,
        C: globalRate,
      },
      multipliers: {
        A: parsed.multipliers?.A ?? DEFAULT_GAME_CONFIG.multipliers.A,
        B: parsed.multipliers?.B ?? DEFAULT_GAME_CONFIG.multipliers.B,
        C: parsed.multipliers?.C ?? DEFAULT_GAME_CONFIG.multipliers.C,
      },
      chipValues:
        Array.isArray(parsed.chipValues) && parsed.chipValues.length === 4
          ? (parsed.chipValues as [number, number, number, number])
          : DEFAULT_GAME_CONFIG.chipValues,
    };
  } catch {
    return DEFAULT_GAME_CONFIG;
  }
}

export default function App() {
  const [playerId] = useState<string>(getOrCreatePlayerId);
  const [apiBase, setApiBase] = useState<string>(getInitialApiBase);
  const [serverConnected, setServerConnected] = useState<boolean>(false);
  // Admin Bearer token held strictly in React memory (never persisted to localStorage/sessionStorage)
  const [adminToken, setAdminToken] = useState<string | null>(null);
  const [standaloneAdmin, setStandaloneAdmin] = useState<boolean>(isAdminRouteActive);

  const [config, setConfig] = useState<GameControlConfig>(loadSavedConfig);

  const [phase, setPhase] = useState<GamePhase>('CONNECTING');
  const [roundNumber, setRoundNumber] = useState<number>(INITIAL_ROUND_NUMBER);
  const [timeLeft, setTimeLeft] = useState<number>(config.roundDuration);

  const [balance, setBalance] = useState<number>(DEFAULT_STARTING_BALANCE);
  const [selectedChipIndex, setSelectedChipIndex] = useState<number>(0);

  const [pots, setPots] = useState<Record<SeatId, number>>({
    A: 0,
    B: 0,
    C: 0,
  });
  const [userBets, setUserBets] = useState<Record<SeatId, number>>({
    A: 0,
    B: 0,
    C: 0,
  });

  const [hands, setHands] = useState<Record<SeatId, HandEvaluation> | null>(null);
  const [openedRankCount, setOpenedRankCount] = useState<number>(0);
  const [winner, setWinner] = useState<SeatId | null>(null);
  const [lastWinAmount, setLastWinAmount] = useState<number>(0);
  const [winBanner, setWinBanner] = useState<WinBannerData | null>(null);
  const [roundTopWinners, setRoundTopWinners] = useState<RoundTopWinnersData | null>(null);
  const [history, setHistory] = useState<RoundHistoryItem[]>(INITIAL_HISTORY);

  const [stats, setStats] = useState<ServerStats>({
    roundsPlayed: 0,
    totalWagered: 0,
    totalPayouts: 0,
    seatWins: { A: 0, B: 0, C: 0 },
  });

  const [showHistory, setShowHistory] = useState<boolean>(false);
  const [showLeaderboard, setShowLeaderboard] = useState<boolean>(false);
  const [showRules, setShowRules] = useState<boolean>(false);
  const [showTopUp, setShowTopUp] = useState<boolean>(false);
  const [showMenu, setShowMenu] = useState<boolean>(false);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [flyingChips, setFlyingChips] = useState<FlyingChip[]>([]);

  const selectedChipValue = config.chipValues[selectedChipIndex] ?? config.chipValues[0];
  const activeCoinIconSrc = resolveCoinIconSrc(config.coinIconUrl, apiBase);

  // Sync browser back/forward navigation for /admin SPA route
  useEffect(() => {
    const handlePop = () => setStandaloneAdmin(isAdminRouteActive());
    window.addEventListener('popstate', handlePop);
    window.addEventListener('hashchange', handlePop);
    return () => {
      window.removeEventListener('popstate', handlePop);
      window.removeEventListener('hashchange', handlePop);
    };
  }, []);

  const navigateBackToGame = useCallback(() => {
    if (APP_MODE === 'admin') return;
    window.history.pushState({}, '', '/');
    setStandaloneAdmin(false);
  }, []);

  // Cache non-blob config locally for offline fallback
  useEffect(() => {
    try {
      const toStore = {
        ...config,
        coinIconUrl: config.coinIconUrl.startsWith('blob:')
          ? DEFAULT_COIN_ICON
          : config.coinIconUrl,
      };
      localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(toStore));
    } catch {
      // Ignore storage quota issues
    }
  }, [config]);

  // Refs for flying chip coordinates & latest state inside timers
  const boardRef = useRef<HTMLDivElement | null>(null);
  const seatBoxRefs = useRef<Record<SeatId, HTMLButtonElement | null>>({
    A: null,
    B: null,
    C: null,
  });
  const chipRefs = useRef<Record<number, HTMLButtonElement | null>>({});
  const userBetsRef = useRef(userBets);
  const roundNumberRef = useRef(roundNumber);
  const configRef = useRef(config);
  const historyRef = useRef(history);
  const phaseRef = useRef(phase);
  const apiBaseRef = useRef(apiBase);
  const serverConnectedRef = useRef(serverConnected);
  const pendingOutcomeRef = useRef<{
    hands: Record<SeatId, HandEvaluation>;
    winner: SeatId;
  } | null>(null);
  const chipIdCounter = useRef(0);
  const toastTimeoutRef = useRef<number | null>(null);
  const topWinnersTimeoutRef = useRef<number | null>(null);
  const pendingWinBannerRef = useRef<WinBannerData | null>(null);
  const flippedRoundRef = useRef<number | null>(null);
  const revealedRoundRef = useRef<number | null>(null);
  const lastLiveTickRef = useRef<number | null>(null);
  const pendingBetRequestsRef = useRef<number>(0);

  useEffect(() => {
    userBetsRef.current = userBets;
  }, [userBets]);

  useEffect(() => {
    roundNumberRef.current = roundNumber;
  }, [roundNumber]);

  useEffect(() => {
    configRef.current = config;
  }, [config]);

  useEffect(() => {
    historyRef.current = history;
  }, [history]);

  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  useEffect(() => {
    apiBaseRef.current = apiBase;
  }, [apiBase]);

  useEffect(() => {
    serverConnectedRef.current = serverConnected;
  }, [serverConnected]);

  const clearTopWinnersTimer = useCallback(() => {
    if (topWinnersTimeoutRef.current !== null) {
      window.clearTimeout(topWinnersTimeoutRef.current);
      topWinnersTimeoutRef.current = null;
    }
  }, []);

  const dismissTopWinnersCard = useCallback(() => {
    clearTopWinnersTimer();
    setRoundTopWinners(null);
    if (pendingWinBannerRef.current && phaseRef.current === 'REVEAL') {
      setWinBanner(pendingWinBannerRef.current);
      pendingWinBannerRef.current = null;
    }
  }, [clearTopWinnersTimer]);

  const showTopWinnersForTwoSeconds = useCallback(
    (data: RoundTopWinnersData, personalWinBanner: WinBannerData | null) => {
      clearTopWinnersTimer();
      pendingWinBannerRef.current = personalWinBanner;
      setWinBanner(null);
      setRoundTopWinners(data);
      topWinnersTimeoutRef.current = window.setTimeout(() => {
        topWinnersTimeoutRef.current = null;
        setRoundTopWinners(null);
        if (pendingWinBannerRef.current && phaseRef.current === 'REVEAL') {
          setWinBanner(pendingWinBannerRef.current);
          pendingWinBannerRef.current = null;
        }
      }, 2000);
    },
    [clearTopWinnersTimer]
  );

  const syncFromServerPayload = useCallback(
    (payload: {
      config?: GameControlConfig;
      stats?: ServerStats;
      history?: RoundHistoryItem[];
      currentRoundNumber?: number;
      skipHistory?: boolean;
    }) => {
      if (payload.config) {
        setConfig((prev) => ({
          ...prev,
          ...payload.config,
          botsEnabled: false,
          coinIconUrl: isSafeCoinIconUrl(payload.config?.coinIconUrl)
            ? payload.config!.coinIconUrl
            : prev.coinIconUrl,
        }));
      }
      if (payload.stats) {
        setStats(payload.stats);
      }
      if (!payload.skipHistory && payload.history && payload.history.length > 0) {
        const validHistory = payload.history.filter(
          (item) => item.winner === 'A' || item.winner === 'B' || item.winner === 'C'
        );
        if (validHistory.length > 0) setHistory(validHistory);
      }
      if (typeof payload.currentRoundNumber === 'number') {
        setRoundNumber(payload.currentRoundNumber);
      }
    },
    []
  );

  const applyLiveSnapshot = useCallback(
    (snap: LiveRoundSnapshot) => {
      setServerConnected(true);
      const isFlipping = snap.phase === 'FLIPPING';

      syncFromServerPayload({
        config: snap.config,
        stats: snap.stats,
        history: snap.history,
        skipHistory: isFlipping,
      });

      setRoundNumber(snap.roundNumber);

      if (snap.phase === 'BETTING') {
        if (phaseRef.current !== 'BETTING' || roundNumberRef.current !== snap.roundNumber) {
          clearTopWinnersTimer();
          pendingWinBannerRef.current = null;
          setHands(null);
          setOpenedRankCount(0);
          setWinner(null);
          setLastWinAmount(0);
          setWinBanner(null);
          setRoundTopWinners(null);
          setPhase('BETTING');
        }

        const sec = snap.timeLeftSec;
        if (
          lastLiveTickRef.current !== null &&
          sec < lastLiveTickRef.current &&
          sec > 0 &&
          sec <= 5
        ) {
          soundFX.playTick();
        }
        lastLiveTickRef.current = sec;
        setTimeLeft(sec);

        if (pendingBetRequestsRef.current === 0) {
          setPots(snap.livePots);
          setUserBets(snap.myBets);
          if (typeof snap.myBalance === 'number') {
            setBalance(snap.myBalance);
          }
        }
        return;
      }

      if (snap.phase === 'FLIPPING') {
        lastLiveTickRef.current = null;
        setTimeLeft(0);
        setPots(snap.livePots);
        setUserBets(snap.myBets);

        if (flippedRoundRef.current !== snap.roundNumber) {
          flippedRoundRef.current = snap.roundNumber;
          clearTopWinnersTimer();
          pendingWinBannerRef.current = null;
          setHands(snap.hands);
          setWinner(null);
          setOpenedRankCount(0);
          setLastWinAmount(0);
          setWinBanner(null);
          setRoundTopWinners(null);
          setPhase('FLIPPING');
        }
        return;
      }

      if (snap.phase === 'REVEAL' && snap.winner && snap.hands) {
        lastLiveTickRef.current = null;
        setTimeLeft(0);
        setPots(snap.livePots);
        setUserBets(snap.myBets);

        if (revealedRoundRef.current !== snap.roundNumber) {
          revealedRoundRef.current = snap.roundNumber;
          const winningSeat = snap.winner;
          const winningHand = snap.hands[winningSeat];

          setHands(snap.hands);
          setOpenedRankCount(3);
          setWinner(winningSeat);
          setPhase('REVEAL');

          // Strictly guarantee Result strip newest entry matches the exact winning throne
          const serverHist = Array.isArray(snap.history)
            ? snap.history.filter(
                (item) =>
                  item.winner === 'A' || item.winner === 'B' || item.winner === 'C'
              )
            : [];
          if (
            serverHist.length > 0 &&
            serverHist[0].round === snap.roundNumber &&
            serverHist[0].winner === winningSeat
          ) {
            setHistory(serverHist);
          } else {
            const exactEntry: RoundHistoryItem = {
              round: snap.roundNumber,
              winner: winningSeat,
              winningRank: winningHand.rankName,
              multiplierUsed: snap.seatMultiplier ?? snap.config.multipliers[winningSeat],
            };
            setHistory([
              exactEntry,
              ...serverHist.filter((h) => h.round !== snap.roundNumber).slice(0, 49),
            ]);
          }

          if (snap.myOutcome) {
            setBalance(snap.myOutcome.newBalance);
          } else if (typeof snap.myBalance === 'number') {
            setBalance(snap.myBalance);
          }

          const myPayout = snap.myOutcome?.payout ?? 0;
          const myTotalBet = snap.myOutcome?.totalBet ?? 0;
          const personalWinBanner: WinBannerData | null =
            myPayout > 0
              ? {
                  seat: winningSeat,
                  handRank: winningHand.rankName,
                  betAmount: myTotalBet,
                  winAmount: myPayout,
                }
              : null;

          if (myPayout > 0) {
            setLastWinAmount(myPayout);
            soundFX.playWin();
          } else {
            setLastWinAmount(0);
            soundFX.playChipSelect();
          }

          // Display Top 3 Real Round Winners in the center for 2 seconds
          if (snap.topWinners && snap.topWinners.length > 0) {
            showTopWinnersForTwoSeconds(
              {
                seat: winningSeat,
                handRank: winningHand.rankName,
                winners: snap.topWinners,
              },
              personalWinBanner
            );
          } else if (personalWinBanner) {
            setWinBanner(personalWinBanner);
          } else {
            setWinBanner(null);
            setRoundTopWinners(null);
          }
        }
      }
    },
    [clearTopWinnersTimer, showTopWinnersForTwoSeconds, syncFromServerPayload]
  );

  // Live Real-Player Polling Loop (syncs shared round clock, real player pots, and outcomes)
  useEffect(() => {
    let active = true;

    if (standaloneAdmin) {
      const runAdminHeartbeat = async () => {
        try {
          const res = await sendPlayerHeartbeat(
            apiBase,
            playerId,
            configRef.current.playerName
          );
          if (!active) return;
          setServerConnected(true);
          syncFromServerPayload({
            config: res.config,
            stats: res.stats,
            history: res.history,
            currentRoundNumber: res.currentRoundNumber,
          });
        } catch {
          if (!active) return;
          setServerConnected(false);
        }
      };
      void runAdminHeartbeat();
      const adminTimer = window.setInterval(runAdminHeartbeat, 10_000);
      return () => {
        active = false;
        window.clearInterval(adminTimer);
      };
    }

    const pollLive = async () => {
      try {
        const snap = await fetchLiveRound(
          apiBase,
          playerId,
          configRef.current.playerName
        );
        if (!active) return;
        applyLiveSnapshot(snap);
      } catch {
        if (!active) return;
        setServerConnected(false);
      }
    };

    void pollLive();
    const interval = window.setInterval(pollLive, 750);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [apiBase, playerId, standaloneAdmin, applyLiveSnapshot, syncFromServerPayload]);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimeoutRef.current) {
      window.clearTimeout(toastTimeoutRef.current);
    }
    toastTimeoutRef.current = window.setTimeout(() => {
      setToastMsg(null);
    }, 1800);
  }, []);

  // Offline-only fresh betting round (no bots — starts strictly at 0)
  const startOfflineBettingRound = useCallback(
    (nextRoundNum: number, duration: number) => {
      clearTopWinnersTimer();
      pendingWinBannerRef.current = null;
      pendingOutcomeRef.current = null;
      setRoundNumber(nextRoundNum);
      setHands(null);
      setOpenedRankCount(0);
      setWinner(null);
      setLastWinAmount(0);
      setWinBanner(null);
      setRoundTopWinners(null);
      setUserBets({ A: 0, B: 0, C: 0 });
      setPots({ A: 0, B: 0, C: 0 });
      setTimeLeft(duration);
      setPhase('BETTING');
    },
    [clearTopWinnersTimer]
  );

  // Offline-only deal cards when server is unavailable
  const triggerOfflineFlip = useCallback(() => {
    const cfg = configRef.current;
    const currentBets = { ...userBetsRef.current };

    const result = dealRoundHands({
      outcomeMode: cfg.outcomeMode,
      globalWinRate: cfg.globalWinRate,
      winRates: cfg.winRates,
      forceWinner: cfg.forceNextWinner,
      userBets: currentBets,
      multipliers: cfg.multipliers,
      recentWinners: historyRef.current.slice(0, 5).map((h) => h.winner),
    });

    // Guarantee winner strictly matches highest-scoring hand
    let verifiedWinner: SeatId = result.winner;
    for (const seat of SEATS) {
      if (result.hands[seat].score > result.hands[verifiedWinner].score) {
        verifiedWinner = seat;
      }
    }

    if (cfg.forceNextWinner && !cfg.lockForcedWinner) {
      setConfig((prev) => ({ ...prev, forceNextWinner: null }));
    }

    pendingOutcomeRef.current = {
      hands: result.hands,
      winner: verifiedWinner,
    };
    setHands(result.hands);
    setWinner(null);
    setOpenedRankCount(0);
    setLastWinAmount(0);
    setWinBanner(null);
    setRoundTopWinners(null);
    setPhase('FLIPPING');
  }, []);

  // Offline-only finalize reveal after all 9 cards open
  const finalizeOfflineReveal = useCallback(() => {
    const result = pendingOutcomeRef.current;
    if (!result) return;

    const cfg = configRef.current;
    const currentBets = userBetsRef.current;
    const winningSeat = result.winner;
    const winningHand = result.hands[winningSeat];

    setWinner(winningSeat);
    setPhase('REVEAL');

    const finishedRound = roundNumberRef.current;
    const roundTotalBet = currentBets.A + currentBets.B + currentBets.C;
    const seatMultiplier = cfg.multipliers[winningSeat];
    const betOnWinner = currentBets[winningSeat];
    const payout = betOnWinner > 0 ? Math.round(betOnWinner * seatMultiplier) : 0;

    setHistory((prev) => [
      {
        round: finishedRound,
        winner: winningSeat,
        winningRank: winningHand.rankName,
        userBetTotal: roundTotalBet,
        userPayout: payout,
        multiplierUsed: seatMultiplier,
      },
      ...prev.filter((h) => h.round !== finishedRound).slice(0, 49),
    ]);

    setStats((prev) => ({
      roundsPlayed: prev.roundsPlayed + 1,
      totalWagered: prev.totalWagered + roundTotalBet,
      totalPayouts: prev.totalPayouts + payout,
      seatWins: {
        ...prev.seatWins,
        [winningSeat]: prev.seatWins[winningSeat] + 1,
      },
    }));

    if (payout > 0) {
      setBalance((b) => b + payout);
      setLastWinAmount(payout);
      soundFX.playWin();
      const personalBanner: WinBannerData = {
        seat: winningSeat,
        handRank: winningHand.rankName,
        betAmount: roundTotalBet,
        winAmount: payout,
      };
      showTopWinnersForTwoSeconds(
        {
          seat: winningSeat,
          handRank: winningHand.rankName,
          winners: [
            {
              rank: 1,
              playerId,
              playerName: cfg.playerName,
              betAmount: roundTotalBet,
              winAmount: payout,
            },
          ],
        },
        personalBanner
      );
    } else {
      setLastWinAmount(0);
      setWinBanner(null);
      setRoundTopWinners(null);
      soundFX.playChipSelect();
    }
  }, [playerId, showTopWinnersForTwoSeconds]);

  // Offline fallback: Connecting splash if server is unreachable
  useEffect(() => {
    if (standaloneAdmin || serverConnected || phase !== 'CONNECTING') return;
    const t = window.setTimeout(() => {
      if (!serverConnectedRef.current) {
        startOfflineBettingRound(roundNumberRef.current, configRef.current.roundDuration);
      }
    }, 1500);
    return () => window.clearTimeout(t);
  }, [phase, standaloneAdmin, serverConnected, startOfflineBettingRound]);

  // Offline fallback: Local betting countdown (strictly no bots)
  useEffect(() => {
    if (standaloneAdmin || serverConnected || phase !== 'BETTING') return;

    const countdownInterval = window.setInterval(() => {
      setTimeLeft((prev) => {
        if (prev <= 1) {
          window.clearInterval(countdownInterval);
          triggerOfflineFlip();
          return 0;
        }
        if (prev <= 6) {
          soundFX.playTick();
        }
        return prev - 1;
      });
    }, 1000);

    return () => {
      window.clearInterval(countdownInterval);
    };
  }, [phase, standaloneAdmin, serverConnected, triggerOfflineFlip]);

  // Sequential Card Opening (Seat A -> B -> C) during FLIPPING
  useEffect(() => {
    if (standaloneAdmin || phase !== 'FLIPPING') return;

    const timers: number[] = [];

    soundFX.playCardFlip();
    timers.push(window.setTimeout(() => setOpenedRankCount(1), 360));

    timers.push(
      window.setTimeout(() => {
        soundFX.playCardFlip();
      }, 360)
    );
    timers.push(window.setTimeout(() => setOpenedRankCount(2), 720));

    timers.push(
      window.setTimeout(() => {
        soundFX.playCardFlip();
      }, 720)
    );
    timers.push(window.setTimeout(() => setOpenedRankCount(3), 1080));

    if (!serverConnected) {
      timers.push(
        window.setTimeout(() => {
          finalizeOfflineReveal();
        }, 1850)
      );
    }

    return () => {
      timers.forEach((id) => window.clearTimeout(id));
    };
  }, [phase, standaloneAdmin, serverConnected, finalizeOfflineReveal]);

  // Offline fallback: Auto start next round after REVEAL
  useEffect(() => {
    if (standaloneAdmin || serverConnected || phase !== 'REVEAL') return;
    const t = window.setTimeout(() => {
      startOfflineBettingRound(roundNumberRef.current + 1, configRef.current.roundDuration);
    }, Math.max(3.5, config.revealDuration) * 1000);
    return () => window.clearTimeout(t);
  }, [phase, standaloneAdmin, serverConnected, config.revealDuration, startOfflineBettingRound]);

  // Cleanup timers on unmount
  useEffect(() => {
    return () => {
      clearTopWinnersTimer();
      if (toastTimeoutRef.current !== null) {
        window.clearTimeout(toastTimeoutRef.current);
      }
    };
  }, [clearTopWinnersTimer]);

  // Spawn animated HD silver chip flying from bottom selector into target seat
  const spawnFlyingChip = useCallback((seat: SeatId, chipIdx: number, chipVal: number) => {
    const boardEl = boardRef.current;
    const chipEl = chipRefs.current[chipIdx];
    const seatEl = seatBoxRefs.current[seat];
    if (!boardEl || !chipEl || !seatEl) return;

    const boardRect = boardEl.getBoundingClientRect();
    const chipRect = chipEl.getBoundingClientRect();
    const seatRect = seatEl.getBoundingClientRect();

    const startX = chipRect.left - boardRect.left + chipRect.width / 2;
    const startY = chipRect.top - boardRect.top + chipRect.height / 2;
    const endX = seatRect.left - boardRect.left + seatRect.width / 2;
    const endY = seatRect.top - boardRect.top + seatRect.height * 0.35;

    const id = ++chipIdCounter.current;
    const flying: FlyingChip = {
      id,
      value: chipVal,
      startX,
      startY,
      tx: endX - startX,
      ty: endY - startY,
    };

    setFlyingChips((prev) => [...prev, flying]);
    window.setTimeout(() => {
      setFlyingChips((prev) => prev.filter((item) => item.id !== id));
    }, 450);
  }, []);

  // Place real player bet on Seat A, B, or C
  const handlePlaceBet = useCallback(
    (seat: SeatId) => {
      if (phase === 'CONNECTING') return;
      if (phase === 'FLIPPING' || phase === 'REVEAL') {
        showToast('Wait for next round...');
        return;
      }

      if (balance < selectedChipValue) {
        showToast('Not enough coins — Top Up!');
        setShowTopUp(true);
        return;
      }

      soundFX.playBetPlace();
      setBalance((b) => b - selectedChipValue);
      setPots((prev) => ({
        ...prev,
        [seat]: prev[seat] + selectedChipValue,
      }));
      setUserBets((prev) => ({
        ...prev,
        [seat]: prev[seat] + selectedChipValue,
      }));
      spawnFlyingChip(seat, selectedChipIndex, selectedChipValue);

      if (serverConnectedRef.current) {
        pendingBetRequestsRef.current += 1;
        void placeLiveBet(apiBaseRef.current, {
          playerId,
          playerName: configRef.current.playerName,
          seat,
          amount: selectedChipValue,
        })
          .then((res) => {
            setBalance(res.player.balance);
            setPots(res.livePots);
            setUserBets(res.myBets);
          })
          .catch((err) => {
            showToast(err instanceof Error ? err.message : 'Bet could not be placed');
            void fetchLiveRound(
              apiBaseRef.current,
              playerId,
              configRef.current.playerName
            )
              .then((snap) => applyLiveSnapshot(snap))
              .catch(() => {});
          })
          .finally(() => {
            pendingBetRequestsRef.current = Math.max(
              0,
              pendingBetRequestsRef.current - 1
            );
          });
      }
    },
    [
      phase,
      balance,
      selectedChipValue,
      selectedChipIndex,
      playerId,
      showToast,
      spawnFlyingChip,
      applyLiveSnapshot,
    ]
  );

  const handleSelectChip = (idx: number) => {
    soundFX.playChipSelect();
    setSelectedChipIndex(idx);
  };

  const handleRevealNow = () => {
    if (!standaloneAdmin && phase !== 'BETTING') return;
    soundFX.playChipSelect();
    if (serverConnectedRef.current) {
      void skipLiveRound(apiBaseRef.current)
        .then(() =>
          standaloneAdmin
            ? null
            : fetchLiveRound(
                apiBaseRef.current,
                playerId,
                configRef.current.playerName
              ).then((snap) => applyLiveSnapshot(snap))
        )
        .catch(() => {});
    } else {
      triggerOfflineFlip();
    }
  };

  const handleAddCoins = async (amount: number) => {
    soundFX.playCoinTopUp();
    if (serverConnected) {
      try {
        const res = await requestTopUp(apiBase, playerId, amount);
        setBalance(res.player.balance);
        showToast(`Added +${formatCoins(amount)} coins!`);
        return;
      } catch {
        // fallback below
      }
    }
    setBalance((b) => b + amount);
    showToast(`Added +${formatCoins(amount)} coins!`);
  };

  const handleToggleSound = () => {
    const next = !soundEnabled;
    soundFX.enabled = next;
    setSoundEnabled(next);
    if (next) soundFX.playChipSelect();
  };

  const handleReconnect = () => {
    setPhase('CONNECTING');
  };

  const handleResetSession = async () => {
    if (serverConnected) {
      try {
        const res = await requestPlayerReset(apiBase, playerId);
        setBalance(res.player.balance);
        setPhase('CONNECTING');
        return;
      } catch {
        // fallback below
      }
    }
    setBalance(DEFAULT_STARTING_BALANCE);
    setHistory(INITIAL_HISTORY);
    setRoundNumber(INITIAL_ROUND_NUMBER);
    roundNumberRef.current = INITIAL_ROUND_NUMBER;
    setStats({
      roundsPlayed: 0,
      totalWagered: 0,
      totalPayouts: 0,
      seatWins: { A: 0, B: 0, C: 0 },
    });
    setPhase('CONNECTING');
  };

  const handleResetDefaults = () => {
    setConfig((prev) => ({
      ...DEFAULT_GAME_CONFIG,
      coinIconUrl: prev.coinIconUrl,
    }));
    showToast('Default settings restored');
  };

  const handleConfigUpdate = useCallback(
    (updater: (prev: GameControlConfig) => GameControlConfig) => {
      setConfig((prev) => {
        const next = updater(prev);
        if (
          phaseRef.current === 'BETTING' &&
          next.roundDuration !== prev.roundDuration &&
          timeLeft > next.roundDuration
        ) {
          setTimeLeft(next.roundDuration);
        }
        return next;
      });
    },
    [timeLeft]
  );

  // ================= STANDALONE EXTERNAL /admin FULL-SCREEN MODE =================
  if (standaloneAdmin) {
    return (
      <main
        className="min-h-dvh w-full flex items-center justify-center p-2 sm:p-4 overflow-hidden"
        style={{
          background:
            'radial-gradient(ellipse at center, #1e293b 0%, #0f172a 65%, #070b14 100%)',
        }}
      >
        <AdminDashboard
          open
          standalone
          config={config}
          balance={balance}
          roundNumber={roundNumber}
          phase={phase}
          timeLeft={timeLeft}
          userBets={userBets}
          pots={pots}
          stats={stats}
          history={history}
          apiBase={apiBase}
          serverConnected={serverConnected}
          adminToken={adminToken}
          onAdminTokenChange={setAdminToken}
          onApiBaseChange={setApiBase}
          onChangeConfig={handleConfigUpdate}
          onSyncServerState={syncFromServerPayload}
          onSetBalance={setBalance}
          onRevealNow={handleRevealNow}
          onResetStats={() =>
            setStats({
              roundsPlayed: 0,
              totalWagered: 0,
              totalPayouts: 0,
              seatWins: { A: 0, B: 0, C: 0 },
            })
          }
          onResetDefaults={handleResetDefaults}
          onBackToGame={APP_MODE === 'admin' ? undefined : navigateBackToGame}
        />
      </main>
    );
  }

  const visibleResults = history.slice(0, 10);

  return (
    <main
      className="min-h-dvh w-full flex items-center justify-center p-0 sm:p-3 overflow-hidden relative"
      style={{
        background:
          'radial-gradient(ellipse at center, #3b2814 0%, #1c1209 70%, #0e0904 100%)',
      }}
    >
      {/* ================= TEEN PATTI ROYAL GAME BOARD ================= */}
      <div
        ref={boardRef}
        className="relative w-full h-[100dvh] max-w-[480px] sm:h-auto sm:max-w-[465px] sm:max-h-[95dvh] sm:aspect-[1080/1289] overflow-hidden shadow-[0_24px_70px_rgba(0,0,0,0.75)] sm:rounded-[6px] shrink-0"
        style={{
          background:
            'radial-gradient(ellipse 90% 55% at 50% 34%, #f9e8be 0%, #eccb83 58%, #dfa94e 100%)',
        }}
      >
        {/* Inner Playable Board aligned precisely inside the ornate carved gold frame */}
        <div className="relative w-full h-full flex flex-col justify-between pt-[3.6%] pb-[3.6%] px-[5.4%] sm:pt-[3.3%] sm:pb-[3.3%] sm:px-[5.2%]">
          {/* ================= TOP HEADER BAR ================= */}
          <header className="relative flex items-center justify-between px-2 pt-1.5 pb-1 z-20 shrink-0 gap-1.5">
            {/* Left Round Pill */}
            <div className="flex items-center gap-1.5 min-w-0">
              <div className="px-2.5 sm:px-3 py-[2px] rounded-full border border-[#8e6731] bg-[#eed498]/55 shadow-[inset_0_1px_1px_rgba(255,255,255,0.4)]">
                <span className="text-[12px] sm:text-[15px] font-semibold text-[#1e1408] tracking-tight tabular-nums whitespace-nowrap">
                  round: {roundNumber}
                </span>
              </div>
            </div>

            {/* Center Title Pill */}
            <div
              className="px-3.5 sm:px-7 py-[2px] rounded-full border border-[#8c642d] shadow-[0_1px_3px_rgba(92,58,12,0.22)] shrink-0"
              style={{
                background:
                  'linear-gradient(180deg, #fff6de 0%, #f1da9f 55%, #d6ad5c 100%)',
              }}
            >
              <h1 className="text-[12.5px] sm:text-[15px] font-semibold text-[#5a3b11] tracking-tight whitespace-nowrap">
                Teen Patti
              </h1>
            </div>

            {/* Right Top Trophy Leaderboard Button + Hanging Options Tag */}
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => {
                  soundFX.playChipSelect();
                  setShowLeaderboard(true);
                }}
                aria-label="Top 7 Leaderboard"
                title="Top 7 Leaderboard"
                className="w-[32px] h-[32px] sm:w-[36px] sm:h-[36px] rounded-full border border-[#7c4d12] shadow-[0_2px_6px_rgba(78,44,8,0.35),inset_0_1px_1px_rgba(255,245,200,0.6)] flex items-center justify-center cursor-pointer transition-transform hover:scale-105 active:scale-95 focus-visible:outline-2 focus-visible:outline-[#7c4d12] shrink-0"
                style={{
                  background:
                    'linear-gradient(180deg, #6b3f10 0%, #4b2a08 100%)',
                }}
              >
                <Trophy className="w-[16px] h-[16px] sm:w-[18px] sm:h-[18px] text-[#ffdf6b] drop-shadow-[0_1px_2px_rgba(0,0,0,0.45)]" />
              </button>

              <button
                type="button"
                onClick={() => {
                  soundFX.playChipSelect();
                  setShowMenu(true);
                }}
                aria-label="Table Options"
                className="relative -mt-1.5 -mr-0.5 w-[35px] h-[39px] sm:-mt-2 sm:-mr-1 sm:w-[42px] sm:h-[46px] flex items-center justify-center cursor-pointer transition-transform hover:scale-105 active:scale-95 focus-visible:outline-2 focus-visible:outline-[#7c4d12] shrink-0"
              >
                <img
                  src="/assets/hd/btn-close.png"
                  alt="Menu"
                  referrerPolicy="no-referrer"
                  draggable={false}
                  className="w-full h-full object-contain drop-shadow-[0_2px_4px_rgba(0,0,0,0.3)]"
                />
              </button>
            </div>
          </header>

          {/* ================= 3 CARD SETS ROW ================= */}
          <section
            aria-label="Card Hands"
            className="grid grid-cols-3 gap-2.5 sm:gap-3 px-2.5 pt-1.5 pb-1 z-20 shrink-0"
          >
            {SEATS.map((seat, seatIdx) => {
              const cardsOpen =
                (phase === 'FLIPPING' || phase === 'REVEAL') && hands !== null;
              const showRankBanner =
                phase === 'REVEAL' ||
                (phase === 'FLIPPING' && openedRankCount > seatIdx);
              const isWinnerFinalized = phase === 'REVEAL' && winner !== null;
              const isWinSeat = isWinnerFinalized && winner === seat;
              const isDimmed = isWinnerFinalized && winner !== seat;

              return (
                <PlayingCardSet
                  key={seat}
                  hand={hands ? hands[seat] : null}
                  revealed={cardsOpen}
                  revealDelayMs={seatIdx * 360}
                  showRankBanner={showRankBanner}
                  isWinner={isWinSeat}
                  isDimmed={isDimmed}
                  timerSeconds={
                    seat === 'B' && phase === 'BETTING' ? timeLeft : null
                  }
                  onTimerClick={seat === 'B' ? handleRevealNow : undefined}
                />
              );
            })}
          </section>

          {/* ================= 3 HD ROYAL THRONES + LEFT RULES TAB ================= */}
          <section
            aria-label="Royal Thrones"
            className="relative grid grid-cols-3 grid-rows-[minmax(0,1fr)] gap-2 sm:gap-3 pl-5 pr-2 sm:pl-6 sm:pr-2.5 items-center flex-[1.5] min-h-[120px] sm:min-h-[128px] py-1.5 z-10 overflow-hidden"
          >
            {/* Left Vertical "Rules" Tab */}
            <button
              type="button"
              onClick={() => {
                soundFX.playChipSelect();
                setShowRules(true);
              }}
              aria-label="Open Teen Patti Rules"
              className="absolute left-0 top-1/2 -translate-y-1/2 z-30 py-2 px-[4px] sm:px-[5px] rounded-r-[4px] border-y border-r border-[#a67a32] shadow-[1px_2px_4px_rgba(74,44,8,0.28)] cursor-pointer transition-all hover:brightness-105 active:scale-95"
              style={{
                background: 'linear-gradient(90deg, #bd8d3d 0%, #d4a654 100%)',
              }}
            >
              <span
                className="block text-[10.5px] sm:text-[12px] font-bold text-[#52330d] tracking-wide leading-none"
                style={{ writingMode: 'vertical-rl' }}
              >
                Rules
              </span>
            </button>

            {SEATS.map((seat) => {
              const isRevealed = phase === 'REVEAL';
              const isWinSeat = isRevealed && winner === seat;
              const isDimmed = isRevealed && winner !== seat;

              return (
                <button
                  key={seat}
                  type="button"
                  onClick={() => handlePlaceBet(seat)}
                  aria-label={`Bet on Throne ${seat}`}
                  className={`relative w-full h-full min-h-0 max-h-[170px] sm:max-h-[140px] flex items-center justify-center p-0.5 cursor-pointer transition-all duration-200 focus-visible:outline-2 focus-visible:outline-[#7c4d12] rounded-lg ${
                    phase === 'BETTING'
                      ? 'hover:-translate-y-1 active:scale-95'
                      : ''
                  } ${isWinSeat ? 'scale-105 z-20' : ''}`}
                >
                  <img
                    src={SEAT_CONFIG[seat].throneImg}
                    alt={`Royal Throne ${seat}`}
                    referrerPolicy="no-referrer"
                    draggable={false}
                    className={`w-full h-full object-contain object-center transition-all duration-300 ${
                      isDimmed
                        ? 'brightness-50 opacity-75'
                        : isWinSeat
                        ? 'drop-shadow-[0_0_14px_rgba(255,225,110,0.95)]'
                        : 'drop-shadow-[0_4px_6px_rgba(88,52,10,0.3)]'
                    }`}
                  />
                </button>
              );
            })}
          </section>

          {/* ================= 3 BETTING BOXES (A, B, C) ================= */}
          <section
            aria-label="Betting Boxes"
            className="relative grid grid-cols-3 gap-2 sm:gap-2.5 px-2.5 pb-1.5 z-20 shrink-0"
          >
            {SEATS.map((seat) => {
              const isRevealed = phase === 'REVEAL';
              const isWinSeat = isRevealed && winner === seat;
              const isDimmed = isRevealed && winner !== seat;
              const mult = config.multipliers[seat];

              return (
                <button
                  key={seat}
                  ref={(el) => {
                    seatBoxRefs.current[seat] = el;
                  }}
                  type="button"
                  onClick={() => handlePlaceBet(seat)}
                  aria-label={`Seat ${seat}, Pot ${formatCoins(pots[seat])}, Your bet ${formatCoins(userBets[seat])}`}
                  className={`relative rounded-[5px] overflow-hidden border transition-all duration-200 text-center cursor-pointer focus-visible:outline-2 focus-visible:outline-[#7c4d12] ${
                    isWinSeat
                      ? 'border-[#fff1a8] winner-seat-glow z-20'
                      : 'border-[#c59a4d] shadow-[0_2px_4px_rgba(82,50,12,0.18)]'
                  } ${
                    phase === 'BETTING'
                      ? 'hover:brightness-[1.03] active:scale-[0.98]'
                      : ''
                  }`}
                >
                  {/* Floating Win Payout Badge */}
                  {isWinSeat && lastWinAmount > 0 && (
                    <div className="pointer-events-none absolute left-1/2 -top-1 z-40 animate-win-float whitespace-nowrap">
                      <span className="px-2 py-0.5 rounded-full bg-[#24b838] text-white text-[12px] sm:text-[13px] font-extrabold shadow-[0_2px_8px_rgba(0,0,0,0.35)] border border-[#b4f8be] tabular-nums">
                        +{formatCoins(lastWinAmount)}
                      </span>
                    </div>
                  )}

                  {/* Top Gold Header Band */}
                  <div
                    className={`py-2 sm:py-2.5 flex items-center justify-center gap-1.5 transition-colors ${
                      isWinSeat
                        ? 'bg-gradient-to-b from-[#f0c56c] to-[#e4b354]'
                        : 'bg-[#d5a858]'
                    }`}
                  >
                    <span className="text-white text-[17px] sm:text-[20px] font-medium leading-none tracking-wide drop-shadow-[0_1px_1px_rgba(0,0,0,0.15)]">
                      {seat}
                    </span>
                    {config.showMultipliersOnBoard && (
                      <span className="text-[11px] sm:text-[12px] font-extrabold text-[#fff4c2] tabular-nums drop-shadow-[0_1px_1px_rgba(0,0,0,0.28)]">
                        ×{mult}
                      </span>
                    )}
                  </div>

                  {/* Middle Pot Band */}
                  <div className="py-1.5 sm:py-2 bg-[#f8e4bc] border-b border-[#d6b370]">
                    <span className="text-[12.5px] sm:text-[14.5px] font-bold text-[#5e3d16] tabular-nums whitespace-nowrap">
                      Pot: {formatCoins(pots[seat])}
                    </span>
                  </div>

                  {/* Bottom Your Bet Band */}
                  <div className="py-1.5 sm:py-2 bg-[#f8e4bc]">
                    <span className="text-[12.5px] sm:text-[14.5px] font-bold text-[#9c259b] tabular-nums whitespace-nowrap">
                      You: {formatCoins(userBets[seat])}
                    </span>
                  </div>

                  {/* Losing Seat Dimming Veil */}
                  {isDimmed && (
                    <div className="pointer-events-none absolute inset-0 bg-black/45 transition-opacity duration-300" />
                  )}
                </button>
              );
            })}
          </section>

          {/* ================= RESULT STRIP ================= */}
          <button
            type="button"
            dir="ltr"
            onClick={() => {
              soundFX.playChipSelect();
              setShowHistory(true);
            }}
            aria-label="Open Game History"
            className="w-full bg-[#f5e4c2] hover:bg-[#f8ead0] transition-colors py-1.5 px-2.5 flex items-center justify-between gap-1.5 cursor-pointer shrink-0 z-20"
          >
            <span className="text-[12px] sm:text-[13.5px] font-extrabold text-[#8e1c24] shrink-0 tracking-tight">
              Result:
            </span>

            <div className="flex-1 flex items-center justify-between gap-[2px] sm:gap-1 min-w-0">
              {visibleResults.map((item, idx) => {
                const seatInfo = SEAT_CONFIG[item.winner];
                return (
                  <div
                    key={`${item.round}-${idx}`}
                    title={`Round ${item.round}: Seat ${item.winner}`}
                    className="relative flex flex-col items-center justify-center shrink-0"
                  >
                    {idx === 0 && (
                      <span className="absolute -top-[7px] left-1/2 -translate-x-1/2 text-[7px] sm:text-[8.5px] font-black text-[#a62d21] leading-none tracking-tighter z-10">
                        NEW
                      </span>
                    )}
                    <div
                      className="relative w-[21px] h-[21px] min-[390px]:w-[24px] min-[390px]:h-[24px] sm:w-[27px] sm:h-[27px] rounded-full bg-white shadow-[0_1px_2px_rgba(88,52,12,0.24)] flex items-center justify-center p-[2px] sm:p-[2.5px] border"
                      style={{ borderColor: seatInfo.accentColor }}
                    >
                      <img
                        src={seatInfo.throneImg}
                        alt={`Winner Seat ${item.winner}`}
                        referrerPolicy="no-referrer"
                        draggable={false}
                        className="w-full h-full object-contain"
                      />
                      <span
                        className="absolute -bottom-[3px] -right-[3px] w-[11px] h-[11px] sm:w-[12px] sm:h-[12px] rounded-full text-[7.5px] sm:text-[8.5px] font-black text-white flex items-center justify-center leading-none shadow-xs"
                        style={{ backgroundColor: seatInfo.accentColor }}
                      >
                        {item.winner}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </button>

          {/* ================= MIDDLE GOLD BREATHING SPACE ================= */}
          <div className="flex-[0.22] min-h-[8px] sm:flex-[0.42]" />

          {/* ================= BOTTOM PLAYER & CHIP FOOTER ================= */}
          <footer
            className="w-full px-2 sm:px-2.5 pt-2 pb-2 shrink-0 z-20"
            style={{
              background: 'linear-gradient(180deg, #deb460 0%, #d2a450 100%)',
            }}
          >
            {/* Row 1: Player Avatar + Name + User ID */}
            <div className="flex items-center justify-between mb-1.5 gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <img
                  src="/assets/hd/avatar-player.png"
                  alt={`${config.playerName} avatar`}
                  referrerPolicy="no-referrer"
                  draggable={false}
                  className="w-[26px] h-[26px] sm:w-[30px] sm:h-[30px] rounded-full object-cover shadow-[0_1px_3px_rgba(0,0,0,0.3)] shrink-0"
                />
                <span className="text-[13px] sm:text-[15px] font-medium text-[#f9f0dc] truncate drop-shadow-[0_1px_1px_rgba(92,58,12,0.35)]">
                  {config.playerName}
                </span>
              </div>
              <span className="text-[12px] sm:text-[14.5px] font-medium text-[#f9f0dc] tabular-nums whitespace-nowrap drop-shadow-[0_1px_1px_rgba(92,58,12,0.35)]">
                User ID: {config.userId}
              </span>
            </div>

            {/* Row 2: Custom Coin Balance + Top Up + 4 Silver Chips + History Clock */}
            <div className="flex items-center justify-between gap-1 sm:gap-1.5">
              {/* Balance & Top Up */}
              <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
                <img
                  src={activeCoinIconSrc}
                  alt="Coins"
                  referrerPolicy="no-referrer"
                  draggable={false}
                  className="w-[22px] h-[22px] min-[390px]:w-[25px] min-[390px]:h-[25px] sm:w-[28px] sm:h-[28px] object-contain shrink-0 drop-shadow-[0_1px_2px_rgba(0,0,0,0.22)]"
                />
                <span className="text-[13px] min-[390px]:text-[14px] sm:text-[16px] font-extrabold text-[#ffea2e] tabular-nums drop-shadow-[0_1px_2px_rgba(110,66,0,0.65)]">
                  {formatCoins(balance)}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    soundFX.playChipSelect();
                    setShowTopUp(true);
                  }}
                  className="ml-0.5 text-[11.5px] min-[390px]:text-[13px] sm:text-[14.5px] font-bold text-[#6c4814] hover:text-[#4b3009] active:scale-95 transition-all cursor-pointer whitespace-nowrap"
                >
                  Top Up
                </button>
              </div>

              {/* 4 Vector Silver Betting Chips + History Clock */}
              <div className="flex items-center gap-1 min-[390px]:gap-1.5 sm:gap-2 shrink-0">
                {config.chipValues.map((chipVal, idx) => {
                  const isSelected = selectedChipIndex === idx;
                  return (
                    <button
                      key={idx}
                      ref={(el) => {
                        chipRefs.current[idx] = el;
                      }}
                      type="button"
                      onClick={() => handleSelectChip(idx)}
                      aria-label={`Select ${formatCoins(chipVal)} chip`}
                      aria-pressed={isSelected}
                      className={`relative w-[31px] h-[31px] min-[390px]:w-[35px] min-[390px]:h-[35px] sm:w-[39px] sm:h-[39px] rounded-full cursor-pointer transition-all duration-150 focus-visible:outline-2 focus-visible:outline-white ${
                        isSelected
                          ? '-translate-y-1 scale-[1.08] ring-2 ring-[#fff199] shadow-[0_4px_10px_rgba(255,230,110,0.85)]'
                          : 'opacity-95 hover:opacity-100 hover:-translate-y-0.5 active:scale-95 drop-shadow-[0_2px_3px_rgba(0,0,0,0.22)]'
                      }`}
                    >
                      <SilverChipSvg value={chipVal} />
                    </button>
                  );
                })}

                <button
                  type="button"
                  onClick={() => {
                    soundFX.playChipSelect();
                    setShowHistory(true);
                  }}
                  aria-label="Open Game History"
                  className="w-[31px] h-[31px] min-[390px]:w-[35px] min-[390px]:h-[35px] sm:w-[39px] sm:h-[39px] rounded-full cursor-pointer transition-transform hover:scale-105 active:scale-95 focus-visible:outline-2 focus-visible:outline-white drop-shadow-[0_2px_3px_rgba(0,0,0,0.2)]"
                >
                  <HistoryClockSvg />
                </button>
              </div>
            </div>
          </footer>
        </div>

        {/* ================= FLYING HD BETTING CHIPS LAYER ================= */}
        <div className="pointer-events-none absolute inset-0 z-30 overflow-hidden">
          {flyingChips.map((fc) => (
            <div
              key={fc.id}
              className="absolute w-8 h-8 -ml-4 -mt-4 rounded-full animate-chip-fly drop-shadow-[0_3px_6px_rgba(0,0,0,0.35)]"
              style={
                {
                  left: `${fc.startX}px`,
                  top: `${fc.startY}px`,
                  '--tx': `${fc.tx}px`,
                  '--ty': `${fc.ty}px`,
                } as React.CSSProperties
              }
            >
              <SilverChipSvg value={fc.value} />
            </div>
          ))}
        </div>

        {/* ================= CONNECTING OVERLAY ================= */}
        {phase === 'CONNECTING' && (
          <div
            className="pointer-events-none absolute inset-x-[5.2%] top-[47%] z-30 py-4 flex items-center justify-center"
            style={{
              background:
                'linear-gradient(90deg, rgba(15,12,8,0.42) 0%, rgba(12,10,6,0.84) 50%, rgba(15,12,8,0.42) 100%)',
            }}
          >
            <span className="text-white text-[16px] sm:text-[18px] font-medium tracking-wide drop-shadow-[0_1px_3px_rgba(0,0,0,0.75)]">
              Connecting with server...
            </span>
          </div>
        )}

        {/* ================= SUBTLE TOAST MESSAGE ================= */}
        {toastMsg && (
          <div className="pointer-events-none absolute inset-x-[12%] top-[46%] z-40 flex justify-center">
            <div className="px-4 py-2 rounded-lg bg-black/80 text-[#ffefc2] text-[13px] font-semibold shadow-lg border border-[#d6a84e]/60">
              {toastMsg}
            </div>
          </div>
        )}

        {/* ================= TOP 3 ROUND WINNERS (2 SECONDS CENTER OVERLAY) ================= */}
        {phase === 'REVEAL' && roundTopWinners && (
          <RoundTopWinnersCard
            data={roundTopWinners}
            currentPlayerId={playerId}
            coinIconUrl={activeCoinIconSrc}
            onDismiss={dismissTopWinnersCard}
          />
        )}

        {/* ================= PLAYER WIN CELEBRATION CARD ================= */}
        {phase === 'REVEAL' && !roundTopWinners && winBanner && (
          <WinResultCard
            data={winBanner}
            playerName={config.playerName}
            coinIconUrl={activeCoinIconSrc}
            onDismiss={() => setWinBanner(null)}
          />
        )}

        {/* ================= ENHANCED ORNATE CARVED GOLD FRAME OVERLAY ================= */}
        <img
          src="/assets/hd/gold-frame.png"
          alt=""
          aria-hidden="true"
          referrerPolicy="no-referrer"
          draggable={false}
          className="pointer-events-none absolute inset-0 w-full h-full object-fill z-40"
        />

        {/* ================= FULL-SHEET MODALS ================= */}
        <GameHistoryModal
          open={showHistory}
          history={history}
          onClose={() => setShowHistory(false)}
        />

        <LeaderboardModal
          open={showLeaderboard}
          apiBase={apiBase}
          serverConnected={serverConnected}
          currentPlayerId={playerId}
          currentPlayerName={config.playerName}
          currentBalance={balance}
          currentTotalPayouts={stats.totalPayouts}
          currentRoundsPlayed={stats.roundsPlayed}
          coinIconUrl={activeCoinIconSrc}
          onClose={() => setShowLeaderboard(false)}
        />

        <RulesModal
          open={showRules}
          multipliers={config.multipliers}
          onClose={() => setShowRules(false)}
        />

        <TopUpModal
          open={showTopUp}
          balance={balance}
          coinIconUrl={activeCoinIconSrc}
          onAddCoins={handleAddCoins}
          onClose={() => setShowTopUp(false)}
        />

        <MenuModal
          open={showMenu}
          soundEnabled={soundEnabled}
          roundDuration={config.roundDuration}
          onToggleSound={handleToggleSound}
          onChangeDuration={(sec) => {
            handleConfigUpdate((prev) => ({ ...prev, roundDuration: sec }));
          }}
          onReconnect={handleReconnect}
          onResetSession={handleResetSession}
          onClose={() => setShowMenu(false)}
        />
      </div>
    </main>
  );
}
