const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} = require("@firebase/rules-unit-testing");
const { test, before, after, beforeEach } = require("node:test");
const fs = require("node:fs");

let testEnv;
const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const ALICE_UID = "alice_uid_1";
const BOB_UID = "bob_uid_2";
const CHARLIE_UID = "charlie_uid_3";
const FLAT_ID = "FLAT4B99";

const [emulatorHost, emulatorPortStr] = (process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085").split(":");
const emulatorPort = parseInt(emulatorPortStr, 10);

before(async () => {
  const rules = fs.readFileSync("./firestore.rules", "utf8");
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: emulatorHost,
      port: emulatorPort,
    },
  });
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

beforeEach(async () => {
  if (testEnv) {
    await testEnv.clearFirestore();
  }
});

function pastDate(msOffset = 5000) {
  return new Date(Date.now() - msOffset);
}

async function seedFlatWithAliceAndBob() {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const ts = pastDate(10000);
    await db.collection("flats").doc(FLAT_ID).set({
      name: "Sunny Flat 4B",
      inviteCode: FLAT_ID,
      adminUid: ALICE_UID,
      memberUids: [ALICE_UID, BOB_UID],
      rentTotal: 3200,
      createdAt: ts,
      updatedAt: ts,
    });
    await db.collection("flats").doc(FLAT_ID).collection("flatmates").doc("slot_alice").set({
      name: "Alice",
      claimedUid: ALICE_UID,
      emoji: "🦊",
      colorHex: "#4F46E5",
      bio: "",
      room: "Room 1",
      bday: "",
      photoBase64: "",
      rentAmount: 1600,
      dailyJob: "Dishes",
      cleanedDays: [],
      rentPaidMonths: [],
      createdByUid: ALICE_UID,
      memberUids: [ALICE_UID, BOB_UID],
      createdAt: ts,
      updatedAt: ts,
    });
    await db.collection("flats").doc(FLAT_ID).collection("flatmates").doc("slot_dan").set({
      name: "Dan",
      claimedUid: "",
      emoji: "🦁",
      colorHex: "#0D9488",
      bio: "",
      room: "",
      bday: "",
      photoBase64: "",
      rentAmount: 1600,
      dailyJob: "Trash",
      cleanedDays: [],
      rentPaidMonths: [],
      createdByUid: ALICE_UID,
      memberUids: [ALICE_UID, BOB_UID],
      createdAt: ts,
      updatedAt: ts,
    });
  });
}

test("Unauthenticated access is denied across all collections", async () => {
  const unauthDb = testEnv.unauthenticatedContext().firestore();
  await assertFails(unauthDb.collection("users").doc(ALICE_UID).get());
  await assertFails(unauthDb.collection("flats").doc(FLAT_ID).get());
  await assertFails(unauthDb.collection("flats").where("memberUids", "array-contains", ALICE_UID).get());
  await assertFails(unauthDb.collection("flats").doc(FLAT_ID).collection("ledger").where("memberUids", "array-contains", ALICE_UID).get());
});

test("User profile isolation: owner can create/update, cross-user denied", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const ts = pastDate();

  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).set({
      userId: ALICE_UID,
      displayName: "Alice",
      activeFlatId: "",
      themeMode: "AUTO",
      zmanimCity: "Jerusalem",
      createdAt: ts,
      updatedAt: ts,
    })
  );

  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).update({
      activeFlatId: FLAT_ID,
      updatedAt: pastDate(1000),
    })
  );

  // Cross-user read/write denied
  await assertFails(bobDb.collection("users").doc(ALICE_UID).get());
  await assertFails(bobDb.collection("users").doc(ALICE_UID).update({ displayName: "Hacked", updatedAt: pastDate(500) }));

  // Future timestamp rejected
  await assertFails(
    bobDb.collection("users").doc(BOB_UID).set({
      userId: BOB_UID,
      displayName: "Bob",
      activeFlatId: "",
      themeMode: "AUTO",
      zmanimCity: "Jerusalem",
      createdAt: new Date(Date.now() + 60000),
      updatedAt: ts,
    })
  );
});

