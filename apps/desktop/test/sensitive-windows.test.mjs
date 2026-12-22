// Which windows pause screen sharing, and the user's own block list (#44).
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import sensitive from "../dist/main/capture/sensitive-windows.js";
import store from "../dist/main/capture/block-list-store.js";

const { checkBlockList, isBuiltInSensitive, matchesBlockList } = sensitive;
const { BlockListStore } = store;
const browser = (title) => ({ processName: "chrome.exe", title: `${title} - Google Chrome` });

test("built-in patterns cover banks and UPI, in India and elsewhere", () => {
  for (const title of [
    "State Bank of India - Personal Banking",
    "OnlineSBI",
    "Welcome to HDFC Bank NetBanking",
    "ICICI Bank | Log in",
    "Axis Mobile - Axis Bank",
    "Kotak Net Banking",
    "PNB ONE",
    "Bank of Baroda",
    "Complete your UPI payment",
    "PhonePe Payment Gateway",
    "Google Pay",
    "Paytm - Pay",
    "Razorpay Checkout",
    "भारतीय स्टेट बैंक",
    "यूपीआई भुगतान",
    "Chase Online",
    "Bank of America | Online Banking",
    "Wells Fargo Sign On",
    "Barclays Online Banking",
    "HSBC",
    "PayPal: Log in",
    "Some Local Bank - Login",
    "Some Local Bank | Accounts",
    "Your Local Bank: Account overview",
    "Union Bank",
    "TD Bank",
    "Razorpay",
    "Razorpay Dashboard",
    "Pay with PhonePe",
    "Citi",
    "Citibank Online",
    "DBS Login",
    "DBS digibank",
    "BHIM UPI",
    "BHIM",
    "BHIM - Making India Cashless",
    "Citi.com",
    "Sign on to Citi.com",
    "DBS",
    "Enter UPI PIN",
    "Enter your UPI ID",
    "UPI",
    "Kotak",
    "SBI Card",
    "(2) Paytm and 3 more pages",
    "Net Banking",
  ])
    assert.equal(isBuiltInSensitive(browser(title)), true, title);
});

test("built-in patterns leave ordinary windows alone", () => {
  for (const title of [
    "Inbox (3) - Mail",
    "bank.py - Visual Studio Code",
    "10000 mAh power bank",
    "The river bank in spring",
    "Paper chase - Wikipedia",
    "Groupid settings",
    "upi.ts - myapp - Visual Studio Code",
    "● upi-payment.ts - myapp - Visual Studio Code",
    "Razorpay Docs",
    "PayPal Developer Docs",
    "ANI UPI news",
    "Citi Bike map",
    "Bhim Rao - WhatsApp",
    "dbs - File Explorer",
    "Bhim - WhatsApp",
    "dbs - myapp - Visual Studio Code",
    "bank account kata - LeetCode",
    "Hashing passwords in Django",
    "Keeper of the Lost Cities - Wikipedia",
    "HashiCorp Vault tutorial",
    "Obsidian Vault - Obsidian",
    "",
  ])
    for (const window of [browser(title), { processName: "code.exe", title }])
      assert.equal(isBuiltInSensitive(window), false, title);
});

test("password managers and Windows credential prompts are recognised by process", () => {
  for (const processName of [
    "CredentialUIBroker.exe",
    "KeePassXC.exe",
    "1Password.exe",
    "ProtonPass.exe",
    "NordPass.exe",
    "keeperpasswordmanager.exe",
    "robotaskbaricon.exe",
    "robotaskbaricon-x64.exe",
  ])
    assert.equal(isBuiltInSensitive({ processName, title: "x" }), true, processName);
});

test("password managers in a browser are recognised by title", () => {
  for (const title of [
    "Vaults | Bitwarden Web vault",
    "LastPass - My Vault",
    "1Password - Vault",
    "My Vault - Proton Pass",
    "NordPass",
    "Keeper Vault",
    "Keeper® Password Manager",
    "Log in to RoboForm",
    "Dashlane web app",
    "Password Manager - Google Chrome",
    "Google Password Manager",
    "Passwords - Microsoft Edge",
    "Passwords and 2 more pages - Personal - Microsoft\u200b Edge",
    "Settings - Passwords",
  ])
    assert.equal(isBuiltInSensitive({ processName: "msedge.exe", title }), true, title);
});

test("invisible characters in a title cannot hide a match", () => {
  assert.equal(isBuiltInSensitive(browser("HDFC\u200b  Bank")), true);
  assert.equal(matchesBlockList(browser("Pay\u200broll 2026"), ["payroll"]), true);
});

test("a user entry matches part of a title or program name, in any case", () => {
  const window = { processName: "Signal.exe", title: "Family chat" };
  assert.equal(matchesBlockList(window, ["signal"]), true);
  assert.equal(matchesBlockList(window, ["FAMILY"]), true);
  assert.equal(matchesBlockList(window, ["work"]), false);
  assert.equal(matchesBlockList(window, []), false);
});

test("a block list is trimmed, deduplicated and bounded", () => {
  assert.deepEqual(checkBlockList([" Signal ", "signal", "", "My  diary"]), {
    ok: true,
    entries: ["Signal", "My diary"],
  });
  for (const bad of [
    "Signal",
    null,
    [1],
    ["x"],
    ["a".repeat(101)],
    ["\u200b\u200b\u200b"],
    Array.from({ length: 101 }, (_, i) => `entry ${i}`),
  ])
    assert.equal(checkBlockList(bad).ok, false);
});

test("the block list is kept in a file and survives a restart", () => {
  const dir = mkdtempSync(join(tmpdir(), "bitbot-block-"));
  const file = join(dir, "privacy-block-list.json");
  assert.deepEqual(new BlockListStore(file).entries(), []);
  assert.deepEqual(new BlockListStore(file).set(["Signal"]), { ok: true, entries: ["Signal"] });
  assert.deepEqual(new BlockListStore(file).entries(), ["Signal"]);
  assert.equal(new BlockListStore(file).set("nope").ok, false);
  assert.deepEqual(new BlockListStore(file).entries(), ["Signal"]);
  assert.deepEqual(readdirSync(dir), ["privacy-block-list.json"]);
  assert.match(readFileSync(file, "utf8"), /Signal/);
});

test("a damaged list reads as unknown, not empty, until the user saves it again", () => {
  const file = join(mkdtempSync(join(tmpdir(), "bitbot-block-")), "list.json");
  for (const bad of ["{", "[1]", '["x"]', "null"]) {
    writeFileSync(file, bad);
    assert.equal(new BlockListStore(file).entries(), null, bad);
  }
  const repaired = new BlockListStore(file);
  repaired.set([]);
  assert.deepEqual(repaired.entries(), []);
});

test("a list that cannot be written keeps the old one and says so", () => {
  const dir = mkdtempSync(join(tmpdir(), "bitbot-block-"));
  writeFileSync(join(dir, "file"), "");
  const blocked = new BlockListStore(join(dir, "file", "list.json"));
  assert.equal(blocked.set(["Signal"]).ok, false);
});

test("a name that is only private as a whole page title is found with or without a browser suffix", () => {
  for (const name of ["DBS", "BHIM"])
    for (const suffix of [
      "",
      " - Google Chrome",
      " - Personal - Microsoft\u200b Edge",
      " and 2 more pages - Personal - Microsoft Edge",
      " — Mozilla Firefox",
      " - Brave",
    ])
      assert.equal(
        isBuiltInSensitive({ processName: "chrome.exe", title: name + suffix }),
        true,
        name + suffix,
      );
});
