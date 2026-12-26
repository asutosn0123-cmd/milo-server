const GAME_TYPES = [
  'tic_tac_toe',
  'draw_guess',
  'rps',
  'quiz',
  'candy_match',
  'connect4',
  'word_scramble',
  'carrom',
];

const DRAW_WORDS = [
  { word: 'apple', category: 'Food' },
  { word: 'pizza', category: 'Food' },
  { word: 'banana', category: 'Food' },
  { word: 'burger', category: 'Food' },
  { word: 'ice cream', category: 'Food' },
  { word: 'cake', category: 'Food' },
  { word: 'coffee', category: 'Drink' },
  { word: 'cat', category: 'Animal' },
  { word: 'dog', category: 'Animal' },
  { word: 'elephant', category: 'Animal' },
  { word: 'penguin', category: 'Animal' },
  { word: 'butterfly', category: 'Animal' },
  { word: 'dolphin', category: 'Animal' },
  { word: 'turtle', category: 'Animal' },
  { word: 'rocket', category: 'Space' },
  { word: 'moon', category: 'Space' },
  { word: 'planet', category: 'Space' },
  { word: 'alien', category: 'Space' },
  { word: 'guitar', category: 'Music' },
  { word: 'drum', category: 'Music' },
  { word: 'headphones', category: 'Tech' },
  { word: 'phone', category: 'Tech' },
  { word: 'laptop', category: 'Tech' },
  { word: 'camera', category: 'Tech' },
  { word: 'robot', category: 'Tech' },
  { word: 'bicycle', category: 'Vehicle' },
  { word: 'car', category: 'Vehicle' },
  { word: 'airplane', category: 'Vehicle' },
  { word: 'boat', category: 'Vehicle' },
  { word: 'train', category: 'Vehicle' },
  { word: 'house', category: 'Place' },
  { word: 'castle', category: 'Place' },
  { word: 'volcano', category: 'Nature' },
  { word: 'rainbow', category: 'Nature' },
  { word: 'mountain', category: 'Nature' },
  { word: 'tree', category: 'Nature' },
  { word: 'cactus', category: 'Nature' },
  { word: 'flower', category: 'Nature' },
  { word: 'cloud', category: 'Nature' },
  { word: 'sun', category: 'Nature' },
  { word: 'umbrella', category: 'Object' },
  { word: 'glasses', category: 'Object' },
  { word: 'crown', category: 'Object' },
  { word: 'key', category: 'Object' },
  { word: 'watch', category: 'Object' },
  { word: 'balloon', category: 'Object' },
  { word: 'star', category: 'Shape' },
  { word: 'heart', category: 'Shape' },
  { word: 'diamond', category: 'Shape' },
  { word: 'snowman', category: 'Season' },
  { word: 'ghost', category: 'Fun' },
  { word: 'smile', category: 'Fun' },
];

