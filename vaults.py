"""Flask blueprint for Rysk V8 Vaults & Accumulators tab and API."""

from flask import Blueprint, current_app, jsonify, render_template, request

from vault_services import build_vaults_overview

vaults_bp = Blueprint("vaults", __name__)


@vaults_bp.route("/vaults")
def vaults_page():
    """Render the Rysk V8 Vaults & Accumulators intelligence page."""
    return render_template("vaults.html")


@vaults_bp.route("/api/vaults/overview")
def api_vaults_overview():
    """Use scope=accumulators to skip unrelated pool lookups on the vault page."""
    try:
        refresh = request.args.get("refresh", "").lower() in ("1", "true", "yes")
        payload = build_vaults_overview(
            force_refresh=refresh, include_directory=request.args.get("scope") != "accumulators"
        )
        response = jsonify(success=True, **payload)
        response.headers["Cache-Control"] = "no-store"
        return response
    except Exception:
        current_app.logger.exception("Vaults overview unavailable")
        return jsonify(success=False, error="Vaults overview unavailable"), 503
