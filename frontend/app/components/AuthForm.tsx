"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { API_BASE } from "../lib/api";
import { safeReturnTo } from "../lib/auth";
import PasswordChecklist, { checkPasswordRules } from "./PasswordChecklist";

type AvailabilityState = "idle" | "checking" | "available" | "taken";

function getRegistrationEmailError(email: string, typeMismatch: boolean) {
  if (!email) return "Enter your email address.";
  if (typeMismatch || !email.slice(email.lastIndexOf("@") + 1).includes(".")) {
    return "Enter a valid email address.";
  }
  if (Array.from(email).length > 150) return "Email address must be 150 characters or fewer.";
  return null;
}

export default function AuthForm({ mode }: { mode: "login" | "register" }) {
  const registering = mode === "register";
  const router = useRouter();
  const searchParams = useSearchParams();
  const returnTo = safeReturnTo(searchParams.get("next"));
  const alternateHref = `${registering ? "/login" : "/register"}?next=${encodeURIComponent(
    returnTo
  )}`;

  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [passwordConfirmation, setPasswordConfirmation] = useState("");
  const [showEmailFeedback, setShowEmailFeedback] = useState(false);
  const [showConfirmationFeedback, setShowConfirmationFeedback] = useState(false);
  const [emailTypeMismatch, setEmailTypeMismatch] = useState(false);
  const [serverEmailError, setServerEmailError] = useState<string | null>(null);
  const [usernameStatus, setUsernameStatus] = useState<AvailabilityState>("idle");
  const [emailStatus, setEmailStatus] = useState<AvailabilityState>("idle");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const trimmedUsername = username.trim();
  const registrationEmail = email.trim();
  const emailFormatError = registering
    ? getRegistrationEmailError(registrationEmail, emailTypeMismatch)
    : null;
  const passwordRules = checkPasswordRules(password);
  const confirmationError = !passwordConfirmation
    ? "Retype your password."
    : passwordConfirmation !== password
    ? "Passwords do not match."
    : null;

  // Debounced live username availability check
  useEffect(() => {
    if (!registering) return;
    if (!trimmedUsername) {
      setUsernameStatus("idle");
      return;
    }

    const controller = new AbortController();
    setUsernameStatus("checking");
    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({ username: trimmedUsername });
        const res = await fetch(`${API_BASE}/users/check-availability?${params.toString()}`, {
          signal: controller.signal,
        });
        if (!res.ok || controller.signal.aborted) return;
        const data = (await res.json()) as { username_available?: boolean | null };
        if (controller.signal.aborted) return;
        setUsernameStatus(data.username_available === false ? "taken" : "available");
      } catch {
        if (!controller.signal.aborted) setUsernameStatus("idle");
      }
    }, 350);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [registering, trimmedUsername]);

  // Debounced live email availability check
  useEffect(() => {
    if (!registering) return;
    if (!registrationEmail || emailFormatError) {
      setEmailStatus("idle");
      return;
    }

    const controller = new AbortController();
    setEmailStatus("checking");
    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({ email: registrationEmail });
        const res = await fetch(`${API_BASE}/users/check-availability?${params.toString()}`, {
          signal: controller.signal,
        });
        if (!res.ok || controller.signal.aborted) return;
        const data = (await res.json()) as { email_available?: boolean | null };
        if (controller.signal.aborted) return;
        setEmailStatus(data.email_available === false ? "taken" : "available");
      } catch {
        if (!controller.signal.aborted) setEmailStatus("idle");
      }
    }, 350);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [registering, registrationEmail, emailFormatError]);

  const emailFeedbackError =
    emailFormatError ??
    serverEmailError ??
    (emailStatus === "taken" ? "This email is already registered." : null);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (loading) return;
    setError(null);
    if (registering) {
      setShowEmailFeedback(true);
      setShowConfirmationFeedback(true);
      if (
        !trimmedUsername ||
        usernameStatus === "taken" ||
        emailFormatError ||
        emailStatus === "taken" ||
        !passwordRules.allMet ||
        confirmationError
      ) {
        if (usernameStatus === "taken") {
          setError("Please choose an available username.");
        } else if (emailStatus === "taken") {
          setError("That email address is already registered.");
        } else if (!passwordRules.allMet) {
          setError("Please meet all password requirements below.");
        }
        return;
      }
      setServerEmailError(null);
    }
    setLoading(true);
    try {
      const response = await fetch(`${API_BASE}${registering ? "/users/register" : "/login"}`, {
        method: "POST",
        headers: {
          "Content-Type": registering ? "application/json" : "application/x-www-form-urlencoded",
        },
        body: registering
          ? JSON.stringify({ username: trimmedUsername, email: registrationEmail, password })
          : new URLSearchParams({ username: trimmedUsername, password }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const invalidEmail =
          registering &&
          Array.isArray(data.detail) &&
          data.detail.some((issue: { loc?: string[] }) => issue.loc?.includes("email"));
        if (invalidEmail) {
          setServerEmailError("Enter a valid email address.");
          return;
        }
        throw new Error(
          typeof data.detail === "string"
            ? data.detail
            : "We couldn’t complete your request. Please try again."
        );
      }
      if (typeof data.access_token !== "string" || !data.access_token) {
        throw new Error("Sign-in was incomplete. Please try again.");
      }
      localStorage.setItem("token", data.access_token);
      window.dispatchEvent(new Event("authChange"));
      router.replace(returnTo);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to connect. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="page-container">
      <div className="mx-auto max-w-lg rounded-3xl border border-ui-border bg-ui-surface p-6 shadow-sm sm:p-9">
        <section aria-labelledby="auth-heading">
          <p className="page-eyebrow">{registering ? "Get started" : "Welcome back"}</p>
          <h1 id="auth-heading" className="page-title mt-3">
            {registering ? "Create your account" : "Log in to ComfTalk"}
          </h1>
          <form onSubmit={handleSubmit} className="mt-7 space-y-5" aria-busy={loading}>
            <fieldset disabled={loading} className="space-y-5">
              <div className="space-y-2">
                <label htmlFor="auth-username" className="form-label">
                  {registering ? "Username" : "Email or username"}
                </label>
                <input
                  id="auth-username"
                  name="username"
                  type="text"
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                  required
                  className="form-input"
                  aria-describedby={registering ? "auth-username-feedback" : undefined}
                  aria-invalid={registering ? usernameStatus === "taken" : undefined}
                />
                {registering && trimmedUsername && (
                  <p
                    id="auth-username-feedback"
                    aria-live="polite"
                    className={
                      usernameStatus === "taken"
                        ? "text-xs font-medium text-ui-accent"
                        : usernameStatus === "available"
                        ? "text-xs font-medium text-ui-sage"
                        : "text-xs text-ui-muted"
                    }
                  >
                    {usernameStatus === "checking"
                      ? "Checking username availability…"
                      : usernameStatus === "taken"
                      ? "This username is already taken."
                      : usernameStatus === "available"
                      ? "Username is available."
                      : ""}
                  </p>
                )}
              </div>

              {registering && (
                <div className="space-y-2">
                  <label htmlFor="auth-email" className="form-label">
                    Email address
                  </label>
                  <input
                    id="auth-email"
                    name="email"
                    type="email"
                    autoComplete="email"
                    autoCapitalize="none"
                    value={email}
                    onChange={(event) => {
                      setEmail(event.currentTarget.value);
                      setEmailTypeMismatch(event.currentTarget.validity.typeMismatch);
                      setServerEmailError(null);
                      setShowEmailFeedback(true);
                    }}
                    onInvalid={(event) => {
                      event.preventDefault();
                      setEmailTypeMismatch(event.currentTarget.validity.typeMismatch);
                      setShowEmailFeedback(true);
                    }}
                    required
                    className="form-input"
                    aria-describedby="auth-email-feedback"
                    aria-invalid={showEmailFeedback && Boolean(emailFeedbackError)}
                  />
                  <p
                    id="auth-email-feedback"
                    aria-live="polite"
                    className={
                      emailFeedbackError
                        ? "text-xs font-medium text-ui-accent"
                        : emailStatus === "available"
                        ? "text-xs font-medium text-ui-sage"
                        : "text-xs text-ui-muted"
                    }
                  >
                    {showEmailFeedback &&
                      (emailFeedbackError ??
                        (emailStatus === "checking"
                          ? "Checking email availability…"
                          : emailStatus === "available"
                          ? "Email address is available."
                          : "Email format looks good."))}
                  </p>
                </div>
              )}

              <div className="space-y-2">
                <label htmlFor="auth-password" className="form-label">
                  Password
                </label>
                <div className="relative">
                  <input
                    id="auth-password"
                    name="password"
                    type={showPassword ? "text" : "password"}
                    autoComplete={registering ? "new-password" : "current-password"}
                    value={password}
                    onChange={(event) => setPassword(event.currentTarget.value)}
                    required
                    className="form-input pr-20"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    aria-pressed={showPassword}
                    className="absolute inset-y-0 right-1 cursor-pointer rounded-lg px-3 text-sm font-medium text-ui-muted hover:text-ui-sage focus-visible:outline-2 focus-visible:outline-brand-primary"
                  >
                    {showPassword ? "Hide" : "Show"}
                  </button>
                </div>
                {registering && <PasswordChecklist password={password} />}
              </div>

              {registering && (
                <div className="space-y-2">
                  <label htmlFor="auth-password-confirmation" className="form-label">
                    Retype password
                  </label>
                  <input
                    id="auth-password-confirmation"
                    name="password-confirmation"
                    type={showPassword ? "text" : "password"}
                    autoComplete="new-password"
                    value={passwordConfirmation}
                    onChange={(event) => {
                      setPasswordConfirmation(event.currentTarget.value);
                      setShowConfirmationFeedback(true);
                    }}
                    onInvalid={(event) => {
                      event.preventDefault();
                      setShowConfirmationFeedback(true);
                    }}
                    required
                    className="form-input"
                    aria-describedby="auth-password-confirmation-feedback"
                    aria-invalid={showConfirmationFeedback && Boolean(confirmationError)}
                  />
                  <p
                    id="auth-password-confirmation-feedback"
                    aria-live="polite"
                    className={
                      confirmationError
                        ? "text-xs font-medium text-ui-accent"
                        : "text-xs font-medium text-ui-sage"
                    }
                  >
                    {showConfirmationFeedback && (confirmationError ?? "Passwords match.")}
                  </p>
                </div>
              )}
            </fieldset>

            {error && (
              <p
                id="auth-error"
                role="alert"
                className="rounded-xl border border-brand-primary/30 bg-brand-primary/10 p-3 text-sm text-ui-text"
              >
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={
                loading ||
                (registering &&
                  (usernameStatus === "checking" ||
                    emailStatus === "checking" ||
                    usernameStatus === "taken" ||
                    emailStatus === "taken"))
              }
              className="button-primary w-full"
            >
              {loading
                ? registering
                  ? "Creating account…"
                  : "Logging in…"
                : registering
                ? "Create account"
                : "Log in"}
            </button>
          </form>

          <p className="mt-6 text-center text-sm text-ui-muted">
            {registering ? "Already have an account?" : "New to ComfTalk?"}{" "}
            <Link
              href={alternateHref}
              className="font-semibold text-ui-accent underline-offset-4 hover:text-ui-sage hover:underline dark:text-brand-primary dark:hover:text-ui-sage"
            >
              {registering ? "Log in" : "Create an account"}
            </Link>
          </p>
          <Link
            href="/"
            className="mt-6 block text-center text-sm text-ui-muted underline-offset-4 hover:text-ui-sage hover:underline"
          >
            Back to practice
          </Link>
        </section>
      </div>
    </main>
  );
}
