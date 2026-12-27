import assert from "node:assert/strict";
import test from "node:test";
import { applyTerms, editDistance, MAX_TERMS_LENGTH, parseTerms } from "../src/core/terms";

const AI = "nutsfunctie, Bellman, Bellman-vergelijking, value iteration, policy iteration, policy loss";

test("parses a comma, semicolon or newline separated list", () => {
  assert.deepEqual(parseTerms(" Bellman, nutsfunctie;policy  iteration\nBellman\n, a"), ["Bellman", "nutsfunctie", "policy iteration"]);
  assert.deepEqual(parseTerms(""), []);
  assert.deepEqual(parseTerms(undefined), []);
});

test("edit distance counts swaps as one edit", () => {
  assert.equal(editDistance("belman", "bellman"), 1);
  assert.equal(editDistance("nudgefunctie", "nutsfunctie"), 3);
  assert.equal(editDistance("ab", "ba"), 1);
});

test("fixes the mis-heard terms from a real lecture transcript", () => {
  const input = "De eerste, Value Iteration, die de Nudge-functie gaat benaderen. Als je Nudge-functies hebt, volgt die update de principes van die Belman-vergelijking. Dat is wat onze policy los eigenlijk is. Die policy volgt uit die Belmen vergelijking. Bij die belman equations heb je de max.";
  const { text, replacements } = applyTerms(input, AI);
  assert.equal(text, "De eerste, value iteration, die de nutsfunctie gaat benaderen. Als je nutsfuncties hebt, volgt die update de principes van die Bellman-vergelijking. Dat is wat onze policy loss eigenlijk is. Die policy volgt uit die Bellman-vergelijking. Bij die Bellman equations heb je de max.");
  assert.equal(replacements, 7);
});

test("glued compounds of a name get a hyphen, and nothing else is swallowed", () => {
  assert.equal(applyTerms("De update volgt de Belmanvergelijking is niet lineair.", "Bellman").text, "De update volgt de Bellman-vergelijking is niet lineair.");
  assert.equal(applyTerms("Die nut functie is hoog.", "nutsfunctie").text, "Die nutsfunctie is hoog.");
});

test("a term at the start of a sentence keeps its capital", () => {
  assert.equal(applyTerms("Goed. Nudge-functies zijn handig.", "nutsfunctie").text, "Goed. Nutsfuncties zijn handig.");
});

test("leaves real, different words alone", () => {
  const ethics = "Er is de ethiek en de deugdethiek. De deugdethici en de utilitaire ethiek, en de ingenieurs. Policy is beleid. Hij is los van de rest.";
  assert.deepEqual(applyTerms(ethics, "deugdethiek, utilitarisme, policy loss, Bellman"), { text: ethics, replacements: 0 });
  // No terms: text unchanged.
  assert.deepEqual(applyTerms("Belman", ""), { text: "Belman", replacements: 0 });
});

test("reads lists pasted from NotebookLM or a document: bullets, numbers, quotes, lines", () => {
  assert.deepEqual(parseTerms("- Bellman\n* nutsfunctie\n• policy iteration\n1. deugdethiek\n2) \"utilitarisme\"\n**Q-learning**\na) Markov-keten."), [
    "Bellman", "nutsfunctie", "policy iteration", "deugdethiek", "utilitarisme", "Q-learning", "Markov-keten"
  ]);
  // A term that only looks like a list letter is kept.
  assert.deepEqual(parseTerms("a priori, e-learning"), ["a priori", "e-learning"]);
});

test("takes up to 5000 characters, so a long glossary fits", () => {
  const list = Array.from({ length: 400 }, (_, i) => `vakterm${String(i).padStart(3, "0")}`).join(", ");
  assert.ok(list.length <= MAX_TERMS_LENGTH);
  assert.equal(parseTerms(list).length, 400);
});

test("only terms with the same first letter are tried, with the same result", () => {
  const terms = ["Bellman", "nutsfunctie", "policy iteration", "baseline", "beloningsfunctie", "Belgrado"];
  const text = "De Belman-vergelijking en de Nudge-functie.\n— nutsfuncties, policy iteratie en de beloningsfunctie.";
  assert.equal(applyTerms(text, terms).text, "De Bellman-vergelijking en de nutsfunctie.\n— nutsfuncties, policy iteratie en de beloningsfunctie.");
});

test("leaves correct words that resemble a term alone (found in a real lecture)", () => {
  const terms = "excellentie, verantwoordelijkheid, morele handelingsonzekerheid";
  for (const text of [
    "een heel goede, excellente universiteit",
    "heel verschillende verantwoordelijkheden, dus",
    "Je komt in de verantwoordelijkheidsladder en de verantwoordelijkheidswet",
    "een verantwoordelijkhedenlijst",
    "geconfronteerd met morele handelingsonzekerheid.",
    "die morele handelingsonzekerheid blijft"
  ]) assert.deepEqual(applyTerms(text, terms), { text, replacements: 0 });
});

test("does not see a short term in the front of an ordinary word", () => {
  const text = "Zij ondersteunen de institutionele kant.";
  assert.deepEqual(applyTerms(text, "ouders, instituut"), { text, replacements: 0 });
});
