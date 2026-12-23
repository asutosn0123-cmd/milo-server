const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { AuthStore } = require('../authStore');
const { RoomManager } = require('../roomManager');
const { GIFT_CATALOG, COIN_PACKS } = require('../gameData');

function tempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'milo-wallet-'));
  const file = path.join(dir, 'users.json');
  return { store: new AuthStore({ dataFile: file }), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('buy coins, daily bonus cooldown, and atomic gift transfer work cleanly', () => {
  const { store, cleanup } = tempStore();
  try {
    const a = store.register({ name: 'Sender', email: 's@milo.app', password: 'password123' });
    const b = store.register({ name: 'Receiver', email: 'r@milo.app', password: 'password123' });

    // Daily bonus works once, blocks immediate repeat
    const bonus1 = store.claimDailyBonus(a.user.id, 50);
    assert.equal(bonus1.ok, true);
    assert.equal(bonus1.user.coins, 250);
    const bonus2 = store.claimDailyBonus(a.user.id, 50);
    assert.equal(bonus2.ok, false);
    assert.equal(bonus2.status, 429);

    // Insufficient coins rejected for Rocket (500 coins)
    const rocket = GIFT_CATALOG.find((g) => g.id === 'rocket');
    const tooPoor = store.transferCoins(a.user.id, b.user.id, rocket.cost, { giftId: rocket.id });
    assert.equal(tooPoor.ok, false);
    assert.equal(tooPoor.status, 400);

    // Buy Party Pack (500 coins) -> total 750
    const pack = COIN_PACKS.find((p) => p.id === 'popular');
    const bought = store.creditCoins(a.user.id, pack.coins, { reason: 'purchase_demo', ref: pack.id });
    assert.equal(bought.ok, true);
    assert.equal(bought.user.coins, 750);

    // Send Rocket (500 coins) -> Sender 250, Receiver 700, giftsReceived 1
    const tx = store.transferCoins(a.user.id, b.user.id, rocket.cost, {
      giftId: rocket.id,
      giftName: rocket.name,
    });
    assert.equal(tx.ok, true);
    assert.equal(tx.sender.coins, 250);
    assert.equal(tx.recipient.coins, 700);
    assert.equal(tx.recipient.giftsReceived, 1);

    // Self-gift rejected
    const selfTx = store.transferCoins(a.user.id, a.user.id, 10, { giftId: 'rose' });
    assert.equal(selfTx.ok, false);
  } finally {
    cleanup();
  }
});

test('RoomManager.announceGift broadcasts gift event and logs chat message', () => {
  const broadcasts = [];
  const manager = new RoomManager({
    onBroadcast: (code, payload) => broadcasts.push({ code, payload }),
  });

  const c = manager.createRoom('u1', { name: 'Aarav', avatarId: 0 });
  manager.joinRoom('u2', { name: 'Diya', avatarId: 1 }, c.room.code);
  const rose = GIFT_CATALOG.find((g) => g.id === 'rose');

  const res = manager.announceGift('u1', 'u2', rose);
  assert.equal(res.ok, true);
  assert.equal(res.gift.emoji, '🌹');
  const giftEvent = broadcasts.find((b) => b.payload.type === 'gift');
  assert.ok(giftEvent);
  assert.equal(giftEvent.payload.gift.toName, 'Diya');
  const room = manager.rooms.get(c.room.code);
  assert.ok(room.chat.some((m) => m.text.includes('sent 🌹 Rose to Diya')));
  manager.dispose();
});
