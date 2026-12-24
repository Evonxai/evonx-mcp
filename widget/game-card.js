/**
 * EvonX's game card, drawn inside the chat (MCP Apps). One card follows one game from the message that started it: the
 * game being prepared, the questions EvonX asks before and while it builds, the build's steps, the Play button.
 *
 * THE CARD ASKS, NOBODY TELLS IT. A tool answers the chat at once and the chat's turn ends, while EvonX asks its question
 * seconds later and builds for minutes; a server has no way to speak into a chat whose turn is over. So the card reads the
 * game itself, with a tool only a card may call (evonx_read_game_card), and draws what it finds. It reads often at first,
 * then less, not at all while it is out of sight, and stops where the game stops.
 *
 * The user's choice goes back through the server's own tool (evonx_answer_question), by the ids the card was given, so the
 * pick is kept on the game exactly as a tap on EvonX's own card is.
 */
import { App, applyDocumentTheme } from "@modelcontextprotocol/ext-apps";

const READ_TOOL = "evonx_read_game_card";
const ANSWER_TOOL = "evonx_answer_question";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** After this long the card stops reading by itself and offers a button. */
const WATCH_FOR = 60 * MINUTE;
/** A result older than this was handed over again (the chat was reopened): what it says is checked before it is drawn. */
const STALE_AFTER = MINUTE;
/** How long a change may take to show as work: a game that still reads "complete" this soon after it was asked is not done. */
const CHANGE_STARTS_WITHIN = 15 * SECOND;
/** How long an answered question may still read as open. */
const ANSWER_SETTLES_WITHIN = 30 * SECOND;

/** The states with nothing left to wait for. */
const ENDED = ["complete", "not_started", "stopped", "paused", "crashed"];

const root = document.getElementById("root");
const app = new App({ name: "EvonX game card", version: "1.0.0" });

/** The game as last read, and where the card stands with it. */
const state = {
  game: null,
  /** The words of a tool that answered with no game. */
  notice: null,
  /** Whether the game has been read since the card opened, or came fresh from the tool. */
  known: false,
  /** Reading stopped by itself: "tired" after an hour, "lost" when EvonX could not be reached. */
  resting: null,
  // The question on screen: its step, one option id a question.
  step: 0,
  picks: {},
  sending: false,
  error: null,
  /** The question answered here: { cardId, at, labels }. */
  answered: null,
};

// ── drawing ──

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || (value === false && !key.startsWith("aria-"))) continue;
    if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true && !key.startsWith("aria-") ? "" : String(value));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

const show = (...parts) => root.replaceChildren(...parts.flat().filter((part) => part !== null && part !== undefined && part !== false));

const top = (right = null) => el("div", { class: "top" }, el("span", { class: "brand" }, state.game?.name ? `EvonX · ${state.game.name}` : "EvonX"), right);

const button = (label, onclick, { main = false, disabled = false } = {}) =>
  el("button", { class: main ? "act main" : "act", type: "button", disabled, onclick }, label);

