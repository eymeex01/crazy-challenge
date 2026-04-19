const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const Chess = require('chess.js').Chess;
const { questions, teams, higherLowerQuestions } = require('./data');

const app = express();
app.use(cors());

const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  }
});

let sessionState = {
  currentQuestionId: null,
  isBuzzActive: false,
  buzzedTeamId: null,
  activeMinigame: null,
  minigameStats: {},
  teamCount: 2,
  expandedCategory: null,
  currentHLQuestion: null,
  hlChoices: {}, // { teamId: 'higher' | 'lower' }
  hlShowAnswer: false,
  tttBoard: Array(9).fill(null),
  tttTurn: null,
  tttTeams: [], // [teamIdX, teamIdO]
  tttWinner: null,
  tttWinningLine: null,
  chessFen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
  chessTurn: null,
  chessTeams: [], // [teamIdWhite, teamIdBlack]
  chessWinner: null,
  guessActive: false,
  guessPhase: 'setup', // 'setup' or 'playing'
  guessTargets: {}, // teamId -> "1234"
  guessHistory: {}, // teamId -> [{guess: "1234", results: ["green", "gray", ...]}, ...]
  guessTeams: [], // [team1, team2]
  guessWinner: null,
  guessTimer: 45,
  theme: 'default', // 'default', 'alert', 'disco', 'victory'
  showStats: false,
  globalStats: {
    mostPointsInOneGo: { teamId: null, points: 0, category: '' },
    gameVictories: teams.reduce((acc, t) => ({ ...acc, [t.id]: 0 }), {})
  },
  scores: teams.reduce((acc, t) => ({ ...acc, [t.id]: 0 }), {}),
  pointsAwarded: false
};

function checkTTTWinner(board) {
  const lines = [
    [0, 1, 2], [3, 4, 5], [6, 7, 8], // Rows
    [0, 3, 6], [1, 4, 7], [2, 5, 8], // Cols
    [0, 4, 8], [2, 4, 6]             // Diagonals
  ];
  for (let line of lines) {
    const [a, b, c] = line;
    if (board[a] && board[a] === board[b] && board[a] === board[c]) {
      return { symbol: board[a], line };
    }
  }
  return board.includes(null) ? null : { symbol: 'draw' };
}

