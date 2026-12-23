/**
 * EvonX's question card, drawn inside the chat (MCP Apps). It shows the question the agent left open on a game, one
 * question a step, each option with its picture, the recommended one marked and picked to begin with. The user's
 * choice goes back through the server's own tool (evonx_answer_question), by the ids the card was given, so the pick
 * is kept on the game exactly as a tap on EvonX's own card is.
 */
import { App } from "@modelcontextprotocol/ext-apps";

const ANSWER_TOOL = "evonx_answer_question";
const LOOK = "art_style";
const WORLD = "art_theme";

const root = document.getElementById("root");
const app = new App({ name: "EvonX question card", version: "1.0.0" });

/** What the card shows: the open question, the step on screen, one option id a question, and where the answer stands. */
const state = { game: null, card: null, step: 0, picks: {}, sending: false, sent: null, error: null };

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

/** Puts the card's content on screen: the parts that are there, in order. */
const show = (...parts) => root.replaceChildren(...parts.filter((part) => part !== null && part !== undefined && part !== false));

const questions = () => state.card?.questions ?? [];
const optionOf = (question) => question.options.find((o) => o.id === state.picks[question.id]) ?? null;

/** A world's picture in the look picked a step before: EvonX keeps one drawing a look for every world. */
function pictureOf(question, option) {
  if (!option.imageUrl) return null;
  if (question.kind !== WORLD) return option.imageUrl;
  const look = questions().find((q) => q.kind === LOOK);
  const style = look ? optionOf(look)?.value : null;
  if (!style || style === "auto" || style === "casual" || !/^[a-z0-9-]+$/.test(style)) return option.imageUrl;
  return option.imageUrl.replace(/\/onboarding\/art-themes\/([a-z0-9-]+)\.jpg$/, `/onboarding/art-themes/${style}/$1.jpg`);
}

function load(data) {
  const card = data?.pendingQuestion;
  state.game = data ?? null;
  state.card = card && Array.isArray(card.questions) && card.questions.length > 0 ? card : null;
  state.step = 0;
  state.picks = {};
  state.sent = null;
  state.error = null;
  for (const question of questions()) {
    const start = question.options.find((o) => o.recommended && !o.unavailable) ?? question.options.find((o) => !o.unavailable);
    if (start) state.picks[question.id] = start.id;
  }
  render();
}

function summary() {
  return questions()
    .map((q) => ({ question: q.question, label: optionOf(q)?.label }))
    .filter((line) => line.label);
}

async function send(skip) {
  if (state.sending || !state.card) return;
  state.sending = true;
  state.error = null;
  render();
  try {
    const answers = skip ? [] : questions().filter((q) => state.picks[q.id]).map((q) => ({ question_id: q.id, option_id: state.picks[q.id] }));
    const result = await app.callServerTool({
      name: ANSWER_TOOL,
      arguments: { game_id: state.game.gameId, card_id: state.card.cardId, answers, skip },
    });
    if (result.isError) {
      state.error = (result.content ?? []).map((c) => c.text).filter(Boolean).join(" ") || "EvonX did not take the answer.";
    } else {
      state.sent = skip ? [] : summary();
      // The chat goes on by itself: it is told what was picked and follows the build.
      const said = skip
        ? "Go with EvonX's recommendations."
        : `I picked ${state.sent.map((line) => line.label).join(", ")}.`;
      app.sendMessage({ role: "user", content: [{ type: "text", text: `${said} Carry on with the game.` }] }).catch(() => {});
    }
  } catch (error) {
    state.error = error instanceof Error ? error.message : String(error);
  }
  state.sending = false;
  render();
}

function option(question, o) {
  const picked = state.picks[question.id] === o.id;
  const picture = pictureOf(question, o);
  const tag = o.recommended ? el("span", { class: "tag" }, "Recommended") : null;
  const choose = () => {
    state.picks[question.id] = o.id;
    render();
  };
  if (!picture) {
    return el(
      "button",
      { class: "option", type: "button", "aria-pressed": picked, disabled: o.unavailable || state.sending, onclick: choose },
      el("span", { class: "name" }, o.label, tag),
      o.description ? el("span", { class: "note" }, o.description) : null,
    );
  }
  const img = el("img", { class: "pic", src: picture, alt: "", loading: "lazy" });
  // A look with no drawing of this world shows the world's own picture.
  img.addEventListener("error", () => {
    if (img.src !== o.imageUrl) img.src = o.imageUrl;
  });
  return el(
    "button",
    { class: "option", type: "button", "aria-pressed": picked, disabled: o.unavailable || state.sending, title: o.description ?? o.label, onclick: choose },
    img,
    tag,
    el("span", { class: "name" }, o.label),
  );
}

function render() {
  const name = state.game?.name ? `EvonX · ${state.game.name}` : "EvonX";
  if (!state.card) {
    show(el("div", { class: "top" }, el("span", { class: "brand" }, name)), el("p", { class: "quiet" }, "No question is waiting for this game."));
    return;
  }
  if (state.sent) {
    show(
      el("div", { class: "top" }, el("span", { class: "brand" }, name)),
      el("h1", {}, state.sent.length ? "Your choices are in" : "EvonX will choose"),
      state.sent.length
        ? el("ul", { class: "picked" }, state.sent.map((line) => el("li", {}, el("span", {}, line.question), el("span", {}, line.label))))
        : null,
      el("p", { class: "quiet" }, "EvonX is working on the game now. A first build takes a few minutes."),
    );
    return;
  }

  const all = questions();
  const question = all[state.step];
  const last = state.step === all.length - 1;
  const pictures = question.options.some((o) => o.imageUrl);
  show(
    el(
      "div",
      { class: "top" },
      el("span", { class: "brand" }, name),
      all.length > 1
        ? el("span", { class: "steps", "aria-label": `Question ${state.step + 1} of ${all.length}` }, all.map((_, i) => el("span", { class: i <= state.step ? "dot on" : "dot" })))
        : null,
    ),
    el("h1", {}, question.question),
    el("div", { class: pictures ? "grid" : "list" }, question.options.map((o) => option(question, o))),
    state.error ? el("p", { class: "error", role: "alert" }, state.error) : null,
    el(
      "div",
      { class: "bottom" },
      el("button", { class: "link", type: "button", disabled: state.sending, onclick: () => send(true) }, "Let EvonX choose"),
      el(
        "div",
        { class: "acts" },
        state.step > 0
          ? el("button", { class: "act", type: "button", disabled: state.sending, onclick: () => ((state.step -= 1), render()) }, "Back")
          : null,
        last
          ? el("button", { class: "act main", type: "button", disabled: state.sending || !state.picks[question.id], onclick: () => send(false) }, state.sending ? "Sending…" : "Start building")
          : el("button", { class: "act main", type: "button", disabled: !state.picks[question.id], onclick: () => ((state.step += 1), render()) }, "Next"),
      ),
    ),
  );
}

function theme(context) {
  if (context?.theme === "dark" || context?.theme === "light") document.documentElement.dataset.theme = context.theme;
}

app.ontoolresult = (params) => load(params.structuredContent);
app.onhostcontextchanged = (context) => theme(context);

app.connect().then(
  () => theme(app.getHostContext()),
  (error) => show(el("p", { class: "error" }, `The card could not reach the chat: ${error?.message ?? error}`)),
);