test("Flat create, filtered list, invite join, and outsider isolation", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const charlieDb = testEnv.authenticatedContext(CHARLIE_UID).firestore();
  const ts = pastDate();

  await assertSucceeds(
    aliceDb.collection("flats").doc(FLAT_ID).set({
      name: "Flat 4B",
      inviteCode: FLAT_ID,
      adminUid: ALICE_UID,
      memberUids: [ALICE_UID],
      rentTotal: 4000,
      createdAt: ts,
      updatedAt: ts,
    })
  );

  // Filtered list query succeeds for member; unfiltered list fails
  await assertSucceeds(aliceDb.collection("flats").where("memberUids", "array-contains", ALICE_UID).get());
  await assertFails(aliceDb.collection("flats").get());

  // Bob joins by adding only his own UID
  await assertSucceeds(
    bobDb.collection("flats").doc(FLAT_ID).update({
      memberUids: [ALICE_UID, BOB_UID],
      updatedAt: pastDate(1000),
    })
  );

  // Non-admin cannot change flat name or adminUid
  await assertFails(
    bobDb.collection("flats").doc(FLAT_ID).update({
      name: "Hijacked Flat",
      updatedAt: pastDate(500),
    })
  );

  // Charlie cannot query Alice's flats
  await assertFails(charlieDb.collection("flats").where("memberUids", "array-contains", ALICE_UID).get());
});

test("Flatmates slot claiming, daily chore toggle, and outsider denial", async () => {
  await seedFlatWithAliceAndBob();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const charlieDb = testEnv.authenticatedContext(CHARLIE_UID).firestore();

  // Filtered list query matches Kotlin repository
  await assertSucceeds(
    bobDb.collection("flats").doc(FLAT_ID).collection("flatmates")
      .where("memberUids", "array-contains", BOB_UID)
      .get()
  );

  // Unfiltered list fails
  await assertFails(bobDb.collection("flats").doc(FLAT_ID).collection("flatmates").get());

  // Bob claims unclaimed slot_dan
  await assertSucceeds(
    bobDb.collection("flats").doc(FLAT_ID).collection("flatmates").doc("slot_dan").update({
      claimedUid: BOB_UID,
      updatedAt: pastDate(1000),
    })
  );

  // Bob toggles daily chore
  await assertSucceeds(
    bobDb.collection("flats").doc(FLAT_ID).collection("flatmates").doc("slot_dan").update({
      cleanedDays: ["2026-11-26"],
      updatedAt: pastDate(500),
    })
  );

  // Charlie (outsider) cannot read or write flatmates
  await assertFails(charlieDb.collection("flats").doc(FLAT_ID).collection("flatmates").doc("slot_alice").get());
  await assertFails(
    charlieDb.collection("flats").doc(FLAT_ID).collection("flatmates").doc("slot_dan").update({
      dailyJob: "Hacked",
      updatedAt: pastDate(500),
    })
  );
});

