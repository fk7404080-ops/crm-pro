from __future__ import annotations

from datetime import date
from typing import Any, Optional

from .models import Lead, User
from .workspace import Workspace

SOURCE_COLORS = ("#38bdf8", "#2563eb", "#a78bfa", "#34d399", "#f59e0b", "#f472b6")

class LeadRiskScorer:
    BASE_BY_STAGE = {"New": 30, "Qualified": 45, "Proposal": 60}

    def score(self, lead: Lead, today: date) -> tuple[int, str]:
        if lead.stage == "Won":
            return 5, "Low"
        val = self.BASE_BY_STAGE.get(lead.stage, 50) + min(max(lead.age_in_days(today), 0), 30)
        if lead.value > 200_000:
            val += 5
        val = min(95, val)
        label = "High" if val >= 60 else "Medium" if val >= 40 else "Low"
        return val, label

class PipelineAnalytics:
    def __init__(self, workspace: Workspace) -> None:
        self._workspace = workspace

    def summary(self, today: date, user: Optional[User] = None) -> dict[str, Any]:
        leads = self._workspace.pipeline.visible_to(user) if user else self._workspace.pipeline.all()
        total = len(leads)
        won = [l for l in leads if l.stage == "Won"]
        win_rate = round(len(won) * 100 / total) if total else 0
        pending = self._workspace.followups.pending(user)
        overdue = sum(1 for f in pending if f.is_overdue(today))
        new_count = sum(1 for l in leads if l.stage == "New")
        health = self._health(total, win_rate, new_count, overdue, len(pending))
        sources = self._sources(leads, total)
        return {
            "health": health,
            "health_label": "Strong" if health >= 70 else "Fair" if health >= 45 else "Needs work",
            "observations": self._observations(total, win_rate, new_count, overdue),
            "pipeline": self._workspace.pipeline.grand_total(user),
            "won": sum(l.value for l in won),
            "won_count": len(won),
            "total": total,
            "win_rate": win_rate,
            "months": self._months(leads, today),
            "sources": sources,
            "donut": self._donut(sources),
            "activity": sorted(leads, key=lambda l: -l.id)[:8],
            "stages": [
                {"name": stage, "count": count, "pct": round(count * 100 / total) if total else 0}
                for stage, (count, _value) in self._workspace.pipeline.totals(user).items()
            ],
            "followup_done_pct": self._workspace.followups.done_percentage(user),
            "invoices": self._workspace.invoices.summary(user),
        }

    def employee_performance(self, users: list[User], today: date) -> list[dict[str, Any]]:
        leads = self._workspace.pipeline.all()
        contacts = self._workspace.contacts.all()
        followups = self._workspace.followups.all()
        invoices = self._workspace.invoices.all()
        rows: list[dict[str, Any]] = []
        for u in users:
            my_leads = [l for l in leads if l.assigned_to == u.id]
            my_won = [l for l in my_leads if l.stage == "Won"]
            my_contacts = [c for c in contacts if c.assigned_to == u.id]
            my_fus = [f for f in followups if f.assigned_to == u.id]
            my_pending = [f for f in my_fus if not f.done]
            my_overdue = sum(1 for f in my_pending if f.is_overdue(today))
            my_invs = [i for i in invoices if i.assigned_to == u.id]
            rows.append(
                {
                    "user": u,
                    "leads_count": len(my_leads),
                    "won_count": len(my_won),
                    "pipeline_value": sum(l.value for l in my_leads),
                    "won_value": sum(l.value for l in my_won),
                    "conversion_rate": round(len(my_won) * 100 / len(my_leads)) if my_leads else 0,
                    "customers_count": len(my_contacts),
                    "open_tasks": len(my_pending),
                    "overdue_tasks": my_overdue,
                    "invoices_count": len(my_invs),
                    "invoices_collected": round(sum(i.total for i in my_invs if i.status == "paid"), 2),
                }
            )
        return rows

    @staticmethod
    def _health(total: int, win_rate: int, new_count: int, overdue: int, pending: int) -> int:
        if not total:
            return 0
        early_share = new_count * 100 / total
        overdue_share = overdue * 100 / pending if pending else 0
        return round(0.5 * win_rate + 0.3 * (100 - early_share) + 0.2 * (100 - overdue_share))

    @staticmethod
    def _observations(total: int, win_rate: int, new_count: int, overdue: int) -> list[str]:
        if not total:
            return ["Add or assign leads to see pipeline insights."]
        notes = [f"Win rate is {win_rate}% across {total} lead(s)."]
        if new_count:
            notes.append(f"{new_count} lead(s) are still at New. Qualify them soon.")
        notes.append(f"{overdue} follow-up(s) are overdue." if overdue else "No follow-ups are overdue.")
        return notes

    @staticmethod
    def _months(leads: list[Lead], today: date) -> list[dict[str, Any]]:
        keys = []
        year, month = today.year, today.month
        for back in range(5, -1, -1):
            idx = year * 12 + (month - 1) - back
            keys.append(f"{idx // 12:04d}-{idx % 12 + 1:02d}")
        counts = {k: 0 for k in keys}
        for l in leads:
            if l.created[:7] in counts:
                counts[l.created[:7]] += 1
        peak = max(counts.values()) or 1
        return [
            {"label": date(int(k[:4]), int(k[5:]), 1).strftime("%b"), "count": counts[k], "pct": round(counts[k] * 100 / peak)}
            for k in keys
        ]

    @staticmethod
    def _sources(leads: list[Lead], total: int) -> list[dict[str, Any]]:
        counts: dict[str, int] = {}
        for l in leads:
            counts[l.source] = counts.get(l.source, 0) + 1
        ranked = sorted(counts.items(), key=lambda kv: -kv[1])
        return [
            {"name": name, "count": count, "share": (count * 100 / total) if total else 0, "color": SOURCE_COLORS[i % len(SOURCE_COLORS)]}
            for i, (name, count) in enumerate(ranked)
        ]

    @staticmethod
    def _donut(sources: list[dict[str, Any]]) -> str:
        if not sources:
            return "conic-gradient(#e2e8f0 0 100%)"
        segs, start = [], 0.0
        for s in sources:
            end = start + s["share"]
            segs.append(f"{s['color']} {start:.2f}% {end:.2f}%")
            start = end
        return f"conic-gradient({', '.join(segs)})"