const QUIZ_QUESTIONS = [
  {
    q: 'Which planet is known as the Red Planet?',
    options: ['Venus', 'Mars', 'Jupiter', 'Saturn'],
    answer: 1,
  },
  {
    q: 'How many continents are there on Earth?',
    options: ['5', '6', '7', '8'],
    answer: 2,
  },
  {
    q: 'Which ocean is the largest on Earth?',
    options: ['Atlantic', 'Indian', 'Arctic', 'Pacific'],
    answer: 3,
  },
  {
    q: 'What is the capital of Japan?',
    options: ['Osaka', 'Seoul', 'Tokyo', 'Kyoto'],
    answer: 2,
  },
  {
    q: 'How many players are on a soccer team on the field?',
    options: ['9', '10', '11', '12'],
    answer: 2,
  },
  {
    q: 'Which animal is the fastest on land?',
    options: ['Lion', 'Cheetah', 'Horse', 'Leopard'],
    answer: 1,
  },
  {
    q: 'What gas do plants absorb from the air?',
    options: ['Oxygen', 'Nitrogen', 'Carbon Dioxide', 'Helium'],
    answer: 2,
  },
  {
    q: 'Who painted the Mona Lisa?',
    options: ['Picasso', 'Van Gogh', 'Leonardo da Vinci', 'Monet'],
    answer: 2,
  },
  {
    q: 'Which country is famous for the Taj Mahal?',
    options: ['Egypt', 'India', 'Thailand', 'Italy'],
    answer: 1,
  },
  {
    q: 'How many minutes are in 2 hours?',
    options: ['90', '100', '120', '150'],
    answer: 2,
  },
  {
    q: 'What is the boiling point of water in Celsius?',
    options: ['50°C', '80°C', '100°C', '120°C'],
    answer: 2,
  },
  {
    q: 'Which instrument has 88 keys?',
    options: ['Guitar', 'Piano', 'Violin', 'Flute'],
    answer: 1,
  },
  {
    q: 'Which fruit is known as the "King of Fruits" in South Asia?',
    options: ['Apple', 'Mango', 'Orange', 'Grapes'],
    answer: 1,
  },
  {
    q: 'How many sides does a hexagon have?',
    options: ['5', '6', '7', '8'],
    answer: 1,
  },
  {
    q: 'Which element has the chemical symbol "O"?',
    options: ['Gold', 'Osmium', 'Oxygen', 'Olive'],
    answer: 2,
  },
  {
    q: 'What is the hardest natural substance on Earth?',
    options: ['Iron', 'Diamond', 'Quartz', 'Gold'],
    answer: 1,
  },
  {
    q: 'Which sport uses a shuttlecock?',
    options: ['Tennis', 'Badminton', 'Squash', 'Cricket'],
    answer: 1,
  },
  {
    q: 'In what direction does the sun rise?',
    options: ['North', 'South', 'East', 'West'],
    answer: 2,
  },
  {
    q: 'Which mammal can fly?',
    options: ['Penguin', 'Bat', 'Ostrich', 'Whale'],
    answer: 1,
  },
  {
    q: 'How many colors are in a rainbow?',
    options: ['5', '6', '7', '8'],
    answer: 2,
  },
  {
    q: 'Which organ pumps blood through the human body?',
    options: ['Lungs', 'Brain', 'Heart', 'Liver'],
    answer: 2,
  },
  {
    q: 'What is 15 × 4?',
    options: ['45', '50', '60', '75'],
    answer: 2,
  },
  {
    q: 'Which desert is the largest hot desert in the world?',
    options: ['Gobi', 'Thar', 'Sahara', 'Mojave'],
    answer: 2,
  },
  {
    q: 'Which language is primarily spoken in Brazil?',
    options: ['Spanish', 'Portuguese', 'French', 'Italian'],
    answer: 1,
  },
];

function maskWord(word) {
  return String(word)
    .split('')
    .map((ch) => (ch === ' ' ? '  ' : '_'))
    .join(' ');
}

function pickRandomQuizSet(count = 5) {
  const pool = [...QUIZ_QUESTIONS];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, Math.min(count, pool.length));
}

function rpsWinner(p1Pick, p2Pick) {
  if (p1Pick === p2Pick) return 'DRAW';
  if (
    (p1Pick === 'rock' && p2Pick === 'scissors') ||
    (p1Pick === 'paper' && p2Pick === 'rock') ||
    (p1Pick === 'scissors' && p2Pick === 'paper')
  ) {
    return 'P1';
  }
  return 'P2';
}

const GIFT_CATALOG = [
  { id: 'rose', name: 'Rose', emoji: '🌹', cost: 10 },
  { id: 'coffee', name: 'Coffee', emoji: '☕', cost: 25 },
  { id: 'cake', name: 'Cake', emoji: '🎂', cost: 50 },
  { id: 'crown', name: 'Crown', emoji: '👑', cost: 100 },
  { id: 'car', name: 'Sports Car', emoji: '🚗', cost: 250 },
  { id: 'rocket', name: 'Rocket', emoji: '🚀', cost: 500 },
];

const COIN_PACKS = [
  { id: 'starter', label: 'Starter Pack', coins: 100, priceInr: 29, tag: '' },
  { id: 'popular', label: 'Party Pack', coins: 500, priceInr: 99, tag: 'POPULAR' },
  { id: 'pro', label: 'Mega Pack', coins: 1200, priceInr: 199, tag: '' },
  { id: 'royal', label: 'Royal Chest', coins: 3000, priceInr: 399, tag: 'BEST VALUE' },
];