/** An agent's reply as plain words: the card shows its first lines, not its formatting. */
const plain = (words) => (words ?? "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`#>|]+/g, "").replace(/\s+/g, " ").trim();

// ── the question ──

const LOOK = "art_style";
const WORLD = "art_theme";
const DIMENSION = "art_dimension";
const CAMERA = "art_camera";
const PLATFORM = "art_platform";
const STEP_NAMES = { [DIMENSION]: "View", [CAMERA]: "View", [LOOK]: "Look", [WORLD]: "World", [PLATFORM]: "Screen" };

/** Whether EvonX works on while its question is open: a drawing to pick, asked in the middle of the build. */
const worksOn = () => ["building", "starting"].includes(state.game?.status);

/**
 * The question waiting for the user, whether the game waits for it or EvonX works on meanwhile; one answered here is not
 * asked again while EvonX takes the answer in. A build that ended on its own (stopped, paused, crashed) shows that instead.
 */
function openCard() {
  const card = state.game?.status === "needs_answer" || worksOn() ? state.game.pendingQuestion : null;
  if (!card?.questions?.length) return null;
  const { answered } = state;
  return answered?.cardId === card.cardId && Date.now() - answered.at < ANSWER_SETTLES_WITHIN ? null : card;
}

/** The card's steps in order. 2D or 3D and the camera are one step, as on EvonX: the first is the tabs over the second. */
function stepsOf(card) {
  const dimension = card.questions.find((q) => q.kind === DIMENSION);
  const camera = card.questions.find((q) => q.kind === CAMERA);
  if (!dimension || !camera) return card.questions.map((question) => ({ question, tabs: null }));
  return card.questions.filter((q) => q !== dimension).map((question) => ({ question, tabs: question === camera ? dimension : null }));
}

const free = (options) => options.filter((o) => !o.unavailable);
const start = (options) => free(options).find((o) => o.recommended) ?? free(options)[0] ?? null;
const pickOf = (question) => question?.options.find((o) => o.id === state.picks[question.id]) ?? null;

/** What a step offers: the cameras of the view picked, the looks made in it. A question that names no view offers everything. */
function offered(card, question) {
  if (question.kind !== CAMERA && question.kind !== LOOK) return question.options;
  const view = pickOf(card.questions.find((q) => q.kind === DIMENSION))?.value;
  const made = question.options.filter((o) => !view || !o.dimension || o.dimension === "both" || o.dimension === view);
  return made.length > 0 ? made : question.options;
}

/** Every question has a pick, one of those on offer: a view changed after a camera was picked moves the camera with it. */
function settlePicks(card) {
  for (const question of [...card.questions].sort((a, b) => Number(b.kind === DIMENSION) - Number(a.kind === DIMENSION))) {
    const options = offered(card, question);
    if (!free(options).some((o) => o.id === state.picks[question.id])) state.picks[question.id] = start(options)?.id;
  }
}

/** A world's picture in the look picked before it, as EvonX draws it: "Plain" is that look as it is. */
function pictureOf(card, question, option) {
  if (question.kind !== WORLD || option.value === "auto") return option.imageUrl;
  const look = pickOf(card.questions.find((q) => q.kind === LOOK));
  if (option.value === "plain") return look?.imageUrl ?? option.imageUrl;
  if (!option.imageUrl || !look?.value || look.value === "auto" || look.value === "casual" || !/^[a-z0-9-]+$/.test(look.value)) return option.imageUrl;
  return option.imageUrl.replace(/\/onboarding\/art-themes\/([a-z0-9-]+)\.jpg$/, `/onboarding/art-themes/${look.value}/$1.jpg`);
}

function optionButton(card, question, o, picked) {
  const picture = pictureOf(card, question, o);
  const tag = o.recommended ? el("span", { class: "tag" }, "Recommended") : null;
  const attrs = {
    class: "option",
    type: "button",
    "data-id": o.id,
    "aria-pressed": o.id === state.picks[question.id],
    disabled: o.unavailable || state.sending,
    title: picture ? (o.description ?? o.label) : null,
    onclick: () => ((state.picks[question.id] = o.id), picked()),
  };
  if (!picture) return el("button", attrs, el("span", { class: "name" }, o.label, tag), o.description ? el("span", { class: "note" }, o.description) : null);
  const img = el("img", { class: "pic", src: picture, alt: "", loading: "lazy" });
  // A look with no drawing of this world shows the world's own picture.
  img.addEventListener("error", () => {
    if (o.imageUrl && img.src !== o.imageUrl) img.src = o.imageUrl;
  });
  return el("button", attrs, img, tag, el("span", { class: "name" }, o.label));
}

function drawQuestion(card) {
  settlePicks(card);
  const steps = stepsOf(card);
  state.step = Math.min(state.step, steps.length - 1);
  const { question, tabs } = steps[state.step];
  const last = state.step === steps.length - 1;
  const options = offered(card, question);
  const pictures = options.some((o) => o.imageUrl);

  const forward = button("", () => (last ? answer(false) : ((state.step += 1), draw())), { main: true, disabled: state.sending });
  const about = pictures ? el("p", { class: "about" }) : null;
  // A tap marks its picture where it stands: the list keeps its place and no picture is loaded again.
  const picked = () => {
    const pick = pickOf(question);
    for (const node of list.children) node.setAttribute("aria-pressed", String(node.dataset.id === pick?.id));
    // "From my idea" and its like name no pick of their own, so the button only says where it goes.
    const named = pick && pick.value !== "auto" ? ` with ${pick.label}` : "";
    forward.textContent = state.sending ? "Sending…" : !last ? `Continue${named}` : card.pictures ? `Start${named || " building"}` : "Send answer";
    forward.disabled = state.sending || !pick;
    if (about) about.textContent = pick?.description ?? "";
  };
  const list = el("div", { class: !pictures ? "list" : question.kind === CAMERA ? "grid wide" : "grid" }, options.map((o) => optionButton(card, question, o, picked)));

  show(
    top(
      steps.length > 1
        ? el(
            "ol",
            { class: "steps", "aria-label": `Step ${state.step + 1} of ${steps.length}` },
            steps.map((s, i) => el("li", { class: i === state.step ? "on" : i < state.step ? "done" : null }, `${i + 1} ${STEP_NAMES[s.question.kind] ?? "Question"}`)),
          )
        : null,
    ),
    el("h1", {}, question.question),
    tabs
      ? el(
          "div",
          { class: "tabs", role: "group", "aria-label": tabs.question },
          tabs.options.map((o) =>
            el(
              "button",
              {
                class: "tab",
                type: "button",
                "aria-pressed": o.id === state.picks[tabs.id],
                disabled: o.unavailable || state.sending,
                title: o.description,
                onclick: () => ((state.picks[tabs.id] = o.id), draw()),
              },
              o.label,
            ),
          ),
        )
      : null,
    list,
    about,
    worksOn() ? el("p", { class: "quiet" }, "EvonX keeps building while you choose.") : null,
    state.game.playable && !worksOn() ? el("p", { class: "quiet" }, "You can play the game as it is meanwhile.") : null,
    state.error ? el("p", { class: "error", role: "alert" }, state.error) : null,
    el(
      "div",
      { class: "bottom" },
      el("button", { class: "link", type: "button", disabled: state.sending, onclick: () => answer(true) }, "Let EvonX choose"),
      el("div", { class: "acts" }, state.step > 0 ? button("Back", () => ((state.step -= 1), draw()), { disabled: state.sending }) : null, playButton(), forward),
    ),
  );
  picked();
  // The step opens on its pick, which may stand far down a long list; only the list moves, never the chat.
  const on = [...list.children].find((node) => node.getAttribute("aria-pressed") === "true");
  if (on && on.offsetTop + on.offsetHeight > list.clientHeight) list.scrollTop = on.offsetTop - (list.clientHeight - on.offsetHeight) / 2;
}

async function answer(skip) {
  const card = openCard();
  if (state.sending || !card) return;
  state.sending = true;
  state.error = null;
  draw();
  try {
    const picks = skip ? [] : card.questions.filter((q) => pickOf(q));
    const result = await app.callServerTool({
      name: ANSWER_TOOL,
      arguments: {
        game_id: state.game.gameId,
        card_id: card.cardId,
        answers: picks.map((q) => ({ question_id: q.id, option_id: state.picks[q.id] })),
        skip,
      },
    });
    if (result.isError) state.error = words(result) || "EvonX did not take the answer.";
    else {
      const labels = picks.map((q) => pickOf(q).label);
      state.answered = { cardId: card.cardId, at: Date.now(), labels };
      state.game = { ...state.game, status: "building" };
      tell(`The user answered EvonX's question in the card (${skip ? "EvonX chooses" : labels.join(", ")}). EvonX is working on the game; the card follows it.`);
    }
  } catch (error) {
    state.error = error instanceof Error ? error.message : String(error);
  }
  state.sending = false;
  draw();
  // Whether it was taken or not (the question may have been answered on EvonX meanwhile), the game knows best.
  watch();
}

// ── the build, and its end ──

/** A game asked for a change a moment ago still reads as it did before, until the work begins. */
const changeNotSeenYet = () => Boolean(state.game?.change && ENDED.includes(state.game.status) && Date.now() - Date.parse(state.game.at) < CHANGE_STARTS_WITHIN);

/** Play, whenever there is a game to play, whatever else the card has to say. */
const playButton = (main = false) => (state.game.playable ? button("Play", () => openPage("playUrl"), { main }) : null);
const evonxButton = (main = false) => (state.game.consoleUrl ? button("Open in EvonX", () => openPage("consoleUrl"), { main }) : null);
const actions = (...buttons) => el("div", { class: "bottom" }, el("div", { class: "acts" }, buttons));

function drawBuilding() {
  const { plan, change } = state.game;
  const steps = plan?.steps ?? [];
  const labels = state.answered?.labels ?? [];
  const title = plan?.title && !change ? plan.title : change ? "Working on your change" : state.answered ? "Building your game" : "Preparing your game";
  show(
    top(steps.length > 0 && !change ? el("span", { class: "count" }, `${plan.done} of ${plan.total}`) : el("span", { class: "spin", "aria-hidden": "true" })),
    el("h1", {}, title),
    labels.length > 0 ? el("p", { class: "quiet" }, labels.join(" · ")) : null,
    steps.length > 0 && !change
      ? [
          el("div", { class: "bar", role: "progressbar", "aria-valuemin": 0, "aria-valuemax": plan.total, "aria-valuenow": plan.done }, el("span", { style: `width:${Math.round((100 * plan.done) / Math.max(plan.total, 1))}%` })),
          el("ul", { class: "plan" }, steps.map((s) => el("li", { class: s.status === "done" ? "done" : s.status === "in_progress" ? "now" : null }, s.label))),
        ]
      : el(
          "p",
          { class: "quiet" },
          change
            ? "EvonX is on it. The card changes when it is done."
            : state.answered
              ? "A first build takes a few minutes. Its steps show here."
              : "EvonX is reading your idea. If it has a question about the game, it asks it here.",
        ),
    actions(evonxButton(), playButton()),
  );
}

const ENDS = {
  complete: (change) => (change ? "Your change is in" : "Your game is ready"),
  not_started: () => "EvonX has something to tell you",
  stopped: () => "The build was stopped",
  paused: () => "The build is paused",
  crashed: () => "The build ran into a problem",
};

function drawEnd() {
  const { status, change, playable, lastReply } = state.game;
  const done = status === "complete";
  const said = plain(lastReply);
  show(
    top(),
    el("h1", {}, (ENDS[status] ?? (() => "EvonX stopped here"))(change)),
    said ? el("p", { class: "said" }, said) : null,
    done ? el("p", { class: "quiet" }, "Want something different? Write it here in the chat.") : null,
    done && playable ? actions(evonxButton(), playButton(true)) : actions(playButton(), evonxButton(true)),
  );
}

/** The card as last drawn: a reading that changes nothing on screen draws nothing. */
let drawn = null;

function draw(always = true) {
  const card = state.game && state.known ? openCard() : null;
  const { game, notice, known, resting, answered } = state;
  const next = JSON.stringify([
    card ? card.cardId : null, known, resting, notice, answered?.at,
    game && [game.name, game.status, game.playable, game.consoleUrl, game.plan, game.lastReply, changeNotSeenYet()],
  ]);
  // A question on screen is the user's: only a new question, or none, takes it away, the build it
  // stood beside ending, or a game to play coming up.
  const same = card ? drawn?.cardId === card.cardId && drawn.worksOn === worksOn() && drawn.playable === game?.playable : drawn?.next === next;
  if (!always && same) return;
  if (card && drawn?.cardId !== card.cardId) {
    state.step = 0;
    state.picks = {};
    state.error = null;
  }
  drawn = { next, cardId: card?.cardId ?? null, worksOn: worksOn(), playable: game?.playable };

  if (!game) show(top(), el("p", { class: "quiet" }, notice ?? "Loading the game…"));
  else if (resting) show(top(), el("h1", {}, resting === "tired" ? "Still building" : "EvonX could not be reached"), actions(evonxButton(), button("Check again", () => (watch(), draw()), { main: true })));
  else if (!known) show(top(el("span", { class: "spin", "aria-hidden": "true" })), el("p", { class: "quiet" }, "Reading where the game stands…"));
  else if (card) drawQuestion(card);
  else if (ENDED.includes(game.status) && !changeNotSeenYet()) drawEnd();
  else drawBuilding();
}

/**
 * Opens the game or its page on EvonX. A preview sleeps when nobody plays: its address is read again first, and a game asleep
 * opens on its EvonX page, which wakes it.
 */
async function openPage(which) {
  if (which === "playUrl") await read().catch(() => {});
  const url = state.game[which] ?? state.game.consoleUrl;
  const opened = await app.openLink({ url }).catch(() => ({ isError: true }));
  if (opened?.isError) window.open(url, "_blank", "noopener");
}

// ── reading the game ──

const words = (result) => (result.content ?? []).map((c) => c.text).filter(Boolean).join(" ");

/** Tells the chat's model where the game stands, for the user's next message. It starts no turn. */
let told = null;
function tell(text) {
  if (text === told || !app.getHostCapabilities()?.updateModelContext) return;
  told = text;
  app.updateModelContext({ content: [{ type: "text", text: `EvonX game ${state.game.gameId}: ${text}` }] }).catch(() => {});
}

function tellWhereItStands() {
  const { status, playUrl, consoleUrl, lastReply } = state.game;
  const card = openCard();
  if (card) tell(`EvonX asks the user in the card: ${card.questions.map((q) => q.question).join(" / ")} ${worksOn() ? "EvonX builds on meanwhile, without what the answer decides." : "Nothing is built until they answer there."}`);
  else if (status === "complete" && !changeNotSeenYet()) tell(`the game is ready. Play: ${playUrl ?? consoleUrl}`);
  else if (ENDED.includes(status) && status !== "complete") tell(`status ${status}. ${plain(lastReply).slice(0, 400)}`);
}

async function read() {
  const result = await app.callServerTool({ name: READ_TOOL, arguments: { game_id: state.game.gameId } });
  if (result.isError || !result.structuredContent) throw new Error(words(result) || "no answer");
  // What the reading does not know stays: that this card was opened by a change, and when.
  const { change, at, name } = state.game;
  state.game = { ...result.structuredContent, change, at, name: result.structuredContent.name ?? name };
  state.known = true;
}

let timer = null;
let reading = false;
let failures = 0;
let since = Date.now();
let inSight = true;
let closed = false;

/** Nothing is left to read for: the game stopped where it is, and no question is open. */
const settled = () => state.known && !openCard() && ENDED.includes(state.game.status) && !changeNotSeenYet();

function pace() {
  if (failures > 0) return Math.min(3 * SECOND * 2 ** failures, MINUTE);
  const watched = Date.now() - since;
  if (openCard()) return watched < 5 * MINUTE ? 10 * SECOND : 30 * SECOND;
  return watched < MINUTE ? 3 * SECOND : watched < 5 * MINUTE ? 6 * SECOND : 12 * SECOND;
}

/** Reads now, and starts the quick pace over: something just happened. */
function watch() {
  since = Date.now();
  failures = 0;
  state.resting = null;
  void tick();
}

async function tick() {
  clearTimeout(timer);
  if (closed || reading || state.resting || !state.game?.gameId || !inSight || document.hidden) return;
  reading = true;
  try {
    // An answer on its way is not read over.
    if (!state.sending) await read();
    failures = 0;
  } catch {
    failures += 1;
  }
  reading = false;
  if (failures > 4) state.resting = "lost";
  else if (Date.now() - since > WATCH_FOR && !settled() && !openCard()) state.resting = "tired";
  if (state.known && !state.resting) tellWhereItStands();
  if (!state.sending) draw(false);
  if (!closed && !state.resting && (failures > 0 || !settled())) timer = setTimeout(tick, pace());
}

/** Out of sight the card rests; back in sight it reads at once, unless the game is where it will stay. */
function sight() {
  if (!settled()) void tick();
}

// ── the chat ──

function begin(params) {
  const game = params.structuredContent;
  if (params.isError || !game?.gameId) {
    state.notice = words(params) || "EvonX did not answer.";
    draw();
    return;
  }
  state.game = game;
  state.known = Date.now() - Date.parse(game.at) < STALE_AFTER;
  draw();
  // A chat whose cards may not call tools shows what the tool answered, and the way to the game on EvonX.
  if (!app.getHostCapabilities()?.serverTools) state.known = true;
  else if (!settled()) watch();
  draw(false);
}

const themed = (context) => {
  if (context?.theme === "dark" || context?.theme === "light") applyDocumentTheme(context.theme);
};

app.ontoolresult = (params) => begin(params);
app.ontoolcancelled = () => ((state.notice = "This was cancelled."), draw());
app.onhostcontextchanged = themed;
app.onteardown = async () => {
  closed = true;
  clearTimeout(timer);
  return {};
};
document.addEventListener("visibilitychange", sight);
if (typeof IntersectionObserver !== "undefined")
  new IntersectionObserver((entries) => {
    inSight = entries.at(-1).isIntersecting;
    sight();
  }).observe(root);

app.connect().then(
  () => themed(app.getHostContext()),
  (error) => show(el("p", { class: "error" }, `The card could not reach the chat: ${error?.message ?? error}`)),
);
