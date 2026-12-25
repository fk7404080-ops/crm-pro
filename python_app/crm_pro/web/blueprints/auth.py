from __future__ import annotations

import hmac
import secrets

from flask import Blueprint, flash, jsonify, redirect, request, session, url_for

from ...errors import AppError
from ...identity import PkcePair
from ...mailer import send_password_reset
from ...security import BlockedIpError, InputCleaner, PasswordPolicy, TooManyAttempts
from .accounts import landing_target
from ..http_security import csrf_token
from ..view_helpers import (
    current_user,
    end_session,
    render_auth,
    render_error,
    services,
    start_session,
)

bp = Blueprint("auth", __name__)

def _wants_json() -> bool:
    return (
        "application/json" in (request.headers.get("Accept") or "")
        or request.headers.get("X-Requested-With") == "fetch"
    )

@bp.route("/login", methods=["GET", "POST"])
def login():
    user = current_user()
    if user is not None:
        return redirect(landing_target(user))

    svc = services()
    google_enabled = bool(svc.google and svc.google.is_configured)
    if request.method == "POST":
        email = ""
        ip = request.remote_addr or "unknown"
        is_json = _wants_json()
        try:
            email = InputCleaner.email(request.form.get("email"))
            password = InputCleaner.text(request.form.get("password"), 128, "Password")
            svc.throttle.check(ip, email)
            with svc.lock:
                signed_in = svc.registry.login(
                    email, password, ip=ip, user_agent=request.headers.get("User-Agent", "")
                )
            svc.throttle.record_success(email)
            start_session(signed_in)
            target = landing_target(signed_in)
            if is_json:
                return jsonify({"ok": True, "redirect": target})
            flash(f"Welcome back, {signed_in.name}.", "success")
            return redirect(target)
        except BlockedIpError:
            err_msg = "Access blocked from this IP address."
            if is_json:
                return jsonify({"ok": False, "csrfToken": csrf_token(), "error": err_msg}), 403
            flash(err_msg, "error")
        except TooManyAttempts:
            err_msg = "Too many login attempts. Please wait a few minutes."
            if is_json:
                return jsonify({"ok": False, "csrfToken": csrf_token(), "error": err_msg}), 429
            flash(err_msg, "error")
        except AppError as exc:
            svc.throttle.record_failure(ip, email)
            if is_json:
                return jsonify({"ok": False, "csrfToken": csrf_token(), "error": exc.message}), exc.status
            flash(exc.message, "error")
        return render_auth("login.html", "Welcome", google_enabled=google_enabled, prefill_email=email)

    return render_auth("login.html", "Welcome", google_enabled=google_enabled, prefill_email="")

@bp.route("/signup", methods=["GET", "POST"])
def signup():
    user = current_user()
    if user is not None:
        return redirect(landing_target(user))

    svc = services()
    google_enabled = bool(svc.google and svc.google.is_configured)
    if request.method == "POST":
        ip = request.remote_addr or "unknown"
        if not svc.signup_limiter.allow(f"ip:{ip}"):
            return render_error("Too many requests", "Too many signup attempts. Please wait a few minutes and try again.", 429)
        try:
            business_name = InputCleaner.text(request.form.get("business_name"), 80, "Business name")
            owner_name = InputCleaner.text(request.form.get("name"), 80, "Your name")
            email = InputCleaner.email(request.form.get("email"))
            password = InputCleaner.text(request.form.get("password"), 128, "Password")
            confirm = request.form.get("confirm", "")
            if password != confirm:
                raise ValueError("Passwords do not match.")
            PasswordPolicy.check(password)
            with svc.lock:
                owner = svc.registry.open_business(business_name, owner_name, email, password)
            start_session(owner)
            flash("Your business workspace is ready!", "success")
            return redirect(url_for("accounts.dashboard"))
        except ValueError as exc:
            flash(str(exc), "error")
        except AppError as exc:
            flash(exc.message, "error")
    return render_auth("signup.html", "Create workspace", google_enabled=google_enabled)

@bp.route("/forgot-password", methods=["GET", "POST"])
def forgot_password():
    svc = services()
    if request.method == "POST":
        ip = request.remote_addr or "unknown"
        if not svc.reset_limiter.allow(f"ip:{ip}"):
            return render_error("Too many requests", "Too many reset requests. Please wait a few minutes and try again.", 429)
        try:
            email = InputCleaner.email(request.form.get("email"))
            with svc.lock:
                rec = svc.registry.request_password_reset(email)
            if rec is not None and svc.settings.smtp_enabled:
                reset_url = url_for("auth.reset_password", token=rec.token, _external=True)
                try:
                    send_password_reset(svc.settings, to=rec.email, reset_url=reset_url)
                except Exception as exc:
                    svc.registry.log_error(f"Password reset email failed: {exc}", "/forgot-password")
            flash("If that email belongs to an active account, password reset instructions have been sent.", "success")
        except AppError as exc:
            flash(exc.message, "error")
    return render_auth("forgot_password.html", "Forgot password")

