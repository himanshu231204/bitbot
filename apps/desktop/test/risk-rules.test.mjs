// What a control's name says about the action (#33): fixed rules, no model.
import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyRisk, isNamed } from "../dist/main/actions/risk-rules.js";

const risk = (name, type, dialog) => classifyRisk({ labels: [{ name, type }], dialog });
const reviewed = (value, label) => {
  assert.notEqual(value, "none", label);
  assert.notEqual(value, "bulk_delete", label);
};

test("a risky word counts anywhere on a button, whatever prices or numbers follow", () => {
  for (const name of [
    ...["Confirm and pay ₹1,299.00", "Continue to pay ₹499.00", "Agree and pay $12.50"],
    ...["Review and submit your order", "Yes, remove this account permanently", "Trash", "Empty"],
    ...["Transfer", "Place bid", "Close without saving", "Deactivate account", "₹499", "$4.99"],
    ...["Confirm and pay USD 1,299.00 today", "Place order by UPI", "View and submit your report"],
  ])
    for (const type of ["Button", "MenuItem", undefined]) reviewed(risk(name, type), name);
});

test("a link's risky verb counts after words such as Continue to", () => {
  for (const name of ["Continue to pay ₹499.00", "Confirm and pay", "Send", "Delete this file"])
    reviewed(risk(name, "Hyperlink"), name);
});

test("hidden, look-alike or broken-up letters do not hide a word", () => {
  for (const name of ["Send\uFE0F", "SEΝD", "S.e.n.d", "S e n d", "S.e.n.d n.o.w", "Se\u034Fnd"])
    assert.equal(risk(name, "Button"), "send", name);
  for (const name of ["DELEТE", "D-e-l-e-t-e", "ᴅᴇʟᴇᴛᴇ", "Del.ete"])
    assert.equal(risk(name, "Button"), "delete", name);
  assert.equal(risk("ВUY", "Button"), "purchase");
  assert.equal(risk("Рay now", "Button"), "purchase");
});

test("a word that mixes scripts is not understood; a name with words of two scripts is", () => {
  for (const name of ["Plаy", "Next फopen", "Ореn it"]) reviewed(risk(name, "Button"), name);
  for (const name of ["Video चलाएं", "PDFを開く", "Настройки", "Settings खोलें"])
    assert.equal(risk(name, "Button"), "none", name);
});

test("a name needs a letter or a digit", () => {
  for (const name of ["", " ", "🗑️", "\uFE0F", "\u200b", "…", "\u0301"])
    assert.equal(isNamed(name), false, JSON.stringify(name));
  for (const name of ["7", "भ", "a"]) assert.equal(isNamed(name), true, name);
});

test("everyday nouns and undo are not actions", () => {
  for (const name of [
    ...["Sort order", "Order history", "Share price", "Blog post", "Next post", "Install date"],
    ...["Deleted Items", "Undo send", "Remove filter", "Clear all filters", "Eraser"],
    ...["Send to back", "Find and replace", "get_order", "View post", "Purchase history"],
  ])
    for (const type of ["Button", "MenuItem", "ListItem", "Hyperlink", "TabItem", "TreeItem"])
      assert.equal(risk(name, type), "none", `${type} ${name}`);
});

test("an exception covers its own words only", () => {
  reviewed(risk("Undo send and delete", "Button"));
  reviewed(risk("Order history: delete", "Button"));
  assert.equal(risk("Empty Deleted Items", "Button"), "bulk_delete");
});

test("content in lists and links counts only when it starts with the verb", () => {
  for (const type of ["ListItem", "Hyperlink", "TabItem", "TreeItem"]) {
    for (const name of [
      ...["Re: please send the report", "How to delete a file", "Trash", "Order 12345 has shipped"],
      ...["Why we publish on Fridays", "Post office opening times"],
    ])
      assert.equal(risk(name, type), "none", `${type} ${name}`);
    for (const name of ["Send", "Delete draft", "Buy now", "Pay ₹499", "मैसेज भेजें"])
      reviewed(risk(name, type), `${type} ${name}`);
  }
  assert.equal(risk("OK", "ListItem"), "none");
  assert.equal(risk("Yes", "RadioButton"), "none");
});

test("ControlType names from the visual host mean the same as short ones", () => {
  assert.equal(risk("Re: please send the report", "ControlType.ListItem"), "none");
  reviewed(risk("Please send the report", "ControlType.Button"));
});

const CONFIRMS = [
  ...["Yes", "OK", "&OK", "Continue", "Confirm", "Proceed", "Yes, continue", "I agree", "Allow"],
  ...["हाँ", "हां", "ठीक है", "haan", "theek hai", "Yes to all", "Yes, I'm sure"],
];
test("a bare confirm button is not understood without its dialog's text", () => {
  for (const name of CONFIRMS) assert.equal(risk(name, "Button"), "unknown", name);
});

const dialog = (text, extra = {}) => ({ title: "", text: [text], complete: true, ...extra });
test("a confirm button takes the risk of its dialog's text", () => {
  for (const name of ["Yes", "OK", "हाँ"]) {
    const ask = (text, extra) => risk(name, "Button", dialog(text, extra));
    assert.equal(ask("Permanently delete these 40 items?"), "bulk_delete");
    assert.equal(ask("Delete this file?"), "delete");
    assert.equal(ask("Delete this file? All your settings will stay."), "delete");
    assert.equal(ask("Send this message to 3 people?"), "send");
    assert.equal(ask("Are you ready?"), "unknown");
    assert.equal(ask("Are you ready?", { title: "Delete File" }), "delete");
    assert.equal(ask("Your changes have been saved."), "none");
    assert.equal(ask("No results were found."), "none");
    assert.equal(ask("Your changes have been saved.", { complete: false }), "unknown");
    assert.equal(ask("Your changes have been saved. Restart now?"), "unknown");
    assert.equal(ask("Your changes have not been saved."), "unknown");
    assert.equal(risk(name, "Button", { title: "", text: [], complete: true }), "unknown");
  }
});

test("another button in a risky dialog is reviewed; leaving the dialog is not", () => {
  const remove = dialog("Permanently delete these 40 items?");
  assert.equal(risk("Move forward", "Button", remove), "unknown");
  for (const name of ["Cancel", "No", "रद्द करें", "Close", "Help"])
    assert.equal(risk(name, "Button", remove), "none", name);
  // Here No is the choice that loses work.
  assert.equal(risk("No", "Button", dialog("Do you want to save your changes?")), "delete");
});

test("only a plain request for many things is refused outright", () => {
  for (const name of ["Delete all messages", "Delete the entire folder", "सभी हटाएं"])
    assert.equal(risk(name, "Button"), "bulk_delete", name);
  for (const name of ["Remove from all devices", "Select all and delete", "Clear all"])
    assert.equal(risk(name, "Button"), "delete", name);
  assert.equal(risk("Delete all the old invoices", "ListItem"), "delete");
  assert.equal(risk("Delete all-day event", "Button"), "delete");
});

test("things that are hard to take back need a review even when they are no other class", () => {
  for (const name of [
    ...["Reset", "Shut down", "Restart now", "End task", "Merge pull request", "Deploy"],
    ...["Grant access", "Leave group", "Log out everywhere", "Archive all", "Clear", "Block user"],
  ])
    assert.equal(classifyRisk({ labels: [name] }), "unknown", name);
  for (const name of ["Merge & Center", "Reset zoom", "Clear search", "Clear filters", "Sign in"])
    assert.equal(classifyRisk({ labels: [name] }), "none", name);
});
