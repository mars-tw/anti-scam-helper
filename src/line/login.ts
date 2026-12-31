import type { AuthState } from "../model/dto.js";
import type { LineProvider, LogoutResult, QRCallbacks } from "./provider.js";
import { describeFailure, requestTrail } from "../errorLog.js";

/** Redacted failure record (no QR URL, PIN or token ever reaches describeFailure output). */
function logFailure(label: string, error: unknown): void {
  try {
    console.error(label, describeFailure(error, { recent: requestTrail }));
  } catch {
    // logging must never change the login outcome
  }
}

/**
 * Owns the login state machine. Secrets (QR URL, PIN) never enter this class'
 * state: they flow only to the callbacks of the caller that started the login.
 */
export class LoginController {
  private current: AuthState = "restoring";
  private listeners = new Set<(state: AuthState) => void>();
  private loggingOut = false;
  private attempt = 0;

  constructor(private readonly provider: LineProvider) {}

  get state(): AuthState {
    return this.current;
  }

  subscribe(listener: (state: AuthState) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private transition(next: AuthState): void {
    this.current = next;
    for (const listener of this.listeners) listener(next);
  }

  /** A QR login in flight (or a finished one) owns the session: a background restore retry must not
   *  replace its client or flip "authenticating" back to idle/error (seen 2026-11-20 22:59:19, 23:09:22). */
  private restoreBlocked(): boolean {
    return this.current === "authenticating" || this.current === "ready";
  }

  async restore(): Promise<void> {
    if (this.restoreBlocked()) return;
    try {
      const restored = await this.provider.restoreSession();
      if (this.restoreBlocked()) return;
      this.transition(restored ? "ready" : "idle");
    } catch (error) {
      logFailure("LINE_RESTORE_FAILED", error);
      if (this.restoreBlocked()) return;
      this.fail();
    }
  }

  canStartQR(): boolean {
    return this.current === "idle" || this.current === "error";
  }

  async startQR(callbacks: QRCallbacks): Promise<void> {
    if (!this.canStartQR()) throw new Error("LOGIN_BUSY");
    const attempt = ++this.attempt;
    this.transition("authenticating");
    try {
      await this.provider.loginQR(callbacks);
      if (attempt === this.attempt) this.transition("ready");
    } catch (error) {
      logFailure(`LINE_QR_LOGIN_FAILED attempt=${attempt}`, error);
      // Only the newest attempt may move the state: an abandoned attempt timing out must not fail a live one.
      if (attempt === this.attempt) this.fail();
    }
  }

  canLogout(): boolean {
    return this.current === "ready" && !this.loggingOut;
  }

  async logout(): Promise<LogoutResult> {
    if (!this.canLogout()) throw new Error("LOGOUT_UNAVAILABLE");
    this.loggingOut = true;
    try {
      const result = await this.provider.logout();
      this.transition("idle");
      return result;
    } catch (error) {
      this.fail();
      throw error;
    } finally {
      this.loggingOut = false;
    }
  }

  fail(): void {
    this.transition("error");
  }
}
