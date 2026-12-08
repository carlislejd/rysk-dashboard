"""Flask blueprint for Rysk Accumulator intelligence page and API."""

from flask import Blueprint, current_app, jsonify, redirect, render_template, request, url_for

from vault_services import build_vaults_overview

vaults_bp = Blueprint("vaults", __name__)


@vaults_bp.route("/accumulator")
def accumulator_page():
    """Render the Rysk Accumulator intelligence page."""
    return render_template("vaults.html")


@vaults_bp.route("/vaults")
def vaults_page():
    """Preserve legacy /vaults links by redirecting to /accumulator."""
    return redirect(url_for("vaults.accumulator_page"), code=302)


@vaults_bp.route("/api/accumulator/overview")
@vaults_bp.route("/api/vaults/overview")
def api_vaults_overview():
    """Use scope=accumulators to skip unrelated pool lookups on the Accumulator page."""
    try:
        refresh = request.args.get("refresh", "").lower() in ("1", "true", "yes")
        payload = build_vaults_overview(
            force_refresh=refresh, include_directory=request.args.get("scope") != "accumulators"
        )
        response = jsonify(success=True, **payload)
        response.headers["Cache-Control"] = "no-store"
        return response
    except Exception:
        current_app.logger.exception("Accumulator overview unavailable")
        return jsonify(success=False, error="Accumulator overview unavailable"), 503
