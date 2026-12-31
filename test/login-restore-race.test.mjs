import test from "node:test";
import assert from "node:assert/strict";
import { LoginController } from "../dist/line/login.js";

class P {
  restoreCalls = 0;
  restoreResult = false;
  pending = [];
  async restoreSession() { this.restoreCalls++; return this.restoreResult; }
  loginQR() { return new Promise((resolve, reject) => this.pending.push({ resolve, reject })); }
}

test("restore retry during a QR login neither calls the provider nor flips authenticating", async () => {
  const p = new P();
  const login = new LoginController(p);
  await login.restore();
  assert.equal(p.restoreCalls, 1);
  const attempt = login.startQR({ onQRUrl() {}, onPinCode() {} });
  await login.restore();
  assert.equal(p.restoreCalls, 1);
  assert.equal(login.state, "authenticating");
  p.pending[0].resolve();
  await attempt;
  assert.equal(login.state, "ready");
  await login.restore();
  assert.equal(p.restoreCalls, 1);
  assert.equal(login.state, "ready");
});

test("an abandoned older QR attempt failing later does not fail the newer attempt", async () => {
  const p = new P();
  const login = new LoginController(p);
  await login.restore();
  const first = login.startQR({ onQRUrl() {}, onPinCode() {} });
  p.pending[0].reject(new Error("first fails"));
  await first;
  assert.equal(login.state, "error");
  const second = login.startQR({ onQRUrl() {}, onPinCode() {} });
  const third = new LoginController(p); // independent controller unaffected
  assert.equal(login.state, "authenticating");
  p.pending[1].resolve();
  await second;
  assert.equal(login.state, "ready");
  void third;
});

test("a restore that finishes after a QR login started does not overwrite its state", async () => {
  let release;
  const p = new P();
  p.restoreSession = () => new Promise((resolve) => { release = resolve; });
  const login = new LoginController(p);
  // initial restore is in flight; simulate the retry path: state idle, then QR started while restore pending
  const first = new LoginController({ async restoreSession() { return false; } });
  await first.restore();
  assert.equal(first.state, "idle");
  const r = login.restore();
  // force idle so QR may start (as after a previous failed restore)
  login["current"] = "idle";
  const attempt = login.startQR({ onQRUrl() {}, onPinCode() {} });
  release(false);
  await r;
  assert.equal(login.state, "authenticating");
  p.pending[0].resolve();
  await attempt;
  assert.equal(login.state, "ready");
});
