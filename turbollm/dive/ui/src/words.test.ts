import assert from "node:assert/strict";
import { test } from "node:test";
import { cardText, hintFor, mustBeRead, numberOf, offerFor, readFirst, spoken } from "./words.ts";

test("only what the user must read is shown", () => {
  assert.equal(mustBeRead("done", "do_it", false), false);
  assert.equal(mustBeRead("stopped", "do_it", false), false);
  assert.equal(mustBeRead("shown", "show_me", true), false, "the mark says it");
  assert.equal(mustBeRead("shown", "show_me", false), true, "nothing on the screen says it");
  assert.equal(mustBeRead("shown", "do_it", true), true, "it could not do it");
  for (const end of ["answered", "ask", "cannot", "failed"] as const) assert.equal(mustBeRead(end, "do_it", false), true, end);
});

test("a dead end has a way out", () => {
  const model = { name: "Big One", sees: true };
  assert.equal(offerFor("cannot", "do_it", false, null), "models");
  assert.equal(offerFor("cannot", "do_it", false, model), null);
  assert.equal(offerFor("shown", "show_me", false, model), "do_it");
  assert.equal(offerFor("shown", "show_me", true, model), null);
  assert.equal(offerFor("done", "do_it", false, null), null);
});

test("words", () => {
  assert.notEqual(hintFor("do_it"), hintFor("show_me"));
  assert.equal(spoken(" Click Save. "), "Click Save");
  assert.equal(spoken("Type wait..."), "Type wait...");
  assert.equal(spoken("Where is it?"), "Where is it?");
  assert.equal(numberOf("2. Save as"), "2");
  assert.equal(numberOf("Click “Save”"), "");
  assert.deepEqual(cardText({ what: "Click “Delete”.", window: "", reason: "" }), { what: "Click “Delete”?", where: "In a window without a name." });
});

test("spoken words are read before they are done, not before they are shown", () => {
  assert.deepEqual([readFirst("do_it"), readFirst("show_me")], [true, false]);
});