test("Ledger, Shopping, Polls (including secret votes), Status, and Chat rules", async () => {
  await seedFlatWithAliceAndBob();
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const charlieDb = testEnv.authenticatedContext(CHARLIE_UID).firestore();
  const ts = pastDate();

  // Ledger create & filtered list
  await assertSucceeds(
    aliceDb.collection("flats").doc(FLAT_ID).collection("ledger").doc("exp_1").set({
      kind: "EXPENSE",
      description: "Groceries",
      amount: 120.5,
      paidBy: "Alice",
      paidTo: "",
      splitBetween: ["Alice", "Dan"],
      createdByUid: ALICE_UID,
      memberUids: [ALICE_UID, BOB_UID],
      createdAt: ts,
      updatedAt: ts,
    })
  );
  // Reject @DocumentId 'id' in payload
  await assertFails(
    aliceDb.collection("flats").doc(FLAT_ID).collection("ledger").doc("exp_2").set({
      id: "exp_2",
      kind: "EXPENSE",
      description: "Bad ID",
      amount: 10,
      paidBy: "Alice",
      paidTo: "",
      splitBetween: ["Alice"],
      createdByUid: ALICE_UID,
      memberUids: [ALICE_UID, BOB_UID],
      createdAt: ts,
      updatedAt: ts,
    })
  );
  await assertSucceeds(
    bobDb.collection("flats").doc(FLAT_ID).collection("ledger").where("memberUids", "array-contains", BOB_UID).get()
  );
  // Bob cannot delete Alice's expense (only creator or admin)
  await assertFails(bobDb.collection("flats").doc(FLAT_ID).collection("ledger").doc("exp_1").delete());
  // Charlie cannot read
  await assertFails(charlieDb.collection("flats").doc(FLAT_ID).collection("ledger").doc("exp_1").get());

  // Shopping item create & toggle
  await assertSucceeds(
    aliceDb.collection("flats").doc(FLAT_ID).collection("shopping").doc("item_1").set({
      name: "Oat Milk",
      done: false,
      addedBy: "Alice",
      createdByUid: ALICE_UID,
      memberUids: [ALICE_UID, BOB_UID],
      createdAt: ts,
      updatedAt: ts,
    })
  );
  await assertSucceeds(
    bobDb.collection("flats").doc(FLAT_ID).collection("shopping").doc("item_1").update({
      done: true,
      updatedAt: pastDate(1000),
    })
  );

  // Secret Poll: voting cannot modify publicVotes
  await assertSucceeds(
    aliceDb.collection("flats").doc(FLAT_ID).collection("polls").doc("poll_sec").set({
      question: "Quiet hours?",
      options: ["10pm", "11pm"],
      kind: "POLL",
      secret: true,
      stakeText: "",
      stakePoints: 0,
      closed: false,
      winnerIndex: -1,
      createdByName: "Alice",
      createdByUid: ALICE_UID,
      votedUids: [],
      optionCounts: { "0": 0, "1": 0 },
      publicVotes: {},
      memberUids: [ALICE_UID, BOB_UID],
      createdAt: ts,
      updatedAt: ts,
    })
  );
  // Secret vote leaking publicVotes fails
  await assertFails(
    bobDb.collection("flats").doc(FLAT_ID).collection("polls").doc("poll_sec").update({
      votedUids: [BOB_UID],
      optionCounts: { "0": 1, "1": 0 },
      publicVotes: { Dan: 0 },
      updatedAt: pastDate(1000),
    })
  );
  // Valid secret vote succeeds
  await assertSucceeds(
    bobDb.collection("flats").doc(FLAT_ID).collection("polls").doc("poll_sec").update({
      votedUids: [BOB_UID],
      optionCounts: { "0": 1, "1": 0 },
      updatedAt: pastDate(1000),
    })
  );
  // Double vote fails
  await assertFails(
    bobDb.collection("flats").doc(FLAT_ID).collection("polls").doc("poll_sec").update({
      votedUids: [BOB_UID, BOB_UID],
      optionCounts: { "0": 2, "1": 0 },
      updatedAt: pastDate(500),
    })
  );

  // Status post & Chat message
  await assertSucceeds(
    aliceDb.collection("flats").doc(FLAT_ID).collection("statusPosts").doc("st_1").set({
      authorName: "Alice",
      text: "Making pasta!",
      imageBase64: "",
      seenByUids: [ALICE_UID],
      expiresAtMs: Date.now() + 86400000,
      createdByUid: ALICE_UID,
      memberUids: [ALICE_UID, BOB_UID],
      createdAt: ts,
      updatedAt: ts,
    })
  );
  await assertSucceeds(
    bobDb.collection("flats").doc(FLAT_ID).collection("chatMessages").doc("msg_1").set({
      channel: "MAIN",
      senderName: "Dan",
      text: "Save me a bowl!",
      imageBase64: "",
      edited: false,
      readByUids: [BOB_UID],
      createdByUid: BOB_UID,
      memberUids: [ALICE_UID, BOB_UID],
      createdAt: ts,
      updatedAt: ts,
    })
  );
  await assertSucceeds(
    bobDb.collection("flats").doc(FLAT_ID).collection("chatMessages").doc("msg_1").update({
      text: "Save me a big bowl!",
      edited: true,
      updatedAt: pastDate(500),
    })
  );
  // Alice cannot edit Bob's message text
  await assertFails(
    aliceDb.collection("flats").doc(FLAT_ID).collection("chatMessages").doc("msg_1").update({
      text: "Altered",
      edited: true,
      updatedAt: pastDate(400),
    })
  );

  // Chores create, list, toggle, update, delete, and validation
  await assertSucceeds(
    aliceDb.collection("flats").doc(FLAT_ID).collection("chores").doc("chore_1").set({
      name: "Take out recycling",
      description: "Blue bin goes out Wednesday night",
      frequency: "WEEKLY",
      assignedFlatmate: "Dan",
      completed: false,
      createdByUid: ALICE_UID,
      memberUids: [ALICE_UID, BOB_UID],
      createdAt: ts,
      updatedAt: ts,
    })
  );
  await assertSucceeds(
    bobDb.collection("flats").doc(FLAT_ID).collection("chores").where("memberUids", "array-contains", BOB_UID).get()
  );
  await assertSucceeds(
    bobDb.collection("flats").doc(FLAT_ID).collection("chores").doc("chore_1").update({
      completed: true,
      updatedAt: pastDate(300),
    })
  );
  // Invalid frequency rejected
  await assertFails(
    aliceDb.collection("flats").doc(FLAT_ID).collection("chores").doc("chore_bad").set({
      name: "Bad freq",
      description: "",
      frequency: "HOURLY",
      assignedFlatmate: "Alice",
      completed: false,
      createdByUid: ALICE_UID,
      memberUids: [ALICE_UID, BOB_UID],
      createdAt: ts,
      updatedAt: ts,
    })
  );
  // Outsider denied
  await assertFails(
    charlieDb.collection("flats").doc(FLAT_ID).collection("chores").doc("chore_1").get()
  );
});
