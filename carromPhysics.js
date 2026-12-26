// Deterministic 2D Carrom physics engine shared by Milo server & matched in Flutter.
const COIN_R = 0.032;
const STRIKER_R = 0.044;
const POCKET_R = 0.058;
const RAIL_MARGIN = 0.02;
const FRICTION = 0.980;
const WALL_BOUNCE = 0.80;
const DISC_BOUNCE = 0.92;
const MAX_SPEED = 1.85;
const MIN_SPEED = 0.012;
const FIXED_DT = 1 / 60;
const MAX_TICKS = 420;

const POCKETS = [
  { x: 0.052, y: 0.052 },
  { x: 0.948, y: 0.052 },
  { x: 0.052, y: 0.948 },
  { x: 0.948, y: 0.948 },
];

const BASELINE_X_MIN = 0.18;
const BASELINE_X_MAX = 0.82;
const BASELINE_Y_X = 0.80; // P1 ('X') bottom baseline
const BASELINE_Y_O = 0.20; // P2 ('O') top baseline

function createInitialCoins() {
  const coins = [];
  let id = 1;
  // Center Red Queen
  coins.push({
    id: `q-${id++}`,
    color: 'queen',
    x: 0.5,
    y: 0.5,
    vx: 0,
    vy: 0,
    r: COIN_R,
    pocketed: false,
  });

  // Inner ring: 6 alternating white/black (3 white, 3 black)
  const innerRadius = COIN_R * 2.12;
  for (let i = 0; i < 6; i++) {
    const angle = (Math.PI * 2 * i) / 6 - Math.PI / 2;
    coins.push({
      id: `c-${id++}`,
      color: i % 2 === 0 ? 'white' : 'black',
      x: Number((0.5 + Math.cos(angle) * innerRadius).toFixed(4)),
      y: Number((0.5 + Math.sin(angle) * innerRadius).toFixed(4)),
      vx: 0,
      vy: 0,
      r: COIN_R,
      pocketed: false,
    });
  }

  // Outer ring: 12 alternating white/black (6 white, 6 black)
  const outerRadius = COIN_R * 4.18;
  for (let i = 0; i < 12; i++) {
    const angle = (Math.PI * 2 * i) / 12 - Math.PI / 2;
    coins.push({
      id: `c-${id++}`,
      color: i % 2 === 0 ? 'black' : 'white',
      x: Number((0.5 + Math.cos(angle) * outerRadius).toFixed(4)),
      y: Number((0.5 + Math.sin(angle) * outerRadius).toFixed(4)),
      vx: 0,
      vy: 0,
      r: COIN_R,
      pocketed: false,
    });
  }

  return coins;
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function resolvePairCollision(a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const distSq = dx * dx + dy * dy;
  const minDist = a.r + b.r;
  if (distSq === 0 || distSq >= minDist * minDist) return;

  const dist = Math.sqrt(distSq);
  const nx = dx / dist;
  const ny = dy / dist;

  // Mass proportional to area (striker is heavier than coins)
  const ma = a.isStriker ? 2.1 : 1.0;
  const mb = b.isStriker ? 2.1 : 1.0;
  const invMa = 1 / ma;
  const invMb = 1 / mb;
  const invSum = invMa + invMb;

  // Positional correction
  const overlap = minDist - dist;
  a.x -= nx * overlap * (invMa / invSum);
  a.y -= ny * overlap * (invMa / invSum);
  b.x += nx * overlap * (invMb / invSum);
  b.y += ny * overlap * (invMb / invSum);

  // Relative velocity along normal
  const rvx = b.vx - a.vx;
  const rvy = b.vy - a.vy;
  const velAlongNormal = rvx * nx + rvy * ny;
  if (velAlongNormal > 0) return;

  const j = (-(1 + DISC_BOUNCE) * velAlongNormal) / invSum;
  a.vx -= j * invMa * nx;
  a.vy -= j * invMa * ny;
  b.vx += j * invMb * nx;
  b.vy += j * invMb * ny;
}

function simulateShot(coinsInput, { turn, strikerX, vx, vy }) {
  const coins = coinsInput.map((c) => ({
    ...c,
    vx: 0,
    vy: 0,
    r: COIN_R,
  }));

  const cleanX = clamp(Number(strikerX) || 0.5, BASELINE_X_MIN, BASELINE_X_MAX);
  const startY = turn === 'O' ? BASELINE_Y_O : BASELINE_Y_X;

  let svx = Number(vx) || 0;
  let svy = Number(vy) || 0;
  const mag = Math.hypot(svx, svy);
  if (mag > MAX_SPEED) {
    svx = (svx / mag) * MAX_SPEED;
    svy = (svy / mag) * MAX_SPEED;
  }

  const striker = {
    id: 'striker',
    color: 'striker',
    x: cleanX,
    y: startY,
    vx: svx,
    vy: svy,
    r: STRIKER_R,
    pocketed: false,
    isStriker: true,
  };

  const bodies = [striker, ...coins.filter((c) => !c.pocketed)];
  const pocketedThisShot = [];
  let foul = false;

  for (let tick = 0; tick < MAX_TICKS; tick++) {
    let anyMoving = false;

    for (const b of bodies) {
      if (b.pocketed) continue;
      b.x += b.vx * FIXED_DT;
      b.y += b.vy * FIXED_DT;

      // Wall collisions
      const minBound = RAIL_MARGIN + b.r;
      const maxBound = 1 - RAIL_MARGIN - b.r;
      if (b.x < minBound) {
        b.x = minBound;
        b.vx = Math.abs(b.vx) * WALL_BOUNCE;
      } else if (b.x > maxBound) {
        b.x = maxBound;
        b.vx = -Math.abs(b.vx) * WALL_BOUNCE;
      }
      if (b.y < minBound) {
        b.y = minBound;
        b.vy = Math.abs(b.vy) * WALL_BOUNCE;
      } else if (b.y > maxBound) {
        b.y = maxBound;
        b.vy = -Math.abs(b.vy) * WALL_BOUNCE;
      }
    }

    // Disc-to-disc collisions
    for (let i = 0; i < bodies.length; i++) {
      if (bodies[i].pocketed) continue;
      for (let j = i + 1; j < bodies.length; j++) {
        if (bodies[j].pocketed) continue;
        resolvePairCollision(bodies[i], bodies[j]);
      }
    }

    // Check pockets & apply friction
    for (const b of bodies) {
      if (b.pocketed) continue;
      let fell = false;
      for (const p of POCKETS) {
        if (Math.hypot(b.x - p.x, b.y - p.y) <= POCKET_R) {
          b.pocketed = true;
          b.vx = 0;
          b.vy = 0;
          fell = true;
          if (b.isStriker) {
            foul = true;
          } else {
            pocketedThisShot.push(b.color);
          }
          break;
        }
      }
      if (fell) continue;

      b.vx *= FRICTION;
      b.vy *= FRICTION;
      const sp = Math.hypot(b.vx, b.vy);
      if (sp < MIN_SPEED) {
        b.vx = 0;
        b.vy = 0;
      } else {
        anyMoving = true;
      }
    }

    if (!anyMoving) break;
  }

  // Round coordinates cleanly for compact WS payloads
  const nextCoins = coins.map((c) => ({
    id: c.id,
    color: c.color,
    x: Number(c.x.toFixed(4)),
    y: Number(c.y.toFixed(4)),
    pocketed: Boolean(c.pocketed),
  }));

  return {
    coins: nextCoins,
    pocketedColors: pocketedThisShot,
    foul,
    clampedShot: {
      strikerX: Number(cleanX.toFixed(4)),
      vx: Number(svx.toFixed(4)),
      vy: Number(svy.toFixed(4)),
    },
  };
}

module.exports = {
  COIN_R,
  STRIKER_R,
  POCKET_R,
  POCKETS,
  BASELINE_X_MIN,
  BASELINE_X_MAX,
  BASELINE_Y_X,
  BASELINE_Y_O,
  MAX_SPEED,
  createInitialCoins,
  simulateShot,
};