io.on('connection', (socket) => {
  console.log('User connected:', socket.id);

  // Send initial state to newly connected client
  socket.emit('session_update', sessionState);
  socket.emit('questions_update', questions);
  socket.emit('teams_update', teams);

  socket.on('moderator:next_question', (questionId) => {
    sessionState.currentQuestionId = questionId;
    sessionState.isBuzzActive = questionId !== null;
    sessionState.buzzedTeamId = null;
    sessionState.showAnswer = false;
    sessionState.pointsAwarded = false;
    io.emit('session_update', sessionState);
  });

  socket.on('moderator:reveal_answer', () => {
    sessionState.showAnswer = true;
    io.emit('session_update', sessionState);
  });

  socket.on('team:buzz', (teamId) => {
    if (sessionState.isBuzzActive && !sessionState.buzzedTeamId) {
      sessionState.isBuzzActive = false;
      sessionState.buzzedTeamId = teamId;
      sessionState.pointsAwarded = false;
      io.emit('session_update', sessionState);
    }
  });

  socket.on('moderator:award_points', ({ teamId, points }) => {
    sessionState.scores[teamId] += points;
    // Record for Hall of Fame
    if (points > sessionState.globalStats.mostPointsInOneGo.points) {
      const q = questions.find(q => q.id === sessionState.currentQuestionId);
      sessionState.globalStats.mostPointsInOneGo = { teamId, points, category: q?.category || 'Game' };
    }
    sessionState.globalStats.gameVictories[teamId]++;
    sessionState.isBuzzActive = false;
    sessionState.pointsAwarded = true;
    io.emit('session_update', sessionState);
  });

  socket.on('moderator:reset_buzz', () => {
    sessionState.isBuzzActive = true;
    sessionState.buzzedTeamId = null;
    sessionState.pointsAwarded = false;
    io.emit('session_update', sessionState);
  });

  socket.on('moderator:change_theme', (newTheme) => {
    sessionState.theme = newTheme;
    io.emit('session_update', sessionState);
  });

  socket.on('moderator:toggle_stats', () => {
    sessionState.showStats = !sessionState.showStats;
    io.emit('session_update', sessionState);
  });

  socket.on('moderator:start_minigame', (gameName) => {
    sessionState.activeMinigame = gameName;
    sessionState.isBuzzActive = false;
    sessionState.buzzedTeamId = null;
    sessionState.currentQuestionId = null;
    sessionState.minigameStats = {}; // Reset des stats en direct
    io.emit('session_update', sessionState);
  });

  socket.on('moderator:stop_minigame', () => {
    sessionState.activeMinigame = null;
    sessionState.minigameStats = {};
    sessionState.currentHLQuestion = null;
    sessionState.hlChoices = {};
    sessionState.hlShowAnswer = false;
    sessionState.tttBoard = Array(9).fill(null);
    sessionState.tttTurn = null;
    sessionState.tttWinner = null;
    sessionState.tttWinningLine = null;
    sessionState.chessFen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
    sessionState.chessTurn = null;
    sessionState.chessWinner = null;
    io.emit('session_update', sessionState);
  });

  socket.on('moderator:start_chess', ({ team1, team2 }) => {
    sessionState.activeMinigame = 'chess';
    sessionState.chessFen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
    sessionState.chessTeams = [team1, team2];
    sessionState.chessTurn = team1;
    sessionState.chessWinner = null;
    sessionState.isBuzzActive = false;
    sessionState.currentQuestionId = null;
    io.emit('session_update', sessionState);
  });

  socket.on('team:chess_move', ({ teamId, move }) => {
    if (sessionState.activeMinigame === 'chess' && 
        sessionState.chessTurn === teamId && 
        !sessionState.chessWinner) {
      
      const game = new Chess(sessionState.chessFen);
      try {
        const result = game.move(move);
        if (result) {
          sessionState.chessFen = game.fen();
          
          if (game.isCheckmate()) {
            sessionState.chessWinner = teamId;
            sessionState.scores[teamId] += 25; // Prestige victory!
            sessionState.globalStats.gameVictories[teamId]++;
            sessionState.chessTurn = null;
          } else if (game.isDraw() || game.isStalemate() || game.isThreefoldRepetition()) {
            sessionState.chessWinner = 'draw';
            sessionState.chessTurn = null;
          } else {
            sessionState.chessTurn = teamId === sessionState.chessTeams[0] ? sessionState.chessTeams[1] : sessionState.chessTeams[0];
          }
          
          io.emit('session_update', sessionState);
        }
      } catch (e) {
        console.error("Invalid chess move:", e);
      }
    }
  });

  let guessInterval = null;

  socket.on('moderator:start_guess', ({ team1, team2 }) => {
    if (guessInterval) clearInterval(guessInterval);
    sessionState.activeMinigame = 'guess_number';
    sessionState.guessActive = true;
    sessionState.guessPhase = 'setup';
    sessionState.guessTeams = [team1, team2];
    sessionState.guessTargets = {};
    sessionState.guessHistory = { [team1]: [], [team2]: [] };
    sessionState.guessWinner = null;
    sessionState.guessTimer = 45;
    io.emit('session_update', sessionState);
  });

  socket.on('team:set_target', ({ teamId, target }) => {
    if (sessionState.activeMinigame === 'guess_number' && sessionState.guessPhase === 'setup') {
      sessionState.guessTargets[teamId] = target;
      
      const bothSet = sessionState.guessTeams.every(tid => sessionState.guessTargets[tid]);
      if (bothSet) {
        sessionState.guessPhase = 'playing';
        sessionState.guessTimer = 45;
        
        // Start Timer
        guessInterval = setInterval(() => {
          if (sessionState.activeMinigame !== 'guess_number' || sessionState.guessWinner) {
            clearInterval(guessInterval);
            return;
          }
          
          sessionState.guessTimer--;
          
          if (sessionState.guessTimer <= 0) {
            clearInterval(guessInterval);
            // Time's up! Calculate partial points
            sessionState.guessWinner = 'timeout';
            sessionState.guessTeams.forEach(tid => {
              const history = sessionState.guessHistory[tid];
              if (history.length > 0) {
                // Find best guess (most points)
                let bestScore = 0;
                history.forEach(h => {
                  let score = 0;
                  h.results.forEach(r => {
                    if (r === 'green') score += 3;
                    if (r === 'yellow') score += 1;
                  });
                  if (score > bestScore) bestScore = score;
                });
                sessionState.scores[tid] += bestScore;
              }
            });
          }
          io.emit('session_update', sessionState);
        }, 1000);
      }
      io.emit('session_update', sessionState);
    }
  });

  socket.on('team:guess_number', ({ teamId, guess }) => {
    if (sessionState.activeMinigame === 'guess_number' && 
        sessionState.guessPhase === 'playing' && 
        !sessionState.guessWinner) {
      
      const opponentId = sessionState.guessTeams.find(tid => tid !== teamId);
      const target = sessionState.guessTargets[opponentId];
      
      if (!target) return;

      const results = Array(4).fill('gray');
      const targetArr = target.split('');
      const guessArr = guess.split('');
      const usedInTarget = Array(4).fill(false);
      const usedInGuess = Array(4).fill(false);

      for (let i = 0; i < 4; i++) {
        if (guessArr[i] === targetArr[i]) {
          results[i] = 'green';
          usedInTarget[i] = true;
          usedInGuess[i] = true;
        }
      }

      for (let i = 0; i < 4; i++) {
        if (usedInGuess[i]) continue;
        for (let j = 0; j < 4; j++) {
          if (!usedInTarget[j] && guessArr[i] === targetArr[j]) {
            results[i] = 'yellow';
            usedInTarget[j] = true;
            break;
          }
        }
      }

      sessionState.guessHistory[teamId].unshift({ guess, results });

      if (guess === target) {
        sessionState.guessWinner = teamId;
        sessionState.scores[teamId] += 15;
        sessionState.globalStats.gameVictories[teamId]++;
        if (guessInterval) clearInterval(guessInterval);
      }

      io.emit('session_update', sessionState);
    }
  });

  socket.on('moderator:start_ttt', ({ team1, team2 }) => {
    sessionState.activeMinigame = 'tictactoe';
    sessionState.tttBoard = Array(9).fill(null);
    sessionState.tttTeams = [team1, team2];
    sessionState.tttTurn = team1;
    sessionState.tttWinner = null;
    sessionState.tttWinningLine = null;
    sessionState.isBuzzActive = false;
    sessionState.currentQuestionId = null;
    io.emit('session_update', sessionState);
  });

  socket.on('team:ttt_move', ({ teamId, index }) => {
    if (sessionState.activeMinigame === 'tictactoe' && 
        sessionState.tttTurn === teamId && 
        sessionState.tttBoard[index] === null &&
        !sessionState.tttWinner) {
      
      const symbol = teamId === sessionState.tttTeams[0] ? 'X' : 'O';
      sessionState.tttBoard[index] = symbol;
      
      const result = checkTTTWinner(sessionState.tttBoard);
      if (result) {
        if (result.symbol === 'draw') {
          sessionState.tttWinner = 'draw';
        } else {
          sessionState.tttWinner = result.symbol === 'X' ? sessionState.tttTeams[0] : sessionState.tttTeams[1];
          sessionState.tttWinningLine = result.line;
          sessionState.scores[sessionState.tttWinner] += 10;
          sessionState.globalStats.gameVictories[sessionState.tttWinner]++;
        }
        sessionState.tttTurn = null;
      } else {
        sessionState.tttTurn = teamId === sessionState.tttTeams[0] ? sessionState.tttTeams[1] : sessionState.tttTeams[0];
      }
      
      io.emit('session_update', sessionState);
    }
  });

  socket.on('moderator:start_higher_lower', () => {
    const randomQuestion = higherLowerQuestions[Math.floor(Math.random() * higherLowerQuestions.length)];
    sessionState.activeMinigame = 'higher_lower';
    sessionState.currentHLQuestion = randomQuestion;
    sessionState.hlChoices = {};
    sessionState.hlShowAnswer = false;
    sessionState.isBuzzActive = false;
    sessionState.buzzedTeamId = null;
    sessionState.currentQuestionId = null;
    io.emit('session_update', sessionState);
  });

  socket.on('team:submit_hl_choice', ({ teamId, choice }) => {
    if (sessionState.activeMinigame === 'higher_lower' && !sessionState.hlShowAnswer) {
      sessionState.hlChoices[teamId] = choice;
      io.emit('session_update', sessionState);
    }
  });

  socket.on('moderator:reveal_hl', () => {
    if (sessionState.activeMinigame === 'higher_lower' && sessionState.currentHLQuestion) {
      sessionState.hlShowAnswer = true;
      const correctAnswer = sessionState.currentHLQuestion.answer;
      
      // Award 5 points to teams that guessed correctly
      Object.entries(sessionState.hlChoices).forEach(([teamId, choice]) => {
        if (choice === correctAnswer) {
          sessionState.scores[teamId] += 5;
        }
      });
      
      io.emit('session_update', sessionState);
    }
  });

  socket.on('team:minigame_state', ({ teamId, state }) => {
    sessionState.minigameStats[teamId] = state;
    io.emit('session_update', sessionState);
  });

  socket.on('team:minigame_score', ({ teamId, score }) => {
    if (sessionState.scores[teamId] !== undefined) {
      sessionState.scores[teamId] += score;
      io.emit('session_update', sessionState);
    }
  });

  socket.on('moderator:set_team_count', (count) => {
    if (count >= 2 && count <= 4) {
      sessionState.teamCount = count;
      io.emit('session_update', sessionState);
    }
  });

  socket.on('moderator:reset_scores', () => {
    console.log('Resetting full session...');
    Object.keys(sessionState.scores).forEach(teamId => {
      sessionState.scores[teamId] = 0;
    });
    sessionState.currentQuestionId = null;
    sessionState.activeMinigame = null;
    sessionState.isBuzzActive = false;
    sessionState.buzzedTeamId = null;
    sessionState.showAnswer = false;
    sessionState.minigameStats = {};
    sessionState.globalStats = {
      mostPointsInOneGo: { teamId: null, points: 0, category: '' },
      gameVictories: teams.reduce((acc, t) => ({ ...acc, [t.id]: 0 }), {})
    };
    sessionState.showStats = false;
    sessionState.theme = 'default';
    sessionState.pointsAwarded = false;
    io.emit('session_update', sessionState);
  });

  socket.on('moderator:toggle_category', (category) => {
    sessionState.expandedCategory = sessionState.expandedCategory === category ? null : category;
    io.emit('session_update', sessionState);
  });

  socket.on('team:minigame_finish', (data) => {
    const { teamId } = data || {};
    if (teamId && sessionState.minigameStats[teamId]) {
      delete sessionState.minigameStats[teamId];
      io.emit('session_update', sessionState);
    }
  });

  socket.on('team:send_emoji', ({ teamId, emoji }) => {
    io.emit('emoji_broadcast', { teamId, emoji });
  });

  socket.on('disconnect', () => {
    console.log('User disconnected:', socket.id);
  });
});

const PORT = 3000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Backend server running on http://localhost:${PORT}`);
});