const SCRAMBLE_WORDS = [
  { word: 'planet', category: 'Space' },
  { word: 'rocket', category: 'Space' },
  { word: 'galaxy', category: 'Space' },
  { word: 'mango', category: 'Food' },
  { word: 'pizza', category: 'Food' },
  { word: 'cookie', category: 'Food' },
  { word: 'coffee', category: 'Drink' },
  { word: 'guitar', category: 'Music' },
  { word: 'melody', category: 'Music' },
  { word: 'tiger', category: 'Animal' },
  { word: 'dolphin', category: 'Animal' },
  { word: 'penguin', category: 'Animal' },
  { word: 'castle', category: 'Place' },
  { word: 'island', category: 'Place' },
  { word: 'jungle', category: 'Nature' },
  { word: 'rainbow', category: 'Nature' },
  { word: 'volcano', category: 'Nature' },
  { word: 'thunder', category: 'Nature' },
  { word: 'diamond', category: 'Object' },
  { word: 'compass', category: 'Object' },
  { word: 'lantern', category: 'Object' },
  { word: 'balloon', category: 'Object' },
  { word: 'cricket', category: 'Sport' },
  { word: 'trophy', category: 'Sport' },
  { word: 'puzzle', category: 'Game' },
  { word: 'wizard', category: 'Fun' },
  { word: 'pirate', category: 'Fun' },
  { word: 'dragon', category: 'Fun' },
  { word: 'camera', category: 'Tech' },
  { word: 'laptop', category: 'Tech' },
];

function scrambleWord(word) {
  const letters = String(word).toUpperCase().split('');
  if (letters.length <= 1) return letters.join('');
  for (let attempt = 0; attempt < 12; attempt++) {
    const arr = [...letters];
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    if (arr.join('') !== letters.join('')) return arr.join('');
  }
  return letters.reverse().join('');
}

function pickRandomScrambleSet(count = 5) {
  const pool = [...SCRAMBLE_WORDS];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, Math.min(count, pool.length)).map((item) => ({
    word: item.word,
    category: item.category,
    scrambled: scrambleWord(item.word),
  }));
}

function checkConnect4Winner(board) {
  const ROWS = 6;
  const COLS = 7;
  const idx = (r, c) => r * COLS + c;
  const dirs = [
    [0, 1],
    [1, 0],
    [1, 1],
    [1, -1],
  ];
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const val = board[idx(r, c)];
      if (!val) continue;
      for (const [dr, dc] of dirs) {
        const line = [idx(r, c)];
        let ok = true;
        for (let step = 1; step < 4; step++) {
          const nr = r + dr * step;
          const nc = c + dc * step;
          if (nr < 0 || nr >= ROWS || nc < 0 || nc >= COLS || board[idx(nr, nc)] !== val) {
            ok = false;
            break;
          }
          line.push(idx(nr, nc));
        }
        if (ok) return { winner: val, winLine: line };
      }
    }
  }
  if (board.every((cell) => cell !== null)) {
    return { winner: 'DRAW', winLine: null };
  }
  return { winner: null, winLine: null };
}

const FRAME_CATALOG = [
  { id: 'none', name: 'Classic', cost: 0, grantsVip: false, tag: 'FREE' },
  { id: 'neon_pulse', name: 'Neon Pulse', cost: 100, grantsVip: false, tag: '' },
  { id: 'cyber_mint', name: 'Cyber Mint', cost: 150, grantsVip: false, tag: '' },
  { id: 'sakura', name: 'Sakura Glow', cost: 200, grantsVip: false, tag: '' },
  { id: 'starlight', name: 'Starlight', cost: 300, grantsVip: false, tag: 'POPULAR' },
  { id: 'royal_flame', name: 'Royal Flame', cost: 400, grantsVip: false, tag: '' },
  { id: 'vip_gold', name: 'VIP Gold', cost: 500, grantsVip: true, tag: 'VIP BADGE' },
];

module.exports = {
  GAME_TYPES,
  DRAW_WORDS,
  QUIZ_QUESTIONS,
  SCRAMBLE_WORDS,
  GIFT_CATALOG,
  COIN_PACKS,
  FRAME_CATALOG,
  maskWord,
  pickRandomQuizSet,
  scrambleWord,
  pickRandomScrambleSet,
  checkConnect4Winner,
  rpsWinner,
};
