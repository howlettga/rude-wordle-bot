// /adopt's pass rule: a Pass (the button, an exit keyword, or a wait that runs out) sends the animal back to the shelter, gone,
// and blocks the passer until someone else adopts; the next /adopt rolls a fresh animal, and a second /adopt while one is
// being named is told to wait. The handlers and the dialogue are driven directly with a fake conversation (the real plugin
// needs a live session): enter() and exit() are recorded, and waitFor() hands the dialogue the reply the flow queues.
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

export const name = "adopt";

const SRC = fileURLToPath(new URL("../../../src", import.meta.url));

export async function run(w) {
  const { ANN, BOB, CAL, DAN, CHAT, pet, p, q, check, log, storage, posts, popups, flushPosts } = w;
  const { Context, Api } = createRequire(SRC + "/pet.ts")("grammy");
  const { PetComposer } = await import(pathToFileURL(`${SRC}/pet.ts`).href);
  const TIMEOUT = 5 * 60 * 1000;
  // the chat registry DO isn't in the harness
  const stubbed = Object.create(storage, { listPetChats: { value: async () => [CHAT] }, registerPetChat: { value: async () => {} } });
  const composer = new PetComposer(stubbed, undefined);
  const entered = [];
  const exited = [];
  let updateId = 1;
  const bot = { id: 1, is_bot: true, first_name: "bot", username: "bot", can_join_groups: true, can_read_all_group_messages: false, supports_inline_queries: false };
  const ctxOf = (update) => {
    const ctx = new Context({ update_id: updateId++, ...update }, new Api("123:fake"), bot);
    ctx.conversation = {
      enter: async (id, ...args) => { entered.push({ id, args }); },
      exit: async (id) => { exited.push(id); },
    };
    return ctx;
  };
  const adoptCmd = (user) => ctxOf({ message: { message_id: updateId + 100, date: 0, chat: { id: CHAT, type: "supergroup" }, from: user, text: "/adopt", entities: [{ type: "bot_command", offset: 0, length: 6 }] } });
  const tapPass = (user, msgId) => ctxOf({ callback_query: { id: String(updateId), from: user, chat_instance: "x", data: "pet:pass", message: { message_id: msgId, date: 0, chat: { id: CHAT, type: "supergroup" }, text: "reveal" } } });
  const say = (user, text) => ctxOf({ message: { message_id: updateId + 100, date: 0, chat: { id: CHAT, type: "supergroup" }, from: user, text } });
  const sent = () => { const out = flushPosts(); return out; };
  const texts = (out) => out.map((x) => x.text);
  const blocked = () => { const r = q(p.db, `SELECT passed_by FROM pet_shelter`)[0]; return r ? JSON.parse(r.passed_by) : []; };
  const reveal = () => q(p.db, `SELECT * FROM pet_reveal`)[0];
  // Run the dialogue: replies is the queue of what waitFor yields (the adopter's text messages).
  const dialogue = async (ctx, animal, replies) => {
    const queue = replies.slice();
    const conversation = {
      external: (fn) => fn(),
      waitFor: () => {
        const chain = { andFrom: () => chain, and: () => chain, then: (res, rej) => Promise.resolve(queue.shift()).then(res, rej) };
        return chain;
      },
    };
    await composer.adoptDialogue(conversation, ctx, animal);
  };
  const adoptFlow = async (user, replies = []) => {
    entered.length = 0;
    await composer.handleAdopt(adoptCmd(user));
    const out = sent();
    if (entered.length === 0) return { out, animal: null };
    const [animal] = entered[0].args;
    // the reveal is sent by the dialogue; its message id comes back from the recorded send
    const ctx = adoptCmd(user);
    await dialogue(ctx, animal, replies.map((t) => say(user, t)));
    return { out: out.concat(sent()), animal };
  };

  check(q(p.db, `SELECT MAX(id) AS v FROM _schema_migrations`)[0].v === 9, "the Pet DO is at migration 9");

  log("== 1. Ann is shown a dog and passes with the button ==");
  w.setRand(() => 0.0); // the first species in the table
  entered.length = 0;
  await composer.handleAdopt(adoptCmd(ANN));
  sent();
  check(entered.length === 1 && entered[0].id === "pet-adopt", "Ann's /adopt enters the adopt conversation");
  const animal = entered[0].args[0];
  check(reveal()?.adopter_id === ANN.id, "a pending reveal for Ann");
  const rev = ctxOf({ message: { message_id: 1, date: 0, chat: { id: CHAT, type: "supergroup" }, from: ANN, text: "/adopt" } });
  await dialogue(rev, animal, []).catch(() => {}); // no replies: the fake waitFor yields undefined and the dialogue stops
  const revealPost = sent().find((x) => x.op === "send" && x.text.includes("rustling"));
  check(revealPost && revealPost.other.includes("pet:pass") && revealPost.other.includes("Pass"), "the reveal message has a Pass button");
  const msgId = reveal()?.message_id;
  check(typeof msgId === "number", `the reveal message id is stored (${msgId})`);

  log("== 2. a second /adopt while Ann is naming ==");
  entered.length = 0;
  await composer.handleAdopt(adoptCmd(CAL));
  check(texts(sent()).includes("Someone's naming a pet right now. Give them a minute.") && entered.length === 0, "Cal is told to give them a minute");

  log("== 3. Bob taps Ann's Pass: refused ==");
  await composer.handlePass(tapPass(BOB, msgId));
  check(popups.at(-1)?.text === "Not your box." && reveal() !== undefined && exited.length === 0, "Bob gets a private 'Not your box.' and nothing changes");
  sent();

  log("== 4. Ann passes: she is blocked ==");
  await composer.handlePass(tapPass(ANN, msgId));
  const passOut = sent();
  check(exited.includes("pet-adopt"), "the conversation is exited");
  const edit = passOut.find((x) => x.op === "edit");
  check(edit?.text === `🙅 Ann passed on the ${animal.species}. It went back to the shelter. Someone else can /adopt.`, `the reveal is edited: ${edit?.text}`);
  check(blocked().join() === String(ANN.id) && reveal() === undefined, "Ann is on the blocked list, no pending reveal");
  entered.length = 0;
  await composer.handleAdopt(adoptCmd(ANN));
  check(texts(sent()).includes("You passed on a pet. Someone else has to adopt next.") && entered.length === 0, "Ann is told she passed, and no conversation starts");

  log("== 5. Bob rolls a fresh animal, not forced onto Ann's ==");
  w.setRand(() => 0.99); // a different species from the first roll
  entered.length = 0;
  await composer.handleAdopt(adoptCmd(BOB));
  sent();
  const bobAnimal = entered[0]?.args[0];
  check(entered.length === 1 && bobAnimal.species !== animal.species, `Bob's roll is ${bobAnimal?.species}, not ${animal.species}`);
  await dialogue(ctxOf({ message: { message_id: 2, date: 0, chat: { id: CHAT, type: "supergroup" }, from: BOB, text: "/adopt" } }), bobAnimal, []).catch(() => {});
  sent();

  log("== 6. Bob's wait runs out: it counts as a pass, the reveal is edited ==");
  w.setNow(w.now + TIMEOUT + 1000);
  entered.length = 0;
  await composer.handleAdopt(adoptCmd(CAL));
  const timedOutEdit = sent().find((x) => x.op === "edit");
  check(timedOutEdit?.text === `🙅 Bob passed on the ${bobAnimal.species}. It went back to the shelter. Someone else can /adopt.`, `Bob's reveal is edited: ${timedOutEdit?.text}`);
  check(blocked().join() === `${ANN.id},${BOB.id}`, "Ann and Bob are both blocked");
  check(entered.length === 1, "Cal, who hasn't passed, gets a reveal in the same call");
  // the hourly check settles an expired reveal too
  await dialogue(ctxOf({ message: { message_id: 5, date: 0, chat: { id: CHAT, type: "supergroup" }, from: CAL, text: "/adopt" } }), entered[0].args[0], []).catch(() => {});
  sent();
  w.setNow(w.now + TIMEOUT + 1000);
  const edits = [];
  const hourlyApi = { editMessageText: async (c, m, t) => { edits.push(t); }, sendMessage: async () => ({ message_id: 1 }) };
  await composer.runHourlyCheck(hourlyApi);
  check(reveal() === undefined && blocked().includes(CAL.id) && edits.some((t) => t.startsWith("🙅 Cal passed")), "the hourly check settles Cal's expired reveal and blocks her");

  log("== 7. an exit keyword passes too ==");
  entered.length = 0;
  await composer.handleAdopt(adoptCmd(DAN));
  sent();
  const danCtx = ctxOf({ message: { message_id: 3, date: 0, chat: { id: CHAT, type: "supergroup" }, from: DAN, text: "/adopt" } });
  await dialogue(danCtx, entered[0].args[0], [say(DAN, "cancel")]);
  check(sent().some((x) => x.op === "edit" && x.text.startsWith("🙅 Dan passed")) && blocked().includes(DAN.id) && reveal() === undefined, "'cancel' blocks Dan");

  log("== 8. a late name gets Too slow ==");
  const FAY = w.FAY;
  entered.length = 0;
  await composer.handleAdopt(adoptCmd(FAY));
  sent();
  const fayAnimal = entered[0].args[0];
  w.setNow(w.now + TIMEOUT + 1000);
  await composer.runHourlyCheck(hourlyApi); // Fay's reveal expires unnamed; she is blocked too
  await dialogue(ctxOf({ message: { message_id: 4, date: 0, chat: { id: CHAT, type: "supergroup" }, from: FAY, text: "/adopt" } }), fayAnimal, [say(FAY, "Late")]).catch(() => {});
  const lateOut = sent();
  check(texts(lateOut).includes(`Too slow. The ${fayAnimal.species} went back to the shelter.`) && (await pet.lookup()).pets.length === 0, "the late name is refused, no pet");

  log("== 9. Eve adopts: everyone who passed is unblocked ==");
  const EVE = { id: 9005, is_bot: false, first_name: "Eve" };
  entered.length = 0;
  await composer.handleAdopt(adoptCmd(EVE));
  sent();
  const eveAnimal = entered[0].args[0];
  await dialogue(ctxOf({ message: { message_id: 6, date: 0, chat: { id: CHAT, type: "supergroup" }, from: EVE, text: "/adopt" } }), eveAnimal, [say(EVE, "Biscuit")]);
  check(sent().some((x) => x.text.includes("Welcome home")), "Eve's pet is adopted");
  const living = (await pet.lookup()).pets;
  check(living.length === 1 && living[0].name === "Biscuit" && living[0].species === eveAnimal.species, "the pet is Eve's roll");
  check(blocked().length === 0 && reveal() === undefined, "the blocked list and the reveal are cleared");
  void posts;
}
