"""Public pages: SEO files, privacy, contact form, thank-you."""
import json, os, time, urllib.parse, urllib.request
from flask import Blueprint, Response, abort, redirect, render_template, request
import sqlalchemy as sa
from ..http_security import csrf_token
from ..view_helpers import current_user

bp = Blueprint("site", __name__)
PUBLIC = ["/", "/signup", "/login", "/contact", "/privacy"]
TESTIMONIALS = []  # only real ones, with permission: {"quote": "", "name": "", "business": ""}
DESCRIPTIONS = {
    "/": "Manage leads, customers, invoices, follow-ups and complaints in one simple CRM workspace.",
    "/login": "Sign in to your CRM Pro workspace.",
    "/signup": "Create a CRM Pro workspace for your business and start tracking leads.",
    "/contact": "Contact the CRM Pro team with a question about the product.",
    "/privacy": "What data CRM Pro collects, why, and how to ask for it to be removed.",
    "/thank-you": "Your message has been received by CRM Pro.",
}
meta = sa.MetaData()
messages = sa.Table("contact_messages", meta, sa.Column("id", sa.Integer, primary_key=True),
    sa.Column("at", sa.Float), sa.Column("name", sa.String(100)), sa.Column("email", sa.String(200)), sa.Column("message", sa.Text))
_engine = None

def engine():
    global _engine
    if _engine is None:
        url = os.environ.get("DATABASE_URL") or "sqlite:///contact.db"
        if url.startswith("postgres://"):
            url = "postgresql://" + url[11:]
        e = sa.create_engine(url, pool_pre_ping=True)
        meta.create_all(e)
        _engine = e
    return _engine

@bp.app_context_processor
def site_vars():
    path = request.path
    return {"meta_description": DESCRIPTIONS.get(path, "CRM Pro workspace."), "indexable": path in PUBLIC,
            "site_url": request.url_root.rstrip("/"), "testimonials": TESTIMONIALS,
            "ga_id": os.environ.get("GA_MEASUREMENT_ID", "") if path in DESCRIPTIONS else "",
            "support_email": os.environ.get("SUPPORT_EMAIL", "")}

@bp.get("/robots.txt")
def robots():
    return Response(f"User-agent: *\nDisallow: /api/\nSitemap: {request.url_root}sitemap.xml\n", mimetype="text/plain")

@bp.get("/sitemap.xml")
def sitemap():
    urls = "".join(f"<url><loc>{request.url_root.rstrip('/')}{p}</loc></url>" for p in PUBLIC)
    return Response(f'<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">{urls}</urlset>', mimetype="application/xml")

def human() -> bool:
    secret = os.environ.get("TURNSTILE_SECRET_KEY")
    if not secret:
        return True
    data = urllib.parse.urlencode({"secret": secret, "response": request.form.get("cf-turnstile-response", "")}).encode()
    try:
        with urllib.request.urlopen("https://challenges.cloudflare.com/turnstile/v0/siteverify", data, timeout=8) as r:
            return bool(json.load(r).get("success"))
    except (OSError, ValueError):
        return False

@bp.route("/contact", methods=["GET", "POST"])
def contact():
    error = ""
    if request.method == "POST":
        if request.form.get("website"):  # honeypot
            return redirect("/thank-you")
        f = {k: request.form.get(k, "").strip() for k in ("name", "email", "message")}
        if not all(f.values()) or "@" not in f["email"] or len(f["message"]) > 3000:
            error = "Please fill in every field with a valid email."
        elif not human():
            error = "Spam check failed. Please try again."
        else:
            try:
                with engine().begin() as c:
                    c.execute(messages.insert().values(at=time.time(), name=f["name"][:100], email=f["email"][:200], message=f["message"]))
                return redirect("/thank-you")
            except sa.exc.SQLAlchemyError:
                error = "Your message could not be saved. Please try again later."
    return render_template("site.html", page="contact", title="Contact us", error=error, csrf_token=csrf_token(),
                           sitekey=os.environ.get("TURNSTILE_SITE_KEY", ""))

@bp.get("/thank-you")
def thank_you():
    return render_template("site.html", page="thanks", title="Thank you")

@bp.get("/privacy")
def privacy():
    return render_template("site.html", page="privacy", title="Privacy Policy")

@bp.get("/platform/messages")
def inbox():
    user = current_user()
    if not user or not user.is_platform_owner:
        abort(403)
    with engine().connect() as c:
        rows = c.execute(messages.select().order_by(messages.c.id.desc()).limit(100)).all()
    return render_template("site.html", page="inbox", title="Contact messages", rows=rows)