@bp.route("/reset-password/<token>", methods=["GET", "POST"])
def reset_password(token: str):
    svc = services()
    rec = svc.registry.reset_tokens.get(token)
    valid = bool(rec is not None and rec.is_valid)
    if request.method == "POST":
        ip = request.remote_addr or "unknown"
        if not svc.reset_action_limiter.allow(f"ip:{ip}"):
            return render_error("Too many requests", "Please wait a few minutes and try again.", 429)
        try:
            new_pw = request.form.get("new_password", "")
            confirm = request.form.get("confirm", "")
            with svc.lock:
                svc.registry.complete_password_reset(token, new_pw, confirm)
            flash("Your password has been updated. Please sign in with your new password.", "success")
            return redirect(url_for("auth.login"))
        except AppError as exc:
            flash(exc.message, "error")
    return render_auth("reset_password.html", "Reset password", token=token, valid=valid)

@bp.route("/invite/<token>", methods=["GET", "POST"])
def accept_invite(token: str):
    svc = services()
    found = svc.registry.find_invitation(token)
    valid = bool(found and not found[1].is_accepted and not found[1].is_expired)
    inv_name = found[1].name if found else ""
    inv_email = found[1].email if found else ""
    biz_name = found[0].business.name if found else ""

    if request.method == "POST":
        ip = request.remote_addr or "unknown"
        if not svc.reset_action_limiter.allow(f"ip:{ip}"):
            return render_error("Too many requests", "Please wait a few minutes and try again.", 429)
        try:
            if not found:
                raise ValueError("This invitation link is invalid or expired.")
            tenant, _inv = found
            password = request.form.get("password", "")
            confirm = request.form.get("confirm", "")
            if password != confirm:
                raise ValueError("Passwords do not match.")
            with svc.lock:
                member = tenant.crm.accept_invitation(token, password)
            start_session(member)
            flash(f"Welcome to {tenant.business.name}, {member.name}!", "success")
            return redirect(url_for("accounts.dashboard"))
        except ValueError as exc:
            flash(str(exc), "error")
        except AppError as exc:
            flash(exc.message, "error")
    return render_auth(
        "accept_invite.html",
        "Accept invitation",
        token=token,
        valid=valid,
        inv_name=inv_name,
        inv_email=inv_email,
        biz_name=biz_name,
    )

@bp.route("/auth/google")
def google_login():
    svc = services()
    if not svc.google or not svc.google.is_configured:
        flash("Google sign-in is not configured.", "error")
        return redirect(url_for("auth.login"))
    pkce = PkcePair.create()
    state = secrets.token_urlsafe(24)
    session["oauth_state"] = state
    session["oauth_verifier"] = pkce.verifier
    redirect_uri = svc.settings.oauth_redirect_uri or url_for("auth.google_callback", _external=True)
    return redirect(svc.google.authorization_url(redirect_uri, state, pkce.challenge))

@bp.route("/auth/google/callback")
def google_callback():
    svc = services()
    if not svc.google or not svc.google.is_configured:
        flash("Google sign-in is not configured.", "error")
        return redirect(url_for("auth.login"))
    expected_state = session.pop("oauth_state", "")
    verifier = session.pop("oauth_verifier", "")
    supplied_state = request.args.get("state", "")
    code = request.args.get("code", "")
    if not expected_state or not hmac.compare_digest(expected_state, supplied_state) or not code or not verifier:
        flash("Google sign-in could not be verified. Please try again.", "error")
        return redirect(url_for("auth.login"))
    try:
        redirect_uri = svc.settings.oauth_redirect_uri or url_for("auth.google_callback", _external=True)
        profile = svc.google.profile_from_code(code, redirect_uri, verifier)
        with svc.lock:
            signed_in = svc.registry.sign_in_with_identity(profile)
        start_session(signed_in)
        return redirect(landing_target(signed_in))
    except AppError as exc:
        flash(exc.message, "error")
        return redirect(url_for("auth.login"))

@bp.route("/logout", methods=["POST"])
def logout():
    end_session()
    flash("You have been signed out.", "success")
    return redirect(url_for("auth.login"))
